import {configFingerprint,roleUsers} from './config.js';
import {scopedUser,verifyScopes,providerJSON} from './provider-access.js';
const need=(v,m)=>{if(!v)throw Error(m);},same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const activeIntents=store=>{
 const forwarding=Object.values(store.read('fresh-forwarding-state',{records:{}}).records||{});if(forwarding.some(r=>['preparing','pending','issued'].includes(r.status)))return true;
 for(const n of ['fresh-native-file-state','fresh-office-preview-state','fresh-gif-direct-state','fresh-gif-upload-state'])if(Object.values(store.read(n,{entries:{}}).entries||{}).some(r=>r.status==='pending'))return true;
 return Object.values(store.read('fresh-credential-state',{attempts:{}}).attempts||{}).some(r=>r.status==='pending');
};
export function createController({config,store,runtime,fetcher=fetch,clock=Date.now}){
 const fingerprint=configFingerprint(config),{zoomPrimary,teamsPrimary}=roleUsers(config);let maintenance=true,busy=false;
 function enrollment({allowExpired=false}={}){
  need(store.read('fresh-credential-quarantine',[]).length===0,'An incomplete credential outcome needs explicit reconnection');
  return config.users.map(u=>{const ms=scopedUser(config,store,'ms',u,{allowExpired}),zoom=scopedUser(config,store,'zoom',u,{allowExpired});need(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(ms.id),'Microsoft identity must be an immutable directory GUID');verifyScopes(config,'ms',u,ms.tokens);verifyScopes(config,'zoom',u,zoom.tokens);return {key:u.key,teamsUserId:ms.id,zoomUserId:zoom.id,microsoftEmail:u.microsoftEmail,zoomEmail:u.zoomEmail};});
 }
 async function graph(user,p,body){const account=scopedUser(config,store,'ms',user);return providerJSON(fetcher,'https://graph.microsoft.com/v1.0'+p,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer '+account.tokens.access_token,...(body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)});}
 async function routes(participants,cutover){
  const result=[],installation=store.read('installation-state',{}),knownDM=installation.configFingerprint===fingerprint?installation.routes?.find(r=>r.kind==='dm')?.teams?.chatId:installation.preparedDM?.configFingerprint===fingerprint?installation.preparedDM.chatId:null;
  for(const r of config.routes){let teams=structuredClone(r.teams);
   if(r.kind==='dm'){
    if(!teams.chatId){
     if(knownDM)teams.chatId=knownDM;
     else{
      need(!installation.dmCreationPending,'DM creation outcome is uncertain; enter the existing chat ID rather than retrying');
      store.save('installation-state',{...installation,dmCreationPending:true,pendingConfigFingerprint:fingerprint});
      const chat=await graph(teamsPrimary,'/chats',{chatType:'oneOnOne',members:participants.map(p=>({'@odata.type':'#microsoft.graph.aadUserConversationMember',roles:['owner'],'user@odata.bind':"https://graph.microsoft.com/v1.0/users('"+p.teamsUserId+"')"}))});need(typeof chat.id==='string'&&chat.chatType==='oneOnOne','DM creation did not return an exact one-to-one chat');teams.chatId=chat.id;
      store.save('installation-state',{...installation,dmCreationPending:false,preparedDM:{configFingerprint:fingerprint,chatId:teams.chatId}});
     }
    }
    const members=await graph(teamsPrimary,'/chats/'+encodeURIComponent(teams.chatId)+'/members');need(Array.isArray(members.value)&&members.value.length===2&&participants.every(p=>members.value.filter(m=>m.userId===p.teamsUserId).length===1),'Teams DM members differ from the enrolled pair');
   }
   result.push({id:r.id,kind:r.kind,name:r.name,teams,zoom:r.kind==='dm'?{contact:teamsPrimary.zoomEmail}:structuredClone(r.zoom),participants:participants.map(({key,...p})=>p),notBefore:cutover});
  }
  return result;
 }
 async function activate(){
  need(!busy,'Another control operation is active');busy=true;
  try{need(maintenance,'Bridge is already forwarding');const people=enrollment(),existing=store.read('fresh-forwarding-policy',{version:1,enabled:false}),installation=store.read('installation-state',{}),unchanged=installation.configFingerprint===fingerprint;
   if(!unchanged){need(!activeIntents(store),'Uncertain delivery, file or credential outcomes require review before changing configuration');need(!installation.dmCreationPending,'DM creation outcome requires review');}
   let policy;
   if(unchanged&&existing.cutover){const savedPeople=existing.routes?.[0]?.participants;need(savedPeople&&same(savedPeople,people.map(({key,...p})=>p)),'Enrolled identities changed; review configuration');policy={...existing,enabled:true};}
   else{const cutover=new Date(clock()).toISOString(),configured=await routes(people,cutover);policy={version:1,enabled:true,cutover,routes:configured,reactionsEnabled:config.features.reactions,presence:{mode:'normal',presenceEnabled:config.features.presence,calendarPriorityEnabled:config.features.calendarPriority}};store.save('installation-state',{configFingerprint:fingerprint,routes:configured,activatedAt:cutover,dmCreationPending:false});}
   store.save('fresh-forwarding-policy',policy);maintenance=false;await runtime.start();const live=runtime.status();need(live.running!==false&&!live.error&&!(live.listErrors||[]).length,'Startup access checks failed; inspect local health before activating again');return status();
  }catch(e){maintenance=true;runtime.stop();const p=store.read('fresh-forwarding-policy',{version:1,enabled:false});if(p.enabled)store.save('fresh-forwarding-policy',{...p,enabled:false});throw e;}finally{busy=false;}
 }
 async function drain(){runtime.stop();for(let n=0;n<700;n++){const s=runtime.status();if(!s.busy&&!s.features?.busy)return;await new Promise(r=>setTimeout(r,100));}throw Error('A worker is still finishing; do not change configuration');}
 async function pause(){need(!busy,'Another control operation is active');busy=true;try{await drain();maintenance=true;const p=store.read('fresh-forwarding-policy',{version:1,enabled:false});store.save('fresh-forwarding-policy',{...p,enabled:false});return status();}finally{busy=false;}}
 async function shutdown(){await drain();maintenance=true;}
 async function resumeOnStartup(){const installation=store.read('installation-state',{}),policy=store.read('fresh-forwarding-policy',{enabled:false});if(policy.enabled&&installation.configFingerprint===fingerprint){enrollment({allowExpired:true});maintenance=false;await runtime.start();}return status();}
 function status(){const s=runtime.status(),installation=store.read('installation-state',{});return {maintenance,busy,configurationChanged:!!installation.configFingerprint&&installation.configFingerprint!==fingerprint,forwarding:s,connected:config.users.map(u=>({key:u.key,name:u.displayName,microsoft:has('ms',u),zoom:has('zoom',u)}))};}
 function has(platform,user){try{scopedUser(config,store,platform,user);return true;}catch{return false;}}
 return {activate,pause,resumeOnStartup,shutdown,status,enrollment};
}
