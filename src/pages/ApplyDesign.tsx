import {useEffect, useState} from 'react';
import {ArrowLeft, ArrowRight, Check, Layers, LoaderCircle} from 'lucide-react';
import type {Product, ProductType} from '../../shared/types';
import {PRODUCT_LABELS} from '../../shared/types';
import {api, newId} from '../lib/api';
import {createCatalogProduct} from '../../shared/catalog.mjs';
import {resolveSurfaceProjection} from '../../shared/print-layout.mjs';
import {useStudio} from '../studio';
import {ProductPreview} from '../editor/ProductPreview';
import './catalog.css';

type Selection = {typeId:string; productId:string; colorIds:string[]; sizeIds:string[]};
type BatchDraft = {id:string; designId:string; step:number; items:Selection[]; completed:string[]};
const KEY='pod-studio-catalog-batch-v1';
export function batchPriceRange(type:ProductType, item:Pick<Selection,'colorIds'|'sizeIds'>) {
 const prices=type.combinations
  .filter(combination=>combination.enabled&&item.colorIds.includes(combination.colorId)&&item.sizeIds.includes(combination.sizeId))
  .map(combination=>combination.price??type.sizes.find(size=>size.id===combination.sizeId)!.price);
 if(!prices.length)return 'Chưa có biến thể hợp lệ';
 const low=Math.min(...prices),high=Math.max(...prices);
 return low===high?`${low} ${type.currency}`:`${low} - ${high} ${type.currency}`;
}

