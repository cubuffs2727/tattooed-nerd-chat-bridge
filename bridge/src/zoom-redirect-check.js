// Anonymous callback preflight only. Reaching sign-in does not prove that the
// requested scopes are configured, that consent succeeds, or that tokens work.
const REDIRECTS=new Set([301,302,303,307,308]);
const MAX_HOPS=5,MAX_BODY_BYTES=64*1024,MAX_TIMEOUT_MS=5000;
const unknown=()=>({accepted:false,reason:'unknown_response'});
const unsafe=()=>({accepted:false,reason:'unsafe_redirect'});
const unregistered=()=>({accepted:false,reason:'redirect_not_registered',code:4700});
const providerError=()=>({accepted:false,reason:'provider_error'});
const ERROR_PARAMETER=/^(?:error|error_?code|error_?description|error_?message|error_?msg)$/i;

// Zoom may serialize scope separators as raw ASCII spaces in Location.
// Encode only that one query value; every other URL trust boundary stays intact.
function scopeSpaces(value){
 if(typeof value!=='string'||/[\u0000-\u001f\u007f-\u009f\\]/.test(value))return null;
 if(!value.includes(' '))return value;
 const query=value.indexOf('?');if(query<0||value.slice(0,query).includes(' ')||value.includes('#'))return null;
 const parts=value.slice(query+1).split('&');let scope=-1;
 for(let i=0;i<parts.length;i++){
  const equals=parts[i].indexOf('='),rawKey=equals<0?parts[i]:parts[i].slice(0,equals);let key;
  try{key=decodeURIComponent(rawKey.replace(/\+/g,' '));}catch{return null;}
  if(key==='scope'){if(scope!==-1||rawKey!=='scope'||equals<0)return null;scope=i;}
  else if(parts[i].includes(' '))return null;
 }
 if(scope<0)return null;const equals=parts[scope].indexOf('='),rawScope=parts[scope].slice(equals+1);let decoded;
 try{decoded=decodeURIComponent(rawScope.replace(/\+/g,' '));}catch{return null;}
 // RFC6749 scope-token ASCII excludes whitespace, quotes and backslash.
 if(!rawScope.includes(' ')||!decoded.split(' ').every(token=>/^[\x21\x23-\x5b\x5d-\x7e]+$/.test(token)))return null;
 parts[scope]=parts[scope].slice(0,equals+1)+rawScope.replace(/ /g,'%20');return value.slice(0,query+1)+parts.join('&');
}

