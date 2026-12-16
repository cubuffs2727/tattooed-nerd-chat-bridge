import crypto from 'node:crypto';
import {zoomMessageFiles,repositoryUrl,safeName,trustedDownload,MAX_FILE_BYTES} from './files.js';
import {extractCloudReferences,resolveCloudReference,appendZoomCloudReferences,teamsCloudReference} from './cloud-references.js';

export const channelPath=route=>'/teams/'+encodeURIComponent(route.teams.teamId)+'/channels/'+encodeURIComponent(route.teams.channelId);
export function normalizeZoom(message,parentId=null){
 const id=message.id||message.msg_id||message.message_id;
 if(!id)throw Error('Zoom channel message has no ID');
 const parent=message.reply_main_message_id||message.parent_msg_id||(message.is_reply?parentId:null)||null;
 return {...message,id:String(id),sender_id:message.sender_id||message.sender_user_id,send_member_id:message.send_member_id||message.sender_member_id,
  reply_main_message_id:parent&&String(parent)===String(id)?null:parent};
}
export function graphNext(value){
 if(!value)return null;
 const u=new URL(value,'https://graph.microsoft.com/v1.0');
 if(u.origin!=='https://graph.microsoft.com'||!u.pathname.startsWith('/v1.0/'))throw Error('Unexpected Graph pagination URL');
 return u.pathname.slice('/v1.0'.length)+u.search;
}
export function createChannelIO({api,user,read,save,convert,uploadGif,fileBridge,fetcher=fetch,clock=Date.now}){
 const hydrationCache=new Map();
 const parentHint=message=>['reply_main_message_id','parent_msg_id','is_reply'].some(key=>Object.prototype.hasOwnProperty.call(message,key));
 function zoomActor(route,message){
  const ids=[message.sender_id,message.sender_user_id,message.sender].filter(Boolean),emails=[message.sender_email,message.sender].filter(value=>typeof value==='string').map(value=>value.toLowerCase());
  const byId=route.participants.find(actor=>ids.includes(actor.zoomUserId)),byEmail=route.participants.find(actor=>emails.includes(actor.zoomEmail.toLowerCase()));
  if(byId&&byEmail&&byId!==byEmail||(message.sender_id||message.sender_user_id)&&!byId)return null;
  return byId||byEmail||null;
 }
 const completeFiles=files=>files.length>0&&files.every(file=>(file.file_id||file.id)&&typeof file.download_url==='string'&&file.download_url.length>0);
 const fileId=file=>typeof (file?.file_id||file?.id)==='string'?(file.file_id||file.id):null;
 const durableFileRefs=files=>{
  const refs=new Map();
  for(const file of files){const id=fileId(file);if(!id)continue;const previous=refs.get(id)||{file_id:id};if(!previous.file_name&&file.file_name)previous.file_name=file.file_name;if(previous.file_size===undefined){if(file.file_size!==undefined&&file.file_size!==null)previous.file_size=file.file_size;else if(file.length!==undefined)previous.file_size=file.length;}refs.set(id,previous);}
  return [...refs.values()];
 };
 function fileRefs(files){
  const refs=new Map();
  for(const file of files){
   const id=fileId(file);if(!id)continue;
   const rawSize=file.file_size??file.length,size=rawSize===undefined||rawSize===null||rawSize===''?null:Number(rawSize),name=file.file_name||null;
   if(size!==null&&(!Number.isFinite(size)||size<0))throw Error('Invalid Zoom file reference size');
   const previous=refs.get(id);
   if(previous&&(name&&previous.file_name&&name!==previous.file_name||size!==null&&previous.file_size!==null&&size!==previous.file_size))throw Error('Conflicting Zoom file reference metadata for '+id);
   refs.set(id,{file_id:id,file_name:name||previous?.file_name||null,file_size:size??previous?.file_size??null});
  }
  return [...refs.values()];
 }
 function checkFileRef(file,ref){
  if(ref.file_name&&file.file_name&&ref.file_name!==file.file_name)throw Error('Zoom file name does not match its source reference');
  if(ref.file_size!==null&&file.file_size!==undefined&&Number(file.file_size)!==ref.file_size)throw Error('Zoom file size does not match its source reference');
 }
 function hasAllFiles(files,refs){
  if(!completeFiles(files))return false;
  return refs.every(ref=>{const file=files.find(file=>fileId(file)===ref.file_id);if(!file)return false;checkFileRef(file,ref);return (!ref.file_name||!!file.file_name)&&(ref.file_size===null||file.file_size!==undefined);});
 }
 async function hydrateFileRefs(actor,files,refs){
  const out=[...files];
  for(const ref of refs){
   const index=out.findIndex(file=>fileId(file)===ref.file_id),existing=index>=0?out[index]:null;
   if(existing){checkFileRef(existing,ref);if(completeFiles([existing])&&(!ref.file_name||existing.file_name)&&(ref.file_size===null||existing.file_size!==undefined))continue;}
   const info=await api('zoom',actor.zoomEmail,'/chat/files/'+encodeURIComponent(ref.file_id));
   if(info.file_id!==ref.file_id)throw Error('Zoom file-info returned a different file ID');
   const size=Number(info.length),digest=typeof info.digest==='string'?info.digest.toLowerCase():'';
   if(!Number.isFinite(size)||size<0||typeof info.file_name!=='string'||!info.file_name)throw Error('Zoom file-info metadata is incomplete');
   if(!/^[a-f0-9]{64}$/.test(digest))throw Error('Zoom file-info did not provide a valid SHA-256 digest');
   if(!trustedDownload(info.download_url,'zoom'))throw Error('Zoom file-info returned an untrusted download URL');
   const file={...existing,file_id:ref.file_id,file_name:info.file_name,file_size:size,download_url:info.download_url,digest};
   checkFileRef(file,ref);
   if(index>=0)out[index]=file;else out.push(file);
  }
  return out;
 }
 function sourceTime(message){
  const timestamp=Number(message.timestamp);
  return Number.isFinite(timestamp)&&timestamp>0?(timestamp<1e12?timestamp*1000:timestamp):Date.parse(message.date_time||'');
 }
 async function hydrateZoomMessage(route,message,knownParent,expectation={}){
  const actor=zoomActor(route,message),channel=message.channel_id||message.to_channel,files=zoomMessageFiles(message);
  if(expectation.actorId&&actor?.zoomUserId!==expectation.actorId)throw Error('Zoom event and list disagree about the native author');
  if(expectation.parentId&&knownParent&&message.reply_main_message_id!==expectation.parentId)throw Error('Zoom event and list disagree about the thread parent');
  if(!actor||channel&&channel!==route.zoom.channelId||message.status==='Deleted'||message.deletedDateTime)return message;
  const refs=fileRefs([...files,...(expectation.refs||[])]);
  if(hasAllFiles(files,refs)&&!expectation.eventOnly||message.message_type==='plain_text_message'&&!files.length&&!expectation.files&&!expectation.eventOnly)return message;
  const key=JSON.stringify([route.id,route.zoom.channelId,message.id,actor.zoomUserId]),fingerprint=JSON.stringify([message,expectation]),cached=hydrationCache.get(key);
  let direct,cachedFiles=[];
  if(cached&&cached.fingerprint===fingerprint&&cached.expiresAt>clock()){direct=cached.direct;cachedFiles=cached.files||[];}
  else{
   // The normal list can omit files even for a real native image. Fetch only
   // each new mapped ambiguous source; never search across chats or infer by name.
   const raw=await api('zoom',route.zoom.readerEmail,'/chat/users/me/messages/'+encodeURIComponent(message.id)+'?'+new URLSearchParams({to_channel:route.zoom.channelId}));
   direct=normalizeZoom(raw);
   if(direct.id!==message.id)throw Error('Zoom hydration returned a different message ID');
   const directActor=zoomActor(route,direct),directChannel=direct.channel_id||direct.to_channel;
   if(!directActor||directActor.zoomUserId!==actor.zoomUserId)throw Error('Zoom hydration returned a different or unverified native author');
   if(directChannel&&directChannel!==route.zoom.channelId)throw Error('Zoom hydration returned a different channel');
   if(!parentHint(raw))direct.reply_main_message_id=message.reply_main_message_id||null;
   if(raw.is_reply===true&&!direct.reply_main_message_id&&String(raw.reply_main_message_id||raw.parent_msg_id||'')!==direct.id)throw Error('Zoom hydration did not supply the reply parent');
  }
  if(knownParent&&(direct.reply_main_message_id||null)!==(message.reply_main_message_id||null))throw Error('Zoom hydration returned a different thread parent');
  if(expectation.parentId&&direct.reply_main_message_id!==expectation.parentId)throw Error('Zoom hydration returned a different event thread parent');
  if(expectation.eventOnly){
   const created=sourceTime(direct),at=Number.isFinite(created)?created:expectation.sourceTime;
   if(!Number.isFinite(at)||at<expectation.notBefore||at>clock())throw Error('Zoom event source creation time is unavailable or outside the recovery range');
  }
  const merged={...message,...direct,files:zoomMessageFiles({...message,...direct,files:[...cachedFiles,...zoomMessageFiles(direct),...files]})};
  const requiredRefs=fileRefs([...merged.files,...refs]);
  merged.files=await hydrateFileRefs(actor,merged.files,requiredRefs);
  const structuredOnly=merged.bot_message&&typeof merged.bot_message==='object'||Array.isArray(merged.interactive_cards)&&merged.interactive_cards.length>0;
  const needsFiles=expectation.files||files.length>0||/_file$/.test(message.message_type||'')||/_file$/.test(direct.message_type||'')||!String(merged.message||'').trim()&&!structuredOnly;
  if(requiredRefs.length&&!hasAllFiles(merged.files,requiredRefs)||needsFiles&&!completeFiles(merged.files)&&!(merged.giphy_information||[]).some(gif=>gif.giphy_download_url))throw Error('Zoom file metadata is incomplete for '+message.id+'; retry required before relay');
  hydrationCache.set(key,{fingerprint,direct,files:merged.files,expiresAt:completeFiles(merged.files)?clock()+60000:Infinity});
  while(hydrationCache.size>500)hydrationCache.delete(hydrationCache.keys().next().value);
  return merged;
 }
 async function graphPages(email,first){
  const out=[];let next=first;const visited=new Set();
  while(next){
   if(visited.has(next)||visited.size>=100)throw Error('Channel pagination did not complete');
   visited.add(next);const data=await api('ms',email,next);
   if(!Array.isArray(data.value))throw Error('Invalid channel message collection');
   out.push(...data.value);next=graphNext(data['@odata.nextLink']);
  }return out;
 }
 async function teamsMessages(route){
  const root=channelPath(route)+'/messages',email=route.teams.readerEmail;
  const roots=await graphPages(email,root+'?$top=50&$expand=replies'),all=new Map(roots.map(message=>[JSON.stringify([null,message.id]),message]));
  // Expansion covers old roots with recent replies without one request per
  // root. Missing expansion is different from a verified empty reply list.
  for(const message of roots){
   if(message.messageType!=='message'||message.deletedDateTime)continue;
   let replies;
   if(Object.prototype.hasOwnProperty.call(message,'replies')){
    if(!Array.isArray(message.replies))throw Error('Invalid expanded channel reply collection');
    replies=message.replies;
    if(message['replies@odata.nextLink'])replies=[...replies,...await graphPages(email,graphNext(message['replies@odata.nextLink']))];
   }else replies=await graphPages(email,root+'/'+encodeURIComponent(message.id)+'/replies?$top=50');
   for(const reply of replies)all.set(JSON.stringify([message.id,reply.id]),{...reply,replyToId:message.id});
  }return [...all.values()];
 }
 async function zoomPages(email,base,query){
  const out=[];let token='';const visited=new Set();
  do{
   if(visited.has(token)||visited.size>=100)throw Error('Zoom channel pagination did not complete');
   visited.add(token);
   const d=await api('zoom',email,base+'?'+new URLSearchParams({...query,...(token?{next_page_token:token}:{})}));
   const messages=d.messages||d.thread_messages||[];
   if(!Array.isArray(messages))throw Error('Invalid Zoom channel message collection');
   if(base.endsWith('/thread')&&Number(d.total)>messages.filter(m=>m.is_reply!==false).length&&!d.next_page_token)throw Error('Zoom thread exceeds the complete 100-message recovery window; review required');
   out.push(...messages);token=d.next_page_token||'';
  }while(token);return out;
 }
 async function zoomMessages(route,{persistScan=true}={}){
  const email=route.zoom.readerEmail;
  const scan=read('channel-scan-'+route.id,{roots:[]});
  if(scan.lastCompleteAt&&Date.parse(scan.lastCompleteAt)<clock()-29*86400000)throw Error('Channel was offline beyond the 29-day recovery window; review required');
  const earliest=Math.max(Date.parse(route.createdAt||'')||clock()-86400000,clock()-29*86400000);
  const range={from:new Date(earliest).toISOString().replace(/\.\d{3}Z$/,'Z'),to:new Date(clock()).toISOString().replace(/\.\d{3}Z$/,'Z')};
  const raw=await zoomPages(email,'/chat/users/me/messages',{to_channel:route.zoom.channelId,page_size:'100',exclude_child_message:'false',...range});
  const messages=raw.map(m=>normalizeZoom(m)),parentHints=new Map(raw.map(m=>[normalizeZoom(m).id,parentHint(m)]));
  const roots=new Set([...scan.roots,...messages.filter(m=>!m.reply_main_message_id).map(m=>m.id)]);
  // The normal list endpoint includes replies and supports real pagination.
  // Explicit thread scans are optional for accounts already granting that scope.
  for(const id of route.zoom.threadRecovery==='explicit'?roots:[]){
   const thread=await zoomPages(email,'/chat/users/me/messages/'+encodeURIComponent(id)+'/thread',{
    to_channel:route.zoom.channelId,limit:'100',sort:'asc',need_main_message:'true',need_rich_text:'true',need_attachment:'true',need_emoji:'true',need_at_items:'true',...range});
   messages.push(...thread.map(m=>normalizeZoom(m,id)));for(const message of thread)parentHints.set(normalizeZoom(message,id).id,true);
  }
  const state=read('channel-state-'+route.id,{}),seen=new Set([...(state.seenZoom||[]),...(state.pairs||[]).map(pair=>pair.zoom)]),out=[],byId=new Map(messages.map(message=>[message.id,message])),expectations=new Map();let hydrationFailed=false;
  if(state.initialized){
   const records=read('channel-zoom-message-events-'+route.id,[]);
   for(const event of Array.isArray(records)?records:[]){
    const received=Date.parse(event.at||''),age=clock()-received,id=String(event.messageId||''),actor=route.participants.find(actor=>typeof event.operator==='string'&&actor.zoomEmail.toLowerCase()===event.operator.toLowerCase());
    const explicitTime=sourceTime({timestamp:event.sourceTimestamp,date_time:event.sourceDateTime}),eventTime=sourceTime({timestamp:event.eventTimestamp}),candidateTime=Number.isFinite(explicitTime)?explicitTime:Number.isFinite(eventTime)?eventTime:received;
    if(!['team_chat.channel_message_posted','chat_message.sent','chat_message.replied'].includes(event.event)||event.channelId!==route.zoom.channelId||!actor||!id||seen.has(id)||!Number.isFinite(age)||age<0||age>=86400000||candidateTime<earliest||candidateTime>clock())continue;
    const parentId=event.parentId&&String(event.parentId)!==id?String(event.parentId):null;
    const previous=expectations.get(id),expectation={actorId:actor.zoomUserId,parentId,files:!!(Array.isArray(event.files)&&event.files.length),refs:[...(previous?.refs||[]),...(Array.isArray(event.files)?event.files:[])],eventOnly:!byId.has(id),sourceTime:Number.isFinite(explicitTime)?explicitTime:null,notBefore:earliest};
    if(previous?.files)expectation.files=true;
    if(!byId.has(id)){
     // Only a validated signed event supplies this lookup envelope. Full file
     // metadata/content must still come from the exact, channel-scoped GET.
     byId.set(id,{id,sender_id:actor.zoomUserId,sender_email:actor.zoomEmail,channel_id:route.zoom.channelId,reply_main_message_id:parentId,message:'',timestamp:candidateTime});
     parentHints.set(id,!!parentId);
    }else if(previous?.eventOnly)expectation.eventOnly=true;
    expectations.set(id,expectation);
   }
  }
  for(const message of byId.values()){
   if(!state.initialized||seen.has(message.id)){out.push(message);continue;}
   const pending=(state.pending||[]).find(job=>job.platform==='zoom'&&job.id===message.id),old=pending?.message||{},expectation={...(expectations.get(message.id)||{})};
   expectation.refs=[...durableFileRefs(old.bridgeExpectedFileRefs||[]),...(expectation.refs||[])];
   expectation.files=!!(expectation.files||old.bridgeExpectedFiles);
   if(old.bridgeExpectedFiles){const previousActor=zoomActor(route,old);if(previousActor)expectation.actorId=previousActor.zoomUserId;expectation.parentId=pending.parentId||expectation.parentId||null;}
   const refs=durableFileRefs([...expectation.refs,...zoomMessageFiles(message)]);
   // A consent/indexing delay must not erase the original exact file promise
   // when its short-lived webhook audit expires. These refs contain no URLs.
   const source={...message,...(expectation.files||refs.length?{bridgeExpectedFiles:true,bridgeExpectedFileRefs:refs}:{})};
   try{out.push(await hydrateZoomMessage(route,source,parentHints.get(message.id),expectation));}
   catch(error){hydrationFailed=true;out.push({...source,bridgeFileHydrationError:error.message});}
  }
  const completeRoots=new Set([...scan.roots,...out.filter(message=>!message.reply_main_message_id).map(message=>message.id)]);
  if(persistScan&&!hydrationFailed)save('channel-scan-'+route.id,{roots:[...completeRoots],lastCompleteAt:new Date(clock()).toISOString()});
  return out;
 }
 async function verifyFileAccess(route,item,url){
  for(const actor of route.participants){
   // Channel transfers never rely on a sender-owned anonymous download URL.
   const accessible=await fileBridge.resolve(actor.microsoftEmail,url);
   if(accessible.id!==item.id)throw Error('Channel recipient resolved a different file');
  }
 }
 async function prepareTeams(message,actor,route){
  const refs=[];
  for(const ref of extractCloudReferences(message,'teams'))refs.push(await resolveCloudReference(fileBridge,actor.microsoftEmail,route.participants.map(person=>person.microsoftEmail),ref));
  const urls=new Set(refs.map(ref=>ref.url)),fileIds=[];
  const {media=[],...converted}=convert('teams',{...message,attachments:(message.attachments||[]).filter(attachment=>attachment.contentType!=='reference'||!urls.has(repositoryUrl(attachment.contentUrl)))});
  const payload=appendZoomCloudReferences(converted,refs);
  for(const gif of media){
   const id=await uploadGif(actor.zoomEmail,gif.url);
   if(id)fileIds.push(id);else payload.message+=(payload.message?'\n':'')+gif.url;
  }
  if(fileIds.length>6)throw Error('A channel message may contain at most six files');
  if(fileIds.length)payload.file_ids=fileIds;
  if(!payload.message?.trim()&&!fileIds.length)return null;
  return {...payload,message:payload.message||'File'};
 }
 async function uploadChannelFile(route,actor,sourceId,name,bytes){
  if(bytes.length>MAX_FILE_BYTES)throw Error('File exceeds the 20 MB pilot limit');
  // Files.ReadWrite covers the author's OneDrive, not a channel SharePoint
  // library. Use the existing narrow grant and named read invitations.
  const email=actor.microsoftEmail,recipients=[...new Map(route.participants.filter(p=>p.microsoftEmail.toLowerCase()!==email.toLowerCase()).map(p=>[p.microsoftEmail.toLowerCase(),p.microsoftEmail])).values()];
  const item=await fileBridge.uploadMicrosoft(email,recipients[0]||email,route.id+':'+sourceId,safeName(name),bytes);
  for(const recipient of recipients.slice(1))await fileBridge.ensureAccess(email,recipient,item,item.webUrl);
  await verifyFileAccess(route,item,item.webUrl);
  return fileBridge.card({...item,name:safeName(name)});
 }
 async function prepareZoom(message,actor,route){
  if(message.bridgeFileHydrationError)throw Error('Zoom source metadata unavailable: '+message.bridgeFileHydrationError);
  message={...message,message:typeof message.message==='string'?message.message:'',files:zoomMessageFiles(message)};
  const payload=convert('zoom',message),attachments=[];
  for(const ref of extractCloudReferences(message,'zoom'))attachments.push(teamsCloudReference(await resolveCloudReference(fileBridge,actor.microsoftEmail,route.participants.map(person=>person.microsoftEmail),ref)));
  for(const file of message.files||[]){
   try{const u=new URL(file.download_url);if(u.protocol==='https:'&&/^media\d*\.giphy\.com$/.test(u.hostname)&&u.pathname.endsWith('.gif'))continue;}catch{}
   const url=repositoryUrl(file.download_url);
   if(url)continue;
   if(Number(file.file_size)>MAX_FILE_BYTES)throw Error('File exceeds the 20 MB pilot limit');
   if(file.digest!==undefined&&!/^[a-fA-F0-9]{64}$/.test(file.digest))throw Error('Zoom file digest is not a valid SHA-256 value');
   const bytes=await fileBridge.downloadZoom(actor.zoomEmail,file.download_url);
   if(file.file_size!==undefined&&Number(file.file_size)!==bytes.length)throw Error('Zoom file download size does not match its source metadata');
   if(file.digest&&crypto.createHash('sha256').update(bytes).digest('hex')!==file.digest.toLowerCase())throw Error('Zoom file SHA-256 integrity check failed');
   attachments.push(await uploadChannelFile(route,actor,message.id+':'+(file.file_id||file.id||file.file_name),file.file_name||'Shared file',bytes));
  }
  if(attachments.length){
   if(/^.+ sent you a file$/.test(message.message||''))payload.body.content='';
   payload.attachments=attachments;payload.body.content+=attachments.map(a=>'<attachment id="'+a.id+'"></attachment>').join('');
  }
  if(!payload.body.content.trim())return null;
  return payload;
 }
 const sendTeams=(payload,actor,route,parentId)=>api('ms',actor.microsoftEmail,channelPath(route)+'/messages'+(parentId?'/'+encodeURIComponent(parentId)+'/replies':''),payload);
 const sendZoom=(payload,actor,route,parentId)=>api('zoom',actor.zoomEmail,'/chat/users/me/messages',{
  ...payload,to_channel:route.zoom.channelId,...(parentId?{reply_main_message_id:parentId}:{})});
 return {teamsMessages,zoomMessages,prepareTeams,prepareZoom,sendTeams,sendZoom,graphPages,uploadChannelFile};
}