export function ApplyDesignPage({designId, typeId, onBack}:{designId?:string;typeId?:string;onBack:()=>void}) {
 const studio=useStudio();
 const types=studio.state.productTypes.filter(t=>t.status==='ready');
 function availableDraft(value:BatchDraft):BatchDraft {
  const items=value.items.flatMap(item=>{
   const type=types.find(type=>type.id===item.typeId);
   if(!type)return [];
   const colorIds=item.colorIds.filter(id=>type.colors.some(color=>color.id===id));
   const sizeIds=item.sizeIds.filter(id=>type.sizes.some(size=>size.id===id));
   return [colorIds.length===item.colorIds.length&&sizeIds.length===item.sizeIds.length?item:{...item,colorIds,sizeIds}];
  });
  return items.length===value.items.length&&items.every((item,index)=>item===value.items[index])?value:{...value,items};
 }
 const [draft,setDraft]=useState<BatchDraft>(()=>{
  try {const saved=JSON.parse(localStorage.getItem(KEY)||'null'); if(saved && (!designId||saved.designId===designId) && (!typeId||saved.items.some((i:Selection)=>i.typeId===typeId))) return availableDraft(saved);} catch {}
  const type=types.find(t=>t.id===typeId);
  return {id:newId(),designId:designId??'',step:designId?1:0,items:type?[selection(type)]:[],completed:[]};
 });
 const [busy,setBusy]=useState(false);
 const [errors,setErrors]=useState<string[]>([]);
 const design=studio.state.designs.find(d=>d.id===draft.designId);
 function previewProduct(type:ProductType):Product|undefined {
  try {return createCatalogProduct(type,design??{id:'preview-design',title:'Preview',imageUrl:'',createdAt:'',tags:[]},{id:'preview-product'});}
  catch {return undefined;}
 }
 // App mounts this page after its initial state load; refreshes retain that authoritative state.
 useEffect(()=>{if(!busy)setDraft(availableDraft);},[studio.state.productTypes,busy]);
 useEffect(()=>{localStorage.setItem(KEY,JSON.stringify(draft));},[draft]);
 const patch=(value:Partial<BatchDraft>)=>setDraft(d=>({...d,...value}));
 function chooseDesign(designId:string) {
  if(busy)return;
  setDraft(d=>d.designId===designId?d:{...d,id:newId(),designId,items:d.items.map(item=>({...item,productId:newId()})),completed:[]});
  setErrors([]);
 }
 function selection(type:ProductType):Selection {return {typeId:type.id,productId:newId(),colorIds:type.colors.map(c=>c.id),sizeIds:type.sizes.map(s=>s.id)};}
 function toggleType(type:ProductType) {setDraft(d=>({...d,items:d.items.some(i=>i.typeId===type.id)?d.items.filter(i=>i.typeId!==type.id):[...d.items,selection(type)]}));}
 function toggleOption(typeId:string,field:'colorIds'|'sizeIds',id:string){setDraft(d=>({...d,items:d.items.map(i=>i.typeId!==typeId?i:{...i,[field]:i[field].includes(id)?i[field].filter(v=>v!==id):[...i[field],id]})}));}
 const variantCount=(item:Selection)=>types.find(t=>t.id===item.typeId)?.combinations.filter(c=>c.enabled&&item.colorIds.includes(c.colorId)&&item.sizeIds.includes(c.sizeId)).length??0;
 const oversized=draft.items.some(i=>variantCount(i)>2048);
 const valid=draft.items.length>0&&draft.items.every(i=>variantCount(i)>0)&&!oversized;
 async function create() {
  if(!valid){setErrors([oversized?'Mỗi sản phẩm hỗ trợ tối đa 2048 biến thể được bật. Giảm lựa chọn màu hoặc kích cỡ trước khi tạo.':'Chọn ít nhất một biến thể hợp lệ cho mỗi sản phẩm.']);return;}
  setBusy(true);setErrors([]);
  try {
   const result=await api<{products:Product[];errors:{typeId?:string;error?:string;message?:string}[]}>('/api/catalog/batch',{batchId:draft.id,designId:draft.designId,items:draft.items});
   const completed=[...new Set([...draft.completed,...result.products.map(p=>p.id)])];
   patch({completed});
   await studio.refresh();
   if(result.errors.length){setErrors(result.errors.map(e=>`${types.find(t=>t.id===e.typeId)?.title??'Mẫu sản phẩm'}: ${e.error??e.message??'Không thể tạo'}`));return;}
   localStorage.removeItem(KEY);
   studio.notify(`Đã tạo ${result.products.length} sản phẩm. Căn chỉnh từng mẫu trong editor.`);
   if(result.products[0])studio.openEditor(result.products[0]);
  } catch(e){setErrors([(e as Error).message]);} finally{setBusy(false);}
 }
 return <section className="catalog-flow">
  <header className="catalog-heading"><div><button className="text-button" onClick={onBack}><ArrowLeft size={15}/>Thư viện design</button><p className="catalog-eyebrow">DESIGN → BỘ SẢN PHẨM</p><h1>Một ý tưởng. Nhiều sản phẩm.</h1><p className="subtle">Chọn các mẫu và biến thể để tạo bộ sản phẩm dùng chung artwork. Mỗi sản phẩm giữ bố cục riêng.</p></div>{design&&<img className="batch-artwork checker" src={design.imageUrl} alt={design.title}/>}</header>
  <div className="catalog-steps">{['Chọn design','Chọn mẫu','Màu & kích cỡ','Kiểm tra'].map((label,index)=><button key={label} disabled={busy||index>draft.step} className={draft.step===index?'active':''} onClick={()=>patch({step:index})}><span>{index<draft.step?<Check size={13}/>:index+1}</span>{label}</button>)}</div>
  {draft.step===0&&<div className="batch-grid">{studio.state.designs.map(d=><button className={`batch-choice ${draft.designId===d.id?'selected':''}`} key={d.id} disabled={busy} onClick={()=>chooseDesign(d.id)}><img className="checker" src={d.imageUrl} alt=""/><strong>{d.title}</strong><span>Phiên bản {d.version??1}</span></button>)}{!studio.state.designs.length&&<p>Thêm artwork vào thư viện để bắt đầu.</p>}</div>}
  {draft.step===1&&<div className="batch-grid">{types.map(t=>{const preview=previewProduct(t);const surface=preview?.catalog?.typeSnapshot.surfaces.find(s=>s.id===preview.catalog?.selectedSurfaceId)??t.surfaces[0];return <button className={`batch-choice ${draft.items.some(i=>i.typeId===t.id)?'selected':''}`} key={t.id} onClick={()=>toggleType(t)}><div className="batch-product">{preview?<ProductPreview catalog={preview.catalog} surfaceId={surface?.id} templateAssetRevision={preview.templateAssetRevision} kind={preview.kind} color={preview.color} mockupBackgroundColor={preview.mockupBackgroundColor} artworkUrl={preview.artworkUrl} placement={preview.placement} {...resolveSurfaceProjection(surface,preview.kind,surface?.views.includes('front')?'front':'back')} view={surface?.views.includes('front')?'front':'back'}/>:<p>Chưa dựng được mẫu. Kiểm tra lại cấu hình loại sản phẩm.</p>}</div><strong>{t.title}</strong><span>{PRODUCT_LABELS[t.kind]} · {t.colors.length} màu · {t.sizes.length} {t.sizeLabel}</span></button>;})}{!types.length&&<p>Chưa có mẫu sẵn sàng. Hoàn thiện mẫu trong Loại sản phẩm trước.</p>}</div>}
  {draft.step===2&&<div className="batch-options">{draft.items.map(item=>{const t=types.find(t=>t.id===item.typeId);if(!t)return <p key={item.typeId}>Mẫu không còn sẵn sàng. Quay lại để chọn mẫu khác.</p>;return <article className="batch-option-card" key={t.id}><div><h3>{t.title}</h3><p className="subtle">{variantCount(item)} biến thể hợp lệ</p></div><div><label>Màu sản phẩm</label><div className="catalog-swatches">{t.colors.map(c=><button key={c.id} className={item.colorIds.includes(c.id)?'selected':''} onClick={()=>toggleOption(t.id,'colorIds',c.id)} aria-pressed={item.colorIds.includes(c.id)}><i style={{background:c.hex}}/>{c.name}</button>)}</div></div><div><label>{t.sizeLabel}</label><div className="catalog-swatches">{t.sizes.map(s=><button key={s.id} className={item.sizeIds.includes(s.id)?'selected':''} onClick={()=>toggleOption(t.id,'sizeIds',s.id)} aria-pressed={item.sizeIds.includes(s.id)}>{s.name}</button>)}</div></div></article>;})}</div>}
  {draft.step===3&&<div className="batch-review"><h2>{design?.title}</h2><p>Giá và cấu hình được lấy từ phiên bản mẫu hiện tại. Các sản phẩm được tạo ở trạng thái nháp để căn chỉnh và duyệt mockup trước khi đồng bộ.</p><table><thead><tr><th>Mẫu sản phẩm</th><th>Biến thể</th><th>Giá mặc định</th><th>Trạng thái</th></tr></thead><tbody>{draft.items.map(item=>{const t=types.find(t=>t.id===item.typeId);return <tr key={item.typeId}><td>{t?.title??'Mẫu không còn sẵn sàng'}</td><td>{variantCount(item)}</td><td>{t?batchPriceRange(t,item):''}</td><td>{draft.completed.includes(item.productId)?'Đã tạo':'Nháp mới'}</td></tr>;})}</tbody></table>{studio.state.products.some(p=>p.designId===design?.id&&draft.items.some(i=>i.typeId===p.catalog?.typeId)&&!draft.completed.includes(p.id))&&<p className="catalog-notice">Design này đã có sản phẩm trên một số mẫu đã chọn. Tiếp tục sẽ tạo cấu hình bán riêng.</p>}</div>}
  {oversized&&<p className="catalog-notice" role="alert">Mỗi sản phẩm hỗ trợ tối đa 2048 biến thể được bật. Giảm lựa chọn màu hoặc kích cỡ trước khi tạo.</p>}
  {errors.length>0&&<div className="error-banner" role="alert">{errors.join(' · ')}</div>}
  <footer className="catalog-footer"><span><Layers size={17}/>{draft.items.length} mẫu · {draft.items.reduce((sum,i)=>sum+variantCount(i),0)} biến thể <small>· Nháp lưu trên máy</small></span><div>{draft.step>0&&<button className="button" disabled={busy} onClick={()=>patch({step:draft.step-1})}>Quay lại</button>}{draft.step<3?<button className="button primary" disabled={!design||(draft.step>=1&&!valid)} onClick={()=>patch({step:draft.step+1})}>Tiếp tục<ArrowRight size={15}/></button>:<button className="button primary" disabled={busy||!valid} onClick={create}>{busy?<LoaderCircle size={16} className="spin"/>:<Check size={16}/>}Tạo {draft.items.length} sản phẩm</button>}</div></footer>
 </section>;
}
