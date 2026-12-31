import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

// Exact upload and committed-render drain callbacks. These controlled promises
// are separate from trusted Chromium file/HTTP/React integration evidence.
const source=ts.createSourceFile('ProductEditor.tsx',readFileSync(new URL('../src/editor/ProductEditor.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
function find(predicate) {
  const all=[];function visit(node){if(predicate(node))all.push(node);ts.forEachChild(node,visit);}
  visit(source);assert.ok(all.length<=1);return all[0];
}
function compile(text,bindings,result='result') {
  const js=ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  return Function(...Object.keys(bindings),js+'\nreturn '+result+';')(...Object.values(bindings));
}
function fn(name,bindings={}) {
  const n=find(x=>ts.isFunctionDeclaration(x)&&x.name?.text===name);return n?compile(n.getText(source),bindings,name):null;
}
const ownerKey=fn('artworkUploadOwner'),canPlace=fn('canPlaceArtworkUpload');
const physical=JSON.stringify(['p','tshirt','surface','front']),owner=JSON.stringify([physical,'white','m']);
const ok='Đã thêm artwork vào thư viện.',skipped='Đã thêm artwork vào thư viện, nhưng chưa đặt vào vùng in vì bản đang chỉnh sửa đã thay đổi.';
function harness(){
  let queue=[];const posts=[],promises=new Map(),messages=[],notes=[],capturedWrites=[],placed=[],drainedUploadRef={current:null},uploadSourceEpochRef={current:4},sourceRevisionRef={current:1};
  const binding={uploadOwner:owner,uploadSourceEpochRef,readFileDataUrl:async f=>f.bytes,setMessage:m=>messages.push(m),onNotify:(m,o)=>notes.push([m,o]),
    addImageLayer:(...args)=>capturedWrites.push(args),setCompletedUploads:f=>{queue=f(queue);},
    async postJson(route,body){posts.push({route,body});
      if(route==='/api/assets')return {url:'/assets/'+body.name,id:body.name,name:body.name};
      if(route!=='/api/records/designs')throw Error('Unexpected route');
      return new Promise((resolve,reject)=>promises.set(body.title,{resolve,reject,body}));
    }};
  const upload=fn('uploadArtwork',binding);assert.ok(upload);
  async function held(title){
    const pending=upload({name:title+'.png',bytes:'data:image/png;base64,AA=='});
    for(let i=0;i<10&&!promises.has(title);i++)await Promise.resolve();
    assert.ok(promises.has(title));return {pending,...promises.get(title)};
  }
  function drain({snapshot=queue,currentOwner=owner,currentEpoch=uploadSourceEpochRef.current,dirty=false,draft={id:'p'},product={id:'p',revision:1}}={}){
    const n=find(x=>ts.isCallExpression(x)&&x.expression.getText(source)==='useEffect'&&x.arguments[0]?.getText(source).includes('const upload = completedUploads[0]'));
    assert.ok(n,'Expected committed-render upload drain');
    return compile('const result='+n.arguments[0].getText(source)+';',{
      completedUploads:snapshot,uploadOwner:currentOwner,uploadSourceEpochRef:{current:currentEpoch},drainedUploadRef,sourceRevisionRef,product,draft,dirty,canPlaceArtworkUpload:canPlace,
      setCompletedUploads:f=>{queue=f(queue);},addImageLayer:(...args)=>placed.push(args),setMessage:m=>messages.push(m),onNotify:(m,o)=>notes.push([m,o])})();
  }
  return {held,drain,posts,promises,messages,notes,capturedWrites,placed,uploadSourceEpochRef,sourceRevisionRef,get queue(){return queue;}};
}
test('held upload queues its start owner and epoch only after the real design completion path',async()=>{
  const h=harness(),d=await h.held('D');
  assert.equal(h.posts.length,2);assert.deepEqual(h.posts.map(x=>x.route),['/api/assets','/api/records/designs']);assert.deepEqual(h.queue,[]);assert.deepEqual(h.capturedWrites,[]);
  h.uploadSourceEpochRef.current=5;d.resolve({id:d.body.id});await d.pending;
  assert.deepEqual(h.capturedWrites,[],'must not call the stale upload-start addImageLayer');
  assert.deepEqual(h.queue,[{owner,sourceEpoch:4,src:d.body.imageUrl,title:'D',designId:d.body.id}]);
});
test('two same-turn reversed completions drain FIFO one per committed render without duplicate',async()=>{
  const h=harness(),d=await h.held('D'),e=await h.held('E');
  e.resolve({id:e.body.id});d.resolve({id:d.body.id});await Promise.all([d.pending,e.pending]);
  assert.deepEqual(h.capturedWrites,[]);assert.deepEqual(h.queue.map(x=>x.title),['E','D']);
  const first=h.queue;h.drain({snapshot:first});assert.deepEqual(h.placed,[[e.body.imageUrl,'E',e.body.id]]);assert.deepEqual(h.queue.map(x=>x.title),['D']);
  h.drain({snapshot:first});assert.equal(h.placed.length,1);assert.deepEqual(h.queue.map(x=>x.title),['D']);
  h.drain();assert.deepEqual(h.placed,[[e.body.imageUrl,'E',e.body.id],[d.body.imageUrl,'D',d.body.id]]);assert.deepEqual(h.queue,[]);assert.equal(h.messages.at(-1),ok);
});
test('upload owner distinguishes physical surface, variant and accepted source, not camera view',()=>{
  assert.ok(ownerKey&&canPlace);
  assert.equal(ownerKey(physical,{selectedColorId:'white',selectedSizeId:'m'}),owner);
  assert.notEqual(ownerKey(physical,{selectedColorId:'black',selectedSizeId:'m'}),owner);
  assert.notEqual(ownerKey(physical,{selectedColorId:'white',selectedSizeId:'l'}),owner);
  assert.notEqual(ownerKey(JSON.stringify(['p','tshirt','surface','back']),{selectedColorId:'white',selectedSizeId:'m'}),owner);
  const wrap=JSON.stringify(['p','mug','surface','wrap']);assert.equal(ownerKey(wrap,undefined),JSON.stringify([wrap,null,null]));
  const legacy=JSON.stringify(['p','tshirt','legacy','front']);assert.notEqual(ownerKey(legacy,undefined),ownerKey(physical,undefined));assert.equal(ownerKey(null,undefined),null);
  const token={owner,sourceEpoch:4};assert.equal(canPlace(token,owner,4,false),true);assert.equal(canPlace(token,owner,5,false),false);assert.equal(canPlace(token,null,4,false),false);assert.equal(canPlace(token,owner,4,true),false);
});
test('incompatible owner or accepted epoch or pending clean source never places saved design',async()=>{
  for(const options of [{currentOwner:'different'},{currentEpoch:5},{product:{id:'other',revision:1}},{product:{id:'p',revision:2},dirty:false}]){
    const h=harness(),d=await h.held('D');d.resolve({id:d.body.id});await d.pending;
    h.drain(options);assert.deepEqual(h.queue,[]);assert.deepEqual(h.placed,[]);assert.equal(h.messages.at(-1),skipped);
  }
});
test('dirty external warning and own accepted Save remain compatible with current draft',async()=>{
  for(const dirty of [true,false]){
    const h=harness(),d=await h.held('D');d.resolve({id:d.body.id});await d.pending;
    if(!dirty)h.sourceRevisionRef.current=2; // own acknowledgement, accepted epoch unchanged
    h.drain({product:{id:'p',revision:2},dirty});assert.deepEqual(h.placed,[[d.body.imageUrl,'D',d.body.id]]);
    assert.deepEqual(h.queue,[]);assert.equal(h.messages.at(-1),ok);
  }
});
test('a rejected design response does not place or queue and keeps existing error wording',async()=>{
  const h=harness(),d=await h.held('D');d.reject(Error('QA design failure'));await d.pending;
  assert.deepEqual(h.queue,[]);assert.deepEqual(h.capturedWrites,[]);assert.deepEqual(h.placed,[]);
  assert.equal(h.messages.at(-1),'');assert.deepEqual(h.notes,[['QA design failure',{error:true}]]);
});
