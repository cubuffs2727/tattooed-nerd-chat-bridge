// Explicit credential renewal only. All storage/network dependencies are injected.
// The caller must durably zoomPrimary each attempt before invoking renew(), encrypt the
// quarantine callback's contents, and provide exclusive atomic credential saves.
import crypto from 'node:crypto';

const TOKEN_LIMIT=128*1024;
const string=value=>typeof value==='string'&&value.length>0&&!/[\r\n\u0000]/.test(value);
const email=value=>typeof value==='string'&&/^[^\s@]+@[^\s@]+$/.test(value);
const digest=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const identityEmail=(platform,value)=>platform==='ms'?value?.userPrincipalName:value?.email;
const scopeSet=(value,platform)=>{
 if(typeof value!=='string'||!value.trim())throw new CredentialRenewalError('CREDENTIAL_SCOPE','Credential scopes are missing');
 return [...new Set(value.trim().split(/\s+/).map(scope=>platform==='ms'?scope.replace(/^https:\/\/graph\.microsoft\.com\//i,''):scope))].sort();
};
export class CredentialRenewalError extends Error{
 constructor(code,message,details={}){super(message);this.code=code;Object.assign(this,details);}
}
const fail=(code,message,details)=>{throw new CredentialRenewalError(code,message,details);};
async function jsonResponse(response){
 const chunks=[];let size=0;
 if(response?.body){
  for await(const chunk of response.body){const bytes=Buffer.from(chunk);size+=bytes.length;if(size>TOKEN_LIMIT)fail('CREDENTIAL_RESPONSE','Credential endpoint response exceeded the limit');chunks.push(bytes);}
 }else{
  const bytes=Buffer.from(await response.text());if(bytes.length>TOKEN_LIMIT)fail('CREDENTIAL_RESPONSE','Credential endpoint response exceeded the limit');chunks.push(bytes);
 }
 try{const data=JSON.parse(Buffer.concat(chunks).toString());if(!data||typeof data!=='object'||Array.isArray(data))throw Error();return data;}
 catch{fail('CREDENTIAL_RESPONSE','Credential endpoint returned invalid JSON');}
}
const safeProviderError=data=>['invalid_grant','invalid_client','invalid_request','unauthorized_client','invalid_scope','access_denied','temporarily_unavailable','server_error'].includes(data?.error)?data.error:null;

export function createCredentialRenewer({read,save,quarantine,fetcher,microsoft,zoom,clock=Date.now}){
 if([read,save,quarantine,fetcher,clock].some(fn=>typeof fn!=='function'))throw Error('Explicit credential renewal dependencies are required');
 let busy=false,failed=false;
 async function renew({platform,email:requestedEmail}){
  if(busy)fail('CREDENTIAL_BUSY','Another credential renewal is active');
  if(failed)fail('CREDENTIAL_HELD','A prior credential attempt requires review before another renewal');
  busy=true;
  try{
   if(!['ms','zoom'].includes(platform)||!email(requestedEmail))fail('CREDENTIAL_IDENTITY','An exact pilot account and platform are required');
   requestedEmail=requestedEmail.toLowerCase();
   const name=platform==='ms'?'users':'zoom-users';
   const collection=structuredClone(await read(name));
   if(!collection||typeof collection!=='object'||Array.isArray(collection))fail('CREDENTIAL_STORE','Credential collection is invalid');
   const matches=Object.entries(collection).filter(([,value])=>identityEmail(platform,value)?.toLowerCase()===requestedEmail);
   if(matches.length!==1)fail('CREDENTIAL_IDENTITY','Pilot credential identity is missing or ambiguous');
   const [accountKey,prior]=matches[0];
   if(!string(prior.id)||!prior.tokens||typeof prior.tokens!=='object'||Array.isArray(prior.tokens))fail('CREDENTIAL_IDENTITY','Enrolled immutable identity or tokens are missing');
   const oldScopes=scopeSet(prior.tokens.scope,platform);
   if(Number.isFinite(prior.expiresAt)&&prior.expiresAt>clock()+120000&&string(prior.tokens.access_token))return {platform,email:requestedEmail,id:prior.id,status:'already-current',expiresAt:prior.expiresAt,scopeCount:oldScopes.length};
   if(!string(prior.tokens.refresh_token))fail('CREDENTIAL_REFRESH_MISSING','Existing refresh credential is unavailable');
   const priorHash=digest(prior);
   let tokenUrl,body,clientId;const headers={'Content-Type':'application/x-www-form-urlencoded'};
   if(platform==='zoom'){
    clientId=prior.clientId;
    if(typeof clientId!=='string'||!/^[A-Za-z0-9_-]{1,256}$/.test(clientId))fail('CREDENTIAL_CLIENT','Existing Zoom public client identity is unavailable');
    tokenUrl='https://zoom.us/oauth/token';
    if(prior.web===true){
     if(!zoom||zoom.confidentialClientId!==clientId||typeof zoom.getSecret!=='function')fail('CREDENTIAL_CLIENT','Existing Zoom confidential client configuration does not match');
     const secret=await zoom.getSecret();
     if(!string(secret)||secret.length>4096||/\s/.test(secret))fail('CREDENTIAL_CLIENT','Existing Zoom confidential client secret is unavailable');
     headers.Authorization='Basic '+Buffer.from(clientId+':'+secret).toString('base64');
     body=new URLSearchParams({grant_type:'refresh_token',refresh_token:prior.tokens.refresh_token});
    }else{
     if(prior.web!==undefined&&prior.web!==false||zoom?.confidentialClientId===clientId)fail('CREDENTIAL_CLIENT','Existing Zoom credential transport does not match its client');
     body=new URLSearchParams({grant_type:'refresh_token',client_id:clientId,refresh_token:prior.tokens.refresh_token});
    }
   }else{
    if(!microsoft||typeof microsoft.tenantId!=='string'||!/^[a-f0-9-]{36}$/i.test(microsoft.tenantId)||typeof microsoft.clientId!=='string'||!/^[a-f0-9-]{36}$/i.test(microsoft.clientId)||typeof microsoft.assertion!=='function')fail('CREDENTIAL_CLIENT','Existing Microsoft certificate client configuration is unavailable');
    clientId=microsoft.clientId;
    tokenUrl='https://login.microsoftonline.com/'+microsoft.tenantId+'/oauth2/v2.0/token';
    const assertion=await microsoft.assertion();
    if(!string(assertion)||assertion.split('.').length!==3)fail('CREDENTIAL_CLIENT','Microsoft client assertion is invalid');
    body=new URLSearchParams({grant_type:'refresh_token',client_id:clientId,client_assertion_type:'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',client_assertion:assertion,refresh_token:prior.tokens.refresh_token,scope:prior.tokens.scope});
   }
   let response;
   try{response=await fetcher(tokenUrl,{method:'POST',headers,body,redirect:'error',signal:AbortSignal.timeout(20000)});}
   catch{fail('CREDENTIAL_TOKEN_UNKNOWN','Credential token request failed; outcome requires review');}
   const data=await jsonResponse(response);
   if(!response.ok)fail('CREDENTIAL_TOKEN_HTTP','Credential token endpoint rejected the renewal',{status:response.status,providerError:safeProviderError(data)});
   // A successful refresh can rotate its secret. Preserve its raw result in an
   // encrypted external quarantine BEFORE validating or requesting the profile.
   await quarantine({platform,email:requestedEmail,id:prior.id,clientId,receivedAt:new Date(clock()).toISOString(),tokenResponse:structuredClone(data)});
   if(!string(data.access_token)||String(data.token_type).toLowerCase()!=='bearer'||!Number.isFinite(Number(data.expires_in))||Number(data.expires_in)<=120||Number(data.expires_in)>86400||platform==='zoom'&&!string(data.refresh_token)||data.refresh_token!==undefined&&!string(data.refresh_token))fail('CREDENTIAL_TOKEN_RESPONSE','Replacement credential fields are incomplete or invalid');
   const newScopes=scopeSet(data.scope,platform);
   if(JSON.stringify(oldScopes)!==JSON.stringify(newScopes))fail('CREDENTIAL_SCOPE','Replacement credential scopes differ from the existing grant');
   const profileUrl=platform==='zoom'?'https://api.zoom.us/v2/users/me':'https://graph.microsoft.com/v1.0/me';
   let profileResponse;
   try{profileResponse=await fetcher(profileUrl,{method:'GET',headers:{Authorization:'Bearer '+data.access_token,Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(20000)});}
   catch{fail('CREDENTIAL_PROFILE','Replacement credential identity verification failed');}
   if(!profileResponse.ok)fail('CREDENTIAL_PROFILE','Replacement credential identity verification was rejected',{status:profileResponse.status});
   const profile=await jsonResponse(profileResponse),verifiedEmail=identityEmail(platform,profile);
   if(profile.id!==prior.id||typeof verifiedEmail!=='string'||verifiedEmail.toLowerCase()!==requestedEmail)fail('CREDENTIAL_IDENTITY','Replacement credential does not match the enrolled immutable pilot identity');
   const fresh=structuredClone(await read(name));
   if(!fresh||digest(fresh[accountKey])!==priorHash)fail('CREDENTIAL_STORE_CHANGED','Pilot credential changed during explicit renewal');
   const replacement={...prior,tokens:{...prior.tokens,...data},expiresAt:clock()+Number(data.expires_in)*1000};
   // Merge into a new current collection, preserving other users' records.
   fresh[accountKey]=replacement;
   await save(name,fresh);
   const saved=await read(name);
   if(digest(saved?.[accountKey])!==digest(replacement))fail('CREDENTIAL_PERSIST','Replacement credential readback failed');
   return {platform,email:requestedEmail,id:prior.id,status:'renewed-and-identity-verified',expiresAt:replacement.expiresAt,scopeCount:newScopes.length};
  }catch(error){
   failed=true;
   if(error instanceof CredentialRenewalError)throw error;
   throw new CredentialRenewalError('CREDENTIAL_LOCAL_FAILURE','Credential renewal stopped on a local persistence or validation failure');
  }finally{busy=false;}
 }
 return {renew};
}
