export interface Point { x:number; y:number }
export type Quad = [Point,Point,Point,Point];

export interface RenderMockupOptions {
  background:CanvasImageSource;
  backgroundWidth:number;
  backgroundHeight:number;
  artwork:CanvasImageSource;
  artworkWidth:number;
  artworkHeight:number;
  quad:Quad;
  maxDimension?:number;
  opacity?:number;
  shadow?:number;
  texture?:number;
  displacement?:number;
  occlusionMask?:CanvasImageSource;
  occlusionWidth?:number;
  occlusionHeight?:number;
  guides?:boolean;
}

const clamp=(value:number,min=0,max=1)=>Math.min(max,Math.max(min,Number.isFinite(value)?value:min));

export function normalizeQuad(quad:Quad):Quad {
  return quad.map(point=>({x:clamp(point.x),y:clamp(point.y)})) as Quad;
}

export function bilinearPoint(quad:Quad,u:number,v:number):Point {
  if(u===0&&v===0)return {...quad[0]};
  if(u===1&&v===0)return {...quad[1]};
  if(u===1&&v===1)return {...quad[2]};
  if(u===0&&v===1)return {...quad[3]};
  const top={x:quad[0].x+(quad[1].x-quad[0].x)*u,y:quad[0].y+(quad[1].y-quad[0].y)*u};
  const bottom={x:quad[3].x+(quad[2].x-quad[3].x)*u,y:quad[3].y+(quad[2].y-quad[3].y)*u};
  return {x:top.x+(bottom.x-top.x)*v,y:top.y+(bottom.y-top.y)*v};
}

export function quadArea(quad:Quad):number {
  let sum=0;
  for(let i=0;i<4;i++){const next=(i+1)%4;sum+=quad[i].x*quad[next].y-quad[next].x*quad[i].y;}
  return Math.abs(sum)/2;
}

export function validateQuad(quad:Quad):string|null {
  if(quad.some(point=>!Number.isFinite(point.x)||!Number.isFinite(point.y)||point.x<0||point.x>1||point.y<0||point.y>1))return 'Các điểm phải nằm trong ảnh.';
  const signs:number[]=[];
  for(let i=0;i<4;i++){
    const a=quad[i],b=quad[(i+1)%4],c=quad[(i+2)%4];
    signs.push((b.x-a.x)*(c.y-b.y)-(b.y-a.y)*(c.x-b.x));
  }
  if(signs.some(value=>Math.abs(value)<1e-6)||!(signs.every(value=>value>0)||signs.every(value=>value<0)))return 'Bốn điểm đang giao nhau hoặc sai thứ tự.';
  if(quadArea(quad)<0.002)return 'Vùng in quá nhỏ.';
  return null;
}

export function getRenderSize(width:number,height:number,maxDimension=512){
  if(!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<=0)throw new Error('Kích thước ảnh nền không hợp lệ');
  const safeMax=clamp(maxDimension,64,2048);
  const scale=Math.min(1,safeMax/Math.max(width,height));
  return {width:Math.max(1,Math.round(width*scale)),height:Math.max(1,Math.round(height*scale))};
}

export function getMaskCompatibility(background:{width:number;height:number},mask:{width:number;height:number}){
  if(background.width<=0||background.height<=0||mask.width<=0||mask.height<=0)return {compatible:false,message:'Không đọc được kích thước mask.'};
  const ratioA=background.width/background.height,ratioB=mask.width/mask.height;
  const difference=Math.abs(ratioA-ratioB)/ratioA;
  return difference<=0.02?{compatible:true,message:''}:{compatible:false,message:'Tỉ lệ mask khác ảnh nền; mask sẽ được kéo theo toàn ảnh.'};
}

export function isRecipeOutdated(snapshot:{artworkUrl:string;placement:{x:number;y:number;width:number;height:number;rotation:number}},current:{artworkUrl:string;placement:{x:number;y:number;width:number;height:number;rotation:number}}){
  if(snapshot.artworkUrl!==current.artworkUrl)return true;
  return (['x','y','width','height','rotation'] as const).some(key=>snapshot.placement[key]!==current.placement[key]);
}

export function isSafeImageSource(source:string,origin='http://localhost'){
  if(/^data:image\/(png|jpeg|jpg|webp|gif|svg\+xml);/i.test(source)||source.startsWith('blob:')||source.startsWith('/'))return true;
  try{return new URL(source,origin).origin===new URL(origin).origin;}catch{return false;}
}

export function loadMockupImage(source:string):Promise<HTMLImageElement>{
  if(!isSafeImageSource(source,typeof window==='undefined'?'http://localhost':window.location.origin))return Promise.reject(new Error('Chỉ dùng ảnh đã upload vào studio hoặc ảnh cùng nguồn.'));
  return new Promise((resolve,reject)=>{
    const image=new Image();
    image.crossOrigin='anonymous';
    image.onload=()=>resolve(image);
    image.onerror=()=>reject(new Error('Không tải được ảnh để kết xuất.'));
    image.src=source;
  });
}

