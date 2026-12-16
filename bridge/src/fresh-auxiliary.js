// Explicit restoration of the established presence and reaction implementations.
import {createFreshPresence} from './fresh-presence.js';
import {createFreshReactions} from './fresh-reactions.js';
import {releaseBodyHash} from './release-controls.js';
import {canonicalEmoji} from './reactions.js';
import {deployment,zoomPrimary,teamsPrimary} from './deployment.js';
const ZOOM_PRIMARY_MS=zoomPrimary.microsoftEmail,TEAMS_PRIMARY_MS=teamsPrimary.microsoftEmail,ZOOM_PRIMARY_ZOOM=zoomPrimary.zoomEmail,TEAMS_PRIMARY_ZOOM=teamsPrimary.zoomEmail;
const identities={zoomPrimaryMS:ZOOM_PRIMARY_MS,teamsPrimaryMS:TEAMS_PRIMARY_MS,zoomPrimaryZoom:ZOOM_PRIMARY_ZOOM,teamsPrimaryZoom:TEAMS_PRIMARY_ZOOM};
const need=(v,m)=>{if(!v)throw Error(m);};
const binding=r=>releaseBodyHash({kind:r.kind,teams:r.teams,zoom:r.zoom,participants:r.participants.map(p=>Object.fromEntries(['teamsUserId','zoomUserId','microsoftEmail','zoomEmail'].map(k=>[k,p[k]]))).sort((a,b)=>a.teamsUserId.localeCompare(b.teamsUserId))});
const base=r=>r.kind==='dm'?'/chats/'+encodeURIComponent(r.teams.chatId)+'/messages':'/teams/'+encodeURIComponent(r.teams.teamId)+'/channels/'+encodeURIComponent(r.teams.channelId)+'/messages';
export function createFreshAuxiliary({read,save,request,clientId,clock=Date.now,setIntervalFn=setInterval,clearIntervalFn=clearInterval}){
 need([read,save,request,clock,setIntervalFn,clearIntervalFn].every(f=>typeof f==='function'),'Explicit auxiliary dependencies required');
 let presence=null,reactions=null,timer=null,busy=false;
 const policy=()=>read('fresh-forwarding-policy',{version:1,enabled:false});
 function reactionAllowed(platform,email,path,body,method){
  const p=policy();need(p?.version===1&&p.enabled===true&&p.reactionsEnabled===true,'Reactions are not enabled');
  const records=read('fresh-forwarding-state',{records:{}}).records||{};
  for(const route of p.routes||[]){
   if(route.sourceUsers&&(route.sourceUsers.ms!==TEAMS_PRIMARY_MS||route.sourceUsers.zoom!==ZOOM_PRIMARY_ZOOM))continue;
   const cut=Math.max(Date.parse(p.cutover),route.notBefore?Date.parse(route.notBefore):0),hash=binding(route);
   for(const record of Object.values(records)){
    if(record.status!=='confirmed'||record.routeHash!==hash||record.sourceTime<cut)continue;
    const teams=record.platform==='ms'?record.sourceId:record.destinationId,zoom=record.platform==='zoom'?record.sourceId:record.destinationId;
    const teamsPath=base(route)+(record.teamsParent?'/'+encodeURIComponent(record.teamsParent)+'/replies':'')+'/'+encodeURIComponent(teams);
    const zoomRoot='/chat/users/me/messages/'+encodeURIComponent(zoom);
    if(method==='GET'&&body===undefined){
     if(platform==='ms'&&[ZOOM_PRIMARY_MS,TEAMS_PRIMARY_MS].includes(email)&&path===teamsPath)return;
     const q=new URLSearchParams(route.kind==='channel'?{to_channel:route.zoom.channelId}:{to_contact:email===ZOOM_PRIMARY_ZOOM?TEAMS_PRIMARY_ZOOM:ZOOM_PRIMARY_ZOOM});
     if(platform==='zoom'&&[ZOOM_PRIMARY_ZOOM,TEAMS_PRIMARY_ZOOM].includes(email)&&path===zoomRoot+'?'+q)return;
    }
    if(platform==='ms'&&email===ZOOM_PRIMARY_MS&&method==='POST'&&[teamsPath+'/setReaction',teamsPath+'/unsetReaction'].includes(path)&&body&&Object.keys(body).length===1&&typeof body.reactionType==='string'&&body.reactionType.length<=64&&canonicalEmoji(body.reactionType))return;
    if(platform==='zoom'&&email===TEAMS_PRIMARY_ZOOM&&method==='PATCH'&&path===zoomRoot+'/emoji_reactions'&&body&&['add','remove'].includes(body.action)&&typeof body.emoji==='string'&&body.emoji.length<=100&&/^U\+[A-F0-9]+(?:-[A-F0-9]+)*$/.test(body.emoji)&&Object.keys(body).every(k=>['action','emoji','to_channel','to_contact'].includes(k))&&(route.kind==='channel'?body.to_channel===route.zoom.channelId&&body.to_contact===undefined:body.to_contact===ZOOM_PRIMARY_ZOOM&&body.to_channel===undefined))return;
   }
  }throw Error('Reaction request is outside a confirmed fresh pilot pair');
 }
 function presenceAllowed(platform,email,path,body,method,headers){
  const p=policy();need(p?.version===1&&p.enabled===true&&p.presence?.presenceEnabled===true,'Presence is not enabled');need(['ms','zoom'].includes(platform)&&(platform==='ms'?[ZOOM_PRIMARY_MS,TEAMS_PRIMARY_MS]:[ZOOM_PRIMARY_ZOOM,TEAMS_PRIMARY_ZOOM]).includes(email),'Unknown presence actor');
  if(platform==='zoom'){
   need(path==='/users/me/presence_status'&&['GET','PUT'].includes(method),'Unreviewed Zoom presence path');
   if(method==='PUT'&&email===ZOOM_PRIMARY_ZOOM)need(p.presence.calendarPriorityEnabled===true,'Primary Zoom override requires calendar policy');
  }else if(method==='GET'){
   need(path==='/me/presence'&&email===TEAMS_PRIMARY_MS||path.startsWith('/me/calendarView?'),'Unreviewed Microsoft presence read');
   if(path.startsWith('/me/calendarView?')){need(p.presence.calendarPriorityEnabled===true,'Calendar reads are not enabled');const q=new URL(path,'https://graph.microsoft.com').searchParams;need(Math.abs(Date.parse(q.get('startDateTime'))-clock())<=300000&&Math.abs(Date.parse(q.get('endDateTime'))-clock())<=300000,'Calendar request exceeded the current window');}
  }else{
   const person=(p.routes||[]).flatMap(r=>r.participants).find(a=>a.microsoftEmail===email);need(person&&method==='POST'&&path.startsWith('/users/'+encodeURIComponent(person.teamsUserId)+'/presence/'),'Unreviewed Microsoft presence target');
   if(email===TEAMS_PRIMARY_MS)need(p.presence.calendarPriorityEnabled===true,'Primary Teams override requires calendar policy');
  }
  need(!headers||Object.keys(headers).length===0||Object.keys(headers).length===1&&headers.Prefer==='outlook.timezone="UTC"'&&platform==='ms'&&method==='GET'&&path.startsWith('/me/calendarView?'),'Unreviewed auxiliary headers');
 }
 function api(activity){return async(platform,email,path,body,retry=0,verb,headers)=>{
  need(retry===0,'Auxiliary mutations are not retried');const method=String(verb||(body===undefined?'GET':'POST')).toUpperCase(),frozen=body===undefined?undefined:structuredClone(body),h=headers?structuredClone(headers):{};
  const authorize=()=>activity==='presence'?presenceAllowed(platform,email,path,frozen,method,h):reactionAllowed(platform,email,path,frozen,method);
  // The presence adapter additionally checks the full owned-session/status body.
  if(activity==='reaction')need(Object.keys(h).length===0,'Unreviewed reaction headers');authorize();return request(platform,email,path,frozen,authorize,method,h);
 };}
 async function poll(){
  if(busy)return status();busy=true;try{const p=policy();if(p?.version!==1||p.enabled!==true)return status();
   const tasks=[];
   if(p.presence?.presenceEnabled===true){presence||=createFreshPresence({api:api('presence'),read,save,identities,clientId,clock,setIntervalFn,clearIntervalFn});tasks.push(presence.poll());}
   if(p.reactionsEnabled===true){reactions||=createFreshReactions({api:api('reaction'),read,save,clock});tasks.push(reactions.poll());}
   await Promise.allSettled(tasks);return status();
  }finally{busy=false;}
 }
 function status(){return {presence:presence?structuredClone(presence.state):{enabled:false,mode:'parked'},reactions:reactions?reactions.state():{enabled:false},running:timer!==null,busy};}
 async function start(){const p=policy();if(p?.enabled===true&&(p.reactionsEnabled===true||p.presence?.presenceEnabled===true)&&timer===null){timer=setIntervalFn(()=>{void poll();},5000);timer?.unref?.();await poll();}return status();}
 function stop(){if(timer!==null)clearIntervalFn(timer);timer=null;presence?.stop();}
 return {poll,start,stop,status};
}