function trusted(value,base){
 try{
  value=scopeSpaces(value);if(value===null||!value.trim()||/[\u0000-\u0020\u007f-\u009f\\]/.test(value))return null;
  // Reject an explicit port even when URL would normalize :443 away.
  const authority=value.match(/^(?:https:)?\/\/([^/?#]*)/i)?.[1];
  if(authority?.includes(':')||authority?.includes('@'))return null;
  const u=new URL(value,base);
  if(u.protocol!=='https:'||u.username||u.password||u.port||u.hash)return null;
  if(!(u.hostname==='zoom.us'||u.hostname.endsWith('.zoom.us')||u.hostname==='zoom.com'))return null;
  return u;
 }catch{return null;}
}

async function abortable(promise,signal){
 if(signal.aborted)throw Error('Aborted');
 let abort;
 const interrupted=new Promise((_,reject)=>{abort=()=>reject(Error('Aborted'));signal.addEventListener('abort',abort,{once:true});});
 try{return await Promise.race([promise,interrupted]);}
 finally{signal.removeEventListener('abort',abort);}
}
function discard(response){try{Promise.resolve(response.body?.cancel()).catch(()=>{});}catch{}}

async function boundedText(response,limit,signal){
 const declared=Number(response.headers.get('content-length'));
 if(declared>limit){discard(response);return null;}
 const reader=response.body?.getReader?.();
 if(!reader)return null;
 const decoder=new TextDecoder();let size=0,text='';
 try{
  for(;;){
   const {done,value}=await abortable(reader.read(),signal);
   if(done)return text+decoder.decode();
   if(!(value instanceof Uint8Array))return null;
   size+=value.byteLength;if(size>limit)return null;
   text+=decoder.decode(value,{stream:true});
  }
 }finally{try{Promise.resolve(reader.cancel()).catch(()=>{});}catch{}reader.releaseLock();}
}

function visibleText(text){
 return text.replace(/<!--[\s\S]*?-->/g,' ').replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,' ').replace(/<[^>]*>/g,' ');
}
const invalidRedirect=text=>/\binvalid[\s_-]+redirect(?:[\s_-]+(?:url|uri))?\b|\bredirect_uri_mismatch\b/i.test(text);
const explicitOAuthError=text=>/\b(?:invalid[\s_-]+(?:scope|client|request|grant)|access_denied|unauthorized_client|unsupported_response_type)\b/i.test(text);
const numericCode=value=>typeof value==='string'||typeof value==='number'?Number(value):NaN;
function nonemptyError(value){
 if(value===null||value===undefined||value===''||value===false||value===0)return false;
 if(typeof value==='string')return value.trim()!==''&&!/^0+$/.test(value.trim());
 if(typeof value==='object')return Object.keys(value).length>0;
 return true;
}
function responseError(text,httpStatus){
 try{
  const body=JSON.parse(text);
  if(typeof body==='string'){
   const visible=visibleText(body);
   if(invalidRedirect(visible))return unregistered();
   return explicitOAuthError(visible)?providerError():null;
  }
  if(body&&typeof body==='object'){
   if(numericCode(body.errorCode??body.error_code??body.code)===4700)return unregistered();
   const errors=Object.entries(body).filter(([key])=>ERROR_PARAMETER.test(key));
   const declared=errors.some(([,value])=>nonemptyError(value))||body.status===false&&errors.length>0;
   if(declared)return errors.some(([,value])=>typeof value==='string'&&invalidRedirect(value))?unregistered():providerError();
   const code=numericCode(body.code),hasCode=Number.isFinite(code)&&code!==0,hasMessage=typeof body.message==='string'&&body.message.trim()!=='';
   if(hasCode&&(body.status===false||hasMessage&&(httpStatus>=400||body.status!==true&&(code<200||code>=300))))return providerError();
   if(typeof body.message==='string'){
    if(invalidRedirect(body.message))return unregistered();
    if(explicitOAuthError(body.message))return providerError();
   }
  }
  // UI configuration JSON may contain unused translated error strings. Only
  // declared error fields/message above are evidence of a provider rejection.
  return null;
 }catch{}
 const visible=visibleText(text);
 if(invalidRedirect(visible))return unregistered();
 return explicitOAuthError(visible)?providerError():null;
}
function redirectError(url){
 const errors=[...url.searchParams].filter(([key,value])=>ERROR_PARAMETER.test(key)||key.toLowerCase()==='status'&&/^(?:false|0)$/i.test(value));
 if(!errors.length)return null;
 return errors.some(([,value])=>value==='4700'||invalidRedirect(value))?unregistered():providerError();
}

export async function checkZoomRedirect(authorizeURL,{fetcher=fetch,timeoutMs=MAX_TIMEOUT_MS,maxHops=MAX_HOPS,maxBodyBytes=MAX_BODY_BYTES}={}){
 let current=trusted(authorizeURL);
 if(!current)return unsafe();
 if(current.pathname!=='/oauth/authorize')return unsafe();
 const initialError=redirectError(current);if(initialError)return initialError;
 if(typeof fetcher!=='function'||!Number.isFinite(timeoutMs)||timeoutMs<=0||!Number.isInteger(maxHops)||maxHops<1||!Number.isInteger(maxBodyBytes)||maxBodyBytes<1)return {accepted:false,reason:'invalid_precheck_configuration'};
 const signal=AbortSignal.timeout(Math.max(1,Math.min(MAX_TIMEOUT_MS,Math.floor(timeoutMs))));
 const hops=Math.min(MAX_HOPS,maxHops),limit=Math.min(MAX_BODY_BYTES,maxBodyBytes),seen=new Set();
 try{
  for(let count=0;count<hops;count++){
   if(seen.has(current.href))return unknown();seen.add(current.href);
   const response=await abortable(fetcher(current.href,{method:'GET',redirect:'manual',credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store',signal}),signal);
   if(REDIRECTS.has(response.status)){
    const next=trusted(response.headers.get('location'),current.href);discard(response);
    if(!next)return unsafe();
    const declaredError=redirectError(next);if(declaredError)return declaredError;
    // Only an actual provider redirect to this observed sign-in path passes.
    // HTTP 200 sign-in-looking pages, challenges and /oauth/signin do not pass.
    if(next.pathname==='/signin')return {accepted:true};
    current=next;continue;
   }
   const text=await boundedText(response,limit,signal);
   if(text!==null){const declaredError=responseError(text,response.status);if(declaredError)return declaredError;}
   return unknown();
  }
  return unknown();
 }catch{return {accepted:false,reason:'verification_unavailable'};}
}

// The anonymous request may encounter bot protection, a new Marketplace UI,
// a transport failure or a different login path. Those observations cannot
// verify a callback, but must not prevent the user's real browser OAuth flow.
// Its state cookie, PKCE, exact redirect URI, selected account and scope checks
// remain authoritative. Only the diagnostic enum below may be logged.
export async function precheckZoomAuthorization(authorizeURL,options){
 const check=await checkZoomRedirect(authorizeURL,options);
 if(check.accepted)return {canContinue:true,status:'signin_observed',advisory:false,diagnostic:'signin_redirect_observed'};
 if(['unknown_response','verification_unavailable'].includes(check.reason))return {canContinue:true,status:'indeterminate',advisory:true,diagnostic:check.reason};
 const diagnostic=['unsafe_redirect','redirect_not_registered','provider_error','invalid_precheck_configuration'].includes(check.reason)?check.reason:'invalid_precheck_result';
 return {canContinue:false,status:'blocked',advisory:false,diagnostic};
}
