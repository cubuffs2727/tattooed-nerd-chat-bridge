// Explicit, expiring one-operation capabilities. No provider calls or workers.
import crypto from 'node:crypto';
import {AsyncLocalStorage} from 'node:async_hooks';
const ACTIVITIES=new Set(['message','file','reaction','presence','subscription']);
const KINDS=new Set(['dm','channel','file','reaction','presence','subscription']);
const MAX=100,HEX=/^[a-f0-9]{64}$/,ID=/^[A-Za-z0-9_.:=+@-]{1,256}$/;
const keys=(value,names,required=names)=>!!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).every(key=>names.includes(key))&&required.every(key=>Object.hasOwn(value,key));
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
function canonical(value){
 if(value===null||typeof value==='boolean'||typeof value==='string')return JSON.stringify(value);
 if(typeof value==='number'&&Number.isFinite(value))return JSON.stringify(value);
 if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
 if(value&&typeof value==='object'&&[Object.prototype,null].includes(Object.getPrototypeOf(value)))return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}';
 throw new ReleaseDenied('Unsupported release hash value');
}
export const releaseBodyHash=value=>hash(canonical(value===undefined?null:value));
export const releaseBytesHash=value=>{if(!Buffer.isBuffer(value)&&!(value instanceof Uint8Array))throw new ReleaseDenied('Release bytes must be bytes');return hash(Buffer.from(value));};
export function releaseRouteHash(route){const {id,...binding}=route;return releaseBodyHash(binding);}
export class ReleaseDenied extends Error{constructor(message,code='RELEASE_DENIED'){super(message);this.code=code;}}
export const isReleaseDenied=error=>String(error?.code||'').startsWith('RELEASE_');
const deny=message=>{throw new ReleaseDenied(message);};
const validId=value=>typeof value==='string'&&ID.test(value);
const validActor=value=>validId(value)&&value===value.toLowerCase()&&/^[a-z0-9._+-]+@[a-z0-9.-]+$/.test(value);
// IDs, kind labels and redundant channel hints cannot remint a write receipt.
// The actual request digest still freezes content/recipient changes.
const ledgerRouteHash=route=>releaseBodyHash(Object.fromEntries(['source','destination'].map(side=>[side,Object.fromEntries(['platform','resource','actor'].map(key=>[key,route[side][key]]))])));
function resource(value,platform){
 if(typeof value!=='string'||value.length>4096||/[\s\\#]/.test(value)||/%(?:2e|2f|5c)/i.test(value)||/%(?![0-9A-F]{2})/.test(value))return false;
 for(const escape of value.match(/%[0-9a-f]{2}/ig)||[])if(escape!==escape.toUpperCase()||/^[A-Za-z0-9._~-]$/.test(String.fromCharCode(parseInt(escape.slice(1),16))))return false;
 if(value.startsWith('/')){const url=new URL(value,'https://release.invalid');return !value.startsWith('//')&&!/(?:^|\/)\.{1,2}(?:\/|$)/.test(value)&&url.pathname+url.search===value;}
 try{const url=new URL(value);return url.protocol==='https:'&&!url.port&&!url.username&&!url.password&&!url.hash&&url.href===value&&(platform==='ms'?url.hostname==='graph.microsoft.com':url.hostname==='zoom.us'||url.hostname.endsWith('.zoom.us'));}catch{return false;}
}
function leg(value){
 if(!keys(value,['platform','resource','actor','channelId'],['platform','resource','actor'])||!['ms','zoom'].includes(value.platform)||!validActor(value.actor)||!resource(value.resource,value.platform)||value.channelId!==undefined&&(!validId(value.channelId)||value.platform!=='zoom'))deny('Invalid release route identity');
}
function scopeValue(value){
 if(!keys(value,['activity','routeId','routeHash','sourceId','sourceHash','stepId'])||!ACTIVITIES.has(value.activity)||!['routeId','sourceId','stepId'].every(key=>validId(value[key]))||!['routeHash','sourceHash'].every(key=>HEX.test(value[key]||'')))deny('Invalid release source scope');
 return structuredClone(value);
}
const requestFields=['platform','email','method','route','bodyHash'];
function requestValue(value){
 if(!keys(value,requestFields)||!['ms','zoom'].includes(value.platform)||!validActor(value.email)||!['POST','PUT','PATCH','DELETE'].includes(value.method)||!resource(value.route,value.platform)||!HEX.test(value.bodyHash||''))deny('Invalid release request binding');
 return structuredClone(value);
}
const same=(a,b)=>canonical(a)===canonical(b);
export function createReleaseControls({read,save,clock=Date.now,capacity=MAX}){
 if(typeof read!=='function'||typeof save!=='function'||!Number.isInteger(capacity)||capacity<1||capacity>MAX)throw Error('Invalid release-control dependencies');
 const local=new AsyncLocalStorage();let persistenceFailed=false;
 function plan(){
  const p=read('release-plan',null);
  if(!p)deny('Automatic activity is held: no release plan');
  if(!keys(p,['version','expiresAt','routes','grants'])||p.version!==1||!Number.isFinite(Date.parse(p.expiresAt))||Date.parse(p.expiresAt)<=clock()||Date.parse(p.expiresAt)>clock()+86400000||!Array.isArray(p.routes)||!Array.isArray(p.grants)||p.routes.length>MAX||p.grants.length>MAX)deny('Release plan is invalid or expired');
  const ids=new Set(),bindings=new Set();
  for(const route of p.routes){
   if(!keys(route,['id','kind','source','destination'])||!validId(route.id)||!KINDS.has(route.kind)||ids.has(route.id))deny('Invalid or duplicate release route');
   leg(route.source);leg(route.destination);
   if(route.kind==='channel'&&[route.source,route.destination].some(item=>item.platform==='zoom'&&!item.channelId))deny('Zoom channel identity is required');
   ids.add(route.id);
  }
  const grantIds=new Set();
  for(const grant of p.grants){
   if(!keys(grant,['id','activity','routeId','routeHash','sourceId','sourceHash','stepId','request'])||!validId(grant.id)||grantIds.has(grant.id))deny('Invalid or duplicate release grant');
   const {id,request,...scope}=grant;scopeValue(scope);requestValue(request);
   const route=p.routes.find(route=>route.id===scope.routeId);
   if(!route||releaseRouteHash(route)!==scope.routeHash||request.platform!==route.destination.platform||request.email!==route.destination.actor||request.route!==route.destination.resource)deny('Release grant destination differs from its route');
   const key=releaseBodyHash(scope);if(bindings.has(key))deny('Ambiguous release source grant');bindings.add(key);grantIds.add(id);
  }
  return structuredClone(p);
 }
 function state(){
  if(persistenceFailed)deny('Release persistence failed; operator review required');
  const s=read('release-state',{version:1,records:{},sources:{}});
  if(!keys(s,['version','records','sources'])||s.version!==1||!s.records||typeof s.records!=='object'||Array.isArray(s.records)||!s.sources||typeof s.sources!=='object'||Array.isArray(s.sources)||Object.keys(s.records).length>capacity||Object.keys(s.sources).length>capacity)deny('Release ledger requires operator review');
  for(const [key,value] of Object.entries(s.sources))if(!HEX.test(key)||!HEX.test(value||''))deny('Invalid release source ledger');
  for(const [key,value] of Object.entries(s.records)){
   if(!HEX.test(key)||!keys(value,['status','sourceKey','sourceHash','requestHash','createdAt','confirmedAt','receipt'],['status','sourceKey','sourceHash','requestHash','createdAt'])||!['pending','confirmed'].includes(value.status)||!['sourceKey','sourceHash','requestHash'].every(field=>HEX.test(value[field]||''))||s.sources[value.sourceKey]!==value.sourceHash||!Number.isFinite(Date.parse(value.createdAt)))deny('Invalid release request ledger');
   if(value.status==='confirmed'&&(!Number.isFinite(Date.parse(value.confirmedAt))||!keys(value.receipt,['id'],[])||value.receipt.id!==undefined&&!validId(value.receipt.id)))deny('Invalid release receipt');
   if(value.status==='pending'&&(value.receipt!==undefined||value.confirmedAt!==undefined))deny('Invalid pending release receipt');
  }
  return structuredClone(s);
 }
 const ready=s=>{if(Object.values(s.records).some(value=>value.status==='pending'))deny('Release outcome uncertain; operator review required before another write');};
 function assertScope(value){
  const scope=scopeValue(value),p=plan(),route=p.routes.find(route=>route.id===scope.routeId),grant=p.grants.find(grant=>['activity','routeId','routeHash','sourceId','sourceHash','stepId'].every(key=>grant[key]===scope[key]));
  if(!route||!grant)deny('Source and route are not explicitly released');
  const s=state();ready(s);
  const sourceKey=releaseBodyHash([ledgerRouteHash(route),scope.sourceId]);
  if(s.sources[sourceKey]&&s.sources[sourceKey]!==scope.sourceHash)deny('Source changed after an earlier release intent; review required');
  return structuredClone({route,grant});
 }
 async function run(value,callback){
  const scope=scopeValue(value);assertScope(scope);
  if(local.getStore()&&!same(local.getStore(),scope))deny('Nested release scope change is forbidden');
  return local.run(Object.freeze(scope),callback);
 }
 function current(){const value=local.getStore();if(!value)deny('Automatic provider activity lacks an explicit release scope');return value;}
 async function readRequest(meta,callback){
  if(!keys(meta,['platform','email','route']))deny('Invalid scoped read request');
  const scope=current(),{route}=assertScope(scope);
  if(meta.platform!==route.source.platform||meta.email!==route.source.actor||meta.route!==route.source.resource)deny('Read is outside the exact approved source');
  return callback();
 }
 function persist(s){try{save('release-state',s);}catch{persistenceFailed=true;throw new ReleaseDenied('Release persistence failed; operator review required','RELEASE_PERSIST');}}
 async function request(meta,callback){
  if(!keys(meta,['activity',...requestFields,'body'],['activity',...requestFields]))deny('Invalid scoped mutation request');
  const scope=current(),{route,grant}=assertScope(scope);
  if(meta.activity!==scope.activity)deny('Provider activity differs from released source activity');
  const actual=Object.fromEntries(requestFields.map(key=>[key,meta[key]]));requestValue(actual);
  if(!same(actual,grant.request))deny('Provider mutation differs from the exact approved request');
  if(Object.hasOwn(meta,'body')&&releaseBodyHash(meta.body)!==meta.bodyHash)deny('Provider body differs from its approved digest');
  if(route.kind==='channel'&&route.destination.platform==='zoom'&&(!meta.body||meta.body.to_channel!==route.destination.channelId||meta.body.to_contact!==undefined))deny('Zoom mutation is not bound to its approved destination channel');
  const s=state();ready(s);
  const sourceKey=releaseBodyHash([ledgerRouteHash(route),scope.sourceId]),key=releaseBodyHash([ledgerRouteHash(route),scope.sourceId,scope.activity,actual.platform,actual.email,actual.method,actual.route]),requestHash=releaseBodyHash(actual),old=s.records[key];
  if(s.sources[sourceKey]&&s.sources[sourceKey]!==scope.sourceHash)deny('Source changed after an earlier release intent; review required');
  if(old){if(old.sourceHash!==scope.sourceHash||old.requestHash!==requestHash)deny('An earlier release for this source differs; review required');return structuredClone(old.receipt);}
  if(Object.keys(s.records).length>=capacity||!s.sources[sourceKey]&&Object.keys(s.sources).length>=capacity)deny('Release ledger is full; no unresolved record may be evicted');
  s.sources[sourceKey]=scope.sourceHash;
  s.records[key]={status:'pending',sourceKey,sourceHash:scope.sourceHash,requestHash,createdAt:new Date(clock()).toISOString()};
  persist(s);
  // Do not catch provider/response failures: the durable intent stays pending.
  const result=await callback();
  const id=result?.id??result?.file_id??result?.subscriptionId;
  const identityRequired=actual.method==='POST'&&['message','file','subscription'].includes(scope.activity)||actual.method==='PUT'&&scope.activity==='file';
  if(identityRequired&&!validId(id)||id!==undefined&&!validId(id))deny('Provider mutation returned no usable identity; outcome remains uncertain');
  const final=state();
  if(!same(final.records[key],s.records[key]))deny('Release intent changed before confirmation; operator review required');
  final.records[key]={...s.records[key],status:'confirmed',confirmedAt:new Date(clock()).toISOString(),receipt:id===undefined?{}:{id}};
  persist(final);
  return result;
 }
 function summary(){
  let planReady=false,error=null;
  try{plan();planReady=true;}catch(value){error=value.message;}
  try{const s=state(),rows=Object.values(s.records);return {defaultDeny:true,planReady,capacity,records:rows.length,pending:rows.filter(row=>row.status==='pending').length,confirmed:rows.filter(row=>row.status==='confirmed').length,needsReview:persistenceFailed||rows.some(row=>row.status==='pending'),error};}
  catch{return {defaultDeny:true,planReady:false,capacity,records:0,pending:0,confirmed:0,needsReview:true,error:'Release state requires operator review'};}
 }
 return {assertScope,run,request,read:readRequest,summary,scope:()=>local.getStore()?structuredClone(local.getStore()):null};
}
