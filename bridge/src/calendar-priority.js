const CALENDAR_SCOPES=['Calendars.ReadBasic','Calendars.Read','Calendars.ReadWrite'];
export function calendarPermissions(users,zoomUsers,identities){
 const has=(all,email,scopes)=>Object.values(all).find(u=>(u.email||u.userPrincipalName)?.toLowerCase()===email)?.tokens.scope?.split(' ').some(s=>scopes.includes(s.split('/').pop()));
 const missing=[];
 for(const email of [identities.zoomPrimaryMS,identities.teamsPrimaryMS])if(!has(users,email,CALENDAR_SCOPES))missing.push({platform:'Microsoft',email,scope:'Calendars.ReadBasic'});
 if(!has(users,identities.teamsPrimaryMS,['Presence.ReadWrite']))missing.push({platform:'Microsoft',email:identities.teamsPrimaryMS,scope:'Presence.ReadWrite'});
 if(!has(zoomUsers,identities.zoomPrimaryZoom,['user:update:presence_status']))missing.push({platform:'Zoom',email:identities.zoomPrimaryZoom,scope:'user:update:presence_status'});
 return missing;
}
function utcTime(value){
 if(!value?.dateTime)throw Error('Calendar event is missing its time');
 const {dateTime,timeZone}=value;
 if(!['UTC','Etc/UTC','GMT'].includes(timeZone))throw Error('Calendar response must use UTC');
 const time=Date.parse(/[zZ]$|[+-]\d\d:\d\d$/.test(dateTime)?dateTime:dateTime+'Z');
 if(!Number.isFinite(time))throw Error('Invalid calendar event time');
 return time;
}
export function activeBusyEvents(events,now){
 return events.filter(event=>{
  if(event.isCancelled||event.responseStatus?.response==='declined')return false;
  if(['free','tentative','oof','workingElsewhere'].includes(event.showAs))return false;
  if(event.showAs!=='busy')throw Error('Unknown calendar availability');
  const start=utcTime(event.start),end=utcTime(event.end);
  if(end<=start)throw Error('Invalid calendar event interval');
  return start<=now&&now<end;
 });
}
const zoomBusy=status=>['Busy','In_A_Calendar_Event','In_Calendar_Event','In_A_Zoom_Meeting','In_A_Meeting','In_Meeting','On_A_Call','In_A_Call','On_Phone_Call','Presenting','Do_Not_Disturb','Do_No_Disturb'].includes(status);
const preserveZoom=status=>['Do_Not_Disturb','Do_No_Disturb','Presenting'].includes(status);

export async function readCalendarBusy(api,email,now){
 const q=new URLSearchParams({startDateTime:new Date(now-60000).toISOString(),endDateTime:new Date(now+60000).toISOString(),'$select':'id,start,end,showAs,isCancelled,responseStatus','$top':'1000'});
 let route='/me/calendarView?'+q,all=[];
 for(let page=0;route;page++){
  if(page>=20)throw Error('Calendar pagination limit reached');
  const result=await api('ms',email,route,undefined,0,'GET',{Prefer:'outlook.timezone="UTC"'});
  if(!Array.isArray(result.value))throw Error('Invalid calendar response');
  all.push(...result.value);route=null;
  if(result['@odata.nextLink']){
   const next=new URL(result['@odata.nextLink']);
   if(next.origin!=='https://graph.microsoft.com'||next.pathname!=='/v1.0/me/calendarView')throw Error('Unexpected calendar continuation URL');
   route=next.pathname.slice('/v1.0'.length)+next.search;
  }
 }
 return activeBusyEvents(all,now);
}

