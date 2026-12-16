import assert from 'node:assert/strict';
import test from 'node:test';
import {createFreshForwarder,FRESH_POLICY,FRESH_STATE,FRESH_CAPACITY} from '../src/fresh-forwarder.js';
const clone=structuredClone,now=Date.parse('2026-12-15T23:30:00Z'),cutover='2026-12-15T23:25:00Z';
const people=[{teamsUserId:'teamsPrimary-ms',zoomUserId:'teamsPrimary-z',microsoftEmail:'teams.user@example.test',zoomEmail:'teams.user@example.test'},{teamsUserId:'zoomPrimary-ms',zoomUserId:'zoomPrimary-z',microsoftEmail:'zoom.user@example.test',zoomEmail:'zoom.user@example.test'}];
const channel={id:'fresh-channel',kind:'channel',teams:{teamId:'team',channelId:'channel'},zoom:{channelId:'zoom-channel'},participants:people};
const dm={id:'fresh-dm',kind:'dm',teams:{chatId:'pilot-chat'},zoom:{contact:people[0].zoomEmail},participants:people};
const ms=(id,extra={})=>({id,messageType:'message',createdDateTime:'2026-12-15T23:26:00Z',from:{user:{id:'teamsPrimary-ms'}},body:{contentType:'text',content:'Fresh text'},...extra});
const zoom=(id,extra={})=>({id,date_time:'2026-12-15T23:26:00Z',sender_id:'zoomPrimary-z',sender:people[1].zoomEmail,message:'Fresh text',message_type:'plain_text_message',...extra});
function fixture(options={}){
 let state,policy={version:1,enabled:true,cutover,routes:clone(options.routes||[channel])},timerCallback,timers=0,saveCount=0;
 const f={reads:[],saves:[],lists:[],prepares:[],sends:[],proofs:[],messages:{ms:[],zoom:[]}};
 const dependencies={
  clock:()=>now,
  read:(name,fallback)=>{f.reads.push(name);assert([FRESH_POLICY,FRESH_STATE].includes(name),'Legacy queues never read');return clone(name===FRESH_POLICY?policy:state??fallback);},
  save:(name,value)=>{assert.equal(name,FRESH_STATE);saveCount++;if(options.failSave===saveCount)throw Error('Disk failure');state=clone(value);f.saves.push(clone(value));},
  list:async(route,platform)=>{f.lists.push({route,platform});if(options.listFail===platform)throw Error('List failed');return clone(f.messages[platform]);},
  prepare:async(route,platform,message,actor)=>{f.prepares.push({route,platform,message,actor});if(options.badPrep===message.id)throw Error('Unsupported attachment');return {text:message.body?.content||message.message};},
  send:async(route,platform,payload,actor,parentId)=>{f.sends.push({route,platform,payload,actor,parentId});if(options.lostSend===f.sends.length)throw Error('Lost response');return {id:'destination-'+f.sends.length};},
  verify:async(route,platform,id,actor,source,parentId)=>{f.proofs.push({route,platform,id,actor,source,parentId});if(options.badProof===source.id)throw Error('Readback missing');return {id};},
  setIntervalFn:(fn,ms)=>{assert.equal(ms,5000);timers++;timerCallback=fn;return {unref(){}};},clearIntervalFn:()=>{timers--;}
 };
 Object.defineProperties(f,{state:{get:()=>clone(state)},policy:{get:()=>policy},timers:{get:()=>timers}});
 f.dependencies=dependencies;f.worker=createFreshForwarder(dependencies);f.tick=()=>timerCallback?.();f.restart=()=>createFreshForwarder(dependencies);return f;
}
test('Factory is inert; explicit disabled start creates no polling or timer',async()=>{
 const f=fixture();assert.deepEqual(f.reads,[]);f.policy.enabled=false;await f.worker.start();assert.equal(f.timers,0);assert.equal(f.lists.length,0);assert.equal(f.saves.length,0);
});
test('Explicit start polls then repeats independently of events; stop clears timer',async()=>{
 const f=fixture();await f.worker.start();assert.equal(f.timers,1);assert.equal(f.lists.length,2);assert.equal(f.worker.status().running,true);f.worker.stop();assert.equal(f.timers,0);assert.equal(f.worker.status().running,false);
});
for(const route of [channel,dm])test(route.kind+' relays only fresh primary authors in both directions',async()=>{
 const f=fixture({routes:[route]});f.messages.ms=[ms('t')];f.messages.zoom=[zoom('z')];await f.worker.poll();assert.equal(f.sends.length,2);assert.deepEqual(f.sends.map(v=>v.platform),['zoom','ms']);assert.equal(f.sends[0].actor.teamsUserId,'teamsPrimary-ms');assert.equal(f.sends[1].actor.zoomUserId,'zoomPrimary-z');assert(f.proofs.every(p=>p.source.id==='t'||p.source.id==='z'));assert(f.reads.every(n=>[FRESH_POLICY,FRESH_STATE].includes(n)));
});
test('Pre-cutover edits, missing creation time and future dates never reach preparation',async()=>{
 const f=fixture();f.messages.ms=[ms('old',{createdDateTime:'2026-12-15T22:00:00Z',lastModifiedDateTime:'2026-12-15T23:29:00Z'}),ms('missing',{createdDateTime:undefined,lastModifiedDateTime:'2026-12-15T23:29:00Z'}),ms('future',{createdDateTime:'2026-12-16T23:26:00Z'})];await f.worker.poll();assert.equal(f.prepares.length,0);assert.equal(f.saves.length,0);
});
test('Primary author filters skip shadow echoes and unknown identities',async()=>{
 const f=fixture();f.messages.ms=[ms('shadow',{from:{user:{id:'zoomPrimary-ms'}}}),ms('stranger',{from:{user:{id:'other'}}})];f.messages.zoom=[zoom('shadow-z',{sender_id:'teamsPrimary-z',sender:people[0].zoomEmail}),zoom('unknown',{sender_id:'unknown'})];await f.worker.poll();assert.equal(f.sends.length,0);assert.equal(f.prepares.length,0);
});
test('Zoom email-only author from pinned enrollment remains compatible; contradictory immutable ID rejects',async()=>{
 const f=fixture();f.messages.zoom=[zoom('email',{sender_id:undefined,sender:people[1].zoomEmail}),zoom('conflict',{sender_id:'other',sender:people[1].zoomEmail}),zoom('empty',{sender_id:undefined,sender:undefined})];await f.worker.poll();assert.equal(f.sends.length,1);assert.equal(f.prepares[0].message.id,'email');
});
test('Duplicate events and restarts never send an existing source again',async()=>{
 const f=fixture();f.messages.ms=[ms('once'),ms('once')];await f.worker.poll();await f.worker.poll();await f.restart().poll();assert.equal(f.sends.length,1);
});
test('Edited fresh source is held while its original destination receipt is retained',async()=>{
 const f=fixture();f.messages.ms=[ms('edited')];await f.worker.poll();f.messages.ms=[ms('edited',{body:{contentType:'text',content:'Changed'}})];await f.worker.poll();const r=Object.values(f.state.records)[0];assert.equal(r.status,'held');assert.equal(r.destinationId,'destination-1');assert.equal(f.sends.length,1);
});
test('Lost outcome is held per source and another fresh message still proceeds',async()=>{
 const f=fixture({lostSend:1});f.messages.ms=[ms('uncertain'),ms('next')];await f.worker.poll();assert.equal(f.sends.length,2);assert.deepEqual(Object.values(f.state.records).map(r=>r.status),['pending','confirmed']);await f.restart().poll();assert.equal(f.sends.length,2);
});
test('Failed recipient verification holds issued source while another proceeds',async()=>{
 const f=fixture({badProof:'unverified'});f.messages.ms=[ms('unverified'),ms('next')];await f.worker.poll();assert.equal(f.sends.length,2);assert.deepEqual(Object.values(f.state.records).map(r=>r.status),['issued','confirmed']);await f.restart().poll();assert.equal(f.sends.length,2);
});
test('Unsupported preparation is isolated without any POST for that source',async()=>{
 const f=fixture({badPrep:'unsupported'});f.messages.ms=[ms('unsupported'),ms('next')];await f.worker.poll();assert.equal(f.sends.length,1);assert.deepEqual(Object.values(f.state.records).map(r=>r.status),['held','confirmed']);
});
test('Wrong declared channel and DM contact are held before preparation',async()=>{
 const a=fixture();a.messages.ms=[ms('wrong',{channelIdentity:{teamId:'other',channelId:'channel'}})];a.messages.zoom=[zoom('wrong-z',{channel_id:'other'})];await a.worker.poll();assert.equal(a.prepares.length,0);assert.equal(a.sends.length,0);
 const b=fixture({routes:[dm]});b.messages.zoom=[zoom('wrong-contact',{to_contact:'stranger@example.test'})];await b.worker.poll();assert.equal(b.prepares.length,0);
});
test('New replies use only newly confirmed parent mappings; unknown parents hold',async()=>{
 const f=fixture();f.messages.ms=[ms('root'),ms('reply',{replyToId:'root',createdDateTime:'2026-12-15T23:27:00Z'}),ms('old-reply',{replyToId:'old-before-cutover',createdDateTime:'2026-12-15T23:28:00Z'})];await f.worker.poll();assert.equal(f.sends.length,2);assert.equal(f.sends[1].parentId,'destination-1');assert.equal(Object.values(f.state.records).filter(r=>r.status==='held').length,1);
});
test('List failure on one platform does not stop the other platform',async()=>{
 const f=fixture({listFail:'ms'});f.messages.zoom=[zoom('works')];await f.worker.poll();assert.equal(f.sends.length,1);assert.equal(f.worker.status().listErrors.length,1);
});
test('Persistence failure before publication prevents POST and latches further work',async()=>{
 const f=fixture({failSave:2});f.messages.ms=[ms('no-send')];await f.worker.poll();await f.worker.poll();assert.equal(f.sends.length,0);assert(f.worker.status().error);
});
test('New policy route aliases cannot remint an old physical source receipt',async()=>{
 const f=fixture();f.messages.ms=[ms('once')];await f.worker.poll();f.policy.routes[0].id='renamed';await f.worker.poll();assert.equal(f.sends.length,1);
});
test('Caller message mutation across await cannot change the immutable queued publication',async()=>{
 const f=fixture();const original=ms('frozen');f.dependencies.list=async(route,platform)=>platform==='ms'?[original]:[];f.dependencies.prepare=async()=>{original.body.content='After snapshot';return {text:'Frozen payload'};};f.worker=createFreshForwarder(f.dependencies);await f.worker.poll();assert.equal(f.sends[0].payload.text,'Frozen payload');
});

