import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
const source=fs.readFileSync(new URL('../src/editor/ProductEditor.tsx',import.meta.url),'utf8');
const file=ts.createSourceFile('ProductEditor.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
function actual(names){
 const rows=[];function v(n){if(ts.isFunctionDeclaration(n)&&names.includes(n.name?.text))rows.push(n);ts.forEachChild(n,v)}v(file);
 assert.equal(rows.length,names.length);
 const code=ts.transpileModule(rows.map(n=>n.getText(file)).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 return Function(code+'\nreturn {'+names.join(',')+'};')();
}
const names=['canonicalRasterAsset','selectedArtworkProbe','readArtworkPixels','estimateArtworkPpi','formatArtworkPpi'];
const A='/assets/11111111-1111-4111-8111-111111111111',B='/assets/22222222-2222-4222-8222-222222222222',origin='http://127.0.0.1:1234';
const draft={id:'p',revision:1,kind:'poster'},catalog={selectedColorId:'white',selectedSizeId:'s',typeSnapshot:{kind:'poster',templateKind:'poster'}},surface={id:'front',kind:'flat',widthMm:254,heightMm:254,dpi:300},layer={id:'art',type:'image',src:A,width:.5,height:.5,visible:true};
test('PPI source provenance allows only canonical local asset UUID and rejects URL suffix or vector assumptions',()=>{
 const {canonicalRasterAsset}=actual(names);
 assert.equal(canonicalRasterAsset(A),true);
 for(const x of ['','/assets/not-id.png','/other/photo.png','/other/a.svg','data:image/png;base64,a','https://host'+A,A+'?x=1',A+'#x','//host'+A,A+'\n',A+'\r',A+'\u2028',A+'\u2029',null,undefined,{},42])assert.equal(canonicalRasterAsset(x),false,x);
});
test('PPI observation rejects pending, broken, wrong currentSrc, wrong raw and wrong origin',()=>{
 const {readArtworkPixels}=actual(names),make=(patch={})=>({getAttribute:()=>A,complete:true,currentSrc:origin+A,src:origin+A,naturalWidth:600,naturalHeight:300,...patch});
 assert.deepEqual(readArtworkPixels(make(),A,origin),{width:600,height:300});
 for(const x of [{complete:false},{currentSrc:origin+B},{getAttribute:()=>B},{naturalWidth:0},{naturalHeight:NaN},{currentSrc:'https://host'+A,src:'https://host'+A}])assert.equal(readArtworkPixels(make(x),A,origin),null);
});
test('PPI owner follows selected asset, variant, source revision and face but not ordinary geometry',()=>{
 const {selectedArtworkProbe}=actual(names),p=selectedArtworkProbe(draft,catalog,surface,layer,'design');
 assert.equal(p.owner,selectedArtworkProbe(draft,catalog,surface,{...layer,width:.25},'design').owner);
 for(const q of [selectedArtworkProbe({...draft,revision:2},catalog,surface,layer,'design'),selectedArtworkProbe(draft,{...catalog,selectedColorId:'black'},surface,layer,'design'),selectedArtworkProbe(draft,{...catalog,selectedSizeId:'l'},surface,layer,'design'),selectedArtworkProbe(draft,catalog,{...surface,id:'back'},layer,'design'),selectedArtworkProbe(draft,catalog,surface,{...layer,src:B},'design')])assert.notEqual(q.owner,p.owner);
 for(const args of [[draft,catalog,surface,{...layer,visible:false},'design'],[draft,catalog,surface,{...layer,type:'text'},'design'],[draft,undefined,surface,layer,'design'],[draft,catalog,{...surface,kind:'wrap'},layer,'design'],[{...draft,kind:'calendar'},catalog,surface,layer,'design'],[draft,catalog,surface,layer,'content'],[draft,catalog,{...surface,widthMm:0},layer,'design']])assert.equal(selectedArtworkProbe(...args),null);
});
test('PPI estimate uses unrounded physical width and height independently, not output DPI',()=>{
 const {estimateArtworkPpi,formatArtworkPpi}=actual(names),px={width:600,height:300};
 assert.deepEqual(estimateArtworkPpi(px,layer,surface),{x:120,y:60});
 assert.deepEqual(estimateArtworkPpi(px,{...layer,width:.25,height:.25},{...surface,dpi:96}),{x:240,y:120});
 assert.deepEqual(estimateArtworkPpi(px,{...layer,width:.25,height:.25},{...surface,widthMm:127}),{x:480,y:120});
 assert.equal(formatArtworkPpi(600*25.4/(254*.333)),'180,2');
 assert.equal(estimateArtworkPpi(px,{...layer,height:0},surface),null);
 assert.equal(estimateArtworkPpi(px,layer,{...surface,widthMm:Infinity}),null);
});