export function createCalendarPriority({api,read,save,identities,clientId,clock=Date.now,runtimeEnabled=false}){
 const lease=read('calendar-presence-lease',{});
 const state={enabled:false,error:null,lastChecked:null,zoomPrimary:{},teamsPrimary:{}};
 let lastMsWrite=0;
 const persist=()=>save('calendar-presence-lease',lease);
 const msId=email=>Object.values(read('users',{})).find(u=>u.userPrincipalName?.toLowerCase()===email)?.id;
 async function releaseMs(){
  if(!lease.teamsPrimaryMSActive)return false;
  const id=msId(identities.teamsPrimaryMS);if(!id)throw Error('TeamsPrimary Microsoft account missing');
  if(lease.patrickPreferredActive){
   const current=await api('ms',identities.teamsPrimaryMS,'/me/presence');
   if(['Busy','BusyIdle'].includes(current.availability))await api('ms',identities.teamsPrimaryMS,'/users/'+encodeURIComponent(id)+'/presence/clearUserPreferredPresence',{});
   lease.patrickPreferredActive=false;persist();
  }
  try{await api('ms',identities.teamsPrimaryMS,'/users/'+encodeURIComponent(id)+'/presence/clearPresence',{sessionId:clientId});}
  catch(error){if(!/API 404/.test(error.message))throw error;}
  lease.teamsPrimaryMSActive=false;persist();lastMsWrite=0;return true;
 }
 async function releaseZoom(){
  if(!lease.zoomPrimaryZoomActive)return true;
  if(clock()-(lease.lastMarkZoomWrite||0)<65000)return false;
  const current=await api('zoom',identities.zoomPrimaryZoom,'/users/me/presence_status');
  // Preserve any different primary status set by the user during the meeting.
  // Zoom may report calendar activity over the Busy preference we set.
  // After the calendar clears, release that owned preference as well.
  if(['Busy','In_A_Calendar_Event','In_Calendar_Event'].includes(current.status)){
   lease.lastMarkZoomWrite=clock();persist();
   await api('zoom',identities.zoomPrimaryZoom,'/users/me/presence_status',{status:lease.restoreMarkZoom||'Available'},0,'PUT');
  }
  lease.zoomPrimaryZoomActive=false;delete lease.restoreMarkZoom;persist();return true;
 }
 async function release({microsoft=true}={}){
  if(microsoft)await releaseMs();
  return releaseZoom();
 }
 async function poll({primaryZoom,primaryTeams}){
  const now=clock();state.enabled=true;
  try{
   // Read both calendars successfully before changing either primary client.
   const [markEvents,patrickEvents]=await Promise.all([readCalendarBusy(api,identities.zoomPrimaryMS,now),readCalendarBusy(api,identities.teamsPrimaryMS,now)]);
   const markBusy=markEvents.length>0,patrickBusy=patrickEvents.length>0;
   state.zoomPrimary={busy:markBusy,activeEvents:markEvents.length};state.teamsPrimary={busy:patrickBusy,activeEvents:patrickEvents.length};
   if(!patrickBusy){
    if(await releaseMs())primaryTeams=await api('ms',identities.teamsPrimaryMS,'/me/presence');
   }else if(primaryTeams.availability!=='DoNotDisturb'&&(now-lastMsWrite>=60000||!lease.teamsPrimaryMSActive)){
    const id=msId(identities.teamsPrimaryMS);if(!id)throw Error('TeamsPrimary Microsoft account missing');
    // Graph rejects Busy/Busy for setPresence. A short preferred Busy overrides idle;
    // never overwrite DND, and release only our still-Busy preference afterward.
    lease.teamsPrimaryMSActive=true;persist();
    await api('ms',identities.teamsPrimaryMS,'/users/'+encodeURIComponent(id)+'/presence/setPresence',{sessionId:clientId,availability:'Available',activity:'Available',expirationDuration:'PT5M'});
    lease.patrickPreferredActive=true;persist();
    await api('ms',identities.teamsPrimaryMS,'/users/'+encodeURIComponent(id)+'/presence/setUserPreferredPresence',{availability:'Busy',activity:'Busy',expirationDuration:'PT5M'});
    lastMsWrite=now;
   }
   if(!markBusy){
    if(lease.zoomPrimaryZoomActive&&await releaseZoom())primaryZoom=await api('zoom',identities.zoomPrimaryZoom,'/users/me/presence_status');
    state.zoomPrimary.releasePending=!!lease.zoomPrimaryZoomActive;
   }else if(!zoomBusy(primaryZoom.status)&&now-(lease.lastMarkZoomWrite||0)>=65000){
    if(!['Available','Away','Mobile_signed_in'].includes(primaryZoom.status))throw Error('ZoomPrimary Zoom client must be signed in with a supported presence');
    // Persist intent and the rate-limit timestamp before the external write.
    if(!lease.zoomPrimaryZoomActive)lease.restoreMarkZoom=primaryZoom.status==='Away'?'Away':'Available';
    lease.zoomPrimaryZoomActive=true;lease.lastMarkZoomWrite=clock();persist();
    await api('zoom',identities.zoomPrimaryZoom,'/users/me/presence_status',{status:'Busy'},0,'PUT');
   }
   state.lastChecked=new Date(now).toISOString();state.error=null;
   return {
    primaryZoom:markBusy&&!preserveZoom(primaryZoom.status)?{...primaryZoom,status:'Busy'}:primaryZoom,
    primaryTeams:patrickBusy&&primaryTeams.availability!=='DoNotDisturb'?{...primaryTeams,availability:'Busy',activity:'Busy'}:primaryTeams,
   };
  }catch(error){state.error=error.message;throw error;}
 }
 const parked=()=>({held:true,reason:'Legacy calendar presence writes and lease cleanup are parked'});
 if(runtimeEnabled===true)return {state,poll,release,hasLease:()=>!!(lease.teamsPrimaryMSActive||lease.zoomPrimaryZoomActive)};
 return {state,poll:async()=>parked(),release:async()=>parked(),hasLease:()=>!!(lease.teamsPrimaryMSActive||lease.zoomPrimaryZoomActive)};
}