for(const mediaRoute of [dm,channel])test('Unresolved '+mediaRoute.kind+' media retains its bound review receipt while sending only verified text once',async()=>{
 const f=fixture({routes:[mediaRoute]});f.messages.zoom=[zoom('partial',{message_type:'file_and_text'})];
 const {createHash}=await import('node:crypto'),hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
 f.dependencies.prepare=async(route,platform,message,actor)=>{const payload={body:{contentType:'html',content:'<p>Fresh text</p><p>Attachment status is unverified.</p>'}};return {...payload,freshMediaReview:{sourceId:message.id,actorZoomId:actor.zoomUserId,contactZoomId:'teamsPrimary-z',sourceType:'file_and_text',sourceTextHash:hash({message:message.message,rich_text:[]}),payloadHash:hash(payload)}};};
 f.worker=createFreshForwarder(f.dependencies);await f.worker.poll();assert.equal(f.sends.length,1);assert(!Object.hasOwn(f.sends[0].payload,'freshMediaReview'));const receipt=Object.values(f.state.records)[0];assert.equal(receipt.status,'confirmed');assert.equal(receipt.mediaReview.sourceId,'partial');assert.equal(f.worker.status().mediaUnverified,1);await f.restart().poll();assert.equal(f.sends.length,1);
});
test('Forged partial-media binding is held without a POST while another source continues',async()=>{
 const f=fixture({routes:[dm]});f.messages.zoom=[zoom('forged'),zoom('normal')];const original=f.dependencies.prepare;f.dependencies.prepare=async(...args)=>args[2].id==='forged'?{body:{contentType:'html',content:'Attachment status is unverified.'},freshMediaReview:{sourceId:'other'}}:original(...args);f.worker=createFreshForwarder(f.dependencies);await f.worker.poll();assert.equal(f.sends.length,1);assert.equal(Object.values(f.state.records)[0].status,'held');
});

