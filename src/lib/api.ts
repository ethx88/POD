import type {AppState} from '../../shared/types';
export const EMPTY_STATE:AppState={productTypes:[],designs:[],products:[],templates:[],stores:[],connections:[],orders:[],jobs:[],mockups:[]};
export async function api<T=any>(url:string,body?:unknown,method?:string,signal?:AbortSignal):Promise<T>{
 const response=await fetch(url,{method:method??(body===undefined?'GET':'POST'),headers:body===undefined?undefined:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal});
 const data=await response.json().catch(cause=>{
  if(cause?.name==='AbortError')throw cause;
  return {error:`Phản hồi không hợp lệ (${response.status})`};
 });
 if(!response.ok)throw new Error(data.error||`Yêu cầu thất bại (${response.status})`);return data;
}
export const saveRecord=<T,>(collection:string,record:T)=>api<T>(`/api/records/${collection}`,record);
export const deleteRecord=(collection:string,id:string)=>api<{ok:true}>(`/api/records/${collection}/${encodeURIComponent(id)}`,undefined,'DELETE');
export function fileDataUrl(file:File):Promise<string>{return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>{const data=String(reader.result);if(file.type!=='image/svg+xml'&&!file.name.toLowerCase().endsWith('.svg')){resolve(data);return;}const image=new window.Image();image.onload=()=>{try{const canvas=document.createElement('canvas');const scale=Math.min(1,4096/Math.max(image.naturalWidth,image.naturalHeight));canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));canvas.getContext('2d')!.drawImage(image,0,0,canvas.width,canvas.height);resolve(canvas.toDataURL('image/png'));}catch{reject(new Error('SVG không thể chuyển thành ảnh an toàn. Hãy xuất PNG rồi upload.'));}};image.onerror=()=>reject(new Error('Không đọc được SVG'));image.src=data;};reader.onerror=()=>reject(new Error('Không đọc được ảnh'));reader.readAsDataURL(file);});}
export function downloadBlob(blob:Blob,name:string){const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
export const newId=()=>crypto.randomUUID();
export const dateLabel=(date:string)=>new Date(date).toLocaleDateString('vi-VN',{day:'numeric',month:'short'});
export const dateTimeLabel=(date:string)=>new Date(date).toLocaleString('vi-VN',{hour:'2-digit',minute:'2-digit',day:'numeric',month:'short'});
export const copyName=(title:string)=>`${title} (bản sao)`;
