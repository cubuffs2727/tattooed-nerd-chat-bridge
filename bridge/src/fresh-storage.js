// Durable encrypted persistence for the explicitly enabled fresh runtime only.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const ALLOWED=new Set(['fresh-forwarding-policy','fresh-forwarding-state','fresh-credential-state','fresh-credential-quarantine','fresh-presence-lease','fresh-calendar-presence-lease','fresh-reaction-state','fresh-media-state','fresh-gif-upload-state','fresh-gif-direct-state','fresh-office-preview-state','fresh-native-file-state','users','zoom-users','app-secrets','installation-state']);
export function createFreshStorage(directory){
 const key=fs.readFileSync(path.join(directory,'storage.key'));if(key.length!==32)throw Error('Fresh storage key is invalid');
 const file=name=>{if(!ALLOWED.has(name))throw Error('Fresh storage cannot access legacy state');return path.join(directory,name);};
 function read(name,fallback){const target=file(name);if(!fs.existsSync(target))return fallback;const b=fs.readFileSync(target),d=crypto.createDecipheriv('aes-256-gcm',key,b.subarray(0,12));d.setAuthTag(b.subarray(12,28));return JSON.parse(Buffer.concat([d.update(b.subarray(28)),d.final()]).toString());}
 function save(name,value){
  const target=file(name),iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',key,iv),body=Buffer.concat([c.update(JSON.stringify(value)),c.final()]),bytes=Buffer.concat([iv,c.getAuthTag(),body]),temp=target+'.fresh-'+crypto.randomUUID()+'.tmp';
  const fd=fs.openSync(temp,'wx',0o600);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(temp,target);const parent=fs.openSync(directory,'r');try{fs.fsyncSync(parent);}finally{fs.closeSync(parent);}
 }
 return {read,save};
}
