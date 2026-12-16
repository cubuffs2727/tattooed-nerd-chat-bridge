// Independent adversarial cases. Only synthetic stores and fake providers.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createFreshReactions,FRESH_REACTIONS} from '../src/fresh-reactions.js';
import {createFreshPresence} from '../src/fresh-presence.js';
import {createFreshAuxiliary} from '../src/fresh-auxiliary.js';
import {releaseBodyHash} from '../src/release-controls.js';

const P='teams.user@example.test',M='zoom.user@example.test',now=Date.parse('2026-12-16T03:00:00Z');
const teamsPrimary={teamsUserId:'teamsPrimary-ms',zoomUserId:'teamsPrimary-z',microsoftEmail:P,zoomEmail:P};
const zoomPrimary={teamsUserId:'zoomPrimary-ms',zoomUserId:'zoomPrimary-z',microsoftEmail:M,zoomEmail:M};
const route={id:'independent-fresh',kind:'channel',teams:{teamId:'team',channelId:'channel'},zoom:{channelId:'zoom-channel'},participants:[teamsPrimary,zoomPrimary]};
const physical={kind:route.kind,teams:route.teams,zoom:route.zoom,participants:[teamsPrimary,zoomPrimary]};
const hash=releaseBodyHash(physical),sourceId='teams-fresh',destinationId='zoom-fresh',key=releaseBodyHash([hash,'ms',sourceId]);
function reactions(options={}){
 const log=[],saved=[],reads=[],mutations=[];
 const state={'fresh-forwarding-policy':{version:1,enabled:true,reactionsEnabled:true,cutover:new Date(now-60000).toISOString(),routes:[structuredClone(route)]},'fresh-forwarding-state':{version:1,records:{[key]:{status:'confirmed',platform:'ms',sourceId,destinationId,routeHash:hash,sourceHash:'a'.repeat(64),sourceTime:now-1000}}}};
 let saveCount=0;
 const messages={ms:{id:sourceId,messageType:'message',from:{user:{id:teamsPrimary.teamsUserId}},channelIdentity:route.teams,reactions:[]},zoom:{id:destinationId,sender_id:teamsPrimary.zoomUserId,sender:P,channel_id:route.zoom.channelId,reactions:[{emoji:'👍',user_ids:[zoomPrimary.zoomUserId]}]}};
 const dependencies={clock:()=>now,read:(name,fallback)=>{reads.push(name);assert(['fresh-forwarding-policy','fresh-forwarding-state',FRESH_REACTIONS].includes(name));return structuredClone(state[name]??fallback);},save:(name,value)=>{
  assert.equal(name,FRESH_REACTIONS);saveCount++;if(options.failSave===saveCount)throw Error('Synthetic fsync failure');state[name]=structuredClone(value);saved.push(structuredClone(value));log.push('save');
 },api:async(platform,email,path,body,retry,method)=>{
  assert.equal(retry??0,0);assert.equal(platform==='ms'?path.includes(encodeURIComponent(sourceId)):path.includes(encodeURIComponent(destinationId)),true);
  if(body===undefined){if(options.wrongAuthor&&platform==='zoom')return {...structuredClone(messages.zoom),sender_id:'unknown'};return structuredClone(messages[platform]);}
  assert.equal(platform,'ms');assert.equal(email,M);assert.equal(method,'POST');assert(path.endsWith('/setReaction'));
  assert(Object.values(state[FRESH_REACTIONS].pairs).some(pair=>pair.outbox?.requestHash),'Durable intent must precede the mutation');
  mutations.push({platform,email,path,body});log.push('write');
  messages.ms.reactions=[{reactionType:'👍',user:{user:{id:zoomPrimary.teamsUserId}}}];
  if(options.lostResponse)throw Error('Accepted mutation response lost');return {};
 }};
 return {dependencies,state,reads,saved,mutations,log,worker:()=>createFreshReactions(dependencies)};
}

test('Independent default/version/feature gates permit no reaction provider activity',async()=>{
 for(const change of [p=>delete p.reactionsEnabled,p=>p.enabled=false,p=>p.version=2]){
  const f=reactions();change(f.state['fresh-forwarding-policy']);await f.worker().poll();assert.equal(f.mutations.length,0);assert.equal(f.saved.length,0);assert.deepEqual(f.reads,['fresh-forwarding-policy']);
 }
});

