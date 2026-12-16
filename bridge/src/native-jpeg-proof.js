// Bounded JPEG content proof. Metadata changes are accepted only with identical
// decoded pixels, orientation, ICC, frame/tables/scan headers and entropy bytes.
import crypto from 'node:crypto';
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const hash=b=>crypto.createHash('sha256').update(b).digest('hex'),hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),need=(v,m)=>{if(!v)throw Error(m);};
import {deployment} from './deployment.js';
import pathModule from 'node:path';
export function decodeNativeJPEG(bytes){
 need(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=2*1024*1024,'JPEG decoder byte bound');
 const path=pathModule.join(deployment.dataDir,'native-image-decoder'),manifestFile=pathModule.join(deployment.dataDir,'native-decoder.json');
 const manifest=JSON.parse(fs.readFileSync(manifestFile));need(manifest.sourceSHA256===hash(fs.readFileSync(fileURLToPath(new URL('./native-image-decoder.swift',import.meta.url))))&&manifest.arch===process.arch&&manifest.platform===process.platform&&hex(manifest.binarySHA256)&&!fs.lstatSync(path).isSymbolicLink()&&(fs.statSync(path).mode&0o077)===0&&hash(fs.readFileSync(path))===manifest.binarySHA256,'JPEG decoder fingerprint differs');
 const r=spawnSync(path,[],{input:bytes,timeout:10000,maxBuffer:4096,env:{PATH:'/usr/bin:/bin'},windowsHide:true});need(!r.error&&r.status===0&&r.stderr?.length===0,'JPEG decoder failed');
 let result;try{result=JSON.parse(r.stdout.toString('utf8'));}catch{throw Error('JPEG decoder result invalid');}return result;
}
export function nativeJPEGProof(bytes,{decode=decodeNativeJPEG}={}){
 need(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=2*1024*1024&&typeof decode==='function','JPEG content byte bound');
 need(bytes[0]===0xff&&bytes[1]===0xd8,'JPEG SOI missing');let pos=2,frame=null,scan=null;const coding=[],stable=[],icc=[];let iccCount=null;
 while(pos<bytes.length){
  need(bytes[pos]===0xff&&pos+3<bytes.length&&bytes[pos+1]!==0xff,'JPEG marker invalid');const start=pos,marker=bytes[pos+1],length=bytes.readUInt16BE(pos+2);need(length>=2&&pos+2+length<=bytes.length,'JPEG segment truncated');pos+=2+length;const raw=bytes.subarray(start,pos),payload=raw.subarray(4);
  if(marker>=0xe0&&marker<=0xef||marker===0xfe){
   if(marker===0xe2&&payload.subarray(0,12).equals(Buffer.from('ICC_PROFILE\0'))){need(payload.length>14,'JPEG ICC segment invalid');const sequence=payload[12],count=payload[13];need(count>0&&sequence>0&&sequence<=count&&(iccCount===null||iccCount===count)&&!icc.some(p=>p.sequence===sequence),'JPEG ICC aliases differ');iccCount=count;icc.push({sequence,bytes:payload.subarray(14)});}
   else {need(!(marker===0xe2&&payload.subarray(0,4).equals(Buffer.from('MPF\0'))),'JPEG multiple image unsupported');if(![0xe0,0xe1,0xed,0xfe].includes(marker))stable.push(hash(raw));}
   continue;
  }
  need([0xc0,0xc4,0xdb,0xdd,0xda].includes(marker),'JPEG coding mode unsupported');coding.push([marker,hash(raw)]);
  if(marker===0xc0){need(!frame&&payload.length>=6&&payload[0]===8,'JPEG baseline precision unsupported');frame={height:payload.readUInt16BE(1),width:payload.readUInt16BE(3),components:payload[5]};need([1,3].includes(frame.components)&&payload.length===6+3*frame.components,'JPEG frame invalid');}
  if(marker===0xda){need(frame&&!scan&&payload.length===4+2*payload[0]&&payload[0]===frame.components,'JPEG single scan required');const scanStart=pos;let end=-1;
   while(pos<bytes.length-1){if(bytes[pos]!==0xff){pos++;continue;}const next=bytes[pos+1];if(next===0x00||next>=0xd0&&next<=0xd7){pos+=2;continue;}if(next===0xff){pos++;continue;}need(next===0xd9,'JPEG additional scan unsupported');end=pos;pos+=2;break;}
   need(end>scanStart&&pos===bytes.length,'JPEG entropy/EOI truncated');scan=bytes.subarray(scanStart,end);break;
  }
 }
 need(frame&&scan&&coding.some(v=>v[0]===0xc4)&&coding.some(v=>v[0]===0xdb)&&coding.filter(v=>v[0]===0xdd).length<=1,'JPEG coding proof incomplete');
 need(frame.width>0&&frame.height>0&&frame.width<=4096&&frame.height<=4096&&frame.width*frame.height<=16000000,'JPEG dimensions out of bounds');
 need(iccCount===null||icc.length===iccCount,'JPEG ICC incomplete');const decoded=decode(bytes);need(decoded?.version===1&&decoded.format==='RGBA8-sRGB'&&decoded.width===frame.width&&decoded.height===frame.height&&decoded.orientation===1&&hex(decoded.pixelSHA256),'JPEG decoded identity differs');
 return {version:1,width:frame.width,height:frame.height,orientation:1,pixelSHA256:decoded.pixelSHA256,iccSHA256:iccCount===null?null:hash(Buffer.concat(icc.sort((a,b)=>a.sequence-b.sequence).map(p=>p.bytes))),stableMetadataSHA256:hash(Buffer.from(JSON.stringify(stable))),codingSHA256:hash(Buffer.from(JSON.stringify(coding.sort((a,b)=>a[0]-b[0]||a[1].localeCompare(b[1]))))),entropySHA256:hash(scan)};
}
export function assertJPEGEquivalent(source,received){
 const keys=['version','width','height','orientation','pixelSHA256','iccSHA256','stableMetadataSHA256','codingSHA256','entropySHA256'];
 for(const proof of [source,received])need(proof&&proof.version===1&&Number.isInteger(proof.width)&&proof.width>0&&proof.width<=4096&&Number.isInteger(proof.height)&&proof.height>0&&proof.height<=4096&&proof.width*proof.height<=16000000&&proof.orientation===1&&['pixelSHA256','stableMetadataSHA256','codingSHA256','entropySHA256'].every(k=>hex(proof[k]))&&(proof.iccSHA256===null||hex(proof.iccSHA256))&&Object.keys(proof).length===keys.length,'JPEG safe proof invalid');
 need(keys.every(k=>source[k]===received[k]),'JPEG rendered content differs');return true;
}
