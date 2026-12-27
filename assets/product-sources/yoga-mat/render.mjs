// Original orthographic material study. All units in mm at one sample pixel/mm.
// The two faces share the same rounded slab, bevel and softbox direction.
import sharp from 'sharp';
import {fileURLToPath} from 'node:url';

const width = 820, height = 2440;
const raw = {width,height,channels:4};
const {sin,cos,exp,hypot,abs,max,min} = Math;
for (const face of ['front','back']) {
  const pixels = Buffer.alloc(width*height*4);
  let seed = 926;
  const noise = () => (seed = (Math.imul(seed,1664525)+1013904223)>>>0)/4294967296-.5;
  for(let j=0;j<height;j++) for(let i=0;i<width;i++) {
    const x=i+.5-width/2, y=j+.5-height/2;
    const a=abs(x)-277.25, b=abs(y)-887.75;
    const depth=28-hypot(max(a,0),max(b,0))-min(max(a,b),0);
    if(depth<=-.5) continue;
    const light= -x/60-y/130+7*cos(x/145+y/680);
    const bevel=exp(-depth/2.6)*(-47-42*Math.sign(x)*Number(a>b)-53*Math.sign(y)*Number(b>=a));
    // Heat-pressed rim on the microfiber, undulating chevron tread on the rubber.
    const rim = d => 17*exp(-((d-1)**2)/2)-26*exp(-((d+1)**2)/2);
    const tread = (y+4*cos(x*Math.PI/21))*.85;
    const tone=face==='front'
      ? 151+light+bevel+rim(depth-12)+rim(depth-17)+6*sin(y*1.9+.4*sin(x))+noise()*25
      : 58+light*.55+bevel*.5+13*sin(tread)+6*sin(2*tread)+noise()*13;
    const k=4*(j*width+i);
    pixels[k]=pixels[k+1]=pixels[k+2]=max(0,min(255,Math.round(tone)));
    pixels[k+3]=Math.round(255*min(1,depth+.5));
  }
  await sharp(pixels,{raw}).png().toFile(fileURLToPath(new URL(face+'.png',import.meta.url)));
}
