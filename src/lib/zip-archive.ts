// Uncompressed ZIP32 with UTF-8 filenames and deterministic DOS timestamps.
export interface ZipEntry {name:string; data:Uint8Array}
const CRC_TABLE=Uint32Array.from({length:256},(_,value)=> {
 let crc=value;
 for(let bit=0;bit<8;bit++) crc=(crc>>>1)^((crc&1)?0xedb88320:0);
 return crc>>>0;
});
export function crc32(data:Uint8Array) {
 let crc=0xffffffff;
 for(let index=0;index<data.length;index++) crc=(crc>>>8)^CRC_TABLE[(crc^data[index])&255];
 return (crc^0xffffffff)>>>0;
}
export function createZip(entries:ZipEntry[]):Blob {
 if(entries.length>65535) throw new Error('Too many ZIP entries.');
 const parts:Uint8Array<ArrayBuffer>[]=[]; const central:Uint8Array<ArrayBuffer>[]=[]; let offset=0;
 const names=new Set<string>();
 for(const entry of entries) {
  if(!entry.name||names.has(entry.name)||entry.name.startsWith('/')||entry.name.split('/').includes('..')) throw new Error('Invalid ZIP entry name.');
  names.add(entry.name);
  const name=new TextEncoder().encode(entry.name),data=new Uint8Array(entry.data),size=data.byteLength;
  if(name.length>65535||size>0xffffffff||offset+30+name.length+size>0xffffffff) throw new Error('ZIP32 size limit exceeded.');
  const crc=crc32(data),local=new Uint8Array(30+name.length),lv=new DataView(local.buffer);
  lv.setUint32(0,0x04034b50,true);lv.setUint16(4,20,true);lv.setUint16(6,0x800,true);lv.setUint16(12,33,true);lv.setUint32(14,crc,true);lv.setUint32(18,size,true);lv.setUint32(22,size,true);lv.setUint16(26,name.length,true);local.set(name,30);
  const record=new Uint8Array(46+name.length),cv=new DataView(record.buffer);
  cv.setUint32(0,0x02014b50,true);cv.setUint16(4,20,true);cv.setUint16(6,20,true);cv.setUint16(8,0x800,true);cv.setUint16(14,33,true);cv.setUint32(16,crc,true);cv.setUint32(20,size,true);cv.setUint32(24,size,true);cv.setUint16(28,name.length,true);cv.setUint32(42,offset,true);record.set(name,46);
  parts.push(local,data);central.push(record);offset+=local.length+size;
 }
 const centralSize=central.reduce((total,part)=>total+part.length,0);
 if(offset+centralSize>0xffffffff) throw new Error('ZIP32 size limit exceeded.');
 const end=new Uint8Array(22),ev=new DataView(end.buffer);ev.setUint32(0,0x06054b50,true);ev.setUint16(8,entries.length,true);ev.setUint16(10,entries.length,true);ev.setUint32(12,centralSize,true);ev.setUint32(16,offset,true);
 return new Blob([...parts,...central,end],{type:'application/zip'});
}