function luminance(data:Uint8ClampedArray,index:number){return data[index]*0.2126+data[index+1]*0.7152+data[index+2]*0.0722;}

function drawMappedTriangle(ctx:CanvasRenderingContext2D,image:CanvasImageSource,source:Point[],target:Point[]){
  const [s0,s1,s2]=source,[d0,d1,d2]=target;
  const denominator=s0.x*(s1.y-s2.y)+s1.x*(s2.y-s0.y)+s2.x*(s0.y-s1.y);
  if(Math.abs(denominator)<1e-8)return;
  const a=(d0.x*(s1.y-s2.y)+d1.x*(s2.y-s0.y)+d2.x*(s0.y-s1.y))/denominator;
  const c=(d0.x*(s2.x-s1.x)+d1.x*(s0.x-s2.x)+d2.x*(s1.x-s0.x))/denominator;
  const e=(d0.x*(s1.x*s2.y-s2.x*s1.y)+d1.x*(s2.x*s0.y-s0.x*s2.y)+d2.x*(s0.x*s1.y-s1.x*s0.y))/denominator;
  const b=(d0.y*(s1.y-s2.y)+d1.y*(s2.y-s0.y)+d2.y*(s0.y-s1.y))/denominator;
  const d=(d0.y*(s2.x-s1.x)+d1.y*(s0.x-s2.x)+d2.y*(s1.x-s0.x))/denominator;
  const f=(d0.y*(s1.x*s2.y-s2.x*s1.y)+d1.y*(s2.x*s0.y-s0.x*s2.y)+d2.y*(s0.x*s1.y-s1.x*s0.y))/denominator;
  ctx.save();
  ctx.beginPath();ctx.moveTo(d0.x,d0.y);ctx.lineTo(d1.x,d1.y);ctx.lineTo(d2.x,d2.y);ctx.closePath();ctx.clip();
  ctx.setTransform(a,b,c,d,e,f);ctx.drawImage(image,0,0);ctx.restore();
}

function renderArtworkMesh(canvas:HTMLCanvasElement,baseData:ImageData,options:RenderMockupOptions){
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  if(!ctx)throw new Error('Canvas 2D không sẵn sàng');
  const columns=22,rows=22,width=canvas.width,height=canvas.height;
  const strength=clamp(options.displacement??0,0,100)/100*Math.min(width,height)*0.035;
  // An axis-aligned print needs no triangle clips. Antialiasing their shared
  // diagonals otherwise leaks background through completely opaque artwork.
  const [a,b,c,d]=options.quad;
  if(!strength && a.x===d.x && b.x===c.x && a.y===b.y && c.y===d.y && b.x>a.x && d.y>a.y){
    ctx.drawImage(options.artwork,a.x*width,a.y*height,(b.x-a.x)*width,(d.y-a.y)*height);
    return;
  }
  const point=(u:number,v:number)=>{
    const mapped=bilinearPoint(options.quad,u,v);
    let x=mapped.x*width,y=mapped.y*height;
    if(strength){
      const px=Math.round(clamp(x,1,width-2)),py=Math.round(clamp(y,1,height-2));
      const center=(py*width+px)*4;
      const dx=(luminance(baseData.data,center+4)-luminance(baseData.data,center-4))/255;
      const dy=(luminance(baseData.data,center+width*4)-luminance(baseData.data,center-width*4))/255;
      x+=dx*strength;y+=dy*strength;
    }
    return {x,y};
  };
  for(let row=0;row<rows;row++)for(let column=0;column<columns;column++){
    const u0=column/columns,u1=(column+1)/columns,v0=row/rows,v1=(row+1)/rows;
    const s00={x:u0*options.artworkWidth,y:v0*options.artworkHeight},s10={x:u1*options.artworkWidth,y:v0*options.artworkHeight};
    const s11={x:u1*options.artworkWidth,y:v1*options.artworkHeight},s01={x:u0*options.artworkWidth,y:v1*options.artworkHeight};
    const p00=point(u0,v0),p10=point(u1,v0),p11=point(u1,v1),p01=point(u0,v1);
    drawMappedTriangle(ctx,options.artwork,[s00,s10,s11],[p00,p10,p11]);
    drawMappedTriangle(ctx,options.artwork,[s00,s11,s01],[p00,p11,p01]);
  }
}