test('Zoom millisecond timestamp wins over a truncated date_time at the cutover boundary',async()=>{
 const f=fixture();f.policy.cutover='2026-12-15T23:25:00.500Z';
 f.messages.zoom=[zoom('milliseconds',{date_time:'2026-12-15T23:25:00Z',timestamp:Date.parse('2026-12-15T23:25:00.750Z')})];
 await f.worker.poll();assert.equal(f.sends.length,1);assert.equal(f.prepares[0].message.id,'milliseconds');
});

test('Issued destination gets one later read-only check and confirms without a second publication',async()=>{
 const f=fixture(),original=f.dependencies.verify;let attempts=0;
 f.dependencies.verify=async(...args)=>{const proof=await original(...args);if(++attempts===1)throw Error('Recipient 404 until visible');return proof;};
 f.worker=createFreshForwarder(f.dependencies);f.messages.ms=[ms('delayed')];
 await f.worker.poll();assert.equal(f.sends.length,1);assert.equal(Object.values(f.state.records)[0].status,'issued');assert.equal(Object.values(f.state.records)[0].verificationAttempts,1);
 await f.worker.poll();assert.equal(f.sends.length,1);assert.equal(attempts,2);assert.equal(Object.values(f.state.records)[0].status,'confirmed');assert(!Object.hasOwn(Object.values(f.state.records)[0],'error'));
 await f.restart().poll();assert.equal(f.sends.length,1);assert.equal(attempts,2);
});

