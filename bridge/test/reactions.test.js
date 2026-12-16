import test from 'node:test';
import assert from 'node:assert/strict';
import {createFreshReactions,FRESH_REACTIONS} from '../src/fresh-reactions.js';
import {releaseBodyHash} from '../src/release-controls.js';
import {canonicalEmoji} from '../src/reactions.js';
const clone=structuredClone,cutover='2026-12-16T00:00:00Z',clock=()=>Date.parse('2026-12-16T00:10:00Z');
const teamsPrimary={teamsUserId:'teamsPrimary-ms',zoomUserId:'TeamsPrimary-Z',microsoftEmail:'teams.user@example.test',zoomEmail:'teams.user@example.test'};
const zoomPrimary={teamsUserId:'zoomPrimary-ms',zoomUserId:'ZoomPrimary-Z',microsoftEmail:'zoom.user@example.test',zoomEmail:'zoom.user@example.test'};
const channel={id:'pilot-channel',kind:'channel',teams:{teamId:'team',channelId:'channel'},zoom:{channelId:'zoom-channel'},participants:[teamsPrimary,zoomPrimary]};
const dm={id:'pilot-dm',kind:'dm',teams:{chatId:'chat'},zoom:{contact:teamsPrimary.zoomEmail},participants:[teamsPrimary,zoomPrimary]};
const physical=route=>({kind:route.kind,teams:route.teams,zoom:route.zoom,participants:route.participants.map(person=>Object.fromEntries(['teamsUserId','zoomUserId','microsoftEmail','zoomEmail'].map(field=>[field,person[field]]))).sort((a,b)=>a.teamsUserId.localeCompare(b.teamsUserId))});
function fixture(options={}){
 const route=clone(options.route||channel),hash=releaseBodyHash(physical(route));
 let state,saveCount=0;
 const f={policy:{version:1,enabled:true,reactionsEnabled:true,cutover,routes:[route]},fresh:{version:1,records:{}},messages:{},calls:[],reads:[],saves:[],mutations:[],route};
 function addPair(n=1,platform='ms'){
  const teams='t'+n,zoom='z'+n,sourceId=platform==='ms'?teams:zoom,destinationId=platform==='ms'?zoom:teams,author=platform==='ms'?teamsPrimary:zoomPrimary;
  const record={status:'confirmed',routeHash:hash,platform,sourceId,destinationId,sourceHash:'a'.repeat(64),sourceTime:Date.parse(cutover)+n,createdAt:cutover};
  f.fresh.records[releaseBodyHash([hash,platform,sourceId])]=record;
  f.messages[teams]={id:teams,messageType:'message',from:{user:{id:author.teamsUserId}},...(route.kind==='channel'?{channelIdentity:clone(route.teams)}:{chatId:route.teams.chatId}),reactions:[]};
  f.messages[zoom]={id:zoom,sender_id:author.zoomUserId,sender:author.zoomEmail,send_member_id:author===zoomPrimary?'zoomPrimary-member':'teamsPrimary-member',...(route.kind==='channel'?{channel_id:route.zoom.channelId}:{}),reactions:[]};
  return {teams,zoom,record};
 }
 f.addPair=addPair;f.first=addPair(1,options.firstPlatform||'ms');
 f.teamReact=(messageId,who,emoji)=>{const message=f.messages[messageId];message.reactions=message.reactions.filter(r=>r.user.user.id!==who.teamsUserId);for(const e of emoji)message.reactions.push({reactionType:e,user:{user:{id:who.teamsUserId}}});};
 f.zoomReact=(messageId,who,emoji)=>{const message=f.messages[messageId];message.reactions=message.reactions.filter(r=>!r.user_ids?.includes(who.zoomUserId));for(const e of emoji)message.reactions.push({emoji:e,user_ids:[who.zoomUserId],member_ids:[who===zoomPrimary?'zoomPrimary-member':'teamsPrimary-member'],senders:[{user_id:who.zoomUserId,member_id:who===zoomPrimary?'zoomPrimary-member':'teamsPrimary-member'}]});};
 const api=async(platform,email,path,body,retry,method)=>{
  const call={platform,email,path,body,method};f.calls.push(call);const who=email===teamsPrimary.microsoftEmail?teamsPrimary:email===zoomPrimary.microsoftEmail?zoomPrimary:null;assert(who,'Only pilot identities');
  const parts=path.split('?')[0].split('/'),messagesIndex=parts.indexOf('messages'),messageId=decodeURIComponent(parts[messagesIndex+1]);assert(f.messages[messageId],'Exact mapped message only');
  if(body===undefined){
   assert(!method||method==='GET');const message=clone(f.messages[messageId]);
   if(platform==='zoom')for(const reaction of message.reactions){reaction.is_sender=options.memberOnly||options.lowerUserIds?false:(reaction.user_ids||[]).includes(who.zoomUserId);if(options.lowerUserIds)reaction.user_ids=(reaction.user_ids||[]).map(id=>id.toLowerCase());}
   if(options.badReadId===messageId)message.id='wrong-message';if(options.badAuthor===messageId){if(platform==='ms')message.from.user.id='wrong-person';else message.sender_id='wrong-person';}
   if(options.badChannel===messageId){if(platform==='ms')message.channelIdentity={teamId:'wrong',channelId:'wrong'};else message.channel_id='wrong';}
   if(options.badReadback&&f.mutations.length&&platform==='zoom')message.reactions=[];
   return message;
  }
  f.mutations.push(call);
  if(options.missingPermission){const error=Error('zoom API 403 missing scope');error.status=403;throw error;}
  if(options.lostMutation===f.mutations.length)throw Error('Unknown mutation response');
  if(platform==='zoom'){
   assert.equal(who.zoomUserId,teamsPrimary.zoomUserId);assert.equal(method,'PATCH');assert(path.endsWith('/emoji_reactions'));
   assert.equal(route.kind==='channel'?body.to_channel:body.to_contact,route.kind==='channel'?route.zoom.channelId:zoomPrimary.zoomEmail);
   const wanted=canonicalEmoji(body.emoji),message=f.messages[messageId];
   const current=message.reactions.filter(r=>r.user_ids?.includes(who.zoomUserId)).map(r=>canonicalEmoji(r.emoji));
   f.zoomReact(messageId,who,body.action==='add'?[...new Set([...current,wanted])]:current.filter(e=>e!==wanted));
  }else{
   assert.equal(who.teamsUserId,zoomPrimary.teamsUserId);assert.equal(method,'POST');assert(/\/(?:setReaction|unsetReaction)$/.test(path));
   const message=f.messages[messageId],current=message.reactions.filter(r=>r.user.user.id===who.teamsUserId).map(r=>canonicalEmoji(r.reactionType));
   f.teamReact(messageId,who,path.endsWith('/setReaction')?[...new Set([...current,body.reactionType])]:current.filter(e=>e!==body.reactionType));
  }
  return {};
 };
 f.dependencies={api,clock,read:(name,fallback)=>{f.reads.push(name);assert(['fresh-forwarding-policy','fresh-forwarding-state',FRESH_REACTIONS].includes(name),'No legacy state or queues');return clone(name==='fresh-forwarding-policy'?f.policy:name==='fresh-forwarding-state'?f.fresh:state??fallback);},save:(name,value)=>{assert.equal(name,FRESH_REACTIONS);saveCount++;if(saveCount===options.failSave)throw Error('Disk failure');state=clone(value);f.saves.push(clone(value));}};
 f.worker=createFreshReactions(f.dependencies);f.restart=()=>createFreshReactions(f.dependencies);Object.defineProperty(f,'state',{get:()=>clone(state)});return f;
}

