// Reuses the established emoji/diff semantics, but only for new confirmed pairs.
// No legacy delivery/channel state, queue, worker or credential module is read.
import {releaseBodyHash} from './release-controls.js';
import {canonicalEmoji,changes,teamsActorReactions,zoomActorReactions,teamsEmoji,zoomEmoji} from './reactions.js';
export const FRESH_REACTIONS='fresh-reaction-state',REACTION_CAPACITY=5000;
import {deployment,zoomPrimary,teamsPrimary} from './deployment.js';
const ZOOM_PRIMARY_MS=zoomPrimary.microsoftEmail,TEAMS_PRIMARY_MS=teamsPrimary.microsoftEmail,ZOOM_PRIMARY_ZOOM=zoomPrimary.zoomEmail,TEAMS_PRIMARY_ZOOM=teamsPrimary.zoomEmail,clone=structuredClone;
const id=value=>typeof value==='string'&&value.length>0&&value.length<=512&&!['.','..'].includes(value)&&!/[\x00-\x20\x7f/?#\\]/.test(value);
const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const physical=route=>({kind:route.kind,teams:route.teams,zoom:route.zoom,participants:route.participants.map(person=>Object.fromEntries(['teamsUserId','zoomUserId','microsoftEmail','zoomEmail'].map(field=>[field,person[field]]))).sort((a,b)=>a.teamsUserId.localeCompare(b.teamsUserId))});
const binding=route=>releaseBodyHash(physical(route));
const unsupported=error=>(error?.status===400||/^ms API 400\b/.test(error?.message||''))&&/unicode/i.test(error.message)&&/not support|unsupported/i.test(error.message);
const permission=error=>[401,403].includes(error?.status)||/\b(?:API|HTTP) (401|403)\b|\b4711\b|missing.{0,30}(scope|permission)/i.test(error?.message||'');
const other=(route,actor)=>route.participants.find(person=>person.zoomUserId!==actor.zoomUserId);
function validRoute(route){
 if(!route||!id(route.id)||!['dm','channel'].includes(route.kind)||!Array.isArray(route.participants)||route.participants.length!==2)return false;
 const zoomPrimary=route.participants.find(p=>p.microsoftEmail===ZOOM_PRIMARY_MS&&p.zoomEmail===ZOOM_PRIMARY_ZOOM),teamsPrimary=route.participants.find(p=>p.microsoftEmail===TEAMS_PRIMARY_MS&&p.zoomEmail===TEAMS_PRIMARY_ZOOM);
 if(!zoomPrimary||!teamsPrimary||['teamsUserId','zoomUserId'].some(k=>!id(zoomPrimary[k])||!id(teamsPrimary[k])||zoomPrimary[k]===teamsPrimary[k]))return false;
 // Reaction authority follows the original primary clients. Temporary swapped
 // DM file tests do not remap authority or borrow ZoomPrimary's absent Zoom emoji scope.
 if(route.sourceUsers&&(route.sourceUsers.ms!==TEAMS_PRIMARY_MS||route.sourceUsers.zoom!==ZOOM_PRIMARY_ZOOM))return false;
 return route.kind==='channel'?id(route.teams?.teamId)&&id(route.teams?.channelId)&&id(route.zoom?.channelId):id(route.teams?.chatId)&&[teamsPrimary.zoomEmail,teamsPrimary.zoomUserId].includes(route.zoom?.contact);
}
function pairFrom(record,route,cutover){
 const hash=binding(route);
 if(record?.status!=='confirmed'||record.routeHash!==hash||!id(record.sourceId)||!id(record.destinationId)||!hex(record.sourceHash)||!['ms','zoom'].includes(record.platform)||!Number.isFinite(record.sourceTime)||record.sourceTime<cutover)return null;
 const pair={routeHash:hash,teams:record.platform==='ms'?record.sourceId:record.destinationId,zoom:record.platform==='zoom'?record.sourceId:record.destinationId,teamsParent:record.teamsParent||null,zoomParent:record.zoomParent||null,author:record.platform==='ms'?TEAMS_PRIMARY_MS:ZOOM_PRIMARY_MS};
 if(pair.teamsParent!==null&&!id(pair.teamsParent)||pair.zoomParent!==null&&!id(pair.zoomParent))return null;
 return pair;
}
function teamsPath(route,pair){
 if(route.kind==='dm')return '/chats/'+encodeURIComponent(route.teams.chatId)+'/messages/'+encodeURIComponent(pair.teams);
 const base='/teams/'+encodeURIComponent(route.teams.teamId)+'/channels/'+encodeURIComponent(route.teams.channelId)+'/messages/';
 return base+(pair.teamsParent?encodeURIComponent(pair.teamsParent)+'/replies/':'')+encodeURIComponent(pair.teams);
}
function zoomPath(route,pair,reader){
 return '/chat/users/me/messages/'+encodeURIComponent(pair.zoom)+'?'+new URLSearchParams(route.kind==='channel'?{to_channel:route.zoom.channelId}:{to_contact:other(route,reader).zoomEmail});
}
function checkMessage(route,pair,platform,message){
 const expected=route.participants.find(p=>p.microsoftEmail===pair.author);
 if(message?.id!==(platform==='ms'?pair.teams:pair.zoom)||message.deletedDateTime||message.status==='Deleted')throw Error('Reaction message identity differs');
 if(platform==='ms'){
  if(message.from?.user?.id!==expected.teamsUserId||message.messageType!=='message')throw Error('Reaction author identity differs');
  if(route.kind==='channel'&&message.channelIdentity&&(message.channelIdentity.teamId!==route.teams.teamId||message.channelIdentity.channelId!==route.teams.channelId)||route.kind==='dm'&&(message.channelIdentity||message.chatId!==undefined&&message.chatId!==route.teams.chatId))throw Error('Reaction source route differs');
  if((message.replyToId||null)!==pair.teamsParent)throw Error('Reaction parent differs');
 }else{
  const ids=[message.sender_id,message.sender_user_id].filter(v=>v!==undefined&&v!==null),aliases=[message.sender,message.sender_email].filter(v=>v!==undefined&&v!==null&&v!=='');
  if(ids.some(v=>v!==expected.zoomUserId)||aliases.some(v=>v!==expected.zoomUserId&&String(v).toLowerCase()!==expected.zoomEmail)||!ids.length&&!aliases.length)throw Error('Reaction author identity differs');
  if(route.kind==='channel'&&(message.to_contact||message.type==='to_contact'||message.channel_id!==undefined&&message.channel_id!==route.zoom.channelId||message.to_channel!==undefined&&message.to_channel!==route.zoom.channelId)||route.kind==='dm'&&(message.channel_id||message.to_channel||message.type==='to_channel'))throw Error('Reaction source route differs');
  if(route.kind==='dm'){
   const members=new Set(route.participants.flatMap(person=>[person.zoomEmail,person.zoomUserId]));
   for(const field of ['to_contact','contact_email','contact_id','receiver_id','recipient_id'])if(message[field]!==undefined&&message[field]!==null&&message[field]!==''&&!members.has(message[field]))throw Error('Reaction source contact differs');
  }
  const parents=[message.reply_main_message_id,message.parent_msg_id].filter(v=>v!==undefined&&v!==null&&v!=='').map(v=>v===message.id?null:v);
  if(parents.some(v=>v!==pair.zoomParent)||message.is_reply===true&&!pair.zoomParent&&!parents.includes(null))throw Error('Reaction parent differs');
 }
 if(message.reactions!==undefined&&!Array.isArray(message.reactions))throw Error('Reaction collection is malformed');
 for(const reaction of message.reactions||[]){
  if(!reaction||typeof reaction!=='object'||Array.isArray(reaction))throw Error('Reaction entry is malformed');
  if(platform==='zoom'){
   for(const field of ['user_ids','member_ids','senders'])if(reaction[field]!==undefined&&reaction[field]!==null&&!Array.isArray(reaction[field]))throw Error('Reaction membership is malformed');
   if((reaction.senders||[]).some(sender=>!sender||typeof sender!=='object'||Array.isArray(sender)))throw Error('Reaction membership is malformed');
  }
 }
 return message;
}
// Same identity derivation as channel-reactions.js, restricted to the exact
// confirmed message snapshots. is_sender is interpreted only for its reader.
function memberIds(actor,messages){
 const ids=new Set([actor.zoomUserId,actor.zoomMemberId].filter(id));
 for(const message of messages){
  const immutable=[message.sender_id,message.sender_user_id].filter(v=>v!==undefined&&v!==null);
  const own=immutable.length?immutable.every(v=>v===actor.zoomUserId):[message.sender,message.sender_email].some(v=>v===actor.zoomUserId||String(v).toLowerCase()===actor.zoomEmail);
  if(own)for(const value of [message.send_member_id,message.sender_member_id])if(id(value))ids.add(value);
  for(const reaction of message.reactions||[])for(const sender of reaction.senders||[])if(sender.user_id===actor.zoomUserId&&id(sender.member_id))ids.add(sender.member_id);
 }
 return ids;
}
const readReactions=(message,actor,reader,ids)=>zoomActorReactions({...message,reactions:(message.reactions||[]).map(r=>({...r,is_sender:actor.zoomUserId===reader.zoomUserId&&r.is_sender===true}))},ids);
function ambiguousMembership(message,actor,ids,emoji){
 return (message.reactions||[]).some(r=>{
  if(emoji!==undefined&&canonicalEmoji(r.emoji||r.emoji_id)!==canonicalEmoji(emoji))return false;
  const users=[...(r.user_ids||[]),...(r.senders||[]).map(s=>s.user_id)].filter(v=>typeof v==='string'),members=[...(r.member_ids||[]),...(r.senders||[]).map(s=>s.member_id)].filter(v=>typeof v==='string');
  if([...users,...members].some(v=>ids.has(v)))return false;
  // A case-altered opaque ID is a reason to wait for an exact member binding,
  // never permission to attribute a reaction to that user.
  return users.some(v=>v.toLowerCase()===actor.zoomUserId.toLowerCase())||!users.length&&members.length>0&&![...ids].some(v=>v!==actor.zoomUserId);
 });
}
export function createFreshReactions({api,read,save,clock=Date.now,maxPairsPerPoll=50,maxMutationsPerPoll=20,maxConcurrentPairs=3}){
 if([api,read,save,clock].some(fn=>typeof fn!=='function')||!Number.isInteger(maxPairsPerPoll)||maxPairsPerPoll<1||!Number.isInteger(maxMutationsPerPoll)||maxMutationsPerPoll<1||!Number.isInteger(maxConcurrentPairs)||maxConcurrentPairs<1||maxConcurrentPairs>3)throw Error('Explicit fresh reaction dependencies required');
 let busy=false,persistFailed=false,cursor=0;
 const memberships=new Map(); // At most twenty configured routes, two actors, eight exact IDs each.
 let view={enabled:false,busy:false,lastPoll:null,error:null,pendingPermission:false,operations:0,pairs:0,held:0,scanned:0,reconciled:0,snapshotErrors:0,lastDurationMs:0};
 function load(){
  const state=read(FRESH_REACTIONS,{version:1,pairs:{}});
  if(persistFailed||state?.version!==1||!state.pairs||typeof state.pairs!=='object'||Array.isArray(state.pairs)||Object.keys(state).some(k=>!['version','pairs'].includes(k))||Object.keys(state.pairs).length>REACTION_CAPACITY)throw Error('Fresh reaction ledger requires review');
  for(const [key,pair] of Object.entries(state.pairs)){
   if(!hex(key)||!hex(pair?.routeHash)||!id(pair.teams)||!id(pair.zoom)||releaseBodyHash([pair.routeHash,pair.teams,pair.zoom])!==key||!pair.snapshots||['teamsPrimary','zoomPrimary'].some(who=>!Array.isArray(pair.snapshots[who])||pair.snapshots[who].some(e=>typeof e!=='string'||e.length>64||canonicalEmoji(e)!==e))||!Array.isArray(pair.unsupportedTeamsReactions)||pair.outbox!==null&&(!pair.outbox||!['teamsPrimary','zoomPrimary'].includes(pair.outbox.actor)||!['add','remove'].includes(pair.outbox.action)||!canonicalEmoji(pair.outbox.emoji)||!hex(pair.outbox.requestHash)||!Number.isFinite(Date.parse(pair.outbox.createdAt))))throw Error('Fresh reaction receipt requires review');
  }
  return clone(state);
 }
 function persist(state){try{save(FRESH_REACTIONS,clone(state));}catch{persistFailed=true;throw Error('Fresh reaction persistence failed');}}
 async function poll(){
  if(busy)return {...clone(view),busy:true};busy=true;view.busy=true;const started=clock();
  try{
   const policy=clone(read('fresh-forwarding-policy',{version:1,enabled:false}));view.enabled=policy?.version===1&&policy.enabled===true&&policy.reactionsEnabled===true;view.error=null;view.pendingPermission=false;view.scanned=0;view.snapshotErrors=0;
   if(!view.enabled)return clone(view);
   if(!Number.isFinite(Date.parse(policy.cutover))||!Array.isArray(policy.routes)||policy.routes.length>20)throw Error('Fresh reaction policy requires review');
   const pairs=clone(read('fresh-forwarding-state',{version:1,records:{}}));if(pairs?.version!==1||!pairs.records||typeof pairs.records!=='object'||Array.isArray(pairs.records)||Object.keys(pairs.records).length>REACTION_CAPACITY)throw Error('Fresh pair ledger requires review');
   const state=load(),jobs=[],seen=new Set();
   for(const route of policy.routes){
    if(!validRoute(route))continue;
    const cutover=route.notBefore===undefined?Date.parse(policy.cutover):Math.max(Date.parse(policy.cutover),Date.parse(route.notBefore));if(!Number.isFinite(cutover))continue;
    for(const [recordKey,record] of Object.entries(pairs.records)){
     const pair=pairFrom(record,route,cutover);if(!pair||recordKey!==releaseBodyHash([record.routeHash,record.platform,record.sourceId]))continue;
     const key=releaseBodyHash([pair.routeHash,pair.teams,pair.zoom]);if(seen.has(key))continue;seen.add(key);jobs.push({route:clone(route),pair,key});
    }
   }
   const selected=[];
   for(let n=0;n<Math.min(jobs.length,maxPairsPerPoll);n++)selected.push(jobs[(cursor+n)%jobs.length]);cursor=jobs.length?(cursor+selected.length)%jobs.length:0;
   const activeRoutes=new Set(jobs.map(job=>job.pair.routeHash));for(const key of memberships.keys())if(!activeRoutes.has(key))memberships.delete(key);
   const snapshots=[];
   for(const job of selected){
    const {route,pair,key}=job;
    if(!state.pairs[key]){if(Object.keys(state.pairs).length>=REACTION_CAPACITY){view.error='Fresh reaction capacity reached';continue;}state.pairs[key]={routeHash:pair.routeHash,teams:pair.teams,zoom:pair.zoom,snapshots:{teamsPrimary:[],zoomPrimary:[]},unsupportedTeamsReactions:[],outbox:null};persist(state);}
   }
   // Only independent reads overlap. Ledger writes and reaction mutations stay
   // ordered; three pairs means at most six reads (three per provider) in flight.
   const eligible=selected.filter(job=>state.pairs[job.key]);
   for(let offset=0;offset<eligible.length;offset+=maxConcurrentPairs){
    const batch=await Promise.allSettled(eligible.slice(offset,offset+maxConcurrentPairs).map(async job=>{
     const {route,pair,key}=job,teamsPrimary=route.participants.find(p=>p.microsoftEmail===TEAMS_PRIMARY_MS),zoomPrimary=route.participants.find(p=>p.microsoftEmail===ZOOM_PRIMARY_MS);
     const results=await Promise.allSettled([api('ms',teamsPrimary.microsoftEmail,teamsPath(route,pair)),api('zoom',zoomPrimary.zoomEmail,zoomPath(route,pair,zoomPrimary))]);
     for(const result of results)if(result.status==='rejected')throw result.reason;
     return {...job,stored:state.pairs[key],teams:checkMessage(route,pair,'ms',clone(results[0].value)),zoom:checkMessage(route,pair,'zoom',clone(results[1].value)),teamsPrimary,zoomPrimary};
    }));
    for(let i=0;i<batch.length;i++){
     const result=batch[i],stored=state.pairs[eligible[offset+i].key];
     if(result.status==='fulfilled'){snapshots.push(result.value);view.scanned++;if(stored.error==='Exact reaction snapshot unavailable'){delete stored.error;persist(state);}}
     else{stored.error=stored.outbox?'Reaction outcome requires review':'Exact reaction snapshot unavailable';view.snapshotErrors++;view.pendingPermission ||= permission(result.reason);persist(state);}
    }
   }
   // Zoom can return lowercase user_ids while enrolled IDs preserve case. Never
   // case-fold opaque identities: remember exact member IDs bound by validated
   // authored messages or an explicit immutable user/member association instead.
   for(const s of snapshots){
    let routeMembers=memberships.get(s.pair.routeHash);if(!routeMembers){routeMembers=new Map();memberships.set(s.pair.routeHash,routeMembers);}
    for(const actor of [s.zoomPrimary,s.teamsPrimary]){const known=routeMembers.get(actor.zoomUserId)||new Set();for(const value of memberIds(actor,[s.zoom])){known.delete(value);known.add(value);}while(known.size>8)known.delete(known.values().next().value);routeMembers.set(actor.zoomUserId,known);}
   }
   const idsFor=(s,actor,messages)=>new Set([...memberIds(actor,messages),...(memberships.get(s.pair.routeHash)?.get(actor.zoomUserId)||[])]);
   function requestFor(s,who,op){
    const {route,pair,teamsPrimary,zoomPrimary}=s,actor=who==='teamsPrimary'?teamsPrimary:zoomPrimary,platform=who==='teamsPrimary'?'zoom':'ms',method=who==='teamsPrimary'?'PATCH':'POST';
    const path=who==='teamsPrimary'?'/chat/users/me/messages/'+encodeURIComponent(pair.zoom)+'/emoji_reactions':teamsPath(route,pair)+'/'+(op.action==='add'?'setReaction':'unsetReaction');
    const body=who==='teamsPrimary'?{action:op.action,emoji:zoomEmoji(op.emoji),...(route.kind==='channel'?{to_channel:route.zoom.channelId}:{to_contact:zoomPrimary.zoomEmail})}:{reactionType:op.emoji};
    const email=platform==='ms'?actor.microsoftEmail:actor.zoomEmail;return {actor,platform,method,path,body,email,requestHash:releaseBodyHash({platform,email,path,method,body})};
   }
   let operations=0;
   for(const s of snapshots){
    if(operations>=maxMutationsPerPoll)break;
    const {route,pair,stored,teamsPrimary,zoomPrimary,teams,zoom}=s;
    const nearby=snapshots.filter(p=>p.pair.routeHash===pair.routeHash).map(p=>p.zoom);
    if(stored.outbox){
     const op=stored.outbox,request=requestFor(s,op.actor,op);
     if(request.requestHash!==op.requestHash){stored.error='Reaction intent binding differs';persist(state);continue;}
     const patrickIds=idsFor(s,teamsPrimary,nearby);
     if(op.actor==='teamsPrimary'&&op.action==='remove'&&ambiguousMembership(zoom,teamsPrimary,patrickIds,op.emoji))continue;
     const actual=op.actor==='zoomPrimary'?teamsActorReactions(teams,zoomPrimary.teamsUserId):readReactions(zoom,teamsPrimary,zoomPrimary,patrickIds);
     if(op.action==='add'?actual.includes(op.emoji):!actual.includes(op.emoji)){
      stored.snapshots[op.actor]=op.action==='add'?[...new Set([...stored.snapshots[op.actor],op.emoji])].sort():stored.snapshots[op.actor].filter(e=>e!==op.emoji);stored.outbox=null;delete stored.error;persist(state);view.reconciled++;
     }
     // Observing completion never reissues the pending write. A new source diff
     // is handled on a later poll, after this confirmation has been persisted.
     continue;
    }
    const desired={teamsPrimary:teamsActorReactions(teams,teamsPrimary.teamsUserId),zoomPrimary:[...new Set(readReactions(zoom,zoomPrimary,zoomPrimary,idsFor(s,zoomPrimary,nearby)).map(teamsEmoji).map(canonicalEmoji).filter(Boolean))].filter(e=>!stored.unsupportedTeamsReactions.includes(e)).sort()};
    let held=false;
    for(const who of ['teamsPrimary','zoomPrimary']){
     if(held||operations>=maxMutationsPerPoll)break;
     if(who==='zoomPrimary'&&ambiguousMembership(zoom,zoomPrimary,idsFor(s,zoomPrimary,nearby))){stored.error='Exact reaction membership unavailable';persist(state);continue;}
     for(const op of changes(stored.snapshots[who],desired[who])){
      if(operations>=maxMutationsPerPoll)break;
      const {actor,platform,method,path,body,email,requestHash}=requestFor(s,who,op);
      stored.outbox={actor:who,action:op.action,emoji:op.emoji,requestHash,createdAt:new Date(clock()).toISOString()};persist(state);operations++;
      try{
       await api(platform,email,path,clone(body),0,method);
       const target=platform==='ms'?checkMessage(route,pair,'ms',clone(await api('ms',actor.microsoftEmail,teamsPath(route,pair)))):checkMessage(route,pair,'zoom',clone(await api('zoom',actor.zoomEmail,zoomPath(route,pair,actor))));
       if(platform==='zoom'&&op.action==='remove'&&ambiguousMembership(target,actor,idsFor(s,actor,[...nearby,target]),op.emoji))throw Error('Exact reaction removal membership unavailable');
       const actual=platform==='ms'?teamsActorReactions(target,actor.teamsUserId):readReactions(target,actor,actor,idsFor(s,actor,[...nearby,target]));
       if(op.action==='add'?!actual.includes(op.emoji):actual.includes(op.emoji))throw Error('Reaction readback differs');
       stored.snapshots[who]=op.action==='add'?[...new Set([...stored.snapshots[who],op.emoji])].sort():stored.snapshots[who].filter(e=>e!==op.emoji);stored.outbox=null;delete stored.error;persist(state);view.operations++;
      }catch(error){
       if(persistFailed)throw error;
       if(who==='zoomPrimary'&&unsupported(error)){stored.unsupportedTeamsReactions=[...new Set([...stored.unsupportedTeamsReactions,op.emoji])];stored.snapshots.zoomPrimary=stored.snapshots.zoomPrimary.filter(e=>e!==op.emoji);stored.outbox=null;stored.error='Unsupported Teams emoji';persist(state);continue;}
       stored.error='Reaction outcome requires review';view.pendingPermission ||= permission(error);persist(state);held=true;break;
      }
     }
    }
   }
   view.pairs=Object.keys(state.pairs).length;view.held=Object.values(state.pairs).filter(p=>p.outbox!==null).length;return clone(view);
  }catch{view.error='Fresh reactions require review';return clone(view);}
  finally{busy=false;view.busy=false;view.lastPoll=new Date(clock()).toISOString();view.lastDurationMs=Math.max(0,clock()-started);}
 }
 return {poll,state:()=>clone(view),status:()=>clone(view)};
}
