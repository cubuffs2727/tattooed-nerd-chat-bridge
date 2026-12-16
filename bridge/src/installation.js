import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';
import {createFreshStorage} from './fresh-storage.js';
const APP='tattooed-nerd-chat-bridge',need=(v,m)=>{if(!v)throw Error(m);};
export function privateFile(file){const s=fs.lstatSync(file);need(s.isFile()&&!s.isSymbolicLink()&&(s.mode&0o077)===0&&s.uid===process.getuid(),'Private file ownership or permissions need attention');return fs.readFileSync(file);}
export function writePrivate(file,bytes){const temp=file+'.'+crypto.randomUUID()+'.tmp',fd=fs.openSync(temp,'wx',0o600);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(temp,file);const d=fs.openSync(path.dirname(file),'r');try{fs.fsyncSync(d);}finally{fs.closeSync(d);}}
export function openInstallation(directory){
 const marker=path.join(directory,'installation.json');
 if(!fs.existsSync(directory))fs.mkdirSync(directory,{recursive:true,mode:0o700});
 const stat=fs.lstatSync(directory);need(stat.isDirectory()&&!stat.isSymbolicLink()&&stat.uid===process.getuid()&&(stat.mode&0o077)===0,'Use an owned private data directory (mode 700)');
 if(!fs.existsSync(marker)){need(fs.readdirSync(directory).length===0,'Refusing a nonempty directory belonging to another installation');writePrivate(marker,JSON.stringify({application:APP,version:1,createdAt:new Date().toISOString()})+'\n');}
 const value=JSON.parse(privateFile(marker));need(value.application===APP&&value.version===1,'Data directory belongs to another application');
 const key=path.join(directory,'storage.key');if(!fs.existsSync(key))writePrivate(key,crypto.randomBytes(32));need(privateFile(key).length===32,'Storage key is invalid');
 const raw=createFreshStorage(directory);
 const read=(name,fallback)=>{const p=path.join(directory,name);if(fs.existsSync(p))privateFile(p);return raw.read(name,fallback);};
 const save=(name,value)=>{const p=path.join(directory,name);if(fs.existsSync(p))privateFile(p);raw.save(name,value);};
 return {read,save};
}
export function acquireLock(directory){
 const file=path.join(directory,'service.lock');
 for(let attempt=0;attempt<2;attempt++)try{const fd=fs.openSync(file,'wx',0o600);fs.writeFileSync(fd,JSON.stringify({pid:process.pid,nonce:crypto.randomUUID()}));fs.fsyncSync(fd);fs.closeSync(fd);return ()=>{try{const owner=JSON.parse(privateFile(file));if(owner.pid===process.pid)fs.unlinkSync(file);}catch{}};}
 catch(e){if(e.code!=='EEXIST')throw e;const owner=JSON.parse(privateFile(file));need(Number.isSafeInteger(owner.pid)&&owner.pid>0,'Invalid service lock; operator review required');let dead=false;try{process.kill(owner.pid,0);}catch(error){need(error.code==='ESRCH','Cannot verify service lock');dead=true;}need(dead,'This installation is already running');fs.renameSync(file,file+'.stale-'+crypto.randomUUID());}
 throw Error('Could not acquire service lock');
}