test('Construction is inert and explicit reaction policy flag is required',async()=>{
 const f=fixture();assert.deepEqual(f.calls,[]);assert.deepEqual(f.reads,[]);f.policy.reactionsEnabled=false;await f.worker.poll();assert.equal(f.calls.length,0);assert.equal(f.saves.length,0);
});
for(const route of [channel,dm])test(route.kind+' TeamsPrimary Teams reaction adds, changes and removes as TeamsPrimary on Zoom',async()=>{
 const f=fixture({route});f.teamReact('t1',teamsPrimary,['👍']);await f.worker.poll();assert.equal(f.mutations.length,1);assert.equal(f.mutations[0].body.action,'add');
 f.teamReact('t1',teamsPrimary,['❤']);await f.worker.poll();assert.deepEqual(f.mutations.map(m=>m.body.action),['add','remove','add']);
 f.teamReact('t1',teamsPrimary,[]);await f.worker.poll();assert.equal(f.mutations.length,4);assert.equal(f.mutations.at(-1).body.action,'remove');assert.deepEqual(Object.values(f.state.pairs)[0].snapshots.teamsPrimary,[]);
});
for(const route of [channel,dm])test(route.kind+' ZoomPrimary Zoom reaction adds, changes and removes as ZoomPrimary on Teams',async()=>{
 const f=fixture({route});f.zoomReact('z1',zoomPrimary,['👍']);await f.worker.poll();assert.equal(f.mutations.length,1);assert(f.mutations[0].path.endsWith('/setReaction'));
 f.zoomReact('z1',zoomPrimary,['😆']);await f.worker.poll();assert.deepEqual(f.mutations.map(m=>m.path.split('/').at(-1)),['setReaction','unsetReaction','setReaction']);
 f.zoomReact('z1',zoomPrimary,[]);await f.worker.poll();assert.equal(f.mutations.length,4);assert(f.mutations.at(-1).path.endsWith('/unsetReaction'));assert.deepEqual(Object.values(f.state.pairs)[0].snapshots.zoomPrimary,[]);
});
test('Mirrored reactions never feed back and is_sender belongs to the actual API reader',async()=>{
 const f=fixture();f.teamReact('t1',teamsPrimary,['👍']);await f.worker.poll();await f.worker.poll();assert.equal(f.mutations.length,1,'TeamsPrimary shadow Zoom reaction is not ZoomPrimary native reaction');
 assert(f.calls.some(c=>c.platform==='zoom'&&c.body===undefined&&c.email===zoomPrimary.zoomEmail));assert(f.calls.some(c=>c.platform==='zoom'&&c.body===undefined&&c.email===teamsPrimary.zoomEmail));
});
test('Immutable user/member associations resolve a reaction without is_sender',async()=>{
 const f=fixture({memberOnly:true});f.zoomReact('z1',zoomPrimary,['👍']);await f.worker.poll();assert.equal(f.mutations.length,1);assert.equal(f.mutations[0].platform,'ms');
});
test('Unassociated opaque member ID is never attributed to ZoomPrimary',async()=>{
 const f=fixture({memberOnly:true});f.messages.z1.reactions=[{emoji:'👍',member_ids:['unrelated-member']}];await f.worker.poll();assert.equal(f.mutations.length,0);
});
test('Duplicate polls and restarts do not repeat a confirmed reaction mutation',async()=>{
 const f=fixture();f.teamReact('t1',teamsPrimary,['👍']);await f.worker.poll();await f.worker.poll();await f.restart().poll();assert.equal(f.mutations.length,1);
});
test('Only confirmed post-cutover fresh pairs are eligible; no old pair state is opened',async()=>{
 const f=fixture();const records=Object.values(f.fresh.records);records[0].sourceTime=Date.parse(cutover)-1;f.teamReact('t1',teamsPrimary,['👍']);await f.worker.poll();assert.equal(f.calls.length,0);records[0].sourceTime=Date.parse(cutover)+1;records[0].status='issued';await f.worker.poll();assert.equal(f.calls.length,0);assert(f.reads.every(n=>!n.includes('delivery')&&!n.includes('channel-state')));
});
test('Swapped temporary DM source roles do not borrow or invent Zoom reaction permissions',async()=>{
 const route=clone(dm);route.sourceUsers={ms:zoomPrimary.microsoftEmail,zoom:teamsPrimary.zoomEmail};route.zoom.contact=zoomPrimary.zoomEmail;const f=fixture({route});f.teamReact('t1',teamsPrimary,['👍']);await f.worker.poll();assert.equal(f.calls.length,0);
});
test('Wrong mapped ID, author and channel prevent all mutations',async()=>{
 for(const options of [{badReadId:'t1'},{badAuthor:'z1'},{badChannel:'t1'}]){const f=fixture(options);f.teamReact('t1',teamsPrimary,['👍']);await f.worker.poll();assert.equal(f.mutations.length,0);}
});
test('Unknown reaction outcome holds one pair and permits an unrelated fresh pair',async()=>{
 const f=fixture({lostMutation:1});f.addPair(2);f.teamReact('t1',teamsPrimary,['👍']);f.teamReact('t2',teamsPrimary,['❤']);await f.worker.poll();assert.equal(f.mutations.length,2);assert.equal(f.worker.state().held,1);await f.restart().poll();assert.equal(f.mutations.length,2);
});
test('Missing scope stops that pair without consent or repeated mutation attempts',async()=>{
 const f=fixture({missingPermission:true});f.teamReact('t1',teamsPrimary,['👍']);await f.worker.poll();assert.equal(f.worker.state().pendingPermission,true);assert.equal(f.mutations.length,1);await f.restart().poll();assert.equal(f.mutations.length,1);
});
test('Failed reaction readback retains the durable unknown outcome instead of repeating',async()=>{
 const f=fixture({badReadback:true});f.teamReact('t1',teamsPrimary,['👍']);await f.worker.poll();assert.equal(f.worker.state().held,1);assert(Object.values(f.state.pairs)[0].outbox);await f.restart().poll();assert.equal(f.mutations.length,1);
});
test('Persistence failure before mutation cannot issue an unrecorded reaction write',async()=>{
 const f=fixture({failSave:2});f.teamReact('t1',teamsPrimary,['👍']);await f.worker.poll();assert.equal(f.mutations.length,0);assert(f.worker.state().error);await f.worker.poll();assert.equal(f.mutations.length,0);
});
test('A fresh pair with the wrong route hash cannot create any provider request',async()=>{
 const f=fixture();Object.values(f.fresh.records)[0].routeHash='b'.repeat(64);f.teamReact('t1',teamsPrimary,['👍']);await f.worker.poll();assert.equal(f.calls.length,0);
});