test('Independent confirmed old, issued, wrong-key and wrong-route receipts never open a provider message',async()=>{
 for(const change of [r=>r.status='issued',r=>r.sourceTime=now-120000,r=>r.routeHash='b'.repeat(64),r=>r.sourceId='another-source']){
  const f=reactions();change(f.state['fresh-forwarding-state'].records[key]);let calls=0;f.dependencies.api=async()=>{calls++;throw Error('No snapshot permitted');};await f.worker().poll();assert.equal(calls,0);assert.equal(f.saved.length,0);
 }
});

test('Independent wrong immutable reaction author never mutates the opposite platform',async()=>{
 const f=reactions({wrongAuthor:true});await f.worker().poll();assert.equal(f.mutations.length,0);assert(Object.values(f.state[FRESH_REACTIONS].pairs)[0].error);
});

test('Independent accepted-but-lost reaction outcome remains held after restart',async()=>{
 const f=reactions({lostResponse:true});await f.worker().poll();assert.equal(f.mutations.length,1);assert(Object.values(f.state[FRESH_REACTIONS].pairs)[0].outbox);await f.worker().poll();assert.equal(f.mutations.length,1);
});

test('Independent confirmation fsync failure preserves the durable intent and prevents a restarted duplicate',async()=>{
 const f=reactions({failSave:3});await f.worker().poll();assert.equal(f.mutations.length,1);assert(Object.values(f.state[FRESH_REACTIONS].pairs)[0].outbox);await f.worker().poll();assert.equal(f.mutations.length,1);
});

test('Independent mutation preparation fsync failure performs no external reaction write',async()=>{
 const f=reactions({failSave:2});const worker=f.worker();await worker.poll();await worker.poll();assert.equal(f.mutations.length,0);
});

test('Independent fresh presence cannot clean up an aged lease while policy is disabled',async()=>{
 const calls=[],reads=[],saves=[],store={'fresh-forwarding-policy':{version:1,enabled:false},'fresh-presence-lease':{lastZoomValue:'Busy',lastZoomWrite:now-100000},'fresh-calendar-presence-lease':{zoomPrimaryZoomActive:true,lastMarkZoomWrite:now-100000,restoreMarkZoom:'Available'}};
 const worker=createFreshPresence({api:async()=>{calls.push(true);throw Error('No provider while disabled');},read:(name,fallback)=>{reads.push(name);assert(['fresh-forwarding-policy','fresh-presence-lease','fresh-calendar-presence-lease','users','zoom-users'].includes(name));return structuredClone(store[name]??fallback);},save:(name,value)=>{saves.push(name);assert(name.startsWith('fresh-'));},identities:{zoomPrimaryMS:M,teamsPrimaryMS:P,zoomPrimaryZoom:M,teamsPrimaryZoom:P},clientId:'independent-client',clock:()=>now,setIntervalFn:()=>assert.fail('No implicit timers'),clearIntervalFn:()=>assert.fail('No timer ownership')});
 await worker.poll();assert.equal(calls.length,0);assert.equal(worker.state.enabled,false);assert(reads.every(name=>!['continuity-state','presence-lease','calendar-presence-lease','delivery-state'].includes(name)));
});

test('Independent missing presence permissions produce no provider reads or mutations',async()=>{
 let calls=0;
 const worker=createFreshPresence({api:async()=>{calls++;throw Error('Missing scope');},read:(name,fallback)=>name==='fresh-forwarding-policy'?{version:1,enabled:true,presence:{presenceEnabled:true,calendarPriorityEnabled:true,mode:'normal'}}:structuredClone(fallback),save:()=>assert.fail('Missing permission cannot acquire a lease'),identities:{zoomPrimaryMS:M,teamsPrimaryMS:P,zoomPrimaryZoom:M,teamsPrimaryZoom:P},clientId:'independent-client',clock:()=>now,setIntervalFn:()=>assert.fail('No implicit timer'),clearIntervalFn:()=>{}});
 await worker.poll();assert.equal(calls,0);assert.equal(worker.state.enabled,false);assert(worker.state.missingPermissions.length>0);
});

