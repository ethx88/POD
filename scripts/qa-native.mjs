import {startServer} from "../server/index.mjs";
import sharp from "sharp";
import {encrypt,decrypt} from "../desktop/secure.mjs";
import {mkdtemp, writeFile, unlink, mkdir} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {spawn} from "node:child_process";
import {once} from "node:events";
import assert from "node:assert/strict";

const dataDir = await mkdtemp(path.join(tmpdir(),"pod-nsh-"));
const session=randomUUID();
await mkdir("release",{recursive:true});
const entry="native/.nsh/qa-"+randomUUID()+".tsx";
const apiCalls=[];
const nativeFetch=globalThis.fetch;
globalThis.fetch=async(url,options)=>{
  const host=new URL(String(url)).hostname;
  if(host==="127.0.0.1") return nativeFetch(url,options);
  apiCalls.push(host);
  if(host==="api.openai.com") return Response.json({output_text:"Fixture response",output:[]});
  if(host==="fixture.myshopify.com" && JSON.parse(options.body).query.includes("PodStudioShop"))
    return Response.json({data:{shop:{id:"gid://shopify/Shop/1",name:"Fixture",myshopifyDomain:host}}});
  throw Error("Unexpected external request");
};
const service=await startServer({dataDir,encrypt,decrypt,staticDir:path.resolve("dist"),workspace:{session,async save(bytes,view){
  const file=view+".webp";
  await writeFile(path.join(dataDir,file),bytes);
  return file;
}}});
try {
  const origin="http://127.0.0.1:"+service.port;
  const state=()=>fetch(origin+"/api/state").then(r=>r.json());
  const {productTypes}=await state();
  console.log(dataDir,productTypes.length,productTypes[0].title);
  assert.equal(new Set(productTypes.map(t=>t.kind)).size,51);
  const post=async(path,body)=>{
    const result=await fetch(origin+path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
    assert.ok(result.ok);
    return result.json();
  };
  await post("/api/records/connections",{id:"ai",name:"Agent fixture",provider:"openai",secret:"synthetic"});
  await post("/api/records/stores",{id:"shop",name:"Shop fixture",domain:"fixture.myshopify.com",secret:"synthetic"});
  const png=await sharp("public/samples/bloom.svg").png().toBuffer();
  const asset=await post("/api/assets",{name:"bloom.png",dataUrl:"data:image/png;base64,"+png.toString("base64")});
  await post("/api/records/designs",{id:"flower",title:"Hoa",imageUrl:"/assets/"+asset.id,tags:[]});
  await writeFile(entry,[
    'import {mount} from "nsh";',
    'import {currentWindow} from "nsh/desktop";',
    'import {Workspace,connect} from "../Workspace";',
    'connect('+JSON.stringify(origin)+','+JSON.stringify(session)+');',
    'mount(()=>{currentWindow().setBounds({size:{width:1140,height:760}});return <Workspace/>;});'
  ].join("\n"));
  const child=spawn(process.env.NSH_CLI || "nsh",["test",entry,"--target","windows"],{

    stdio:["pipe","inherit","inherit"]
  });
  const done=once(child,"exit");
  const name=JSON.stringify(productTypes[0].title);
  child.stdin.end([
    'await app.waitFor('+name+')',
    'await app.press('+name+')',
    'await app.screenshot("release/detail.png")',

    'await app.press("Nhân bản")',
    'await app.waitFor("Danh mục · 52")',
    'await app.screenshot("release/copy.png")',
    'await app.press("Thiết kế")',
    'await app.press("Hoa")',
    'await app.press("Chọn thiết kế")',
    'await app.press('+name+')',
    'await app.press("Tạo sản phẩm · Hoa")',
    'await app.waitFor("Lưu bản nháp")',
    'await app.screenshot("release/product.png")',

      'await app.press("−")',
      'await app.waitFor("id:preview")',
      'await app.wait(500)',
      'await app.screenshot("release/preview.png")',
      'await app.press("Mặt sau")',
    'await app.waitFor("id:preview")',
    'await app.wait(400)',
    'await app.screenshot("release/preview-back.png")',
    'await app.press("Xuất WebP")',
    'await app.waitFor("Đã xuất WebP. back.webp")',
    'await app.press("Mặt trước")',
    'await app.waitFor("id:preview")',
    'await app.press("Xuất WebP")',
      'await app.waitFor("Đã xuất WebP. front.webp")',

    'await app.press("Lưu bản nháp")',
    'await app.waitFor("Sản phẩm · 1")',
    'await app.wait(400)',
    'await app.press("Kết nối AI")',
    'await app.press("Agent fixture")',
    'await app.type("id:prompt","Fixture request")',
    'await app.press("Gửi yêu cầu")',
    'await app.waitFor("Fixture response")',
    'await app.press("Shopify")',
    'await app.press("Shop fixture")',
    'await app.press("Kiểm tra Shopify")',
    'await app.waitFor("Đã kết nối")',
    'await app.screenshot("release/shopify-fixture.png")',
    'await app.press("Mở công cụ")',
    'await app.wait(2200)',
    'await app.window("tool-/stores").screenshot("release/stores-detail.png")',
    'await app.window("tool-/stores").pressClose()',
    'await app.press("Sản phẩm")',
    'await app.press("Hoa - Giỏ đựng đồ giặt")',
    'await app.press("Mở chi tiết")',
    'await app.wait(2200)',
    'await app.window(app.windowIds().at(-1)).screenshot("release/editor-open.png")',
    'await app.window(app.windowIds().at(-1)).pressClose()'
  ].join("\n")+"\n");
  assert.equal((await done)[0],0);
  for(const view of ["front","back"]) {
    const meta=await sharp(path.join(dataDir,view+".webp")).metadata();
    assert.equal(meta.format,"webp");assert.equal(meta.width,1024);assert.equal(meta.height,1024);
  }
  assert.equal((await state()).productTypes.length,52);
  assert.equal((await state()).products[0].designId,"flower");
  assert.equal((await state()).products[0].revision,2);
  const all=await post("/api/catalog/batch",{batchId:"all-kinds",designId:"flower",
    items:productTypes.map(({id,kind})=>({productId:"qa-"+kind,typeId:id}))});
  assert.deepEqual(all.errors,[]);
  assert.equal(new Set(all.products.map(product=>product.kind)).size,51);
  assert.deepEqual(apiCalls,["api.openai.com","fixture.myshopify.com"]);
} finally {globalThis.fetch=nativeFetch;await service.close();await unlink(entry).catch(()=>{});}
