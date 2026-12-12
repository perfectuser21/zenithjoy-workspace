import {inflateSync} from 'node:zlib';

export function assertPreflightPng(png,expectedDimensions){
 const invalid=()=>{throw Error('PREFLIGHT_PNG_INVALID');};
 try{
  if(!Buffer.isBuffer(png)||png.length<45||png.length>12*1024*1024||!png.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))invalid();
  const crc=bytes=>{let value=0xffffffff;for(const byte of bytes){value^=byte;for(let i=0;i<8;i++)value=(value>>>1)^((value&1)?0xedb88320:0);}return (value^0xffffffff)>>>0;};
  let at=8,width,height,channels,phase=0,ended=false;const compressed=[];
  while(at<png.length){
   if(at+12>png.length)invalid();const size=png.readUInt32BE(at),kindBytes=png.subarray(at+4,at+8);if(!kindBytes.every(b=>b>=65&&b<=90||b>=97&&b<=122)||kindBytes[2]&32)invalid();const kind=kindBytes.toString('latin1');if(size>png.length-at-12)invalid();
   const bytes=png.subarray(at+8,at+8+size);if(crc(png.subarray(at+4,at+8+size))!==png.readUInt32BE(at+8+size))invalid();
   if(kind==='IHDR'){
    if(at!==8||size!==13)invalid();width=bytes.readUInt32BE(0);height=bytes.readUInt32BE(4);channels=bytes[9]===2?3:bytes[9]===6?4:0;
    if(!width||!height||width*height>16000000||bytes[8]!==8||!channels||bytes[10]||bytes[11]||bytes[12])invalid();
   }else if(kind==='IDAT'){if(!width||phase===2)invalid();phase=1;compressed.push(bytes);}
   else if(kind==='IEND'){if(size||!compressed.length||at+12!==png.length)invalid();ended=true;}
   else{if(!width||kind[0]===kind[0].toUpperCase()&&kind!=='PLTE')invalid();if(phase===1)phase=2;}
   at+=size+12;if(ended)break;
  }
  if(!ended)invalid();if(expectedDimensions!==undefined&&(Object.keys(expectedDimensions).sort().join(',')!=='height,width'||!Number.isSafeInteger(expectedDimensions.width)||!Number.isSafeInteger(expectedDimensions.height)||expectedDimensions.width!==width||expectedDimensions.height!==height))throw Error('PREFLIGHT_PNG_DIMENSIONS');const row=width*channels+1,expected=row*height,raw=inflateSync(Buffer.concat(compressed),{maxOutputLength:expected+1});if(raw.length!==expected)invalid();for(let y=0;y<height;y++)if(raw[y*row]>4)invalid();return {width,height};
 }catch(error){if(error?.message==='PREFLIGHT_PNG_DIMENSIONS')throw error;invalid();}
}
