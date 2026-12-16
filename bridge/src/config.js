import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
export const CONFIG_VERSION=1;
const need=(v,m)=>{if(!v)throw Error('Configuration: '+m);};
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
const keys=(v,allowed)=>{need(object(v),'expected an object');need(Object.keys(v).every(k=>allowed.includes(k)),'unknown setting');};
const email=v=>typeof v==='string'&&v===v.toLowerCase()&&/^[a-z0-9.!#$%&'*+\-/=?^_`{|}~]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(v)&&v.length<=254;
const id=v=>typeof v==='string'&&v.length>0&&v.length<=512&&!/[\x00-\x20\x7f/?#\\]/.test(v)&&!['.','..'].includes(v);
const guid=v=>typeof v==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(v);
const name=v=>typeof v==='string'&&v.trim()===v&&v.length>0&&v.length<=100&&!/[\x00-\x1f\x7f]/.test(v);
const safePath=(v,base)=>{need(typeof v==='string'&&v.length>0&&!/[\x00-\x1f\x7f]/.test(v),'invalid data directory');const p=path.resolve(base,v);need(p!==path.parse(p).root&&p!==base,'choose a dedicated data directory');return p;};
function freeze(v){if(v&&typeof v==='object'){for(const x of Object.values(v))freeze(x);Object.freeze(v);}return v;}
export function validateConfig(value,{baseDir=process.cwd()}={}){
 const c=structuredClone(value);keys(c,['version','name','dataDir','server','microsoft','zoom','users','routes','features','nativeFiles']);need(c.version===CONFIG_VERSION,'unsupported version');need(name(c.name),'invalid bridge name');c.dataDir=safePath(c.dataDir,baseDir);
 keys(c.server,['origin']);let origin;try{origin=new URL(c.server.origin);}catch{need(false,'invalid local origin');}
 need(origin.protocol==='http:'&&['127.0.0.1','localhost'].includes(origin.hostname)&&origin.port&&Number(origin.port)>=1024&&Number(origin.port)<=65535&&!['4387','4388','4389','4173'].includes(origin.port)&&origin.pathname==='/'&&!origin.username&&!origin.password&&!origin.search&&!origin.hash,'use an unused loopback HTTP port, such as 4487');c.server.origin=origin.origin;
 keys(c.microsoft,['tenantId','clientId','thumbnailHosts']);need(guid(c.microsoft.tenantId)&&guid(c.microsoft.clientId),'Microsoft tenant and client IDs must be GUIDs');need(Array.isArray(c.microsoft.thumbnailHosts)&&c.microsoft.thumbnailHosts.length<=10&&c.microsoft.thumbnailHosts.every(h=>typeof h==='string'&&/^[a-z0-9-]+-mediap\.svc\.ms$/.test(h)),'thumbnail hosts must be exact Microsoft media hosts');
 keys(c.zoom,['clientId','oauthMode','downloadHosts']);need(typeof c.zoom.clientId==='string'&&/^[A-Za-z0-9_-]{6,128}$/.test(c.zoom.clientId),'invalid Zoom client ID');need(['pkce','confidential'].includes(c.zoom.oauthMode),'Zoom oauthMode must be pkce or confidential');need(Array.isArray(c.zoom.downloadHosts)&&c.zoom.downloadHosts.length<=10&&c.zoom.downloadHosts.every(h=>typeof h==='string'&&/^(?:[a-z0-9-]+\.)?zoom\.us$/.test(h)&&h!=='zoom.us'&&h!=='api.zoom.us'),'download hosts must be exact Zoom file or vanity hosts');need(c.zoom.downloadHosts.includes('file.zoom.us'),'include file.zoom.us in download hosts');
 need(Array.isArray(c.users)&&c.users.length===2,'this release supports two users: one primary on Zoom, one on Teams');
 for(const u of c.users){keys(u,['key','displayName','primary','microsoftEmail','zoomEmail']);need(typeof u.key==='string'&&/^[a-z][a-z0-9-]{0,39}$/.test(u.key)&&name(u.displayName)&&['teams','zoom'].includes(u.primary)&&email(u.microsoftEmail)&&email(u.zoomEmail),'invalid user or email; use lowercase addresses');}
 for(const k of ['key','primary','microsoftEmail','zoomEmail'])need(new Set(c.users.map(u=>u[k])).size===2,'user identities and roles must be distinct');
 need(Array.isArray(c.routes)&&c.routes.length>0&&c.routes.length<=20,'configure 1–20 routes');const routeIds=new Set(),teamTargets=new Set(),zoomTargets=new Set();let dms=0;
 for(const r of c.routes){keys(r,['id','kind','name','teams','zoom']);need(typeof r.id==='string'&&/^[a-z][a-z0-9-]{0,59}$/.test(r.id)&&!routeIds.has(r.id)&&name(r.name)&&['dm','channel'].includes(r.kind),'invalid or duplicate route');routeIds.add(r.id);keys(r.teams,r.kind==='dm'?['chatId']:['teamId','channelId']);keys(r.zoom,r.kind==='dm'?[]:['channelId']);
  if(r.kind==='dm'){need(++dms<=1&&(r.teams.chatId===null||id(r.teams.chatId)),'configure at most one DM; chatId null creates it on explicit activation');}
  else{need(guid(r.teams.teamId)&&id(r.teams.channelId)&&id(r.zoom.channelId),'channel IDs must be exact');need(!teamTargets.has(r.teams.teamId+'|'+r.teams.channelId)&&!zoomTargets.has(r.zoom.channelId),'a channel can belong to only one route');teamTargets.add(r.teams.teamId+'|'+r.teams.channelId);zoomTargets.add(r.zoom.channelId);}
 }
 keys(c.features,['reactions','presence','calendarPriority','gifs','officePreviews','localFiles']);need(['reactions','presence','calendarPriority','gifs','officePreviews','localFiles'].every(k=>typeof c.features[k]==='boolean'),'feature flags must be true or false');need(!c.features.calendarPriority||c.features.presence,'calendarPriority requires presence');
 keys(c.nativeFiles,['ownerUserKey','driveId','folderId']);need(c.users.some(u=>u.key===c.nativeFiles.ownerUserKey),'choose an enrolled storage owner');need(c.features.localFiles?id(c.nativeFiles.driveId)&&id(c.nativeFiles.folderId):[null,''].includes(c.nativeFiles.driveId)&&[null,''].includes(c.nativeFiles.folderId)||id(c.nativeFiles.driveId)&&id(c.nativeFiles.folderId),'local files require a pinned existing drive and folder');
 return freeze(c);
}
export function loadConfig(file){need(typeof file==='string'&&file.length>0,'pass --config /path/to/config.json');const full=path.resolve(file);need(!fs.lstatSync(full).isSymbolicLink(),'configuration must not be a symlink');const b=fs.readFileSync(full);need(b.length<=65536,'file too large');return validateConfig(JSON.parse(b),{baseDir:path.dirname(full)});}
export const configFingerprint=c=>crypto.createHash('sha256').update(JSON.stringify(c)).digest('hex');
export function roleUsers(config){return {zoomPrimary:config.users.find(u=>u.primary==='zoom'),teamsPrimary:config.users.find(u=>u.primary==='teams')};}
export function nativeStorage(config){return Object.freeze({ownerEmail:config.users.find(u=>u.key===config.nativeFiles.ownerUserKey).microsoftEmail,driveId:config.nativeFiles.driveId,folderId:config.nativeFiles.folderId});}