test('A DM reaction response naming a different contact is withheld',async()=>{
 const f=fixture({route:dm});f.messages.z1.to_contact='stranger@example.test';f.teamReact('t1',teamsPrimary,['👍']);await f.worker.poll();assert.equal(f.mutations.length,0);
});
test('Malformed reaction membership holds only its pair and a valid pair proceeds',async()=>{
 const f=fixture();f.addPair(2);f.messages.z1.reactions=[{emoji:'👍',senders:{user_id:'zoomPrimary-z'}}];f.teamReact('t2',teamsPrimary,['❤']);await f.worker.poll();assert.equal(f.mutations.length,1);assert(f.mutations[0].path.includes('/z2/'));assert.equal(f.worker.state().error,null);
});
test('Known unsupported Teams Unicode rejection is recorded without automatic repetition',async()=>{
 const f=fixture(),api=f.dependencies.api;f.zoomReact('z1',zoomPrimary,['👍']);let rejected=0;
 f.dependencies.api=async(platform,email,path,body,retry,method)=>{if(body!==undefined&&platform==='ms'){rejected++;const error=Error('ms API 400 Unicode not supported');error.status=400;throw error;}return api(platform,email,path,body,retry,method);};
 f.worker=createFreshReactions(f.dependencies);await f.worker.poll();assert.equal(rejected,1);assert.equal(Object.values(f.state.pairs)[0].outbox,null);await f.restart().poll();assert.equal(rejected,1);
});

