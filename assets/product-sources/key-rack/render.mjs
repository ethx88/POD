// Original orthographic studio render. Dimensions in mm, +y down, +z toward the front.
// Both views sample the same rounded steel plaque and five swept J hooks.
import {fileURLToPath} from 'node:url';
import sharp from 'sharp';

const size = 1600;
const {abs, max, min, sqrt, exp, cos, sin, PI} = Math;
const clamp = t => min(1,max(0,t));
const sq = x => x*x;
const light = (x,y,z) => 45 + 117*max(0,-.4*x-.56*y+.72*z)
  + 86*max(0,-.24*x-.32*y+.916*z)**24 + 30*max(0,.9*x+.42*z)**6;
const path = [[0,18,1],[0,18,7],[0,59,7]];
for (let i=1; i<=40; i++) {
  const angle = PI*i/40;
  path.push([10*(1-cos(angle)),59+12*sin(angle),7+9*(1-cos(angle))]);
}
path.push([20,50,28]);

// Intersect orthographic rays with round rod sweeps and ball finials.
function hook(x,y,side) {
  let best = -Infinity, value;
  function ball(a,b,c,r) {
    const dx=x-a, dy=y-b, d=r*r-dx*dx-dy*dy;
    if (d<0) return;
    const dz=sqrt(d), depth=c*side+dz;
    if (depth<=best) return;
    best=depth;
    value=light(side*dx/r,dy/r,dz/r)*(1-.25*exp(-sq((y-19)/9)));
  }
  for(let i=1;i<path.length;i++) {
    const [a,b,c]=path[i-1], [u,v,w]=path[i];
    const dx=u-a,dy=v-b,dz=w-c, l=dx*dx+dy*dy;
    const t=l?((x-a)*dx+(y-b)*dy)/l:side>0?1:0;
    const h=16-sq(x-a-dx*t)-sq(y-b-dy*t);
    if(h<0) continue;
    const k=clamp(t+(l?side*dz*sqrt(h/(l*(l+dz*dz))):0));
    ball(a+dx*k,b+dy*k,c+dz*k,4);
  }
  ball(20,50,28,5.7);
  return value;
}

function sample(x,y,side) {
  const local=x+10-56*Math.round((x+10)/56);
  const near=abs(x+10)<140;
  let rod;
  if(near && y>=14 && local>=-4 && local<=26) rod=hook(local,y,side);
  if(side===1 && rod!==undefined) return rod;
  const dx=max(0,abs(x)-136),dy=max(0,abs(y+22.5)-38.5);
  const dist=sqrt(dx*dx+dy*dy);
  const hx=abs(x)-137, hy=y+45, hole=sqrt(hx*hx+hy*hy);
  if(dist>14 || hole<3.1) return rod;
  if(dist>12.5) {
    const u=(dist-12.5)/1.5;
    return light(Math.sign(x)*side*dx*u/dist, Math.sign(y+22.5)*dy*u/dist,sqrt(1-u*u));
  }
  if(hole<5.4) return light(-.8*side*Math.sign(x)*hx/hole,-.8*hy/hole,.6)*.8;
  let value=142-14*x*side/150-15*(y+25)/55+12*exp(-sq((side*x+70)/55));
  if(side===1 && near) {
    const r=sqrt(local*local+sq(y-18));
    if(r<8) return light(local/9,(y-18)/9,sqrt(1-r*r/81))*.83;
    value-=67*exp(-sq((r-8)/2))+53*exp(-sq((local-4)/6)-sq((y-26)/12));
  }
  return value;
}

for (const side of [1,-1]) {
  const data=Buffer.alloc(size*size*4);
  let seed=29;
  for(let j=490;j<1110;j++) for(let i=190;i<1410;i++) {
    let sum=0,count=0;
    for(let a=0;a<3;a++) for(let b=0;b<3;b++) {
      const shade=sample(side*(i-800+(a+.5)/3)/4,(j-800+(b+.5)/3)/4,side);
      if(shade!==undefined) {sum+=shade;count++;}
    }
    if(!count) continue;
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    const offset=(j*size+i)*4;
    data.fill(Math.round(min(255,sum/count+6*(seed/2**32-.5))),offset,offset+3);
    data[offset+3]=Math.round(255*count/9);
  }
  await sharp(data,{raw:{width:size,height:size,channels:4}}).png().toFile(
    fileURLToPath(new URL(side===1?'front.png':'back.png',import.meta.url)));
}
