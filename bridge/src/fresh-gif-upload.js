// One native Teams Giphy image -> Zoom upload ID. Explicit injected dependencies;
// no timers, messages, grants, refresh or legacy queue access. Unknown writes hold.
import crypto from 'node:crypto';
import {giphyUrl} from './giphy.js';
export const FRESH_GIF_STATE='fresh-gif-upload-state',GIF_MAX_BYTES=10*1024*1024;
const need=(v,m)=>{if(!v)throw Error(m);},hash=b=>crypto.createHash('sha256').update(b).digest('hex'),digest=v=>hash(Buffer.from(JSON.stringify(v)));
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_.!:=+@-]{1,256}$/.test(v);
const decode=s=>s.replace(/&(?:amp|quot|apos|#(?:[0-9]+|x[a-f0-9]+));/gi,e=>{const v=e.slice(1,-1).toLowerCase();if(v==='amp')return '&';if(v==='quot')return '"';if(v==='apos')return "'";const n=parseInt(v.startsWith('#x')?v.slice(2):v.slice(1),v.startsWith('#x')?16:10);return n<=0x10ffff?String.fromCodePoint(n):e;});
function images(source){return typeof source?.body?.content==='string'?[...source.body.content.matchAll(/<img\b[^>]*>/gi)]:[];}
export function teamsGiphyUrls(source){return [...new Set(images(source).flatMap(tag=>{const attrs=[...tag[0].matchAll(/\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)];if(attrs.length!==1)return [];const url=giphyUrl(decode(attrs[0][1]??attrs[0][2]));return url?[url]:[];}))];}
function gifURL(value){const u=new URL(value);need(value===giphyUrl(value)&&u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.hash&&!/[\x00-\x20\x7f\\]/.test(value),'GIF source is outside the trusted HTTPS boundary');return value;}
function uploadURL(value){const u=new URL(value);need(u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.hash&&(u.hostname==='zoom.us'||u.hostname.endsWith('.zoom.us'))&&u.pathname==='/v2/chat/users/me/files'&&u.search==='?postToPersonalChat=false','Unapproved Zoom upload continuation');return u.href;}
export function gifFrames(bytes){
 need(bytes.length>=14&&['GIF87a','GIF89a'].includes(bytes.subarray(0,6).toString())&&bytes.readUInt16LE(6)>0&&bytes.readUInt16LE(8)>0,'Invalid GIF header');let pos=13,frames=0;
 const skip=n=>{need(pos+n<=bytes.length,'Truncated GIF');pos+=n;},byte=()=>{need(pos<bytes.length,'Truncated GIF');return bytes[pos++];},blocks=()=>{for(;;){const n=byte();if(!n)return;skip(n);}};
 if(bytes[10]&128)skip(3*(2**((bytes[10]&7)+1)));
 while(pos<bytes.length){const kind=byte();if(kind===0x3b){need(pos===bytes.length&&frames>0,'Invalid GIF trailer');return frames;}if(kind===0x21){byte();blocks();}else if(kind===0x2c){need(pos+9<=bytes.length,'Truncated GIF frame');const flags=bytes[pos+8];skip(9);if(flags&128)skip(3*(2**((flags&7)+1)));byte();blocks();frames++;}else throw Error('Invalid GIF block');}throw Error('GIF trailer missing');
}
function stableSource(source){const result=structuredClone(source);for(const name of ['reactions','replies','lastModifiedDateTime','@odata.etag'])delete result[name];return result;}
export function createFreshGifUpload({read,save,user,fetcher,assertSource,clock=Date.now}){
 need([read,save,user,fetcher,assertSource,clock].every(v=>typeof v==='function'),'Explicit GIF upload dependencies required');let busy=false,latched=false;
 function binding(plan){const {route,actor,source}=plan;assertSource(route,source,actor);const urls=teamsGiphyUrls(source);if(!urls.length)return null;need(source.body?.contentType==='html'&&images(source).length===1&&urls.length===1&&(source.attachments===undefined||Array.isArray(source.attachments)&&source.attachments.length===0),'Only one exact native Giphy image without companion files is supported');const url=gifURL(urls[0]);return {url,key:digest([route,actor,source.id,url]),binding:digest([route,actor,stableSource(source),url])};}
 function state(){const value=structuredClone(read(FRESH_GIF_STATE,{version:1,entries:{}}));need(value?.version===1&&value.entries&&typeof value.entries==='object'&&!Array.isArray(value.entries)&&Object.keys(value.entries).length<=100&&Object.values(value.entries).every(e=>e&&['pending','uploaded'].includes(e.status)),'GIF upload receipts require review');return value;}
 async function persist(value){try{await save(FRESH_GIF_STATE,structuredClone(value));need(digest(read(FRESH_GIF_STATE))===digest(value),'GIF receipt readback differs');}catch{latched=true;throw Error('GIF upload persistence failed; review required');}}
 function receipt(plan){const b=binding(plan);if(!b)return null;const e=state().entries[b.key];if(!e)return null;need(e.binding===b.binding&&e.status==='uploaded'&&id(e.fileId)&&Number.isSafeInteger(e.size)&&e.size>0&&e.size<=GIF_MAX_BYTES&&/^[a-f0-9]{64}$/.test(e.sha256),'GIF upload outcome requires review');return structuredClone(e);}
 async function upload(plan){
  need(!busy&&!latched,'GIF uploader busy or held');busy=true;
  try{
   const b=binding(plan);need(b&&plan.url===b.url,'GIF converter does not bind its exact Teams source');const s=state(),existing=s.entries[b.key];if(existing)return receipt(plan).fileId;
   need(Object.keys(s.entries).length<100&&Object.values(s.entries).every(e=>e.status==='uploaded'),'GIF receipt capacity/pending outcome requires review');
   const p=await user(plan.actor.zoomEmail);need(p?.id===plan.actor.zoomUserId&&p.email?.toLowerCase()===plan.actor.zoomEmail&&p.expiresAt>clock()+120000&&typeof p.tokens?.access_token==='string'&&p.tokens.access_token.length>0&&p.tokens.access_token.length<=16384&&!/\s/.test(p.tokens.access_token),'Exact current GIF upload actor credential required');
   if(!(p.tokens.scope||'').split(/\s+/).includes('team_chat:write:files'))return null;
   const response=await fetcher(b.url,{method:'GET',headers:{},redirect:'error',signal:AbortSignal.timeout(30000)});need(response.status===200&&response.body&&/^(?:image\/gif|application\/octet-stream)(?:;|$)/i.test(response.headers.get('content-type')||'')&&Number(response.headers.get('content-length')||0)<=GIF_MAX_BYTES,'GIF download did not return bounded image bytes');
   let length=0,parts=[];for await(const chunk of response.body){length+=chunk.byteLength;need(length<=GIF_MAX_BYTES,'GIF exceeds byte budget');parts.push(Buffer.from(chunk));}const bytes=Buffer.concat(parts),frames=gifFrames(bytes);need(bytes.length>0,'Empty GIF');
   assertSource(plan.route,plan.source,plan.actor);const e={binding:b.binding,status:'pending',sourceId:plan.source.id,actorId:plan.actor.zoomUserId,urlHash:hash(b.url),size:bytes.length,sha256:hash(bytes),frames,createdAt:clock()};s.entries[b.key]=e;await persist(s);
   let target='https://file.zoom.us/v2/chat/users/me/files?postToPersonalChat=false';const seen=new Set();
   for(let hop=0;hop<3;hop++){
    target=uploadURL(target);need(!seen.has(target),'Repeated Zoom upload continuation');seen.add(target);assertSource(plan.route,plan.source,plan.actor);e.uploadTargetHash=hash(target);await persist(s);
    const form=new FormData();form.set('file',new Blob([bytes],{type:'image/gif'}),'giphy.gif');let r;try{r=await fetcher(target,{method:'POST',headers:{Authorization:'Bearer '+p.tokens.access_token},body:form,redirect:'manual',signal:AbortSignal.timeout(30000)});}catch{throw Error('GIF upload outcome unknown; no retry');}
    if([307,308].includes(r.status)){need(hop<2&&r.headers.get('location'),'GIF upload continuation limit');target=uploadURL(new URL(r.headers.get('location'),target).href);continue;}
    need(r.status===201&&r.body&&Number(r.headers.get('content-length')||0)<=65536,'GIF upload did not confirm file ID');let n=0,chunks=[];for await(const chunk of r.body){n+=chunk.byteLength;need(n<=65536,'GIF upload response exceeded bound');chunks.push(Buffer.from(chunk));}let data;try{data=JSON.parse(Buffer.concat(chunks));}catch{throw Error('GIF upload response invalid; review required');}need(id(data?.id),'GIF upload returned invalid file ID');e.status='uploaded';e.fileId=data.id;await persist(s);return e.fileId;
   }
   throw Error('GIF upload continuation did not complete');
  }finally{busy=false;}
 }
 return {upload,receipt};
}
