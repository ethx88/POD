// Original orthographic studio render, no input photographs or silhouette masks.
// Units are 0.3 mm. Subpixel samples directly integrate radiance and coverage.
import {fileURLToPath} from 'node:url';
import sharp from 'sharp';
const size = 1400;
const {abs, hypot, exp, sin, cos, round, PI, atan2, max, min} = Math;
const bell = t => exp(-t*t);
function dial(x,y,r,light) {
  if (r > 451) {
    const angle = (r-475)/25;
    return 138 + 89*light*angle + 28*bell((angle-light*.6)*6) - 50*angle**6;
  }
  let value = 156 - .026*x - .034*y - (45+26*light)*exp((r-451)/17);
  const tick = atan2(x,-y)*30/PI;
  const major = round(tick)%5 === 0;
  const width = major ? 8 : 2;
  const distance = abs(tick-round(tick))*r*PI/30;
  if (r> (major?365:406) && r<424 && distance<width)
    return distance>width*.54 ? 244 : 14;
  for (const [angle,length,radius] of hands) {
    const along = x*sin(angle)-y*cos(angle), cross=x*cos(angle)+y*sin(angle);
    const d = hypot(cross,max(0,along-length,-along-35));
    value -= 43*bell((cross-9)/(radius+5))*bell(max(0,along-length,-along-35)/15);
    if (d<radius) value = d>radius-4 ? 248 : cross<0 ? 11 : 39;
  }
  if(r<27) return r<12 ? 179 + light*r*5 : r<22 ? 20 : 160+90*light;
  return value;
}
const hands = [[-55*PI/180,232,15],[PI/3,341,10]];
function rear(x,y,r,light) {
  if(r>476) return 150 + light*(r-476)*3;
  const screw = hypot(r-457,(Math.abs(atan2(x,y)*3/PI-round(atan2(x,y)*3/PI)))*480);
  if(screw<10) return screw<7 && abs(r-457)>1.5 ? 192 : 26;
  if(r>440) return 108+light*19;
  let value = 133-.02*x-.03*y-57*exp((r-440)/20);
  const housing = hypot(max(abs(x)-101,0),max(abs(y)-100,0));
  if(housing>16) return value-52*exp((16-housing)/13);
  if(housing>11) return 80+48*light;
  if(hypot(x,y+58)<17 || (abs(x)<8 && y<-58 && y>-88)) return 8;
  const knob = hypot(x-66,y+59);
  if(knob<27) return knob<19 ? 105-1.4*(y+59) : 26+21*cos(22*atan2(x-66,y+59));
  const lid = max(abs(x)-95,abs(y-58)-37);
  if(abs(lid)<2 || (abs(x)<20 && abs(y-22)<6)) return 9;
  if(abs(x)<32 && abs(y-60)<10) return 80+26*cos(y*1.55);
  return 53-.07*y-.05*x;
}
for(const [view,shade] of Object.entries({front:dial,back:rear})) {
  const pixels=Buffer.alloc(size*size*4);
  for(let j=0;j<size;j++) for(let i=0;i<size;i++){
    let n=0,sum=0;
    for(let a=0;a<3;a++) for(let b=0;b<3;b++){
      const x=i-size/2+(a+.5)/3,y=j-size/2+(b+.5)/3,r=hypot(x,y);
      if(r>=500) continue;
      sum+=shade(x,y,r,-(.6*x+.8*y)/r);
      n++;
    }
    if(!n) continue;
    const index=4*(j*size+i);
    pixels.fill(round(min(255,max(0,sum/n))),index,index+3);
    pixels[index+3]=round(n*255/9);
  }
  await sharp(pixels,{raw:{width:size,height:size,channels:4}}).png().toFile(fileURLToPath(new URL(view+'.png',import.meta.url)));
}