test('Wrong recipient author or file can never confirm and checks stop at three total',async()=>{
 for(const reason of ['Wrong immutable author','Wrong original file']){
  const f=fixture(),original=f.dependencies.verify;let attempts=0;
  f.dependencies.verify=async(...args)=>{if(args[4].id==='wrong'){attempts++;throw Error(reason);}return original(...args);};
  f.worker=createFreshForwarder(f.dependencies);f.messages.ms=[ms('wrong')];
  for(let i=0;i<5;i++)await f.worker.poll();assert.equal(f.sends.length,1);assert.equal(attempts,3);assert.equal(Object.values(f.state.records)[0].status,'issued');assert.equal(Object.values(f.state.records)[0].verificationAttempts,3);
  f.messages.ms.push(ms('another'));await f.worker.poll();assert.equal(f.sends.length,2);assert.equal(attempts,3);assert.equal(Object.values(f.state.records)[1].status,'confirmed');
 }
});

test('Unknown pending outcome never receives a verification retry or a repeated POST',async()=>{
 const f=fixture({lostSend:1});f.messages.ms=[ms('pending')];await f.worker.poll();await f.worker.poll();await f.restart().poll();assert.equal(f.sends.length,1);assert.equal(f.proofs.length,0);assert.equal(Object.values(f.state.records)[0].status,'pending');
});

test('Restart can read-check an unchanged issued source but an edited source remains held',async()=>{
 const f=fixture(),original=f.dependencies.verify;let attempts=0;
 f.dependencies.verify=async(...args)=>{const proof=await original(...args);if(++attempts===1)throw Error('Initial 404');return proof;};
 f.worker=createFreshForwarder(f.dependencies);f.messages.ms=[ms('issued')];await f.worker.poll();await f.restart().poll();assert.equal(attempts,2);assert.equal(f.sends.length,1);assert.equal(Object.values(f.state.records)[0].status,'confirmed');
 const g=fixture({badProof:'changed'});g.messages.ms=[ms('changed')];await g.worker.poll();g.messages.ms=[ms('changed',{body:{contentType:'text',content:'Edited after publication'}})];await g.restart().poll();assert.equal(g.proofs.length,1);assert.equal(g.sends.length,1);assert.equal(Object.values(g.state.records)[0].status,'held');
});

test('Repeated issued event aliases consume at most one verification check in each poll',async()=>{
 const f=fixture({badProof:'aliases'});f.messages.ms=[ms('aliases'),ms('aliases')];await f.worker.poll();assert.equal(f.proofs.length,1);await f.worker.poll();assert.equal(f.proofs.length,2);assert.equal(f.sends.length,1);
});

test('Old v8 issued receipt without a counter is treated as having used its initial check',async()=>{
 const f=fixture({badProof:'old-issued'});f.messages.ms=[ms('old-issued')];await f.worker.poll();const state=f.state;for(const r of Object.values(state.records))delete r.verificationAttempts;
 const original=f.dependencies.read;f.dependencies.read=(name,fallback)=>name===FRESH_STATE?clone(state):original(name,fallback);
 let saves=0;const save=f.dependencies.save;f.dependencies.save=(name,value)=>{saves++;for(const k of Object.keys(state.records))delete state.records[k];Object.assign(state,clone(value));return save(name,value);};
 await f.restart().poll();assert.equal(Object.values(state.records)[0].verificationAttempts,2);assert.equal(f.sends.length,1);assert(saves>=1);
});

