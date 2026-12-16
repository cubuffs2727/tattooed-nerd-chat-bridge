import {createCalendarPriority,calendarPermissions} from './calendar-priority.js';
export function zoomToMicrosoft(value){
 const s=String(value||'').toLowerCase();
 if(['available','mobile_signed_in'].includes(s))return {availability:'Available',activity:'Available'};
 if(s==='away')return {availability:'Away',activity:'Away'};
 if(['do_not_disturb','do_no_disturb','presenting'].includes(s))return {availability:'DoNotDisturb',activity:'DoNotDisturb'};
 if(['busy','in_a_zoom_meeting','in_a_meeting','in_meeting','on_a_call','in_a_call','on_phone_call','in_calendar_event','in_a_calendar_event'].includes(s))return {availability:'Busy',activity:'Busy'};
 if(['offline','out_of_office'].includes(s))return {availability:'Offline',activity:'OffWork'};
 return null;
}
export function microsoftToZoom(value){
 const a=value?.availability;
 if(a==='Available'||a==='AvailableIdle')return 'Available';
 if(['Away','BeRightBack'].includes(a))return 'Away';
 if(a==='DoNotDisturb')return 'Do_Not_Disturb';
 if(['Busy','BusyIdle'].includes(a))return 'Busy';
 // Zoom cannot set Offline through this endpoint. Do not invent a green status.
 if(a==='Offline')return 'Out_of_Office';
 return null;
}
export function presencePermissions(users,zoomUsers,{teamsPrimaryMS,zoomPrimaryMS,teamsPrimaryZoom,zoomPrimaryZoom}){
 const missing=[];
 const has=(all,email,scope)=>Object.values(all).find(u=>(u.email||u.userPrincipalName)?.toLowerCase()===email)?.tokens.scope?.split(' ').some(s=>s.split('/').pop()===scope);
 for(const [email,scope] of [[teamsPrimaryMS,'Presence.Read'],[zoomPrimaryMS,'Presence.ReadWrite'],[zoomPrimaryMS,'Presence.Read']])if(!has(users,email,scope))missing.push({platform:'Microsoft',email,scope});
 for(const [email,scope] of [[zoomPrimaryZoom,'user:read:presence_status'],[teamsPrimaryZoom,'user:read:presence_status'],[teamsPrimaryZoom,'user:update:presence_status']])if(!has(zoomUsers,email,scope))missing.push({platform:'Zoom',email,scope});
 return missing;
}
export function createPrimaryPresence({api,read,save,identities,clientId,clock=Date.now,runtimeEnabled=false,setIntervalFn=setInterval,clearIntervalFn=clearInterval}){
 const state={enabled:false,mode:'not-enabled',lastPoll:null,lastSuccess:null,error:null,missingPermissions:[],zoomPrimary:{},teamsPrimary:{}};
 const calendar=createCalendarPriority({api,read,save,identities,clientId,clock,runtimeEnabled});
 state.calendar=calendar.state;
 const lease=read('presence-lease',{});
 let busy=false,lastMsWrite=0,lastMsValue=null,lastZoomWrite=lease.lastZoomWrite||0,lastZoomValue=lease.lastZoomValue||null;
 async function release(){
  let releasedWrite=lastZoomWrite;
  if(lastZoomValue&&lastZoomWrite){
   if(clock()-lastZoomWrite<65000)return false;
   const current=await api('zoom',identities.teamsPrimaryZoom,'/users/me/presence_status');
   if(current.status===lastZoomValue){
    lastZoomWrite=clock();save('presence-lease',{lastZoomWrite,lastZoomValue});
    await api('zoom',identities.teamsPrimaryZoom,'/users/me/presence_status',{status:'Available'},0,'PUT');releasedWrite=clock();
   }
  }
  lastZoomValue=null;lastMsWrite=0;lastZoomWrite=releasedWrite;save('presence-lease',{lastZoomWrite,lastZoomValue:null});return true;
 }
 async function poll(){
  if(busy)return;busy=true;
  try{
   const config=read('continuity-state',{});state.mode=config.mode||'normal';
   state.missingPermissions=presencePermissions(read('users',{}),read('zoom-users',{}),identities);
   state.calendar.enabled=!!config.calendarPriorityEnabled;
   if(config.calendarPriorityEnabled)state.missingPermissions.push(...calendarPermissions(read('users',{}),read('zoom-users',{}),identities));
   if(!config.presenceEnabled){
    if(calendar.hasLease())await calendar.release({microsoft:state.mode!=='zoom-only'});
    await release();
    state.calendar.enabled=false;state.enabled=false;state.error=null;state.mode='not-enabled';return;
   }
   if(state.missingPermissions.length){state.enabled=false;state.error='Presence authorization required';return;}
   if(state.mode==='zoom-only'){await release();await calendar.release({microsoft:false});state.enabled=true;state.mode='zoom-only';state.error=null;return;}
   if(!config.calendarPriorityEnabled){if(calendar.hasLease())await calendar.release();state.calendar.error=null;}
   const now=clock(),{teamsPrimaryMS,zoomPrimaryMS,teamsPrimaryZoom,zoomPrimaryZoom}=identities;
   // Read only the two primary sources. Never read the backup as authority.
   let primaryZoom=await api('zoom',zoomPrimaryZoom,'/users/me/presence_status');
   let primaryTeams=await api('ms',teamsPrimaryMS,'/me/presence');
   state.zoomPrimary={...state.zoomPrimary,primaryObserved:primaryZoom.status};state.teamsPrimary={...state.teamsPrimary,primaryObserved:primaryTeams.availability};
   if(config.calendarPriorityEnabled)({primaryZoom,primaryTeams}=await calendar.poll({primaryZoom,primaryTeams}));
   state.zoomPrimary={...state.zoomPrimary,source:'Zoom',observed:primaryZoom.status};state.teamsPrimary={...state.teamsPrimary,source:'Teams',observed:primaryTeams.availability};
   const targetMs=zoomToMicrosoft(primaryZoom.status),targetZoom=microsoftToZoom(primaryTeams);
   if(!targetMs||!targetZoom)throw Error('Primary platform returned an unsupported or unknown presence');
   if(now-lastMsWrite>=60000||lastMsValue!==targetMs.availability){
    const me=Object.values(read('users',{})).find(u=>u.userPrincipalName?.toLowerCase()===zoomPrimaryMS);
    const route='/users/'+encodeURIComponent(me.id)+'/presence/';
    // Preferred status overrides an idle backup, while our owned session supplies liveness.
    await api('ms',zoomPrimaryMS,route+'setPresence',{sessionId:clientId,availability:'Available',activity:'Available',expirationDuration:'PT5M'});
    await api('ms',zoomPrimaryMS,route+'setUserPreferredPresence',{...targetMs,expirationDuration:'PT5M'});
    lastMsWrite=now;lastMsValue=targetMs.availability;state.zoomPrimary.lastWrite=new Date(now).toISOString();state.zoomPrimary.target=targetMs.availability;
   }
   if(clock()-lastZoomWrite>=65000){
    const current=await api('zoom',teamsPrimaryZoom,'/users/me/presence_status');
    if(current.status==='Offline')throw Error('TeamsPrimary backup Zoom client is signed out');
    lastZoomWrite=clock();lastZoomValue=targetZoom;save('presence-lease',{lastZoomWrite,lastZoomValue});
    await api('zoom',teamsPrimaryZoom,'/users/me/presence_status',{status:targetZoom,...(targetZoom==='Do_Not_Disturb'?{duration:5}:{})},0,'PUT');
    state.teamsPrimary.lastWrite=new Date(lastZoomWrite).toISOString();state.teamsPrimary.target=targetZoom;
   }
   state.enabled=true;state.error=null;state.lastSuccess=new Date(now).toISOString();
  }catch(e){state.enabled=false;state.error=e.message;}finally{state.lastPoll=new Date(clock()).toISOString();busy=false;}
 }
 // Even release/cleanup can write presence or local leases. Keep all legacy
 // entry points parked until a separate exact presence operation is approved.
 const parked=()=>({held:true,reason:'Legacy presence and calendar activity are parked'});
 if(runtimeEnabled===true){
  let timer=null;
  const stop=()=>{if(timer!==null)clearIntervalFn(timer);timer=null;};
  const start=async()=>{if(timer===null){timer=setIntervalFn(()=>{void poll();},10000);timer?.unref?.();await poll();}return state;};
  return {state,poll,start,stop,releaseForZoom:release};
 }
 return {state,poll:async()=>parked(),start:parked,releaseForZoom:async()=>parked()};
}