export function renderMockup(options:RenderMockupOptions):HTMLCanvasElement {
  const error=validateQuad(options.quad);if(error)throw new Error(error);
  if(!Number.isFinite(options.artworkWidth)||!Number.isFinite(options.artworkHeight)||options.artworkWidth<=0||options.artworkHeight<=0)throw new Error('Kích thước artwork không hợp lệ');
  if(options.occlusionMask&&(!Number.isFinite(options.occlusionWidth)||!Number.isFinite(options.occlusionHeight)||(options.occlusionWidth??0)<=0||(options.occlusionHeight??0)<=0))throw new Error('Kích thước occlusion mask không hợp lệ');
  const size=getRenderSize(options.backgroundWidth,options.backgroundHeight,options.maxDimension??512);
  const canvas=document.createElement('canvas');canvas.width=size.width;canvas.height=size.height;
  const ctx=canvas.getContext('2d',{willReadFrequently:true});if(!ctx)throw new Error('Canvas 2D không sẵn sàng');
  ctx.drawImage(options.background,0,0,size.width,size.height);
  const baseData=ctx.getImageData(0,0,size.width,size.height);
  const artworkCanvas=document.createElement('canvas');artworkCanvas.width=size.width;artworkCanvas.height=size.height;
  renderArtworkMesh(artworkCanvas,baseData,options);
  const artCtx=artworkCanvas.getContext('2d',{willReadFrequently:true})!;
  const artData=artCtx.getImageData(0,0,size.width,size.height);
  const shading=clamp(options.texture??0,0,100)/100,light=clamp(options.opacity??92,0,100)/100;
  for(let i=0;i<artData.data.length;i+=4){
    if(!artData.data[i+3])continue;
    const surface=(luminance(baseData.data,i)-128)/128;
    const pixel=i/4,x=pixel%size.width,y=Math.floor(pixel/size.width);
    const grain=(Math.sin(x*12.9898+y*78.233)*43758.5453)%1;
    const factor=clamp(1+surface*shading*.52+grain*shading*.055,.38,1.35);
    artData.data[i]=clamp(artData.data[i]*factor,0,255);
    artData.data[i+1]=clamp(artData.data[i+1]*factor,0,255);
    artData.data[i+2]=clamp(artData.data[i+2]*factor,0,255);
    artData.data[i+3]=clamp(artData.data[i+3]*light,0,255);
  }
  artCtx.putImageData(artData,0,0);
  if(options.occlusionMask){
    const maskCanvas=document.createElement('canvas');maskCanvas.width=size.width;maskCanvas.height=size.height;
    const maskCtx=maskCanvas.getContext('2d',{willReadFrequently:true})!;
    maskCtx.drawImage(options.occlusionMask,0,0,size.width,size.height);
    const mask=maskCtx.getImageData(0,0,size.width,size.height),current=artCtx.getImageData(0,0,size.width,size.height);
    for(let i=0;i<current.data.length;i+=4){const hidden=(luminance(mask.data,i)/255)*(mask.data[i+3]/255);current.data[i+3]*=1-hidden;}
    artCtx.putImageData(current,0,0);
  }
  const shadow=clamp(options.shadow??18,0,100)/100;
  if(shadow){
    const shadowCanvas=document.createElement('canvas');shadowCanvas.width=size.width;shadowCanvas.height=size.height;
    const shadowCtx=shadowCanvas.getContext('2d',{willReadFrequently:true})!;shadowCtx.drawImage(artworkCanvas,0,0);
    const silhouette=shadowCtx.getImageData(0,0,size.width,size.height);
    for(let i=0;i<silhouette.data.length;i+=4){silhouette.data[i]=30;silhouette.data[i+1]=23;silhouette.data[i+2]=15;}
    shadowCtx.putImageData(silhouette,0,0);
    ctx.save();ctx.globalAlpha=shadow*.65;ctx.filter=`blur(${Math.max(1,Math.round(shadow*12))}px)`;ctx.drawImage(shadowCanvas,0,Math.round(shadow*3));ctx.restore();
  }
  ctx.drawImage(artworkCanvas,0,0);
  if(options.guides){
    const quad=options.quad.map(point=>({x:point.x*size.width,y:point.y*size.height}));
    ctx.save();ctx.strokeStyle='#e5a117';ctx.fillStyle='#fffaf0';ctx.lineWidth=Math.max(1.5,size.width/300);ctx.setLineDash([7,5]);
    ctx.beginPath();ctx.moveTo(quad[0].x,quad[0].y);for(let i=1;i<4;i++)ctx.lineTo(quad[i].x,quad[i].y);ctx.closePath();ctx.stroke();ctx.setLineDash([]);
    quad.forEach((point,index)=>{ctx.beginPath();ctx.arc(point.x,point.y,Math.max(5,size.width/85),0,Math.PI*2);ctx.fill();ctx.stroke();ctx.fillStyle='#6b4512';ctx.font=`600 ${Math.max(9,size.width/55)}px sans-serif`;ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(String(index+1),point.x,point.y);ctx.fillStyle='#fffaf0';});ctx.restore();
  }
  return canvas;
}

export function canvasToBlob(canvas:HTMLCanvasElement,type='image/png',quality=1):Promise<Blob>{
  return new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(new Error('Không thể tạo file ảnh.')),type,quality));
}
