// Explicit pilot message runtime. Legacy queues/workers remain inaccessible.
import crypto from 'node:crypto';
import {createFreshForwarder} from './fresh-forwarder.js';
import {createChannelIO} from './channel-io.js';
import {createDmZoomPreparation} from './dm-zoom-preparation.js';
import {createDmTeamsPreparation} from './dm-teams-preparation.js';
import {repositoryUrl,extractCloudReferences} from './cloud-references.js';
import {createCredentialRenewer} from './renew-credentials.js';
import {createFreshAuxiliary} from './fresh-auxiliary.js';
import {giphyUrl} from './giphy.js';
import {createFreshGifUpload,teamsGiphyUrls} from './fresh-gif-upload.js';
import {createFreshGifDirect} from './fresh-gif-direct.js';
import {createFreshOfficePreview} from './fresh-office-preview.js';
import {createFreshNativeFiles,nativeFileCandidate} from './fresh-native-files.js';

import {deployment,zoomPrimary,teamsPrimary} from './deployment.js';
const ZOOM_PRIMARY_MS=zoomPrimary.microsoftEmail,TEAMS_PRIMARY_MS=teamsPrimary.microsoftEmail,ZOOM_PRIMARY_ZOOM=zoomPrimary.zoomEmail,TEAMS_PRIMARY_ZOOM=teamsPrimary.zoomEmail;
const hash=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const snapshot=structuredClone;
const requireValue=(value,message)=>{if(!value)throw Error(message);};
const sourceTime=m=>{const n=Number(m.timestamp);return Number.isFinite(n)&&n>0?(n<1e12?n*1000:n):Date.parse(m.createdDateTime||m.date_time||'');};
const collection=r=>r.kind==='dm'?'/chats/'+encodeURIComponent(r.teams.chatId)+'/messages':'/teams/'+encodeURIComponent(r.teams.teamId)+'/channels/'+encodeURIComponent(r.teams.channelId)+'/messages';
const sourceEmail=(r,platform)=>r.sourceUsers?.[platform]||(platform==='ms'?TEAMS_PRIMARY_MS:ZOOM_PRIMARY_ZOOM);
const author=(r,platform)=>r.participants.find(p=>platform==='ms'?p.microsoftEmail===sourceEmail(r,platform):p.zoomEmail===sourceEmail(r,platform));
const other=(r,actor)=>r.participants.find(p=>p.microsoftEmail!==actor.microsoftEmail);
const cutover=(p,r)=>Math.max(Date.parse(p.cutover),r.notBefore?Date.parse(r.notBefore):0);
function approvedChannelGiphy(media,message,payload){
 requireValue(Array.isArray(media)&&media.length>0&&media.length<=6&&new Set(media).size===media.length,'Unsupported prepared media');
 requireValue(['giphy_file','gif_file','file_and_text','others','other','Other','Others'].includes(message.message_type),'Unverified Giphy source type');
 requireValue((message.files===undefined||Array.isArray(message.files))&&(message.giphy_information===undefined||Array.isArray(message.giphy_information)),'Malformed Giphy source metadata');
 const files=message.files||[],knownFile=file=>file&&typeof file==='object'&&!Array.isArray(file)&&(giphyUrl(file.download_url)||repositoryUrl(file.download_url));
 requireValue(files.every(knownFile),'Unresolved Giphy companion file metadata');
 if(['file_id','file_name','file_size','digest','download_url'].some(field=>message[field]!==undefined&&message[field]!==null)){
  const direct=giphyUrl(message.download_url)||repositoryUrl(message.download_url),aliases=files.filter(file=>typeof message.file_id==='string'&&message.file_id&&(file.file_id||file.id)===message.file_id);
  requireValue(direct||message.download_url==null&&aliases.length===1&&['file_name','file_size','digest'].every(field=>message[field]==null||aliases[0][field]!=null&&String(message[field])===String(aliases[0][field])),'Unbound scalar Giphy companion file metadata');
 }
 for(const field of ['attachments','attachment','file_ids','images','file','bot_message','interactive_cards'])requireValue(message[field]===undefined||message[field]===null||Array.isArray(message[field])&&message[field].length===0,'Additional Giphy source media is unsupported');
 const gifs=message.giphy_information||[];
 requireValue(gifs.every(gif=>giphyUrl(gif?.giphy_download_url)),'Unresolved Giphy source media');
 const approved=new Set([message.download_url,...(message.files||[]).map(file=>file?.download_url),...gifs.map(gif=>gif.giphy_download_url)].map(giphyUrl).filter(Boolean));
 requireValue(approved.size===media.length&&media.every(url=>typeof url==='string'&&giphyUrl(url)===url&&approved.has(url)),'Prepared Giphy does not bind its source');
 const escape=value=>value.replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#x27;'}[char])),encoded=new Set(media.map(escape));
 requireValue(payload.body?.contentType==='html'&&typeof payload.body.content==='string','Invalid Giphy message body');
 const images=[...payload.body.content.matchAll(/<img\b[^>]*>/gi)].map(match=>match[0]),expectedImages=new Set([...encoded].map(url=>'<img src="'+url+'" alt="GIF">'));
 requireValue(images.length===encoded.size&&images.every(tag=>expectedImages.has(tag))&&[...encoded].every(url=>payload.body.content.includes('<a href="'+url+'">View GIF</a>')),'Giphy presentation does not bind approved media');
}
export function createFreshService({read,save,fetcher=fetch,convert,clock=Date.now,assertion,clientId,tenantId,zoom,setIntervalFn,clearIntervalFn,nativeJPEGDecoder}){
 requireValue([read,save,fetcher,convert,clock].every(f=>typeof f==='function'),'Explicit fresh-service dependencies are required');
 const prepared=new Map(),renewing=new Map();let renewalTail=Promise.resolve();
 const serializeRenewal=callback=>{const task=renewalTail.then(callback);renewalTail=task.catch(()=>{});return task;};
 const nativeFiles=deployment.features.localFiles?createFreshNativeFiles({read,save,fetcher,convert,clock,...(nativeJPEGDecoder?{decodeJPEG:nativeJPEGDecoder}:{}),assertSource:(r,s,a)=>sourceValid(r,'zoom',s,a),user:async(platform,email)=>{await credential(platform,email);return snapshot(Object.values(read(platform==='ms'?'users':'zoom-users',{})).find(u=>(u.userPrincipalName||u.email)?.toLowerCase()===email));}}):{prepare:async()=>null};
 const officePreviews=createFreshOfficePreview({read,save,fetcher,clock,assertSource:(r,s,a)=>sourceValid(r,'ms',s,a),user:async email=>{await credential('zoom',email);return snapshot(Object.values(read('zoom-users',{})).find(u=>u.email?.toLowerCase()===email));},resolve:async(email,url)=>{requireValue(repositoryUrl(url)&&[ZOOM_PRIMARY_MS,TEAMS_PRIMARY_MS].includes(email),'Invalid preview repository reference');return request('ms',email,'/shares/u!'+Buffer.from(url).toString('base64url')+'/driveItem');},thumbnails:async(email,driveId,itemId)=>request('ms',email,'/drives/'+encodeURIComponent(driveId)+'/items/'+encodeURIComponent(itemId)+'/thumbnails?$select=large')});
 const gifDirect=createFreshGifDirect({read,save,fetcher,clock,assertSource:(r,s,a)=>sourceValid(r,'ms',s,a),user:async email=>{await credential('zoom',email);return snapshot(Object.values(read('zoom-users',{})).find(u=>u.email?.toLowerCase()===email));}});
 const gifUploads=createFreshGifUpload({read,save,fetcher,clock,assertSource:(r,s,a)=>sourceValid(r,'ms',s,a),user:async email=>{await credential('zoom',email);return snapshot(Object.values(read('zoom-users',{})).find(u=>u.email?.toLowerCase()===email));}});
 function policy(){
  const p=snapshot(read('fresh-forwarding-policy',null));requireValue(p?.version===1&&p.enabled===true&&Number.isFinite(Date.parse(p.cutover))&&Date.parse(p.cutover)<=clock(),'Fresh forwarding is not explicitly enabled');
  requireValue(Array.isArray(p.routes)&&p.routes.length>0&&p.routes.length<=20,'Exact pilot routes are required');
  const routeIds=new Set();for(const r of p.routes){requireValue(typeof r.id==='string'&&!routeIds.has(r.id)&&['dm','channel'].includes(r.kind),'Invalid pilot route');routeIds.add(r.id);
   requireValue((r.kind==='dm'?typeof r.teams?.chatId==='string':typeof r.teams?.teamId==='string'&&typeof r.teams?.channelId==='string'&&typeof r.zoom?.channelId==='string')&&Array.isArray(r.participants)&&r.participants.length===2,'Incomplete pilot route');
   requireValue([ZOOM_PRIMARY_MS,TEAMS_PRIMARY_MS].every(email=>r.participants.filter(p=>p.microsoftEmail===email&&p.zoomEmail===(email===ZOOM_PRIMARY_MS?ZOOM_PRIMARY_ZOOM:TEAMS_PRIMARY_ZOOM)&&typeof p.teamsUserId==='string'&&p.teamsUserId&&typeof p.zoomUserId==='string'&&p.zoomUserId).length===1)&&new Set(r.participants.map(p=>p.teamsUserId)).size===2&&new Set(r.participants.map(p=>p.zoomUserId)).size===2,'Pilot identities are not exact');
   requireValue(!r.sourceUsers||Object.keys(r.sourceUsers).length===2&&[ZOOM_PRIMARY_MS,TEAMS_PRIMARY_MS].includes(r.sourceUsers.ms)&&[ZOOM_PRIMARY_ZOOM,TEAMS_PRIMARY_ZOOM].includes(r.sourceUsers.zoom)&&r.participants.find(p=>p.microsoftEmail===r.sourceUsers.ms)?.zoomEmail!==r.sourceUsers.zoom,'Primary pilot sources must be complementary');
   requireValue(!r.notBefore||Number.isFinite(Date.parse(r.notBefore))&&Date.parse(r.notBefore)>=Date.parse(p.cutover)&&Date.parse(r.notBefore)<=clock(),'Invalid route arming time');
   if(r.kind==='dm'){const contact=other(r,author(r,'zoom'));requireValue([contact.zoomEmail,contact.zoomUserId].includes(r.zoom.contact),'DM contact does not match the armed source');}
  }return p;
 }
 function routeCurrent(route){const p=policy(),r=p.routes.find(v=>v.id===route.id);requireValue(r&&hash(r)===hash(route),'Pilot route changed');return p;}
 async function credential(platform,email){
  requireValue((platform==='ms'?[ZOOM_PRIMARY_MS,TEAMS_PRIMARY_MS]:[ZOOM_PRIMARY_ZOOM,TEAMS_PRIMARY_ZOOM]).includes(email)&&['ms','zoom'].includes(platform),'Unknown pilot credential');
  const name=platform==='ms'?'users':'zoom-users';const find=()=>Object.values(read(name,{})).filter(v=>(v.userPrincipalName||v.email)?.toLowerCase()===email);
  let matches=find();requireValue(matches.length===1,'Pilot account enrollment is ambiguous or missing');let u=matches[0];
  if(!Number.isFinite(u.expiresAt)||u.expiresAt<clock()+120000){
   const key=platform+':'+email;if(!renewing.has(key))renewing.set(key,serializeRenewal(async()=>{
    policy();const ledger=read('fresh-credential-state',{version:1,attempts:{}});requireValue(!Object.values(ledger.attempts).some(v=>v.status==='pending'),'Credential renewal outcome requires review');
    const quarantine=read('fresh-credential-quarantine',[]);requireValue(Array.isArray(quarantine)&&quarantine.length<=4&&quarantine.every(e=>['ms','zoom'].includes(e.platform)&&(e.platform==='ms'?[ZOOM_PRIMARY_MS,TEAMS_PRIMARY_MS]:[ZOOM_PRIMARY_ZOOM,TEAMS_PRIMARY_ZOOM]).includes(e.email)),'Credential quarantine requires review before renewal');
    ledger.attempts[key]={status:'pending',at:new Date(clock()).toISOString()};save('fresh-credential-state',ledger);
    const renewer=createCredentialRenewer({read,save,fetcher,clock,microsoft:{clientId,tenantId,assertion},zoom,quarantine:record=>{const entries=read('fresh-credential-quarantine',[]);requireValue(Array.isArray(entries)&&entries.length<=4&&entries.every(e=>['ms','zoom'].includes(e.platform)&&(e.platform==='ms'?[ZOOM_PRIMARY_MS,TEAMS_PRIMARY_MS]:[ZOOM_PRIMARY_ZOOM,TEAMS_PRIMARY_ZOOM]).includes(e.email)),'Credential quarantine requires review');save('fresh-credential-quarantine',[...entries.filter(e=>e.platform!==record.platform||e.email!==record.email),record]);}});
    const result=await renewer.renew({platform,email});ledger.attempts[key]={status:'confirmed',at:new Date(clock()).toISOString(),expiresAt:result.expiresAt};save('fresh-credential-state',ledger);
   }).finally(()=>renewing.delete(key)));await renewing.get(key);matches=find();u=matches[0];
  }
  const enrolled=policy().routes.flatMap(r=>r.participants).find(p=>platform==='ms'?p.microsoftEmail===email:p.zoomEmail===email);
  requireValue(u&&u.id===(platform==='ms'?enrolled?.teamsUserId:enrolled?.zoomUserId)&&typeof u.tokens?.access_token==='string'&&u.expiresAt>clock()+60000,'Pilot credential identity or expiry differs');return u.tokens.access_token;
 }
 async function request(platform,email,path,body,beforeFetch,methodOverride,extraHeaders={}){
  const method=methodOverride||(body===undefined?'GET':'POST');requireValue(path.startsWith('/')&&!path.startsWith('//')&&!/[\r\n\\]/.test(path),'Invalid provider path');
  const frozen=body===undefined?undefined:snapshot(body),token=await credential(platform,email);policy();if(beforeFetch)beforeFetch();
  const r=await fetcher((platform==='ms'?'https://graph.microsoft.com/v1.0':'https://api.zoom.us/v2')+path,{method,headers:{...extraHeaders,Authorization:'Bearer '+token,...(frozen?{'Content-Type':'application/json'}:{})},body:frozen?JSON.stringify(frozen):undefined,redirect:'error',signal:AbortSignal.timeout(20000)});
  requireValue(r.ok,platform+' '+method+' HTTP '+r.status);if(r.status===204||r.body===null)return {};let size=0;const chunks=[];for await(const b of r.body){size+=b.length;requireValue(size<=4*1024*1024,'Provider response exceeded the limit');chunks.push(b);}try{return size?JSON.parse(Buffer.concat(chunks).toString()):{};}catch{throw Error('Malformed provider JSON');}
 }
 async function list(route,platform){
  const p=routeCurrent(route),a=author(route,platform);let result;
  if(platform==='ms'){
   result=await request('ms',a.microsoftEmail,collection(route)+'?$top=50'+(route.kind==='channel'?'&$expand=replies':''));requireValue(Array.isArray(result.value),'Teams message list is invalid');
   // Inspect creation timestamps before any attachment hydration/preparation.
   return result.value.flatMap(m=>[m,...(Array.isArray(m.replies)?m.replies.map(reply=>({...reply,replyToId:reply.replyToId||m.id})):[])]).filter(m=>sourceTime(m)>=cutover(p,route));
  }
  const q=new URLSearchParams({...(route.kind==='channel'?{to_channel:route.zoom.channelId}:{to_contact:other(route,a).zoomEmail}),page_size:'100',need_rich_text:'true',need_attachment:'true',need_main_message:'true',from:new Date(cutover(p,route)).toISOString().replace(/\.\d{3}Z$/,'Z'),to:new Date(clock()).toISOString().replace(/\.\d{3}Z$/,'Z')});
  const messages=[];let pageToken='';
  for(let page=0;page<50;page++){
   const query=new URLSearchParams(q);if(pageToken)query.set('next_page_token',pageToken);
   result=await request('zoom',a.zoomEmail,'/chat/users/me/messages?'+query);requireValue(Array.isArray(result.messages),'Zoom message list is invalid');messages.push(...result.messages.filter(m=>sourceTime(m)>=cutover(p,route)));pageToken=result.next_page_token||'';
   if(!pageToken)return messages;
  }
  throw Error('Fresh Zoom scan capacity reached; review required');
 }
 function sourceValid(route,platform,message,actor){
  const p=routeCurrent(route),expected=author(route,platform);requireValue(hash(actor)===hash(expected)&&sourceTime(message)>=cutover(p,route)&&sourceTime(message)<=clock()+5000,'Source is not fresh on its primary platform');
  requireValue(typeof message.id==='string'&&message.id,'Source ID missing');
  if(platform==='ms'){
   requireValue(message.from?.user?.id===actor.teamsUserId&&!message.deletedDateTime,'Unexpected Teams author');const c=message.channelIdentity;if(route.kind==='channel'&&c)requireValue(c.teamId===route.teams.teamId&&c.channelId===route.teams.channelId,'Wrong Teams channel');
  }else{
   const ids=[message.sender_id,message.sender_user_id].filter(v=>v!==undefined&&v!==null),aliases=[message.sender,message.sender_email].filter(v=>v!==undefined&&v!==null&&v!=='');requireValue(!ids.some(v=>v!==actor.zoomUserId)&&!aliases.some(v=>v!==actor.zoomUserId&&String(v).toLowerCase()!==actor.zoomEmail)&&(ids.length||aliases.length),'Unexpected Zoom author');
   if(route.kind==='channel')requireValue(!message.to_contact&&(!message.channel_id||message.channel_id===route.zoom.channelId)&&(!message.to_channel||message.to_channel===route.zoom.channelId),'Wrong Zoom channel');
   else {const contact=other(route,actor);requireValue(!message.channel_id&&!message.to_channel&&(!message.to_contact||[contact.zoomEmail,contact.zoomUserId].includes(message.to_contact)),'Wrong Zoom DM');}
  }
 }
 function directGifEnvelope(message,route,parentId){const parent=message.reply_main_message_id===message.id?null:message.reply_main_message_id||null;requireValue(parent===parentId,'Direct GIF parent differs');if(route.kind==='channel')requireValue(!message.to_contact&&(!message.channel_id||message.channel_id===route.zoom.channelId)&&(!message.to_channel||message.to_channel===route.zoom.channelId),'Direct GIF channel differs');else requireValue(!message.channel_id&&!message.to_channel&&(!message.to_contact||route.participants.some(p=>[p.zoomUserId,p.zoomEmail].includes(message.to_contact))),'Direct GIF DM differs');}
 function directGifCaption(message){const {media=[],...converted}=convert('teams',message),urls=teamsGiphyUrls(message);if(!Array.isArray(media)||media.length!==1||urls.length!==1)return null;requireValue(media[0]?.url===urls[0]&&Object.keys(converted).every(k=>['message','rich_text'].includes(k))&&typeof converted.message==='string','Direct GIF conversion differs from source');const captionRequired=Boolean(converted.message.trim());return {captionRequired,payload:{...converted,message:captionRequired?converted.message+'\nGIF follows. If it is missing, open: '+urls[0]:'GIF'}};}
 async function prepare(route,platform,message,actor){
  route=snapshot(route);message=snapshot(message);actor=snapshot(actor);sourceValid(route,platform,message,actor);
  const refs=extractCloudReferences(message,platform),urls=new Set(refs.map(v=>v.url)),hydrated=new Map();
  const api=async(p,email,path,body)=>{requireValue(body===undefined,'Preparation cannot mutate providers');routeCurrent(route);
   if(p==='ms'){const m=path.match(/^\/shares\/u!([A-Za-z0-9_-]+)\/driveItem$/);requireValue(m&&urls.has(Buffer.from(m[1],'base64url').toString())&&[ZOOM_PRIMARY_MS,TEAMS_PRIMARY_MS].includes(email),'Metadata read is outside source references');return request(p,email,path);}
   const expected='/chat/users/me/messages/'+encodeURIComponent(message.id)+'?'+new URLSearchParams(route.kind==='channel'?{to_channel:route.zoom.channelId}:{to_contact:other(route,actor).zoomEmail});requireValue(p==='zoom'&&email===actor.zoomEmail&&path===expected,'Zoom hydration is outside the exact fresh source');if(!hydrated.has(path))hydrated.set(path,await request(p,email,path));return snapshot(hydrated.get(path));
  };
  const fileBridge={resolve:(email,url)=>{requireValue(repositoryUrl(url)&&urls.has(url),'Unexpected repository reference');return api('ms',email,'/shares/u!'+Buffer.from(url).toString('base64url')+'/driveItem');},downloadZoom:async()=>{throw Error('Local Zoom file requires the separately reviewed binary-transfer path');},uploadMicrosoft:async()=>{throw Error('File upload and sharing mutations remain disabled');}};
  let payload,mediaReview=null,directGif=null,officePreview=null,nativeFile=null;
  if(platform==='zoom'&&!refs.length&&nativeFileCandidate(message)){const result=await nativeFiles.prepare({route,actor,source:message},()=>api('zoom',actor.zoomEmail,'/chat/users/me/messages/'+encodeURIComponent(message.id)+'?'+new URLSearchParams(route.kind==='channel'?{to_channel:route.zoom.channelId}:{to_contact:other(route,actor).zoomEmail})));if(result){payload=result.payload;nativeFile=result.proof;}}
  if(platform==='ms'){
   if(deployment.features.gifs&&!refs.length&&teamsGiphyUrls(message).length){const caption=directGifCaption(message);if(caption)directGif=await gifDirect.prepare({route,actor,source:message},caption.payload,caption.captionRequired);if(directGif)payload=caption.payload;}
   // Mixed references/multiple GIFs and missing direct permission retain a URL
   // fallback; preparation never publishes or creates an unused generic file.
   const uploadGif=async(email)=>{requireValue(email===actor.zoomEmail,'GIF upload actor differs');return null;};
   if(!payload){if(route.kind==='dm')payload=await createDmTeamsPreparation({convert,fileBridge,uploadGif}).prepare(message,{storageSender:actor.microsoftEmail,storageRecipient:other(route,actor).microsoftEmail,zoomSender:actor.zoomEmail});
   else payload=await createChannelIO({api,read:()=>{throw Error('Legacy queue read denied');},save:()=>{throw Error('Legacy queue write denied');},convert,fileBridge,uploadGif}).prepareTeams(message,actor,route);}
  }else if(nativeFile){/* Exact source-bound native file payload; no legacy preparation. */}else if(route.kind==='dm'){
   const contact=other(route,actor);const result=await createDmZoomPreparation({api,convert,fileBridge,fileTransfersReady:()=>false}).prepareComponents(message,{actor:{id:actor.zoomUserId,email:actor.zoomEmail},contact:{id:contact.zoomUserId,email:contact.zoomEmail},storageSender:actor.microsoftEmail,storageRecipient:contact.microsoftEmail,referenceSender:actor.microsoftEmail});payload=result.payload;
   if(result.phase==='text-media-unverified'){const pending=result.pendingMedia;requireValue(pending?.sourceId===message.id&&pending.actorZoomId===actor.zoomUserId&&pending.contactZoomId===contact.zoomUserId&&pending.payloadHash===hash(payload),'Unverified media does not bind the exact text payload');mediaReview=snapshot(pending);}
   else requireValue(result.phase==='complete','Unknown DM preparation phase');
  }else {
   const explicitMedia=message.file_id||message.file_name||message.download_url||(message.files?.length)||(message.giphy_information?.length);
   const promisedMedia=/file|image|picture|video|audio|gif|giphy|others?/i.test(message.message_type||'')||/^.+ sent you a file$/i.test(message.message||'');
   if(promisedMedia&&!explicitMedia&&!refs.length){
    requireValue(message.message_type==='file_and_text'&&typeof message.message==='string'&&message.message.trim()&&!/^.+ sent you a file$/i.test(message.message),'Channel attachment metadata is unresolved');
    payload={body:convert('zoom',message).body};
    mediaReview={sourceId:message.id,actorZoomId:actor.zoomUserId,contactZoomId:other(route,actor).zoomUserId,sourceType:'file_and_text',sourceTextHash:hash({message:message.message,rich_text:message.rich_text||[]}),payloadHash:hash(payload)};
   }else payload=await createChannelIO({api,read:()=>{throw Error('Legacy queue read denied');},save:()=>{throw Error('Legacy queue write denied');},convert,fileBridge,uploadGif:async()=>null}).prepareZoom(message,actor,route);
  }
  if(deployment.features.officePreviews&&platform==='ms'&&refs.length&&payload){const preview=await officePreviews.prepare({route,actor,source:message},payload);if(preview){payload=preview.payload;officePreview=preview.proof;}}
  requireValue(payload&&typeof payload==='object','Source produced no message payload');const {media,...publicPayload}=payload;
  const channelGiphy=platform==='zoom'&&route.kind==='channel'&&(message.giphy_information!==undefined&&(!Array.isArray(message.giphy_information)||message.giphy_information.length>0)||giphyUrl(message.download_url)||(Array.isArray(message.files)&&message.files.some(file=>giphyUrl(file?.download_url))));
  if(channelGiphy||media&&(!Array.isArray(media)||media.length)){requireValue(platform==='zoom'&&route.kind==='channel','Unsupported prepared media');approvedChannelGiphy(media,message,publicPayload);}
  const gifReceipt=platform==='ms'&&Object.hasOwn(publicPayload,'file_ids')?gifUploads.receipt({route,actor,source:message}):null;
  if(Object.hasOwn(publicPayload,'file_ids'))requireValue(gifReceipt&&Array.isArray(publicPayload.file_ids)&&publicPayload.file_ids.length===1&&publicPayload.file_ids[0]===gifReceipt.fileId,'Native GIF IDs lack exact upload proof');
  const frozen=snapshot(publicPayload),key=hash([route.id,platform,actor.zoomUserId,frozen]);requireValue(prepared.size<100,'Prepared message capacity reached');prepared.set(key,{route,platform,actor,message,payload:frozen,urls:[...urls],gifReceipt,directGif,officePreview,nativeFile});return {...snapshot(frozen),...(mediaReview?{freshMediaReview:mediaReview}:{})};
 }
 async function send(route,destination,payload,actor,parentId=null){
  const source=destination==='ms'?'zoom':'ms',frozen=snapshot(payload),key=hash([route.id,source,actor.zoomUserId,frozen]),proof=prepared.get(key);requireValue(proof&&hash(route)===hash(proof.route)&&hash(actor)===hash(proof.actor),'A verified fresh source preparation is required');prepared.delete(key);route=snapshot(proof.route);actor=snapshot(proof.actor);sourceValid(route,source,proof.message,actor);
  if(destination==='ms'&&proof.nativeFile){requireValue(!proof.urls.length&&Object.keys(frozen).every(k=>['body','freshNativeFile'].includes(k))&&frozen.body?.contentType==='html'&&frozen.freshNativeFile?.sourceId===proof.message.id&&frozen.freshNativeFile.sha256===proof.nativeFile.sha256,'Unexpected native Teams payload');return nativeFiles.publish({route,actor,source:proof.message},frozen,parentId,published=>request('ms',actor.microsoftEmail,collection(route)+(parentId?'/'+encodeURIComponent(parentId)+'/replies':''),published,()=>sourceValid(route,source,proof.message,actor)));}
  if(destination==='ms'){
   requireValue(Object.keys(frozen).every(k=>['body','attachments'].includes(k))&&frozen.body?.contentType==='html'&&typeof frozen.body.content==='string','Unexpected Teams payload');
   for(const a of frozen.attachments||[])requireValue(a.contentType==='reference'&&proof.urls.includes(a.contentUrl)&&typeof a.name==='string','Unexpected Teams file reference');
   for(const m of frozen.body.content.matchAll(/<img\b[^>]*\bsrc="([^"]*)"/gi)){const u=new URL(m[1]);requireValue(u.protocol==='https:'&&/^media\d*\.giphy\.com$/.test(u.hostname),'Unapproved inline image');}
   return request('ms',actor.microsoftEmail,collection(route)+(parentId?'/'+encodeURIComponent(parentId)+'/replies':''),frozen,()=>sourceValid(route,source,proof.message,actor));
  }
  if(proof.officePreview){requireValue(proof.urls.length&&Object.keys(frozen).every(k=>['message','rich_text'].includes(k)),'Unexpected Office preview payload');return officePreviews.send({route,actor,source:proof.message},frozen,parentId,link=>request('zoom',actor.zoomEmail,'/chat/users/me/messages',{...link,...(route.kind==='channel'?{to_channel:route.zoom.channelId}:{to_contact:other(route,actor).zoomEmail}),...(parentId?{reply_main_message_id:parentId}:{})},()=>sourceValid(route,source,proof.message,actor)));}
  if(proof.directGif){requireValue(!proof.urls.length&&Object.keys(frozen).every(k=>['message','rich_text'].includes(k)),'Unexpected direct GIF payload');return gifDirect.send({route,actor,source:proof.message},frozen,parentId,caption=>request('zoom',actor.zoomEmail,'/chat/users/me/messages',{...caption,...(route.kind==='channel'?{to_channel:route.zoom.channelId}:{to_contact:other(route,actor).zoomEmail}),...(parentId?{reply_main_message_id:parentId}:{})},()=>sourceValid(route,source,proof.message,actor)));}
  if(Object.hasOwn(frozen,'file_ids')){const receipt=gifUploads.receipt({route,actor,source:proof.message});requireValue(proof.gifReceipt&&receipt&&receipt.fileId===proof.gifReceipt.fileId&&Array.isArray(frozen.file_ids)&&frozen.file_ids.length===1&&frozen.file_ids[0]===receipt.fileId&&!proof.urls.length,'Native GIF publication lacks source-bound upload receipt');}
  requireValue(Object.keys(frozen).every(k=>['message','rich_text','file_ids'].includes(k))&&typeof frozen.message==='string','Unexpected Zoom payload');
  const body={...frozen,...(route.kind==='channel'?{to_channel:route.zoom.channelId}:{to_contact:other(route,actor).zoomEmail}),...(parentId?{reply_main_message_id:parentId}:{})};return request('zoom',actor.zoomEmail,'/chat/users/me/messages',body,()=>sourceValid(route,source,proof.message,actor));
 }
 async function verify(route,destination,id,actor,source,parentId=null){
  routeCurrent(route);const recipient=route.participants.find(p=>p.microsoftEmail!==actor.microsoftEmail);let message;
  if(destination==='ms')message=await request('ms',recipient.microsoftEmail,collection(route)+(parentId?'/'+encodeURIComponent(parentId)+'/replies':'')+'/'+encodeURIComponent(id));
  else message=await request('zoom',recipient.zoomEmail,'/chat/users/me/messages/'+encodeURIComponent(id)+'?'+new URLSearchParams(route.kind==='channel'?{to_channel:route.zoom.channelId}:{to_contact:actor.zoomEmail}));
  requireValue(message?.id===id,'Recipient readback ID differs');if(destination==='ms')requireValue(message.from?.user?.id===actor.teamsUserId,'Recipient readback author differs');else {const ids=[message.sender_id,message.sender_user_id].filter(v=>v!==undefined&&v!==null),aliases=[message.sender,message.sender_email].filter(v=>v!==undefined&&v!==null&&v!=='');requireValue(!ids.some(v=>v!==actor.zoomUserId)&&!aliases.some(v=>v!==actor.zoomUserId&&String(v).toLowerCase()!==actor.zoomEmail)&&(ids.length||aliases.length),'Recipient readback author differs');}
  if(destination==='ms'&&nativeFileCandidate(source)){const native=nativeFiles.receipt({route,actor,source});if(native)return nativeFiles.verify({route,actor,source},id,message,recipient,parentId);}
  if(destination==='zoom'&&extractCloudReferences(source,'teams').length){const preview=officePreviews.receipt({route,actor,source});if(preview){requireValue(preview.primaryId===id,'Office primary message differs');const readExact=async known=>{const value=known===id?message:await request('zoom',recipient.zoomEmail,'/chat/users/me/messages/'+encodeURIComponent(known)+'?'+new URLSearchParams(route.kind==='channel'?{to_channel:route.zoom.channelId}:{to_contact:actor.zoomEmail}));const ids=[value.sender_id,value.sender_user_id].filter(v=>v!=null),aliases=[value.sender,value.sender_email].filter(v=>v!=null&&v!=='');requireValue(value.id===known&&(ids.length||aliases.length)&&ids.every(v=>v===actor.zoomUserId)&&aliases.every(v=>v===actor.zoomUserId||String(v).toLowerCase()===actor.zoomEmail),'Office recipient author/message differs');directGifEnvelope(value,route,parentId);return value;};
   for(const image of preview.images){const value=await readExact(image.messageId),files=[...(value.files||[]),...(value.file_id?[{file_id:value.file_id,file_name:value.file_name,file_size:value.file_size}]:[])],ids=new Set(files.map(f=>f?.file_id||f?.id));requireValue(value.message_type===(image.type==='png'?'png_image_file':'jpg_image_file')&&files.length>0&&ids.size===1&&[...ids].every(v=>typeof v==='string'&&v)&&files.every(f=>f.file_name===image.filename&&Number(f.file_size)===image.size),'Office recipient preview image differs');}
   message=await readExact(preview.linkId);requireValue(hash(message.message)===preview.textHash,'Office link/caption text differs');
  }}
  if(destination==='zoom'&&extractCloudReferences(source,'teams').length===0){const direct=gifDirect.receipt({route,actor,source});if(direct){
   requireValue(direct.messageId===id&&message.message_type==='gif_file','Recipient direct GIF identity/type differs');directGifEnvelope(message,route,parentId);
   const files=[...(message.files||[]),...(message.file_id?[{file_id:message.file_id,file_name:message.file_name,file_size:message.file_size}]:[])],ids=new Set(files.map(f=>f?.file_id||f?.id));requireValue(files.length>0&&ids.size===1&&[...ids].every(v=>typeof v==='string'&&v)&&files.every(f=>f.file_name===direct.name&&Number(f.file_size)===direct.size),'Recipient direct GIF file differs');
   if(direct.captionRequired){const caption=await request('zoom',recipient.zoomEmail,'/chat/users/me/messages/'+encodeURIComponent(direct.captionId)+'?'+new URLSearchParams(route.kind==='channel'?{to_channel:route.zoom.channelId}:{to_contact:actor.zoomEmail})),expected=directGifCaption(source),aliases=[caption.sender,caption.sender_email].filter(v=>v!==undefined&&v!==null&&v!==''),authors=[caption.sender_id,caption.sender_user_id].filter(v=>v!==undefined&&v!==null);requireValue(caption.id===direct.captionId&&expected&&hash(expected.payload)===direct.payloadHash&&caption.message===expected.payload.message&&(authors.length||aliases.length)&&authors.every(v=>v===actor.zoomUserId)&&aliases.every(v=>v===actor.zoomUserId||String(v).toLowerCase()===actor.zoomEmail),'Recipient GIF caption differs');directGifEnvelope(caption,route,parentId);}
   return {id};
  }}
  if(destination==='zoom'&&extractCloudReferences(source,'teams').length===0){const gif=gifUploads.receipt({route,actor,source});if(gif){const files=[...(message.files||[]),...(message.file_id?[{file_id:message.file_id,file_name:message.file_name,file_size:message.file_size}]:[])],ids=new Set(files.map(f=>f?.file_id||f?.id));requireValue(ids.size===1&&ids.has(gif.fileId)&&files.every(f=>(f.file_id||f.id)===gif.fileId&&(f.file_name===undefined||f.file_name==='giphy.gif')&&(f.file_size===undefined||Number(f.file_size)===gif.size)),'Recipient native GIF file differs from the uploaded source');}}
  const expected=extractCloudReferences(source,destination==='ms'?'zoom':'teams').map(r=>r.url).sort(),actual=extractCloudReferences(message,destination==='ms'?'teams':'zoom').map(r=>r.url).sort();
  if(expected.length||actual.length){
   requireValue(expected.length<=6&&actual.length<=6,'Recipient reference capacity exceeded');
   for(const value of [source,message]){
    requireValue((value.attachments===undefined||Array.isArray(value.attachments)&&value.attachments.length<=6&&value.attachments.every(a=>a?.contentType==='reference'&&repositoryUrl(a.contentUrl)))&&(value.files===undefined||Array.isArray(value.files)&&value.files.length<=6&&value.files.every(f=>repositoryUrl(f?.download_url)))&&(!value.download_url||repositoryUrl(value.download_url))&&(!value.file_id||repositoryUrl(value.download_url)||value.files?.some(f=>(f.file_id||f.id)===value.file_id&&repositoryUrl(f.download_url))),'Foreign or native attachment cannot enter cloud-reference verification');
   }
  }
  if(expected.length===actual.length&&expected.every((v,i)=>v===actual[i]))return {id};
  requireValue(expected.length>0&&actual.length>0,'Recipient file reference differs');
  // Graph may replace Doc.aspx sharing links with direct file URLs. Only
  // authenticated, read-only evidence under both pilot identities can equate
  // these aliases; a preserved original href plus its normalized card is one file.
  const identities=new Map();
  for(const url of new Set([...expected,...actual])){
   requireValue(repositoryUrl(url),'Unsupported repository reference alias');let identity;
   for(const person of [actor,recipient]){
    const item=await request('ms',person.microsoftEmail,'/shares/u!'+Buffer.from(url).toString('base64url')+'/driveItem');
    requireValue(typeof item?.id==='string'&&item.id.trim()&&typeof item.parentReference?.driveId==='string'&&item.parentReference.driveId.trim()&&!item.folder&&!item.deleted,'Reference alias lacks exact file and drive identity');
    const current=JSON.stringify([item.parentReference.driveId,item.id]);requireValue(identity===undefined||identity===current,'Pilot identities resolved different reference files');identity=current;
   }
   identities.set(url,identity);
  }
  const original=[...new Set(expected.map(url=>identities.get(url)))].sort(),received=[...new Set(actual.map(url=>identities.get(url)))].sort();
  requireValue(original.length===received.length&&original.every((v,i)=>v===received[i]),'Recipient file identity set differs');return {id};
 }
 const core=createFreshForwarder({read,save,list,prepare,send,verify,clock,setIntervalFn,clearIntervalFn}),aux=createFreshAuxiliary({read,save,request,clientId,clock,setIntervalFn,clearIntervalFn});
 const status=()=>({...core.status(),features:aux.status()});
 return {poll:async()=>{await core.poll();await aux.poll();return status();},start:async()=>{await core.start();await aux.start();return status();},stop:()=>{core.stop();aux.stop();},status};
}