function auxiliary(f,request){
 return createFreshAuxiliary({read:f.dependencies.read,save:f.dependencies.save,request,clientId:'independent-client',clock:()=>now,setIntervalFn:()=>assert.fail('Auxiliary construction/poll cannot start a timer'),clearIntervalFn:()=>{}});
}

test('Independent auxiliary defaults remain lazy: no credentials, feature state, provider activity or timer',async()=>{
 const f=reactions();f.state['fresh-forwarding-policy']={version:1,enabled:true,routes:[structuredClone(route)]};
 const worker=auxiliary(f,async()=>assert.fail('No default provider activity'));await worker.poll();await worker.start();
 assert(f.reads.every(name=>name==='fresh-forwarding-policy'));assert.equal(f.saved.length,0);assert.equal(worker.status().running,false);
});

test('Independent auxiliary rechecks the feature flag at the final pre-fetch boundary',async()=>{
 const f=reactions();let denied=false;
 const worker=auxiliary(f,async(platform,email,path,body,beforeFetch,method)=>{
  if(body!==undefined){f.state['fresh-forwarding-policy'].reactionsEnabled=false;assert.throws(beforeFetch,/not enabled/);denied=true;throw Error('Feature disabled during credential await');}
  beforeFetch();return f.dependencies.api(platform,email,path,body,0,method);
 });
 await worker.poll();assert(denied);assert.equal(f.mutations.length,0);assert.equal(worker.status().reactions.held,1);
});

test('Independent auxiliary rechecks the exact confirmed pair at the final pre-fetch boundary',async()=>{
 const f=reactions();let denied=false;
 const worker=auxiliary(f,async(platform,email,path,body,beforeFetch,method)=>{
  if(body!==undefined){f.state['fresh-forwarding-state'].records[key].status='issued';assert.throws(beforeFetch,/outside a confirmed fresh pilot pair/);denied=true;throw Error('Mapped receipt changed during credential await');}
  beforeFetch();return f.dependencies.api(platform,email,path,body,0,method);
 });
 await worker.poll();assert(denied);assert.equal(f.mutations.length,0);assert.equal(worker.status().reactions.held,1);
});

test('Independent auxiliary normal presence writes only the opposite backup accounts under explicit policy',async()=>{
 const state={'fresh-forwarding-policy':{version:1,enabled:true,routes:[structuredClone(route)],presence:{presenceEnabled:true,calendarPriorityEnabled:false,mode:'normal'}},users:{zoomPrimary:{id:zoomPrimary.teamsUserId,userPrincipalName:M,tokens:{scope:'Presence.Read Presence.ReadWrite'}},teamsPrimary:{id:teamsPrimary.teamsUserId,userPrincipalName:P,tokens:{scope:'Presence.Read'}}},'zoom-users':{zoomPrimary:{id:zoomPrimary.zoomUserId,email:M,tokens:{scope:'user:read:presence_status'}},teamsPrimary:{id:teamsPrimary.zoomUserId,email:P,tokens:{scope:'user:read:presence_status user:update:presence_status'}}}};
 const writes=[];
 const worker=createFreshAuxiliary({read:(name,fallback)=>{assert(['fresh-forwarding-policy','fresh-presence-lease','fresh-calendar-presence-lease','users','zoom-users'].includes(name));return structuredClone(state[name]??fallback);},save:(name,value)=>{assert(name.startsWith('fresh-'));state[name]=structuredClone(value);},request:async(platform,email,path,body,beforeFetch,method)=>{
  beforeFetch();if(body===undefined){if(platform==='zoom')return {status:email===M?'Available':'Away'};assert.equal(email,P);assert.equal(path,'/me/presence');return {availability:'Available'};}
  writes.push({platform,email,path,method});assert(platform==='ms'&&email===M&&path.startsWith('/users/'+zoomPrimary.teamsUserId+'/presence/')||platform==='zoom'&&email===P&&path==='/users/me/presence_status');return {};
 },clientId:'independent-client',clock:()=>now,setIntervalFn:()=>assert.fail('No implicit timer'),clearIntervalFn:()=>{}});
 await worker.poll();assert.equal(writes.length,3);assert.equal(worker.status().presence.enabled,true);
});
