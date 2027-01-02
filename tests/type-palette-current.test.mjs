import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createProductType,validateProductType} from '../shared/catalog.mjs';
const source=path=>ts.createSourceFile(path,readFileSync(new URL(path,import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const types=source('../src/pages/ProductTypes.tsx'),fields=source('../src/components/fields.tsx');
const plain=x=>JSON.parse(JSON.stringify(x)),hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex'),equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function decl(root,name){const a=root.statements.filter(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name);assert.equal(a.length,1,name);return a[0];}
function variable(root,name){const a=(ts.isSourceFile(root)?root.statements:root.body.statements).filter(ts.isVariableStatement).flatMap(s=>[...s.declarationList.declarations]).filter(n=>n.name.getText()===name);assert.equal(a.length,1,name);return a[0];}
function evalCode(code,result,bindings={}){const c=ts.transpileModule(code+'\nreturn '+result+';',{compilerOptions:{target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React},reportDiagnostics:true});assert.deepEqual(c.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error),[]);return Function(...Object.keys(bindings),c.outputText)(...Object.values(bindings));}
const updateInit=variable(decl(types,'ProductTypeDetail'),'update').initializer;assert.ok(ts.isCallExpression(updateInit)&&updateInit.expression.getText()==='useCallback');
const PALETTES=evalCode('const v='+variable(types,'PALETTES').initializer.getText()+';','v');
const renderNames=['buildCombinations','OptionsTab','CombinationMatrix'];const components=new Set();for(const n of ['OptionsTab','CombinationMatrix']){function visit(x){if((ts.isJsxOpeningElement(x)||ts.isJsxSelfClosingElement(x))&&/^[A-Z]\w*$/.test(x.tagName.getText()))components.add(x.tagName.getText());ts.forEachChild(x,visit)}visit(decl(types,n));}
const JSX={createElement:(type,props,...children)=>({type:typeof type==='function'?type.name:type,props:{...(props??{}),children}})};
const fieldSource=decl(fields,'ColorField').getText().replace(/^export\s+/,'');
function elements(tree,pred){if(!tree||typeof tree!=='object')return [];if(Array.isArray(tree))return tree.flatMap(n=>elements(n,pred));return [...(pred(tree)?[tree]:[]),...elements(tree.props?.children,pred)];}
function one(tree,pred,label){const a=elements(tree,pred);assert.equal(a.length,1,label);return a[0];}
const A='qa-a',B='qa-b',C='qa-c',RED='#cc2233',BLUE='#2244aa',GREEN='#336644',GRAY='#8a8c86';
const stamp='2027-01-02T00:00:00.000Z';
function fixture(name){const t=createProductType('tshirt','type-'+name,'QA palette '+name);t.createdAt=stamp;t.updatedAt=stamp;t.revision=7;t.status='ready';
 t.colors=[{id:A,name:'Color A',code:'A',hex:'#292d27'},{id:B,name:'Color B',code:'B',hex:'#f4f2eb'},{id:C,name:'Color C',code:'C',hex:'#68705a'}];
 t.sizes=[{id:'s',name:'Small',cost:5,price:20},{id:'m',name:'Medium',cost:7,price:30}];
 t.combinations=[{colorId:A,sizeId:'s',enabled:false,price:22,cost:0},{colorId:B,sizeId:'s',enabled:true,price:40,cost:8},{colorId:C,sizeId:'s',enabled:true,price:25,cost:null},{colorId:A,sizeId:'m',enabled:true,price:31,cost:7},{colorId:B,sizeId:'m',enabled:false,price:43,cost:9},{colorId:C,sizeId:'m',enabled:true}];
 t.sizes[0].surfaceOverrides={front:{widthMm:310,heightMm:410}};assert.strictEqual(validateProductType(t),t);return t;
}
function phaseView(tree,inst,row){const i=one(tree,n=>n.type==='input','actual native color input'),box=one(tree,n=>n.type==='span'&&typeof n.props.className==='string'&&n.props.className.startsWith('color-field'),'paint box'),b=one(tree,n=>n.type==='b','display');assert.equal(i.props.type,'color');assert.equal(i.props.value,inst.live);assert.equal(box.props.style['--live-color'],inst.live);assert.deepEqual(b.props.children,[inst.live.toUpperCase()]);return {id:inst.id,token:inst.token.current,value:i.props.value,ariaLabel:i.props['aria-label'],display:b.props.children[0],css:box.props.style['--live-color'],rowClass:row.props.className,key:row.props.key};}
function actualRun(initial,plan){let current=initial,gen={current:7},dirty=false,now=0,seq=0,uidSeq=0,phase='initial',optionsTree,matrixTree;
 const traces=[],callbacks=[],transitions=[],setters=[],records=new Map(),steps=[],instances=new Map(),timers=new Map(),retained=new Map();
 const update=evalCode('const update='+updateInit.arguments[0].getText()+';','update',{generationRef:gen,setDraft:recipe=>{const old=current;current=recipe(current);setters.push(['draft',hash(old),hash(current),old===current]);},setDirty:v=>{dirty=v;setters.push(['dirty',v]);}});
 const render=evalCode(renderNames.map(n=>decl(types,n).getText()).join('\n'),'{OptionsTab,CombinationMatrix}',{...Object.fromEntries([...components].map(n=>[n,n])),React:JSX,PALETTES,uid:()=>`qa-new-${++uidSeq}`});
 function make(id){const inst={id,live:undefined,hasLive:false,token:{current:0},effects:[],queue:[],effectIndex:0,tree:null};
  const window={setTimeout(fn,ms){assert.equal(ms,120);const t=++seq;timers.set(t,{fn,due:now+ms,owner:id});traces.push(['set',id,t,ms,now]);return t;},clearTimeout(t){traces.push(['clear',id,t,timers.has(t),now]);timers.delete(t);}};
  const field=evalCode(fieldSource,'ColorField',{React:JSX,window,useState(v){if(!inst.hasLive){inst.live=typeof v==='function'?v():v;inst.hasLive=true;}return [inst.live,x=>{inst.live=typeof x==='function'?x(inst.live):x;}];},useRef(v){assert.equal(v,0);return inst.token;},useEffect(fn,deps){const i=inst.effectIndex++;if(!inst.effects[i]||!equal(inst.effects[i].deps,deps)){const prior=inst.effects[i];inst.queue.push(()=>{if(prior?.cleanup)prior.cleanup();inst.effects[i]={deps:plain(deps),cleanup:fn()};});}},startTransition(fn){transitions.push([id,now]);fn();}});
  function build(props){inst.effectIndex=0;const onChange=props.onChange;return field({...props,onChange:v=>{callbacks.push([phase,id,v,now,inst.token.current]);onChange(v);}});}
  inst.render=props=>{inst.tree=build(props);while(inst.queue.length)inst.queue.shift()();if(one(inst.tree,n=>n.type==='input','picker').props.value!==inst.live){inst.tree=build(props);assert.equal(inst.queue.length,0);}};
  inst.unmount=()=>{for(const e of inst.effects)if(e.cleanup)e.cleanup();};return inst;
 }
 const rowList=()=>elements(optionsTree,n=>typeof n.props?.className==='string'&&n.props.className.startsWith('pt-color-row'));
 const row=id=>one(optionsTree,n=>typeof n.props?.className==='string'&&n.props.className.startsWith('pt-color-row')&&n.props.key===id,'row '+id);
 const picker=id=>one(row(id),n=>n.type==='ColorField','actual ColorField '+id);
 function rerender(){optionsTree=render.OptionsTab({draft:current,update,paletteId:PALETTES[0].id,setPaletteId(){assert.fail('unexpected preset edit');},palette:PALETTES[0],applyPalette(){assert.fail('unexpected palette replacement');},previewColorId:current.colors[0].id,setPreviewColorId(){assert.fail('unexpected preview edit');}});
  const rr=rowList();assert.deepEqual(rr.map(n=>n.props.key),current.colors.map(x=>x.id));const ids=new Set(rr.map(n=>n.props.key));for(const [id,inst] of instances)if(!ids.has(id)){inst.unmount();instances.delete(id);}
  for(const n of rr){const id=n.props.key,props=picker(id).props;assert.equal(props.className,'pt-color-picker');if(!instances.has(id))instances.set(id,make(id));instances.get(id).render(props);}
  const matrix=one(optionsTree,n=>n.type==='CombinationMatrix','actual matrix');matrixTree=render.CombinationMatrix(matrix.props);
 }
 function snapshot(op){assert.strictEqual(validateProductType(current),current);const h=hash(current);records.set(h,plain(current));const views=rowList().map(n=>phaseView(instances.get(n.props.key).tree,instances.get(n.props.key),n));steps.push(plain({op,now,draftHash:h,generation:gen.current,dirty,views,pending:[...timers].map(([id,t])=>[id,t.owner,t.due]),traces,callbacks,transitions,setters}));}
 rerender();snapshot(['initial']);
 for(const op of plan){const [a,id,x,y]=op;phase=a;
  if(a==='change'||a==='blur'||a==='focus'){const i=one(instances.get(id).tree,n=>n.type==='input','picker input');if(a==='focus')assert.equal(typeof i.props.onFocus,'undefined');else i.props[a==='change'?'onChange':'onBlur']({target:{value:x}});rerender();}
  else if(a==='advance'){const end=now+id;for(;;){const t=[...timers].filter(([,v])=>v.due<=end).sort((a,b)=>a[1].due-b[1].due||a[0]-b[0])[0];if(!t)break;const [key,v]=t;now=v.due;timers.delete(key);phase='timer';traces.push(['fire',v.owner,key,now]);v.fn();rerender();}now=end;}
  else if(a==='direct'){const label={name:'Tên màu',code:'Mã',hex:'HEX'}[x],l=one(row(id),n=>n.type==='label'&&n.props.children.includes(label),'direct '+x);one(l,n=>n.type==='input','direct input').props.onChange({target:{value:y}});rerender();}
  else if(a==='remove'){const b=one(row(id),n=>n.type==='button'&&n.props.className==='icon-button danger','remove');assert.equal(b.props.disabled,false);b.props.onClick();rerender();}
  else if(a==='add'){one(optionsTree,n=>n.type==='button'&&n.props.className==='pt-add-row','add color').props.onClick();rerender();}
  else if(a==='size-name'||a==='size-remove'){const chips=one(optionsTree,n=>n.props?.className==='pt-size-chips','sizes');const n=one(chips,n=>n.type==='div'&&n.props.key===id,'size row');if(a==='size-name')one(n,n=>n.type==='input','size name').props.onChange({target:{value:x}});else{const b=one(n,n=>n.type==='button','size remove');assert.equal(b.props.disabled,false);b.props.onClick();}rerender();}
  else if(a==='toggle'){const color=current.colors.find(c=>c.id===id),size=current.sizes.find(s=>s.id===x),n=one(matrixTree,n=>n.type==='button'&&n.props['aria-label']===`${size.name}, ${color.name}`,'matrix cell');n.props.onClick();rerender();}
  else if(a==='retain')retained.set(id,picker(id).props.onChange);
  else if(a==='retained'){assert.ok(retained.has(id)&&!instances.has(id));callbacks.push(['retained',id,x,now,null]);retained.get(id)(x);rerender();}
  else assert.fail(a);
  snapshot(op);
 }return {steps,records:[...records],final:plain(current)};
}
function oracle(initial,plan,fixed){let current=initial,generation=7,dirty=false,now=0,seq=0,uidSeq=0;const traces=[],callbacks=[],transitions=[],setters=[],records=new Map(),steps=[],instances=new Map(),timers=new Map(),retained=new Map();
 function combos(colors,sizes,previous){const by=new Map(previous.map(x=>[x.sizeId+'|'+x.colorId,x])),out=[];for(const s of sizes)for(const c of colors)out.push(by.get(s.id+'|'+c.id)??{colorId:c.id,sizeId:s.id,enabled:true});return out;}
 function changeModel(next){const old=current;generation++;current=next;setters.push(['draft',hash(old),hash(current),old===current],['dirty',true]);dirty=true;}
 function colors(next){changeModel({...current,colors:next,combinations:combos(next,current.sizes,current.combinations)});}
 function colorPatch(id,patch,snapshot){const pool=fixed?current.colors:snapshot;if(fixed&&!pool.some(c=>c.id===id)){changeModel(current);return;}colors(pool.map(c=>c.id===id?{...c,...patch}:c));}
 function clear(inst){const t=inst.token;traces.push(['clear',inst.id,t,timers.has(t),now]);timers.delete(t);}
 function render(){const ids=new Set(current.colors.map(c=>c.id));for(const [id,inst] of instances)if(!ids.has(id)){clear(inst);instances.delete(id);}for(const c of current.colors){let inst=instances.get(c.id);if(!inst){inst={id:c.id,token:0,observed:c.hex,live:c.hex};instances.set(c.id,inst);}else if(c.hex!==inst.observed){inst.observed=c.hex;inst.live=c.hex;}}}
 function snapshot(op){assert.strictEqual(validateProductType(current),current);const h=hash(current);records.set(h,plain(current));const views=current.colors.map((c,i)=>{const x=instances.get(c.id);return {id:c.id,token:x.token,value:x.live,ariaLabel:'Màu '+c.name,display:x.live.toUpperCase(),css:x.live,rowClass:'pt-color-row '+(i===0?'previewing':''),key:c.id};});steps.push(plain({op,now,draftHash:h,generation,dirty,views,pending:[...timers].map(([id,t])=>[id,t.owner,t.due]),traces,callbacks,transitions,setters}));}
 render();snapshot(['initial']);
 for(const op of plan){const [a,id,x,y]=op;
  if(a==='change'){const inst=instances.get(id);inst.live=x;clear(inst);inst.token=++seq;timers.set(seq,{owner:id,value:x,due:now+120,snapshot:current.colors});traces.push(['set',id,seq,120,now]);render();}
  else if(a==='blur'){const inst=instances.get(id);if(inst.token){clear(inst);inst.token=0;callbacks.push(['blur',id,x,now,0]);colorPatch(id,{hex:x},current.colors);}render();}
  else if(a==='focus')render();
  else if(a==='advance'){const end=now+id;for(;;){const t=[...timers].filter(([,v])=>v.due<=end).sort((a,b)=>a[1].due-b[1].due||a[0]-b[0])[0];if(!t)break;const [key,v]=t;now=v.due;timers.delete(key);traces.push(['fire',v.owner,key,now]);const inst=instances.get(v.owner);assert.ok(inst);inst.token=0;transitions.push([v.owner,now]);callbacks.push(['timer',v.owner,v.value,now,0]);colorPatch(v.owner,{hex:v.value},v.snapshot);render();}now=end;}
  else if(a==='direct'){colorPatch(id,{[x]:x==='code'?y.toUpperCase():y},current.colors);render();}
  else if(a==='remove'){colors(current.colors.filter(c=>c.id!==id));render();}
  else if(a==='add'){const n=current.colors.length+1;colors([...current.colors,{id:`qa-new-${++uidSeq}`,name:`Màu ${n}`,code:`C${n}`,hex:GRAY}]);render();}
  else if(a==='size-name'||a==='size-remove'){const sizes=a==='size-name'?current.sizes.map(s=>s.id===id?{...s,name:x}:s):current.sizes.filter(s=>s.id!==id);changeModel({...current,sizes,combinations:combos(current.colors,sizes,current.combinations)});render();}
  else if(a==='toggle'){changeModel({...current,combinations:current.combinations.map(c=>c.colorId===id&&c.sizeId===x?{...c,enabled:!c.enabled}:c)});render();}
  else if(a==='retain')retained.set(id,current.colors);
  else if(a==='retained'){assert.ok(retained.has(id)&&!instances.has(id));callbacks.push(['retained',id,x,now,null]);colorPatch(id,{hex:x},retained.get(id));render();}
  else assert.fail(a);
  snapshot(op);
 }return {steps,records:[...records],final:plain(current)};
}
const change=(id,x)=>['change',id,x],advance=v=>['advance',v],direct=(id,k,v)=>['direct',id,k,v],blur=(id,v)=>['blur',id,v],remove=id=>['remove',id];
const cases=[
 {name:'two-timers-a-then-b',bad:true,plan:[change(A,RED),advance(20),change(B,BLUE),advance(120)]},
 {name:'two-timers-b-then-a',bad:true,plan:[change(B,BLUE),advance(20),change(A,RED),advance(120)]},
 {name:'sibling-name',bad:true,plan:[change(A,RED),direct(B,'name','Tên B mới'),advance(120)]},
 {name:'sibling-code',bad:true,plan:[change(A,RED),direct(B,'code','b-new'),advance(120)]},
 {name:'sibling-direct-hex',bad:true,plan:[change(A,RED),direct(B,'hex',BLUE),advance(120)]},
 {name:'same-row-name',bad:true,plan:[change(A,RED),direct(A,'name','Tên A mới'),advance(120)]},
 {name:'same-row-code',bad:true,plan:[change(A,RED),direct(A,'code','a-new'),advance(120)]},
 {name:'add-sibling',bad:true,plan:[change(A,RED),['add'],advance(120)]},
 {name:'remove-sibling',bad:true,plan:[change(A,RED),remove(B),advance(120)]},
 {name:'remove-earlier-row',bad:true,plan:[change(B,BLUE),remove(A),advance(120)]},
 {name:'same-rgb-preserves-newer-name',bad:true,plan:[change(A,'#292d27'),direct(B,'name','Tên B mới'),advance(120)]},
 {name:'retained-missing-id',bad:true,plan:[['retain',A],remove(A),['retained',A,RED]]},
 {name:'two-timers-delete-other',bad:true,plan:[change(A,RED),advance(20),change(B,BLUE),remove(B),advance(120)]},
 {name:'direct-current-fields',plan:[direct(A,'name','Tên A mới'),direct(B,'code','b-new'),direct(C,'hex',GREEN)]},
 {name:'pending-blur-current-callback',plan:[change(A,RED),direct(B,'name','Tên B mới'),blur(A,RED),advance(120)]},
 {name:'new-change-replaces-old-timer',plan:[change(A,RED),direct(B,'name','Tên B mới'),change(A,GREEN),advance(120)]},
 {name:'same-field-later-hex-order',plan:[change(A,RED),direct(A,'hex',GREEN),advance(120)]},
 {name:'matrix-toggle-keeps-metadata',plan:[change(A,RED),['toggle',B,'s'],advance(120)]},
 {name:'size-rename-preserved',plan:[change(A,RED),['size-name','m','Medium mới'],advance(120)]},
 {name:'size-remove-preserved',plan:[change(A,RED),['size-remove','s'],advance(120)]},
 {name:'remove-own-row-unmount',plan:[change(A,RED),remove(A),advance(120)]},
 {name:'fired-then-blur-no-duplicate',plan:[change(A,RED),advance(120),blur(A,RED)]},
 {name:'untouched-focus-blur',plan:[['focus',A],blur(A,'#292d27')]},
 {name:'explicit-same-rgb',plan:[change(A,'#292d27'),advance(120)]},
 {name:'independent-timers',plan:[change(A,RED),advance(120),change(B,BLUE),advance(120)]},
];
for(const c of cases)test('palette current '+c.name,()=>{const initial=fixture(c.name),before=plain(initial),actual=actualRun(initial,c.plan),old=oracle(initial,c.plan,false),desired=oracle(initial,c.plan,true);assert.deepEqual(initial,before);assert.equal(!equal(old,desired),!!c.bad);assert.equal(!equal(old.final,desired.final),!!c.bad);console.log('PALETTE_PROOF '+JSON.stringify({name:c.name,bad:!!c.bad,plan:c.plan,initial:before,actual,old,desired}));assert.ok(equal(actual,old)||equal(actual,desired),'unexpected complete timer/model trace');assert.deepEqual(actual,desired,'delayed palette callback must patch current row by stable ID, preserving other current records');});
