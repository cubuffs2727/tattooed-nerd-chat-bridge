// Direct image publication is a send operation, never a preparation upload.
// One bound GIF, optional caption predecessor, durable unknown outcomes, no retry.
import crypto from 'node:crypto';
import {teamsGiphyUrls,gifFrames,GIF_MAX_BYTES} from './fresh-gif-upload.js';
import {giphyUrl} from './giphy.js';
export const FRESH_GIF_DIRECT_STATE='fresh-gif-direct-state';
const need=(v,m)=>{if(!v)throw Error(m);},hash=b=>crypto.createHash('sha256').update(b).digest('hex'),digest=v=>hash(Buffer.from(JSON.stringify(v)));
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_.!:=+@-]{1,512}$/.test(v);
const clone=structuredClone;
function stable(source){const s=clone(source);for(const k of ['reactions','replies','lastModifiedDateTime','@odata.etag'])delete s[k];return s;}
async function body(response,max){need(response.body&&Number(response.headers.get('content-length')||0)<=max,'Bounded GIF response required');let n=0,chunks=[];for await(const chunk of response.body){n+=chunk.byteLength;need(n<=max,'GIF response exceeded bound');chunks.push(Buffer.from(chunk));}return Buffer.concat(chunks);}
export function createFreshGifDirect({read,save,user,fetcher,assertSource,clock=Date.now}){
 need([read,save,user,fetcher,assertSource,clock].every(v=>typeof v==='function'),'Explicit direct GIF dependencies required');const ready=new Map();let busy=false,latched=false;
 function binding(plan){const {route,actor,source}=plan;assertSource(route,source,actor);const urls=teamsGiphyUrls(source);if(!urls.length)return null;
  need(source.body?.contentType==='html'&&(source.body.content.match(/<img\b/gi)||[]).length===1&&urls.length===1&&(source.attachments===undefined||Array.isArray(source.attachments)&&source.attachments.length===0),'Direct GIF requires one image without companion attachments');
  for(const field of ['file','files','file_id','file_ids','file_name','file_size','file_url','content_url','images','attachment','download_url','interactive_cards'])need(source[field]===undefined||source[field]===null||Array.isArray(source[field])&&source[field].length===0,'Unresolved direct GIF companion media');
  const url=urls[0],u=new URL(url);need(url===giphyUrl(url)&&u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.hash&&!/[\x00-\x20\x7f\\]/.test(url),'Untrusted GIF URL');
  need(['dm','channel'].includes(route.kind)&&id(actor.zoomUserId)&&id(actor.teamsUserId),'Exact direct GIF route and actor required');const others=route.participants?.filter(p=>p.zoomUserId!==actor.zoomUserId);need(others?.length===1&&id(others[0].zoomUserId),'Exact direct GIF recipient required');
  return {url,key:digest(['direct-gif-v1',route,actor,source.id,url]),binding:digest([route,actor,stable(source),url]),recipientId:others[0].zoomUserId};
 }
 function state(){const s=clone(read(FRESH_GIF_DIRECT_STATE,{version:1,entries:{}}));need(s?.version===1&&s.entries&&typeof s.entries==='object'&&!Array.isArray(s.entries)&&Object.keys(s.entries).length<=100&&Object.values(s.entries).every(e=>e&&['pending','sent'].includes(e.status)),'Direct GIF state requires review');return s;}
 async function persist(s){try{await save(FRESH_GIF_DIRECT_STATE,clone(s));need(digest(read(FRESH_GIF_DIRECT_STATE))===digest(s),'Direct GIF durable readback differs');}catch{latched=true;throw Error('Direct GIF persistence failed; review required');}}
 async function profile(plan){const p=await user(plan.actor.zoomEmail);need(p?.id===plan.actor.zoomUserId&&p.email?.toLowerCase()===plan.actor.zoomEmail&&p.expiresAt>clock()+120000&&typeof p.tokens?.access_token==='string'&&p.tokens.access_token.length>0&&p.tokens.access_token.length<=16384&&!/\s/.test(p.tokens.access_token),'Exact direct GIF credential required');assertSource(plan.route,plan.source,plan.actor);return p;}
 function receipt(plan){const b=binding(plan);if(!b)return null;const e=state().entries[b.key];if(!e)return null;need(e.binding===b.binding&&e.status==='sent'&&id(e.messageId)&&Number.isSafeInteger(e.size)&&e.size>0&&e.size<=GIF_MAX_BYTES&&/^[a-f0-9]{64}$/.test(e.sha256)&&(!e.captionRequired||id(e.captionId)),'Direct GIF outcome requires review');return clone(e);}
 async function prepare(plan,payload,captionRequired){
  need(!busy&&!latched,'Direct GIF sender busy or held');const b=binding(plan);if(!b)return null;const s=state(),e=s.entries[b.key],payloadHash=digest(payload);need(typeof captionRequired==='boolean'&&typeof payload.message==='string'&&Object.keys(payload).every(k=>['message','rich_text'].includes(k)),'Unexpected direct GIF caption payload');
  if(e){const prior=receipt(plan);need(prior.payloadHash===payloadHash&&prior.captionRequired===captionRequired,'Direct GIF payload changed');return {key:b.key,...prior};}
  need(ready.size<100&&Object.keys(s.entries).length<100&&Object.values(s.entries).every(e=>e.status==='sent'),'Direct GIF pending outcome/capacity requires review');const p=await profile(plan);if(!(p.tokens.scope||'').split(/\s+/).includes('team_chat:write:message_files'))return null;
  const response=await fetcher(b.url,{method:'GET',headers:{},redirect:'error',signal:AbortSignal.timeout(30000)});need(response.status===200&&/^(?:image\/gif|application\/octet-stream)(?:;|$)/i.test(response.headers.get('content-type')||''),'GIF download failed');const bytes=await body(response,GIF_MAX_BYTES),frames=gifFrames(bytes);assertSource(plan.route,plan.source,plan.actor);
  const proof={binding:b.binding,payloadHash,captionRequired,size:bytes.length,sha256:hash(bytes),frames,sourceId:plan.source.id,actorId:plan.actor.zoomUserId,recipientId:b.recipientId,urlHash:hash(b.url),name:'giphy.gif'};ready.set(b.key,{...proof,bytes});return {key:b.key,...proof};
 }
 async function send(plan,payload,parentId,sendCaption){need(!busy&&!latched,'Direct GIF sender busy or held');busy=true;
  try{const b=binding(plan),s=state(),existing=s.entries[b.key];if(existing){const e=receipt(plan);need(e.payloadHash===digest(payload)&&e.parentId===parentId,'Direct GIF saved publication differs');return {id:e.messageId};}
   const r=ready.get(b.key);need(r&&r.binding===b.binding&&r.payloadHash===digest(payload)&&(!parentId||id(parentId))&&Object.values(s.entries).every(e=>e.status==='sent'),'Exact prepared direct GIF required');ready.delete(b.key);need(typeof sendCaption==='function','Explicit caption publisher required');
   let p=await profile(plan);need((p.tokens.scope||'').split(/\s+/).includes('team_chat:write:message_files'),'Direct GIF permission missing');const {bytes,...proof}=r,e={...proof,parentId,status:'pending',phase:r.captionRequired?'caption-pending':'gif-pending',createdAt:clock()};s.entries[b.key]=e;await persist(s);
   if(r.captionRequired){assertSource(plan.route,plan.source,plan.actor);let caption;try{caption=await sendCaption(clone(payload));}catch{throw Error('GIF caption outcome unknown; no retry');}need(id(caption?.id),'GIF caption returned no message ID');e.captionId=caption.id;e.phase='gif-pending';await persist(s);}
   p=await profile(plan);need((p.tokens.scope||'').split(/\s+/).includes('team_chat:write:message_files'),'Direct GIF permission changed');assertSource(plan.route,plan.source,plan.actor);const form=new FormData();form.set('files',new Blob([bytes],{type:'image/gif'}),'giphy.gif');form.set(plan.route.kind==='channel'?'to_channel':'to_contact',plan.route.kind==='channel'?plan.route.zoom.channelId:b.recipientId);if(parentId)form.set('reply_main_message_id',parentId);
   let response;try{response=await fetcher('https://file.zoom.us/v2/chat/users/me/messages/files',{method:'POST',headers:{Authorization:'Bearer '+p.tokens.access_token},body:form,redirect:'manual',signal:AbortSignal.timeout(30000)});}catch{throw Error('Direct GIF outcome unknown; no retry');}
   need(response.status===201,'Direct GIF send did not confirm; no retry');let result;try{result=JSON.parse(await body(response,65536));}catch{throw Error('Direct GIF response invalid; review required');}need(id(result?.id),'Direct GIF returned no message ID');e.messageId=result.id;e.status='sent';e.phase='sent';await persist(s);return {id:result.id};
  }finally{busy=false;}
 }
 return {prepare,send,receipt};
}