function swappedDm(){return {...clone(dm),sourceUsers:{ms:people[1].microsoftEmail,zoom:people[0].zoomEmail},zoom:{contact:people[1].zoomEmail},notBefore:'2026-12-15T23:28:00Z'};}
test('Explicit complementary DM roles forward TeamsPrimary Zoom and ZoomPrimary Teams after arm time',async()=>{
 const route=swappedDm(),f=fixture({routes:[route]});
 f.messages.zoom=[zoom('teamsPrimary-client',{date_time:'2026-12-15T23:29:00Z',sender_id:'teamsPrimary-z',sender:people[0].zoomEmail,to_contact:people[1].zoomEmail}),zoom('old-teamsPrimary-shadow',{sender_id:'teamsPrimary-z',sender:people[0].zoomEmail,to_contact:people[1].zoomEmail}),zoom('zoomPrimary-not-primary',{date_time:'2026-12-15T23:29:00Z'})];
 f.messages.ms=[ms('zoomPrimary-client',{createdDateTime:'2026-12-15T23:29:00Z',from:{user:{id:'zoomPrimary-ms'}}}),ms('teamsPrimary-not-primary',{createdDateTime:'2026-12-15T23:29:00Z'})];
 await f.worker.poll();assert.equal(f.sends.length,2);assert.equal(f.sends[0].actor.teamsUserId,'zoomPrimary-ms');assert.equal(f.sends[0].platform,'zoom');assert.equal(f.sends[0].route.zoom.contact,people[1].zoomEmail);assert.equal(f.sends[1].actor.zoomUserId,'teamsPrimary-z');assert.equal(f.sends[1].platform,'ms');assert(f.prepares.every(call=>!call.message.id.includes('shadow')&&!call.message.id.includes('not-primary')));
});
test('Role swap rejects same-person primary roles, absent cutover and wrong contact',async()=>{
 for(const mutate of [r=>r.sourceUsers.zoom=r.sourceUsers.ms,r=>delete r.notBefore,r=>r.notBefore='2026-12-15T23:00:00Z',r=>r.zoom.contact=people[0].zoomEmail,r=>r.sourceUsers.zoom='unknown@example.test']){
  const route=swappedDm();mutate(route);const f=fixture({routes:[route]});f.messages.zoom=[zoom('blocked')];await f.worker.poll();assert.equal(f.lists.length,0);assert.equal(f.sends.length,0);assert(f.worker.status().error);
 }
});
test('Swapped DM unresolved-media receipt binds TeamsPrimary as source and ZoomPrimary as contact',async()=>{
 const route=swappedDm(),f=fixture({routes:[route]});f.messages.zoom=[zoom('swapped-partial',{date_time:'2026-12-15T23:29:00Z',sender_id:'teamsPrimary-z',sender:people[0].zoomEmail,to_contact:people[1].zoomEmail,message_type:'file_and_text'})];
 const {createHash}=await import('node:crypto'),hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
 f.dependencies.prepare=async(route,platform,message,actor)=>{const payload={body:{contentType:'html',content:'Attachment status is unverified.'}};return {...payload,freshMediaReview:{sourceId:message.id,actorZoomId:'teamsPrimary-z',contactZoomId:'zoomPrimary-z',sourceType:'file_and_text',sourceTextHash:hash({message:message.message,rich_text:[]}),payloadHash:hash(payload)}};};
 f.worker=createFreshForwarder(f.dependencies);await f.worker.poll();assert.equal(f.sends.length,1);assert.equal(Object.values(f.state.records)[0].mediaReview.contactZoomId,'zoomPrimary-z');
});

