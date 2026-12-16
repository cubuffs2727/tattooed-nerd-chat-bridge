// Only fresh, explicitly configured pilot traffic. No legacy state or worker imports.
import {releaseBodyHash} from './release-controls.js';
import crypto from 'node:crypto';
import {repositoryUrl,extractCloudReferences} from './cloud-references.js';
export const FRESH_POLICY='fresh-forwarding-policy',FRESH_STATE='fresh-forwarding-state',FRESH_CAPACITY=5000,FRESH_VERIFICATION_LIMIT=3;
import {deployment,zoomPrimary,teamsPrimary} from './deployment.js';
const ZOOM_PRIMARY_MS=zoomPrimary.microsoftEmail,TEAMS_PRIMARY_MS=teamsPrimary.microsoftEmail,ZOOM_PRIMARY_ZOOM=zoomPrimary.zoomEmail,TEAMS_PRIMARY_ZOOM=teamsPrimary.zoomEmail;
const clone=structuredClone,wire=value=>JSON.parse(JSON.stringify(value)),hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const jsonHash=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
function validMediaReview(value){return value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===6&&['sourceId','actorZoomId','contactZoomId','sourceType','sourceTextHash','payloadHash'].every(key=>Object.hasOwn(value,key))&&id(value.sourceId)&&id(value.actorZoomId)&&id(value.contactZoomId)&&value.sourceType==='file_and_text'&&hex(value.sourceTextHash)&&hex(value.payloadHash);}
function partialReferencePayload(payload,source){
 if(Object.keys(payload).some(key=>!['body','attachments'].includes(key))||!payload.body||Object.keys(payload.body).some(key=>!['contentType','content'].includes(key))||payload.body.contentType!=='html'||typeof payload.body.content!=='string')return false;
 if(payload.attachments===undefined)return true;
 if(!Array.isArray(payload.attachments)||payload.attachments.length>6)return false;
 const explicit=new Set(extractCloudReferences(source,'zoom').map(ref=>ref.url)),ids=new Set(),urls=new Set();
 for(const card of payload.attachments){
  if(!card||Object.keys(card).sort().join(',')!=='contentType,contentUrl,id,name'||card.contentType!=='reference'||typeof card.id!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(card.id)||!repositoryUrl(card.contentUrl)||!explicit.has(card.contentUrl)||typeof card.name!=='string'||!card.name.trim()||card.name.length>180||/[\x00-\x1f\x7f]/.test(card.name)||ids.has(card.id)||urls.has(card.contentUrl)||!payload.body.content.includes('<attachment id="'+card.id+'"></attachment>'))return false;
  ids.add(card.id);urls.add(card.contentUrl);
 }
 const tags=[...payload.body.content.matchAll(/<attachment\b[^>]*\bid=(?:"([^"]+)"|'([^']+)')[^>]*>/gi)].map(match=>match[1]??match[2]);
 return tags.length===ids.size&&tags.every(value=>ids.has(value));
}
const id=value=>typeof value==='string'&&value.length>0&&value.length<=512&&!['.','..'].includes(value)&&!/[\x00-\x20\x7f/?#\\]/.test(value);
const fail=message=>Object.assign(Error(message),{code:'FRESH_FORWARDING_STOP'});
const created=(platform,message)=>{
 if(platform==='ms')return Date.parse(message?.createdDateTime||'');
 // Zoom timestamp preserves milliseconds; date_time may be truncated to the
 // second and must not hide a source created just after the cutover.
 const stamp=message?.timestamp;
 if(typeof stamp==='number'||typeof stamp==='string'&&/^\d+(?:\.\d+)?$/.test(stamp)){const n=Number(stamp);if(Number.isFinite(n))return n<1e12?n*1000:n;}
 const raw=message?.date_time??message?.created_time;
 if(typeof raw==='number'||typeof raw==='string'&&/^\d+(?:\.\d+)?$/.test(raw)){const n=Number(raw);return Number.isFinite(n)?n<1e12?n*1000:n:NaN;}
 return Date.parse(raw||'');
};
const physical=route=>({kind:route.kind,teams:route.teams,zoom:route.zoom,participants:route.participants.map(person=>Object.fromEntries(['teamsUserId','zoomUserId','microsoftEmail','zoomEmail'].map(field=>[field,person[field]]))).sort((a,b)=>a.teamsUserId.localeCompare(b.teamsUserId))});
const routeHash=route=>releaseBodyHash(physical(route));
// Signed download credentials rotate independently of an immutable native file.
// Return an unchanged clone unless every alias has the exact recognized shape.
export function normalizeNativeSourceDownloadTokens(message){
 const value=wire(message);
 try{
  for(const key of ['giphy_information','attachments','attachment','file_ids','images','file','bot_message','interactive_cards'])if(value[key]!=null&&(!Array.isArray(value[key])||value[key].length))return value;
  if(extractCloudReferences(value,'zoom').length)return value;
  if(value.files!==undefined&&(!Array.isArray(value.files)||value.files.length>1))return value;
  if(!['file_and_text','jpg_image_file','png_image_file','gif_file','audio_file','video_file','other','others','Other','Others'].includes(value.message_type))return value;
  const refs=[...(value.files||[])];let top=null;
  if(['file_id','file_name','file_size','download_url'].some(k=>value[k]!=null)){top=Object.fromEntries(['file_id','file_name','file_size','download_url'].filter(k=>value[k]!=null).map(k=>[k,value[k]]));refs.push(top);}
  if(!refs.length||refs.length>2)return value;
  const first=refs[0],fid=first.file_id||first.id,filename=first.file_name,size=Number(first.file_size);
  if(typeof fid!=='string'||! /^[A-Za-z0-9_-]{1,256}$/.test(fid)||typeof filename!=='string'||!filename||filename.length>180||/[\x00-\x1f\x7f/\\:*?"<>|]/.test(filename)||/[. ]$/.test(filename)||['.','..'].includes(filename)||!Number.isSafeInteger(size)||size<1||size>20*1024*1024)return value;
  for(const f of refs)if((f.file_id||f.id)!==fid||f.file_id&&f.id&&f.file_id!==f.id||f.file_name!==filename||Number(f.file_size)!==size||f.download_url!==first.download_url)return value;
  const raw=first.download_url;if(typeof raw!=='string'||raw.length>16384||/[\x00-\x20\x7f\\]/.test(raw)||/%(?:00|0a|0d|5c)/i.test(raw))return value;
  const u=new URL(raw),authority=raw.match(/^https:\/\/([^/?#]*)/)?.[1];
  if(!authority||authority.includes(':')||authority.includes('@')||u.protocol!=='https:'||u.username||u.password||u.port||u.hash||!((deployment.zoom.downloadHosts.includes(u.hostname)&&u.hostname!=='file.zoom.us'&&u.pathname==='/file/download/'+fid)||(u.hostname==='file.zoom.us'&&u.pathname==='/file/'+fid)))return value;
  const at=raw.indexOf('?');if(at<0)return value;const parts=raw.slice(at+1).split('&'),keys=parts.map(p=>p.slice(0,p.indexOf('=')));
  if(parts.some(p=>p.indexOf('=')<1)||keys.some(k=>!['jwt','filename','archive'].includes(k))||new Set(keys).size!==keys.length||!keys.includes('jwt')||u.searchParams.has('filename')&&u.searchParams.get('filename')!==filename)return value;
  const jwt=u.searchParams.get('jwt');if(!jwt||jwt.length>12000||! /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(jwt))return value;
  const normalized=raw.slice(0,at+1)+parts.map(p=>p.startsWith('jwt=')?'jwt=REDACTED_SIGNED_DOWNLOAD_TOKEN':p).join('&');
  for(const f of refs)f.download_url=normalized;if(top)value.download_url=normalized;return value;
 }catch{return value;}
}
function sourceFingerprint(message,version,platform){
 const value=version===4&&platform==='zoom'?normalizeNativeSourceDownloadTokens(message):wire(message);
 if(version>=2)for(const field of ['reactions','replies','lastModifiedDateTime','@odata.etag'])delete value[field];
 // Graph's top-level etag is a representation token, not message content.
 // Keep saved v1/v2 semantics intact; only new Teams v3 receipts omit it.
 if(version===3&&platform==='ms'){delete value.etag;if(Array.isArray(value.attachments))for(const a of value.attachments)if(a?.contentType==='reference'&&repositoryUrl(a.contentUrl)&&(typeof a.thumbnailUrl==='string'||a.thumbnailUrl===null))delete a.thumbnailUrl;}
 return releaseBodyHash(value);
}
function mappedParent(state,binding,platform,parent){
 if(!parent)return null;
 const direct=state.records[key(binding,platform,parent)];
 if(direct?.status==='confirmed'&&id(direct.destinationId))return direct.destinationId;
 const inverse=Object.values(state.records).filter(record=>record.routeHash===binding&&record.platform!==platform&&record.status==='confirmed'&&record.destinationId===parent);
 if(inverse.length!==1||!id(inverse[0].sourceId))throw fail('Reply parent is not a newly confirmed source or destination');
 return inverse[0].sourceId;
}
const key=(hash,platform,sourceId)=>releaseBodyHash([hash,platform,sourceId]);
const sourceEmail=(route,platform)=>route.sourceUsers?.[platform]||(platform==='ms'?TEAMS_PRIMARY_MS:ZOOM_PRIMARY_ZOOM);
const zoomContact=route=>route.participants.find(person=>person.zoomEmail!==sourceEmail(route,'zoom'));
function policyValue(input){
 if(!input||input.version!==1||typeof input.enabled!=='boolean')throw fail('Invalid fresh policy');
 if(!input.enabled)return {version:1,enabled:false,routes:[]};
 if(!Number.isFinite(Date.parse(input.cutover))||!Array.isArray(input.routes)||!input.routes.length||input.routes.length>20)throw fail('Invalid fresh cutover or routes');
 const labels=new Set(),pairs=new Set(),teams=new Set(),zoom=new Set();
 for(const route of input.routes){
  if(!route||!id(route.id)||!['dm','channel'].includes(route.kind)||!Array.isArray(route.participants)||route.participants.length!==2||labels.has(route.id))throw fail('Invalid fresh route');
  const zoomPrimary=route.participants.find(p=>p.microsoftEmail===ZOOM_PRIMARY_MS&&p.zoomEmail===ZOOM_PRIMARY_ZOOM),teamsPrimary=route.participants.find(p=>p.microsoftEmail===TEAMS_PRIMARY_MS&&p.zoomEmail===TEAMS_PRIMARY_ZOOM);
  if(!zoomPrimary||!teamsPrimary||['teamsUserId','zoomUserId'].some(field=>!id(zoomPrimary[field])||!id(teamsPrimary[field])||zoomPrimary[field]===teamsPrimary[field]))throw fail('Fresh pilot identity is not exact');
  if(route.sourceUsers!==undefined&&(!route.sourceUsers||typeof route.sourceUsers!=='object'||Array.isArray(route.sourceUsers)||Object.keys(route.sourceUsers).length!==2||!['ms','zoom'].every(field=>(field==='ms'?[ZOOM_PRIMARY_MS,TEAMS_PRIMARY_MS]:[ZOOM_PRIMARY_ZOOM,TEAMS_PRIMARY_ZOOM]).includes(route.sourceUsers[field]))||route.participants.find(p=>p.microsoftEmail===route.sourceUsers.ms)?.zoomEmail===route.sourceUsers.zoom))throw fail('Fresh source users must be complementary pilot identities');
  const nondefault=sourceEmail(route,'ms')!==TEAMS_PRIMARY_MS||sourceEmail(route,'zoom')!==ZOOM_PRIMARY_ZOOM;
  if((route.notBefore!==undefined||nondefault)&&(!Number.isFinite(Date.parse(route.notBefore))||Date.parse(route.notBefore)<Date.parse(input.cutover)))throw fail('Role changes require an explicit route cutover');
  const contact=zoomContact(route);
  if(route.kind==='channel'?(!id(route.teams?.teamId)||!id(route.teams?.channelId)||!id(route.zoom?.channelId)):(!id(route.teams?.chatId)||typeof route.zoom?.contact!=='string'||![contact.zoomEmail,contact.zoomUserId].includes(route.zoom.contact)))throw fail('Fresh route destination is not exact');
  const pair=routeHash(route),t=releaseBodyHash([route.kind,route.teams]),z=releaseBodyHash([route.kind,route.zoom]);
  if(pairs.has(pair)||teams.has(t)||zoom.has(z))throw fail('Fresh physical route is repeated');
  labels.add(route.id);pairs.add(pair);teams.add(t);zoom.add(z);
 }
 return input;
}
function author(route,platform,message){
 const person=route.participants.find(p=>platform==='ms'?p.microsoftEmail===sourceEmail(route,platform):p.zoomEmail===sourceEmail(route,platform));
 if(platform==='ms')return message?.from?.user?.id===person.teamsUserId&&message.messageType==='message'?person:null;
 const immutable=[message?.sender_id,message?.sender_user_id].filter(v=>v!==undefined&&v!==null);
 if(immutable.some(value=>value!==person.zoomUserId))return null;
 const aliases=[message?.sender,message?.sender_email].filter(value=>value!==undefined&&value!==null&&value!=='');
 if(aliases.some(value=>value!==person.zoomUserId&&String(value).toLowerCase()!==person.zoomEmail)||!immutable.length&&!aliases.length)return null;
 // Zoom list responses can expose only the authenticated, enrolled email.
 // The gateway pins that enrollment to its credential's immutable profile ID;
 // an explicit conflicting immutable field always wins and rejects the source.
 return person;
}
function envelope(route,platform,message){
 if(message.deletedDateTime||message.status==='Deleted')throw fail('Deleted source');
 if(platform==='ms'){
  if(route.kind==='channel'&&message.channelIdentity&&(message.channelIdentity.teamId!==route.teams.teamId||message.channelIdentity.channelId!==route.teams.channelId))throw fail('Wrong source channel');
  if(route.kind==='dm'&&(message.channelIdentity||message.chatId!==undefined&&message.chatId!==route.teams.chatId))throw fail('Wrong source chat');
 }else if(route.kind==='channel'){
  if(message.to_contact||message.type==='to_contact')throw fail('Wrong source conversation');
  for(const field of ['channel_id','to_channel'])if(message[field]!==undefined&&message[field]!==route.zoom.channelId)throw fail('Wrong source channel');
 }else{
  if(message.channel_id||message.to_channel||message.type==='to_channel')throw fail('Wrong source conversation');
  const contact=zoomContact(route);
  for(const field of ['to_contact','contact_email','contact_id','receiver_id','recipient_id'])if(message[field]!==undefined&&message[field]!==null&&message[field]!==''&&![contact.zoomEmail,contact.zoomUserId].includes(message[field]))throw fail('Wrong source contact');
 }
 const values=(platform==='ms'?[message.replyToId]:[message.reply_main_message_id,message.parent_msg_id]).filter(value=>value!==undefined&&value!==null&&value!=='').map(value=>value===message.id?null:value);
 if(values.some(value=>value!==null&&!id(value))||new Set(values).size>1)throw fail('Invalid reply parent');
 const parent=values[0]||null;if(message.is_reply===true&&!parent&&!values.includes(null))throw fail('Missing reply parent');
 return parent;
}
export function createFreshForwarder({read,save,list,prepare,send,verify,clock=Date.now,intervalMs=5000,setIntervalFn=setInterval,clearIntervalFn=clearInterval}){
 if([read,save,list,prepare,send,clock,setIntervalFn,clearIntervalFn].some(fn=>typeof fn!=='function')||verify!==undefined&&typeof verify!=='function'||!Number.isInteger(intervalMs)||intervalMs<1000)throw Error('Explicit fresh-forwarder dependencies required');
 let busy=false,timer=null,generation=0,persistFailed=false;
 let view={enabled:false,running:false,busy:false,lastPoll:null,error:null,sent:0,held:0,confirmed:0,total:0,mediaUnverified:0,skipped:0,rejected:0,listErrors:[]};
 function load(){
  const state=read(FRESH_STATE,{version:1,records:{}});
  if(persistFailed||!state||state.version!==1||!state.records||typeof state.records!=='object'||Array.isArray(state.records)||Object.keys(state).some(field=>!['version','records'].includes(field))||Object.keys(state.records).length>FRESH_CAPACITY)throw fail('Fresh ledger requires review');
  for(const [k,r] of Object.entries(state.records))if(!r||!['preparing','held','pending','issued','confirmed'].includes(r.status)||!hex(r.routeHash)||!hex(r.sourceHash)||!['ms','zoom'].includes(r.platform)||!id(r.sourceId)||key(r.routeHash,r.platform,r.sourceId)!==k||!Number.isFinite(r.sourceTime)||!Number.isFinite(Date.parse(r.createdAt))||r.destinationId!==undefined&&!id(r.destinationId)||['issued','confirmed'].includes(r.status)&&!id(r.destinationId)||r.mediaReview!==undefined&&(!validMediaReview(r.mediaReview)||r.mediaReview.sourceId!==r.sourceId)||r.verificationAttempts!==undefined&&(!Number.isInteger(r.verificationAttempts)||r.verificationAttempts<0||r.verificationAttempts>FRESH_VERIFICATION_LIMIT)||r.sourceHashVersion!==undefined&&![1,2,3,4].includes(r.sourceHashVersion)||['teamsParent','zoomParent'].some(field=>r[field]!==undefined&&r[field]!==null&&!id(r[field])))throw fail('Fresh receipt requires review');
  return clone(state);
 }
 function persist(state){try{save(FRESH_STATE,clone(state));}catch{persistFailed=true;throw fail('Fresh persistence failed');}}
 function summary(state){view.total=Object.keys(state.records).length;view.confirmed=Object.values(state.records).filter(r=>r.status==='confirmed').length;view.held=view.total-view.confirmed;view.mediaUnverified=Object.values(state.records).filter(r=>r.mediaReview!==undefined).length;}
 async function poll(){
  if(busy)return {...clone(view),busy:true};busy=true;view.busy=true;const epoch=generation;
  try{
   const policy=policyValue(clone(read(FRESH_POLICY,{version:1,enabled:false})));view.enabled=policy.enabled;view.error=null;view.listErrors=[];
   if(!policy.enabled)return clone(view);
   const state=load(),cutover=Date.parse(policy.cutover),verificationSeen=new Set();
   for(const route of policy.routes)for(const platform of ['ms','zoom']){
    if(epoch!==generation)return clone(view);
    let messages;try{messages=clone(await list(clone(route),platform));if(!Array.isArray(messages))throw fail('Invalid source listing');}catch{view.listErrors.push({routeId:route.id,platform,error:'Source listing unavailable'});continue;}
    messages.sort((a,b)=>created(platform,a)-created(platform,b));
    const binding=routeHash(route);
    for(const message of messages){
     if(epoch!==generation)return clone(view);
     const time=created(platform,message);
     // Before any content hashing, hydration or preparation: old edited traffic
     // never enters this runtime. Unknown creation timestamps also fail closed.
     const routeCutover=route.notBefore===undefined?cutover:Math.max(cutover,Date.parse(route.notBefore));
     if(!Number.isFinite(time)||time<routeCutover||time>clock()){view.skipped++;continue;}
     if(!id(message?.id)){view.rejected++;continue;}
     const k=key(binding,platform,message.id),existing=state.records[k];
     const actor=author(route,platform,message);
     if(!actor){if(existing&&['confirmed','issued'].includes(existing.status)){existing.status='held';existing.error='Source author differs after publication';persist(state);}view.skipped++;continue;}
     const sourceHash=sourceFingerprint(message,existing?(existing.sourceHashVersion??1):(platform==='zoom'?4:3),platform);
     if(existing){
      if(existing.sourceHash!==sourceHash){
       if(['confirmed','issued'].includes(existing.status)){existing.status='held';existing.error='Source changed after publication';persist(state);}
       continue;
      }
      // A known issued ID can become visible to the recipient after its POST.
      // Recheck only that exact ID, never publish again or adopt an unknown
      // pending outcome. Old v8 issued receipts already consumed one check.
      if(existing.status==='issued'&&verify&&!verificationSeen.has(k)){
       const attempts=existing.verificationAttempts??1;
       if(attempts>=FRESH_VERIFICATION_LIMIT)continue;
       let parentId=null;
       try{
        const parent=envelope(route,platform,message);parentId=mappedParent(state,binding,platform,parent);
        const sourceField=platform==='ms'?'teamsParent':'zoomParent',destinationField=platform==='ms'?'zoomParent':'teamsParent';
        if(existing[sourceField]!==undefined&&existing[sourceField]!==parent||existing[destinationField]!==undefined&&existing[destinationField]!==parentId)throw fail('Saved reply parent binding differs');
       }catch{existing.status='held';existing.error='Source binding requires review';persist(state);continue;}
       if(epoch!==generation)return clone(view);
       verificationSeen.add(k);existing.verificationAttempts=attempts+1;persist(state);
       try{
        const proof=await verify(clone(route),platform==='ms'?'zoom':'ms',existing.destinationId,clone(actor),clone(message),parentId);
        if(proof?.id!==existing.destinationId)throw fail('Destination verification differs');
        existing.status='confirmed';existing.confirmedAt=new Date(clock()).toISOString();delete existing.error;persist(state);view.sent++;
       }catch{
        if(persistFailed)throw fail('Fresh persistence failed');
        existing.error=existing.verificationAttempts>=FRESH_VERIFICATION_LIMIT?'Destination readback verification limit reached':'Destination readback requires review';persist(state);
       }
      }
      continue;
     }
     // Primary author filtering is the first echo boundary; the persisted new
     // destination IDs provide a second boundary without old queue inspection.
     if(Object.values(state.records).some(r=>r.routeHash===binding&&r.platform!==platform&&r.destinationId===message.id)){view.skipped++;continue;}
     if(Object.keys(state.records).length>=FRESH_CAPACITY){view.error='Fresh receipt capacity reached';continue;}
     const record={status:'preparing',routeHash:binding,platform,sourceId:message.id,sourceHash,sourceHashVersion:platform==='zoom'?4:3,sourceTime:time,createdAt:new Date(clock()).toISOString()};state.records[k]=record;persist(state);
     let payload,parentId=null;
     try{
      const parent=envelope(route,platform,message);parentId=mappedParent(state,binding,platform,parent);
      record.teamsParent=platform==='ms'?parent:parentId;record.zoomParent=platform==='zoom'?parent:parentId;
      payload=clone(await prepare(clone(route),platform,clone(message),clone(actor)));
      if(!payload||typeof payload!=='object')throw fail('Preparation produced no supported payload');
      if(Object.hasOwn(payload,'freshMediaReview')){
       const media=clone(payload.freshMediaReview);delete payload.freshMediaReview;
       const contact=zoomContact(route);
       const textHash=jsonHash({message:typeof message.message==='string'?message.message:'',rich_text:Array.isArray(message.rich_text)?message.rich_text:[]});
       if(platform!=='zoom'||!['dm','channel'].includes(route.kind)||!validMediaReview(media)||media.sourceId!==message.id||media.actorZoomId!==actor.zoomUserId||media.contactZoomId!==contact.zoomUserId||media.sourceTextHash!==textHash||media.payloadHash!==jsonHash(payload)||!partialReferencePayload(payload,message))throw fail('Unverified media receipt differs from its source or payload');
       record.mediaReview=media;
      }
      if(epoch!==generation)throw fail('Fresh forwarding stopped');
     }catch{record.status='held';record.error='Source preparation held';persist(state);continue;}
     // Preparation may contain provider reads. Its failures are per source;
     // only the durable intent below permits this one exact publication.
     payload=wire(payload);
     record.status='pending';record.requestHash=releaseBodyHash({route:physical(route),platform:platform==='ms'?'zoom':'ms',payload,parentId});persist(state);
     try{
      const destination=platform==='ms'?'zoom':'ms';
      const result=clone(await send(clone(route),destination,clone(payload),clone(actor),parentId));
      if(!id(result?.id))throw fail('Destination returned no message ID');
      record.status='issued';record.destinationId=result.id;record.verificationAttempts=0;persist(state);
      if(verify){verificationSeen.add(k);record.verificationAttempts=1;persist(state);const proof=await verify(clone(route),destination,result.id,clone(actor),clone(message),parentId);if(proof?.id!==result.id)throw fail('Destination verification differs');}
      record.status='confirmed';record.confirmedAt=new Date(clock()).toISOString();persist(state);view.sent++;
     }catch{if(persistFailed)throw fail('Fresh persistence failed');record.error=record.status==='pending'?'Destination outcome uncertain':'Destination readback requires review';persist(state);}
    }
   }
   summary(state);return clone(view);
  }catch{view.error='Fresh forwarding requires review';return clone(view);}
  finally{view.busy=false;busy=false;view.lastPoll=new Date(clock()).toISOString();}
 }
 async function start(){
  if(timer)return clone(view);
  const policy=policyValue(clone(read(FRESH_POLICY,{version:1,enabled:false})));view.enabled=policy.enabled;
  if(!policy.enabled)return clone(view);
  timer=setIntervalFn(()=>{void poll();},intervalMs);timer?.unref?.();view.running=true;await poll();return clone(view);
 }
 function stop(){generation++;if(timer!==null)clearIntervalFn(timer);timer=null;view.running=false;}
 return {poll,start,stop,status:()=>clone(view)};
}