test('Reads overlap within the configured bound; all mutations stay serial',async()=>{
 const f=fixture();for(let n=2;n<=9;n++)f.addPair(n);const api=f.dependencies.api;let inFlight=0,maximum=0,writing=0;
 f.dependencies.api=async(...args)=>{if(args[3]!==undefined){assert.equal(inFlight,0);assert.equal(writing,0);writing++;try{return await api(...args);}finally{writing--;}}inFlight++;maximum=Math.max(maximum,inFlight);try{await new Promise(r=>setImmediate(r));return await api(...args);}finally{inFlight--;}};
 for(let n=1;n<=9;n++)f.teamReact('t'+n,teamsPrimary,['👍']);const worker=createFreshReactions(f.dependencies);await worker.poll();assert.equal(maximum,6);assert.equal(f.mutations.length,9);assert.equal(worker.state().scanned,9);
});

for(const route of [dm,channel])test(route.kind+' lowercase Zoom user IDs bind through exact authored member IDs',async()=>{
 const f=fixture({route,lowerUserIds:true,firstPlatform:'zoom'});f.addPair(2);f.zoomReact('z2',zoomPrimary,['👍']);f.teamReact('t1',teamsPrimary,['❤']);await f.worker.poll();assert.equal(f.mutations.length,2);assert.equal(f.worker.state().held,0);assert.deepEqual(Object.values(f.state.pairs).map(p=>p.snapshots).sort((a,b)=>a.zoomPrimary.length-b.zoomPrimary.length),[{teamsPrimary:['❤'],zoomPrimary:[]},{teamsPrimary:[],zoomPrimary:['👍']}]);
});