test('Current source fingerprints ignore only reaction and child-list decorations',async()=>{
 const f=fixture();f.messages.ms=[ms('decorated')];await f.worker.poll();assert.equal(Object.values(f.state.records)[0].sourceHashVersion,3);
 f.messages.ms=[ms('decorated',{reactions:[{reactionType:'like'}],replies:[{id:'child',body:{content:'A separate child'}}],lastModifiedDateTime:'2026-12-15T23:29:00Z','@odata.etag':'changed'})];
 await f.worker.poll();await f.restart().poll();assert.equal(f.sends.length,1);assert.equal(Object.values(f.state.records)[0].status,'confirmed');
 f.messages.ms[0].body.content='Actually edited';await f.worker.poll();assert.equal(f.sends.length,1);assert.equal(Object.values(f.state.records)[0].status,'held');
});
test('Current source fingerprints still bind media and immutable author fields',async()=>{
 for(const mutate of [m=>m.attachments=[{id:'new-file',contentType:'reference',contentUrl:'https://tenant.sharepoint.com/other'}],m=>m.from.user.id='other-author']){
  const f=fixture();f.messages.ms=[ms('edited-binding')];await f.worker.poll();mutate(f.messages.ms[0]);await f.worker.poll();assert.equal(f.sends.length,1);assert.equal(Object.values(f.state.records)[0].status,'held');
 }
});
test('Unversioned old receipts retain raw hashes without migration or re-publication',async()=>{
 const f=fixture();f.messages.ms=[ms('old-hash')];await f.worker.poll();const state=f.state,{releaseBodyHash}=await import('../src/release-controls.js');
 for(const record of Object.values(state.records)){delete record.sourceHashVersion;record.sourceHash=releaseBodyHash(JSON.parse(JSON.stringify(f.messages.ms[0])));}
 const original=f.dependencies.read;f.dependencies.read=(name,fallback)=>name===FRESH_STATE?clone(state):original(name,fallback);
 const originalSave=f.dependencies.save;f.dependencies.save=(name,value)=>{Object.assign(state,clone(value));return originalSave(name,value);};
 f.messages.ms[0].reactions=[{reactionType:'like'}];await f.restart().poll();assert.equal(f.sends.length,1);assert.equal(Object.values(state.records)[0].status,'held');assert(!Object.hasOwn(Object.values(state.records)[0],'sourceHashVersion'));
});
test('TeamsPrimary Teams reply to a new bridged ZoomPrimary Zoom root uses its inverse source mapping',async()=>{
 const f=fixture();f.messages.zoom=[zoom('zoomPrimary-zoom-root')];await f.worker.poll();assert.equal(f.sends[0].platform,'ms');
 f.messages.ms=[ms('teamsPrimary-teams-reply',{replyToId:'destination-1',createdDateTime:'2026-12-15T23:27:00Z'})];await f.worker.poll();assert.equal(f.sends.length,2);assert.equal(f.sends[1].platform,'zoom');assert.equal(f.sends[1].parentId,'zoomPrimary-zoom-root');
 const reply=Object.values(f.state.records).find(r=>r.sourceId==='teamsPrimary-teams-reply');assert.equal(reply.teamsParent,'destination-1');assert.equal(reply.zoomParent,'zoomPrimary-zoom-root');
});
test('ZoomPrimary Zoom reply to a new bridged TeamsPrimary Teams root uses its inverse source mapping',async()=>{
 const f=fixture();f.messages.ms=[ms('teamsPrimary-teams-root')];await f.worker.poll();assert.equal(f.sends[0].platform,'zoom');
 f.messages.zoom=[zoom('zoomPrimary-zoom-reply',{reply_main_message_id:'destination-1',is_reply:true,date_time:'2026-12-15T23:27:00Z'})];await f.worker.poll();assert.equal(f.sends.length,2);assert.equal(f.sends[1].platform,'ms');assert.equal(f.sends[1].parentId,'teamsPrimary-teams-root');
 const reply=Object.values(f.state.records).find(r=>r.sourceId==='zoomPrimary-zoom-reply');assert.equal(reply.zoomParent,'destination-1');assert.equal(reply.teamsParent,'teamsPrimary-teams-root');
});
test('Direct source-parent replies preserve both exact platform parents for reaction lookup',async()=>{
 const f=fixture();f.messages.ms=[ms('own-root'),ms('own-reply',{replyToId:'own-root',createdDateTime:'2026-12-15T23:27:00Z'})];await f.worker.poll();assert.equal(f.sends.length,2);
 const reply=Object.values(f.state.records).find(r=>r.sourceId==='own-reply');assert.equal(reply.teamsParent,'own-root');assert.equal(reply.zoomParent,'destination-1');
});
