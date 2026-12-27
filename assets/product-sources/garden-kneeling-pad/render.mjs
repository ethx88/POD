import {fileURLToPath} from 'node:url';
import sharp from 'sharp';

// Orthographic, four samples per axis. All distances are in mm.
// The same cushioned body, bound slot and piping are visible from both sides.
const width = 1920, height = 960, scale = 3;
function clearance(x, y) {
  const a = Math.abs(x) - 196, b = Math.abs(y) - 81;
  const perimeter = 34 - Math.hypot(Math.max(a,0), Math.max(b,0)) - Math.min(Math.max(a,b),0);
  const grip = Math.hypot(x+192, Math.max(Math.abs(y)-40,0)) - 13;
  return Math.min(perimeter, grip);
}
const bell = t => Math.exp(-t*t);
function elevation(d) {
  return 12 * (1-Math.exp(-d/9)) + 4*bell((d-3)/2.7) - 1.6*bell((d-7)/1.1);
}
function radiance(x,y,d,back) {
  const slope = (elevation(d+.1)-elevation(d-.1))*5;
  const dx = slope*(clearance(x+.1,y)-d)*10;
  const dy = slope*(clearance(x,y+.1)-d)*10;
  const diffuse = (.82+.34*dx+.46*dy)/Math.hypot(dx,dy,1);
  const light = 1 - x*.00038 - y*.00068;
  const stitch = bell((d-5.6)/.36) * Math.max(0,Math.sin(1.7*(x+y)));
  const weave = 10*Math.sin(6*x)*Math.sin(6*y)+5*Math.sin(8*x+4*y);
  if (back && d>7) {
    const tread = Math.cos(1.55*(x+y)) + Math.cos(1.55*(x-y));
    return (43+62*diffuse+11*tread+4*Math.sin(3.1*y))*light;
  }
  return (55+100*diffuse-20*bell((d-7)/1.2)+37*stitch+weave)*light;
}
for (const view of ['front','back']) {
  const pixels = Buffer.alloc(width*height*4);
  let seed = 2457;
  for(let j=130;j<height-130;j++) for(let i=260;i<width-260;i++) {
    let hits=0, total=0;
    for(let v=0;v<4;v++) for(let u=0;u<4;u++) {
      const x=(i+(u+.5)/4-width/2)/scale, y=(j+(v+.5)/4-height/2)/scale;
      const d=clearance(x,y);
      if(d<=0) continue;
      hits++;
      total+=radiance(x,y,d,view==='back');
    }
    if(!hits) continue;
    seed = (Math.imul(seed,1664525)+1013904223)>>>0;
    const k=(j*width+i)*4;
    pixels.fill(Math.round(total/hits+14*(seed/2**32-.5)),k,k+3);
    pixels[k+3]=Math.round(255*hits/16);
  }
  await sharp(pixels,{raw:{width,height,channels:4}}).png().toFile(fileURLToPath(new URL(view+'.png',import.meta.url)));
}