test('Exact member bindings survive cursor rotation but never cross routes or actors',async()=>{
 const f=fixture({lowerUserIds:true,firstPlatform:'zoom'});f.addPair(2);f.zoomReact('z2',zoomPrimary,['👍']);const worker=createFreshReactions({...f.dependencies,maxPairsPerPoll:1});await worker.poll();assert.equal(f.mutations.length,0);await worker.poll();assert.equal(f.mutations.length,1);assert.equal(f.mutations[0].platform,'ms');
 const g=fixture({lowerUserIds:true});g.messages.z1.reactions=[{emoji:'👍',user_ids:[zoomPrimary.zoomUserId.toLowerCase()],member_ids:['unbound-member']}];await g.worker.poll();assert.equal(g.mutations.length,0);assert.equal(Object.values(g.state.pairs)[0].error,'Exact reaction membership unavailable');
});

test('Accepted-but-lost response is confirmed by exact readback after restart without another write',async()=>{
 const f=fixture();f.zoomReact('z1',zoomPrimary,['👍']);const api=f.dependencies.api;let once=true;f.dependencies.api=async(...args)=>{const result=await api(...args);if(args[3]!==undefined&&once){once=false;throw Error('Accepted response lost');}return result;};let worker=createFreshReactions(f.dependencies);await worker.poll();assert.equal(f.mutations.length,1);assert.equal(worker.state().held,1);worker=createFreshReactions(f.dependencies);await worker.poll();assert.equal(f.mutations.length,1);assert.equal(worker.state().held,0);assert.equal(worker.state().reconciled,1);await worker.poll();assert.equal(f.mutations.length,1);
});

test('Accepted Zoom write with delayed visibility confirms later without retrying it',async()=>{
 const options={lowerUserIds:true,badReadback:true},f=fixture(options);f.teamReact('t1',teamsPrimary,['👍']);await f.worker.poll();assert.equal(f.worker.state().held,1);options.badReadback=false;await f.restart().poll();assert.equal(f.mutations.length,1);assert.equal(Object.values(f.state.pairs)[0].outbox,null);assert.deepEqual(Object.values(f.state.pairs)[0].snapshots.teamsPrimary,['👍']);
});

test('Uncertain reaction with absent target, wrong author or changed request binding stays held without a write',async()=>{
 for(const mode of ['absent','wrong-author','wrong-hash']){const f=fixture({lostMutation:1});f.zoomReact('z1',zoomPrimary,['👍']);await f.worker.poll();if(mode!=='absent')f.messages.t1.reactions=[{reactionType:'👍',user:{user:{id:mode==='wrong-author'?'stranger':zoomPrimary.teamsUserId}}}];if(mode==='wrong-hash'){const state=f.state;Object.values(state.pairs)[0].outbox.requestHash='f'.repeat(64);f.dependencies.save(FRESH_REACTIONS,state);}await f.restart().poll();assert.equal(f.mutations.length,1);assert(Object.values(f.state.pairs)[0].outbox);}
});

test('Snapshot errors clear after a successful exact read and HTTP permission errors are visible',async()=>{
 const options={badReadId:'t1'},f=fixture(options);await f.worker.poll();assert.equal(f.worker.state().snapshotErrors,1);options.badReadId=null;await f.worker.poll();assert.equal(f.worker.state().snapshotErrors,0);assert.equal(Object.values(f.state.pairs)[0].error,undefined);const api=f.dependencies.api;f.dependencies.api=async(...args)=>{if(args[3]===undefined)throw Error('zoom GET HTTP 403');return api(...args);};const worker=createFreshReactions(f.dependencies);await worker.poll();assert.equal(worker.state().pendingPermission,true);assert.equal(f.mutations.length,0);
});

test('Round-robin bounded reads eventually inspect every confirmed pair',async()=>{
 const f=fixture();for(let n=2;n<=7;n++)f.addPair(n);const worker=createFreshReactions({...f.dependencies,maxPairsPerPoll:3});await worker.poll();await worker.poll();await worker.poll();for(let n=1;n<=7;n++)assert(f.calls.some(c=>c.path.includes('/z'+n+'?')));assert.throws(()=>createFreshReactions({...f.dependencies,maxConcurrentPairs:4}));
});
