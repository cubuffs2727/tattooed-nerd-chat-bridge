import crypto from 'node:crypto';
import {oauthCookie,consumeOAuthSession} from './oauth-session.js';
import {providerJSON,requiredScopes,verifyScopes} from './provider-access.js';
import {precheckZoomAuthorization} from './zoom-redirect-check.js';
const need=(v,m)=>{if(!v)throw Error(m);},token=v=>typeof v==='string'&&v.length>0&&v.length<=32768&&!/[\x00-\x20\x7f]/.test(v);
export function createAuthorization({config,store,assertion,fetcher=fetch,clock=Date.now,precheck=precheckZoomAuthorization}){
 const pending={microsoft:new Map(),zoom:new Map()};
 async function begin(provider,userKey){
  need(['microsoft','zoom'].includes(provider),'Unknown provider');const user=config.users.find(u=>u.key===userKey);need(user,'Unknown configured user');const platform=provider==='microsoft'?'ms':'zoom';
  const state=crypto.randomBytes(32).toString('base64url'),verifier=crypto.randomBytes(32).toString('base64url'),redirectUri=config.server.origin+'/auth/'+provider+'/callback',scopes=requiredScopes(config,platform,user),now=clock();
  for(const[k,v]of pending[provider])if(v.expires<now)pending[provider].delete(k);need(pending[provider].size<100,'Too many pending sign-ins');
  if(provider==='zoom'&&config.zoom.oauthMode==='confidential')need(token(store.read('app-secrets',{}).zoomClientSecret),'Save the Zoom client secret on the setup page first');
  const prior=Object.values(store.read(platform==='ms'?'users':'zoom-users',{})).find(u=>(u.userPrincipalName||u.email)?.toLowerCase()===(platform==='ms'?user.microsoftEmail:user.zoomEmail));
  const query=new URLSearchParams({client_id:platform==='ms'?config.microsoft.clientId:config.zoom.clientId,response_type:'code',redirect_uri:redirectUri,state,code_challenge:crypto.createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256',scope:scopes.join(' '),...(platform==='ms'?{response_mode:'query',login_hint:user.microsoftEmail,prompt:'select_account'}:{})});
  const url=platform==='ms'?'https://login.microsoftonline.com/'+config.microsoft.tenantId+'/oauth2/v2.0/authorize?'+query:'https://zoom.us/oauth/authorize?'+query;
  if(platform==='zoom'){const check=await precheck(url,{fetcher});need(check.canContinue===true,'Zoom authorization precheck stopped: '+(check.diagnostic||'invalid redirect'));}
  pending[provider].set(state,{expires:now+600000,origin:config.server.origin,secure:false,verifier,redirectUri,userKey,platform,expectedId:prior?.id||null});
  return {location:url,cookie:oauthCookie(provider,{value:state})};
 }
 async function complete(provider,{state,code,cookieHeader}){
  need(['microsoft','zoom'].includes(provider),'Unknown provider');const entry=consumeOAuthSession(pending[provider],{provider,state,origin:config.server.origin,cookieHeader,now:clock()});need(entry,'Sign-in expired, replayed or missing its browser cookie');need(token(code)&&code.length<=8192,'Authorization did not return a valid code');
  const user=config.users.find(u=>u.key===entry.userKey),{platform}=entry,body=new URLSearchParams({grant_type:'authorization_code',client_id:platform==='ms'?config.microsoft.clientId:config.zoom.clientId,code,redirect_uri:entry.redirectUri,code_verifier:entry.verifier}),headers={'Content-Type':'application/x-www-form-urlencoded'};let endpoint;
  if(platform==='ms'){endpoint='https://login.microsoftonline.com/'+config.microsoft.tenantId+'/oauth2/v2.0/token';body.set('client_assertion_type','urn:ietf:params:oauth:client-assertion-type:jwt-bearer');body.set('client_assertion',await assertion());}
  else{endpoint='https://zoom.us/oauth/token';if(config.zoom.oauthMode==='confidential')headers.Authorization='Basic '+Buffer.from(config.zoom.clientId+':'+store.read('app-secrets',{}).zoomClientSecret).toString('base64');}
  const tokens=await providerJSON(fetcher,endpoint,{method:'POST',headers,body});const email=platform==='ms'?user.microsoftEmail:user.zoomEmail,quarantine=store.read('fresh-credential-quarantine',[]);need(Array.isArray(quarantine)&&quarantine.length<=4,'Credential quarantine needs review');
  store.save('fresh-credential-quarantine',[...quarantine.filter(q=>q.platform!==platform||q.email!==email),{platform,email,receivedAt:new Date(clock()).toISOString(),tokenResponse:tokens}]);
  need(token(tokens.access_token)&&token(tokens.refresh_token)&&String(tokens.token_type).toLowerCase()==='bearer'&&Number(tokens.expires_in)>120&&Number(tokens.expires_in)<=86400,'Invalid replacement token response');verifyScopes(config,platform,user,tokens);
  const profile=await providerJSON(fetcher,platform==='ms'?'https://graph.microsoft.com/v1.0/me':'https://api.zoom.us/v2/users/me',{headers:{Authorization:'Bearer '+tokens.access_token}}),profileEmail=platform==='ms'?profile.userPrincipalName:profile.email;
  need(typeof profile.id==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(profile.id)&&typeof profileEmail==='string'&&profileEmail.toLowerCase()===email&&(!entry.expectedId||profile.id===entry.expectedId),'Signed-in account differs from its configured email or enrolled identity');
  const name=platform==='ms'?'users':'zoom-users',users=store.read(name,{});const current=Object.values(users).find(u=>(u.userPrincipalName||u.email)?.toLowerCase()===email);need(!current||!entry.expectedId||current.id===entry.expectedId,'Account enrollment changed while signing in');
  users[profile.id]={id:profile.id,...(platform==='ms'?{userPrincipalName:email,displayName:user.displayName,tenantId:config.microsoft.tenantId}:{email,name:user.displayName,web:config.zoom.oauthMode==='confidential'}),clientId:platform==='ms'?config.microsoft.clientId:config.zoom.clientId,tokens,expiresAt:clock()+Number(tokens.expires_in)*1000};store.save(name,users);
  const saved=store.read(name);need(saved[profile.id]?.tokens?.access_token===tokens.access_token&&saved[profile.id].id===profile.id,'Credential persistence verification failed');store.save('fresh-credential-quarantine',store.read('fresh-credential-quarantine',[]).filter(q=>q.platform!==platform||q.email!==email));
  const ledger=store.read('fresh-credential-state',{version:1,attempts:{}});ledger.attempts[platform+':'+email]={status:'confirmed',at:new Date(clock()).toISOString(),expiresAt:users[profile.id].expiresAt};store.save('fresh-credential-state',ledger);
  return {userKey:user.key,provider,cookie:oauthCookie(provider,{maxAge:0})};
 }
 return {begin,complete};
}
