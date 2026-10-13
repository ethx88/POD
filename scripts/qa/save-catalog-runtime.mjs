import {execFileSync} from 'node:child_process';import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import sharp from 'sharp';
const root=path.resolve('artifacts/catalog-ux');
const evaluate=script=>JSON.parse(execFileSync('chrome-use',['--session','catalog-qa','eval',script,'--json'],{encoding:'utf8',maxBuffer:32e6})).data.result;
const render=evaluate('window.__catalogQA');const migration=evaluate('window.__catalogMigrationQA');
if(render.status!=='done'||migration.status!=='done')throw new Error(JSON.stringify({render:render.status,migration}));
fs.mkdirSync(path.join(root,'renders'),{recursive:true});
for(const [index,item] of render.result.outputs.entries()) {const {webp,...meta}=item;const file=`${index}-${item.kind}-${item.view}.webp`;fs.writeFileSync(path.join(root,'renders',file),Buffer.from(webp.split(',')[1],'base64'));render.result.outputs[index]={...meta,file};}
fs.writeFileSync(path.join(root,'render-evidence.json'),JSON.stringify(render,null,2));
fs.writeFileSync(path.join(root,'migration-visual-evidence.json'),JSON.stringify(migration,null,2));
const state=await fetch('http://127.0.0.1:4318/api/state').then(r=>r.json());
const mockup=state.mockups.find(m=>m.templateRecipe?.product.catalog);
if(!mockup)throw new Error('No catalog WebP saved through UI');
const bytes=Buffer.from(await fetch('http://127.0.0.1:4318'+mockup.imageUrl).then(r=>r.arrayBuffer()));
fs.writeFileSync(path.join(root,'ui-export.webp'),bytes);
const meta=await sharp(bytes).metadata();
const evidence={products:state.products.map(p=>({id:p.id,title:p.title,revision:p.revision,placement:p.placement,catalog:p.catalog})),mockup:{id:mockup.id,productId:mockup.productId,color:mockup.templateRecipe.product.catalog.selectedColorId,background:mockup.templateRecipe.product.mockupBackgroundColor},webp:{format:meta.format,width:meta.width,height:meta.height,bytes:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex')}};
fs.writeFileSync(path.join(root,'ui-evidence.json'),JSON.stringify(evidence,null,2));
console.log(JSON.stringify({renders:render.result.outputs.length,migrationViews:migration.result.results.length,webp:evidence.webp}));
