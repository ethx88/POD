// Original split-well ceramic desk caddy. Orthographic ray tracing in mm.
// Run from repo root with Node and sharp. Alpha is subpixel ray coverage.
import sharp from 'sharp';
import {createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';

const root = 'assets/product-sources/pen-holder';
const size = 1280, sin = .27, cos = Math.sqrt(1 - sin*sin);
const {min,max,abs,sqrt,exp} = Math;
function corner(a,b) {
  return min(max(a,b),0) + sqrt(max(a,0)**2 + max(b,0)**2);
}
let dividerX=10;
function distance(x,y,z) {
  const plan = corner(abs(x)-33,abs(z)-27)-12;
  const wall = corner(abs(plan+2.6)-.45,abs(y-2)-48.85)-2.15;
  const divider = corner(max(abs(x-dividerX)-.25,abs(z)-33),abs(y-1)-49.75)-2;
  const foot = corner(plan+5,abs(y+49)-2)-2;
  return min(wall,divider,foot);
}
function sample(x,v) {
  let y,z,t=60;
  for(let i=0;i<8000;i++){
    y=v*cos+t*sin;
    z=t*cos-v*sin;
    const d=distance(x,y,z);
    if(d<.002) break;
    if(t < -60 || i===7999) return 0;
    // Skip only along constant-distance extrusions on grazing rays.
    if(z>-27 && z<27 && y>20 && y<50 && d<1) t-=(z+27)/cos;
    else t-=d;
  }
  const e=.01;
  let a=distance(x+e,y,z)-distance(x-e,y,z);
  let b=distance(x,y+e,z)-distance(x,y-e,z);
  let c=distance(x,y,z+e)-distance(x,y,z-e);
  const n=sqrt(a*a+b*b+c*c);
  a/=n; b/=n; c/=n;
  const depth=max(0,53-y);
  const inner=corner(abs(x)-33,abs(z)-27)<9.4 && y>0;
  const ao=inner ? .29+.71*exp(-depth/13) : .74+.26*Math.min(1,(y+53)/12);
  const key=max(0,-.66*a+.66*b+.36*c);
  const sheen=55*max(0,-.37*a+.52*b+.77*c)**24+34*max(0,.72*a+.26*b+.64*c)**28;
  return ao*(108+81*key+sheen-.23*x+.16*y+13*exp(-((x+24)**2)/180));
}
const sources = {};
for(const view of ['front','back']){
  const data=Buffer.alloc(size*size*4);
  let seed=view==='front'?13:37;
  for(let j=0;j<size;j++) for(let i=0;i<size;i++){
    const x=(i-size/2)/7.5,v=(size/2-j)/7.5;
    if(abs(x)>46||abs(v)>63) continue;
    let light=0,hits=0;
    for(const dx of [.25,.75]) for(const dy of [.25,.75]){
      const value=sample(x+dx/7.5,v-dy/7.5);
      if(value){light+=value;hits++;}
    }
    if(!hits) continue;
    seed=(Math.imul(1664525,seed)+1013904223)>>>0;
    const tone=Math.round(min(255,light/hits+3*(seed/2**32-.5)));
    const p=(j*size+i)*4;
    data.fill(tone,p,p+3);data[p+3]=Math.round(hits*255/4);
  }
  const bytes=await sharp(data,{raw:{width:size,height:size,channels:4}}).png().toBuffer();
  await writeFile(root+'/'+view+'.png',bytes);
  sources[view]=createHash('sha256').update(bytes).digest('hex');
  // Opposite view reverses divider offset relative to the camera.
  dividerX=-dividerX;
  console.log(view,sources[view]);
}
await writeFile(root+'/provenance.json',JSON.stringify({generator:root+'/render.mjs',description:'Original ray-traced generic two-compartment ceramic pen holder, 90 × 78 × 106 mm. No supplier reference.',sha256:sources},null,2)+'\n');
