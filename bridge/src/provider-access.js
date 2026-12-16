const need=(v,m)=>{if(!v)throw Error(m);};
export async function jsonResponse(response,{maxBytes=262144}={}){
 need(response.ok,'Provider HTTP '+response.status);let n=0;const parts=[];
 for await(const part of response.body||[]){n+=part.byteLength;need(n<=maxBytes,'Provider response exceeded its limit');parts.push(Buffer.from(part));}
 let value;try{value=JSON.parse(Buffer.concat(parts).toString());}catch{throw Error('Provider returned invalid JSON');}need(value&&typeof value==='object'&&!Array.isArray(value),'Provider response is not an object');return value;
}
export async function providerJSON(fetcher,url,options={}){need(typeof url==='string'&&['https://graph.microsoft.com/','https://api.zoom.us/','https://zoom.us/','https://login.microsoftonline.com/'].some(p=>url.startsWith(p)),'Unapproved provider endpoint');return jsonResponse(await fetcher(url,{...options,redirect:'error',signal:AbortSignal.timeout(20000)}));}
export function scopedUser(config,store,platform,user,{allowExpired=false}={}){
 const email=platform==='ms'?user.microsoftEmail:user.zoomEmail,collection=store.read(platform==='ms'?'users':'zoom-users',{}),matches=Object.values(collection).filter(u=>(u.userPrincipalName||u.email)?.toLowerCase()===email);
 need(matches.length===1,'Connect '+user.displayName+' to '+(platform==='ms'?'Microsoft':'Zoom'));const u=matches[0];need(typeof u.id==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(u.id)&&u.clientId===(platform==='ms'?config.microsoft.clientId:config.zoom.clientId)&&(platform!=='ms'||u.tenantId===config.microsoft.tenantId)&&(allowExpired||u.expiresAt>Date.now()+120000)&&typeof u.tokens?.access_token==='string','Account identity, app binding or expiry needs reconnection');return u;
}
export function requiredScopes(config,platform,user){
 if(platform==='ms')return ['openid','profile','email','offline_access','https://graph.microsoft.com/User.Read','https://graph.microsoft.com/Chat.ReadWrite','https://graph.microsoft.com/Chat.Create','https://graph.microsoft.com/Files.Read.All',...(config.features.localFiles?['https://graph.microsoft.com/Files.ReadWrite']:[]),...(config.routes.some(r=>r.kind==='channel')?['https://graph.microsoft.com/Team.ReadBasic.All','https://graph.microsoft.com/Channel.ReadBasic.All','https://graph.microsoft.com/ChannelMessage.Read.All','https://graph.microsoft.com/ChannelMessage.Send']:[]),...(config.features.presence?['https://graph.microsoft.com/Presence.Read','https://graph.microsoft.com/Presence.ReadWrite']:[]),...(config.features.calendarPriority?['https://graph.microsoft.com/Calendars.ReadBasic']:[])];
 return ['user:read:user','team_chat:write:user_message','team_chat:read:list_user_messages','team_chat:read:user_message',...(config.routes.some(r=>r.kind==='channel')?['team_chat:read:list_user_channels']:[]),...(config.features.presence?['user:read:presence_status','user:update:presence_status']:[]),...(user.primary==='teams'&&config.features.reactions?['team_chat:update:message_emoji']:[]),...(user.primary==='teams'&&(config.features.gifs||config.features.officePreviews)?['team_chat:write:message_files','imchat:userapp']:[])];
}
export function verifyScopes(config,platform,user,tokens){
 need(typeof tokens.scope==='string'&&tokens.scope.length<=16384,'Provider did not return scope evidence');const normalize=s=>s.replace(/^https:\/\/graph\.microsoft\.com\//i,'');const granted=new Set(tokens.scope.split(/\s+/).filter(Boolean).map(normalize));
 const required=requiredScopes(config,platform,user).filter(s=>!['openid','profile','email','offline_access'].includes(s)).map(normalize);need(required.every(s=>granted.has(s)),'Required delegated permissions were not granted');
 const allowed=new Set(requiredScopes(config,platform,user).map(normalize));need([...granted].every(s=>allowed.has(s)&&!/:admin$/.test(s)),'Unexpected or administrative scopes');
 return granted;
}
