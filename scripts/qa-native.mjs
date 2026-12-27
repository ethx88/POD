import {startServer} from "../server/index.mjs";
import sharp from "sharp";
import {mkdtemp} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {spawn} from "node:child_process";
import {once} from "node:events";
import assert from "node:assert/strict";

const dataDir = await mkdtemp(path.join(tmpdir(),"pod-nsh-"));
const session=randomUUID();
const routes=[];
const desktop=process.versions.electron ? await import("electron") : null;
if(desktop) {
  process.env.POD_DOWNLOAD_DIR=dataDir;
}
const renderer=desktop ? (await import("../electron/render.cjs")).default : null;
const service=await startServer({dataDir,staticDir:path.resolve("dist"),workspace:{session,open:route=>routes.push(route),
  render:renderer ? (...args)=>renderer.render("http://127.0.0.1:"+service.port,...args) : undefined}});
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
  const png=await sharp("public/samples/bloom.svg").png().toBuffer();
  const asset=await post("/api/assets",{name:"bloom.png",dataUrl:"data:image/png;base64,"+png.toString("base64")});
  await post("/api/records/designs",{id:"flower",title:"Hoa",imageUrl:"/assets/"+asset.id,tags:[]});
  const child=spawn(process.env.NSH_CLI || "nsh",["test","native/App.tsx","--target","windows"],{
    env:{...process.env,POD_WORKSPACE_ORIGIN:origin,POD_WORKSPACE_SESSION:session},
    stdio:["pipe","inherit","inherit"]
  });
  const done=once(child,"exit");
  const name=JSON.stringify(productTypes[0].title);
  child.stdin.end([
    'await app.waitFor('+name+')',
    'await app.press('+name+')',
    'await app.screenshot("release/detail.png")',
    'await app.press("Mở chi tiết")',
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
    ...(desktop ? [
      'await app.press("−")',
      'await app.waitFor("id:preview")',
      'await app.wait(500)',
      'await app.screenshot("release/preview.png")',
      'await app.press("Xuất WebP")',
      'await app.waitFor("Đã xuất WebP.")'
    ] : []),
    'await app.press("Lưu bản nháp")',
    'await app.waitFor("Sản phẩm · 1")',
    'await app.wait(400)'
  ].join("\n")+"\n");
  assert.equal((await done)[0],0);
  assert.deepEqual(routes,["#/product-types/"+encodeURIComponent(productTypes[0].id)]);
  assert.equal((await state()).productTypes.length,52);
  assert.equal((await state()).products[0].designId,"flower");
  assert.equal((await state()).products[0].revision,2);
} finally {await service.close();}
