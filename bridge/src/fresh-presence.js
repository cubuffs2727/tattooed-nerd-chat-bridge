// Explicit fresh-pilot adapter around the established presence/calendar logic.
// It never reads old presence leases, continuity queues or message histories.
import {createPrimaryPresence} from './primary-presence.js';

const IDENTITIES=['zoomPrimaryMS','teamsPrimaryMS','zoomPrimaryZoom','teamsPrimaryZoom'];
const LEASES={'presence-lease':'fresh-presence-lease','calendar-presence-lease':'fresh-calendar-presence-lease'};
export function createFreshPresence({api,read,save,identities,clientId,clock=Date.now,setIntervalFn=setInterval,clearIntervalFn=clearInterval}){
 if([api,read,save,clock,setIntervalFn,clearIntervalFn].some(value=>typeof value!=='function')||!identities||IDENTITIES.some(key=>typeof identities[key]!=='string'||!identities[key])||typeof clientId!=='string'||!clientId)throw Error('Explicit fresh presence dependencies are required');
 const config=()=>{
  const policy=read('fresh-forwarding-policy',null);
  const value=policy?.presence;
  const active=policy?.version===1&&policy.enabled===true&&[undefined,'normal','zoom-only'].includes(value?.mode);
  return {mode:value?.mode==='zoom-only'?'zoom-only':'normal',presenceEnabled:active&&value?.presenceEnabled===true,calendarPriorityEnabled:active&&value?.calendarPriorityEnabled===true};
 };
 const mappedRead=(name,fallback)=>{
  if(name==='continuity-state')return config();
  if(Object.hasOwn(LEASES,name))return structuredClone(read(LEASES[name],fallback));
  if(['users','zoom-users'].includes(name))return structuredClone(read(name,fallback));
  throw Error('Unreviewed fresh presence read');
 };
 const mappedSave=(name,value)=>{
  if(!Object.hasOwn(LEASES,name))throw Error('Unreviewed fresh presence save');
  return save(LEASES[name],structuredClone(value));
 };
 const scopedApi=async(platform,email,path,body,retry=0,method,headers)=>{
  if(!config().presenceEnabled)throw Error('Fresh presence is not explicitly enabled');
  if(retry!==0||!['ms','zoom'].includes(platform)||typeof path!=='string'||path.startsWith('//'))throw Error('Unreviewed presence request');
  const verb=String(method||(body===undefined?'GET':'POST')).toUpperCase();
  const pilot=platform==='ms'?[identities.zoomPrimaryMS,identities.teamsPrimaryMS]:[identities.zoomPrimaryZoom,identities.teamsPrimaryZoom];
  if(!pilot.includes(email))throw Error('Presence actor is outside the pilot');
  if(headers!==undefined&&!(platform==='ms'&&verb==='GET'&&path.startsWith('/me/calendarView?')&&Object.keys(headers).length===1&&headers.Prefer==='outlook.timezone="UTC"'))throw Error('Unreviewed presence request headers');
  if(platform==='zoom'){
   if(path!=='/users/me/presence_status'||!['GET','PUT'].includes(verb)||verb==='GET'&&body!==undefined||verb==='PUT'&&(!body||Object.keys(body).some(key=>!['status','duration'].includes(key))||!['Available','Away','Do_Not_Disturb','Busy','Out_of_Office'].includes(body.status)||body.duration!==undefined&&body.duration!==5))throw Error('Unreviewed Zoom presence operation');
  }else if(verb==='GET'){
   if(body!==undefined||path!=='/me/presence'&&!path.startsWith('/me/calendarView?')||path==='/me/presence'&&email!==identities.teamsPrimaryMS)throw Error('Unreviewed Microsoft presence read');
   if(path.startsWith('/me/calendarView?')){
    const query=new URL(path,'https://graph.microsoft.com').searchParams;
    if(!query.get('startDateTime')||!query.get('endDateTime')||[...query.keys()].some(key=>!['startDateTime','endDateTime','$select','$top','$skiptoken','$skip'].includes(key))||query.get('$select')!=='id,start,end,showAs,isCancelled,responseStatus')throw Error('Unreviewed Microsoft calendar projection');
   }
  }else{
   const user=Object.values(mappedRead('users',{})).find(value=>(value.userPrincipalName||value.email)?.toLowerCase()===email.toLowerCase());
   const match=path.match(/^\/users\/([^/]+)\/presence\/(setPresence|setUserPreferredPresence|clearPresence|clearUserPreferredPresence)$/);
   if(verb!=='POST'||!user?.id||!match||match[1]!==encodeURIComponent(user.id)||!body||typeof body!=='object'||Array.isArray(body))throw Error('Unreviewed Microsoft presence mutation');
   const operation=match[2],keys=Object.keys(body);
   if(operation==='setPresence'&&(keys.some(key=>!['sessionId','availability','activity','expirationDuration'].includes(key))||body.sessionId!==clientId||body.availability!=='Available'||body.activity!=='Available'||body.expirationDuration!=='PT5M'))throw Error('Unreviewed presence session');
   if(operation==='setUserPreferredPresence'&&(keys.some(key=>!['availability','activity','expirationDuration'].includes(key))||body.expirationDuration!=='PT5M'||!['Available','Away','DoNotDisturb','Busy','Offline'].includes(body.availability)||body.activity!==(body.availability==='Offline'?'OffWork':body.availability)))throw Error('Unreviewed preferred presence');
   if(operation==='clearPresence'&&(keys.length!==1||body.sessionId!==clientId)||operation==='clearUserPreferredPresence'&&keys.length)throw Error('Unreviewed presence cleanup');
  }
  return api(platform,email,path,body,retry,verb,headers);
 };
 return createPrimaryPresence({api:scopedApi,read:mappedRead,save:mappedSave,identities,clientId,clock,runtimeEnabled:true,setIntervalFn,clearIntervalFn});
}
