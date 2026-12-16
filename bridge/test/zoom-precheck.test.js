// Dependency-injected tests only: no credentials, sign-in, consent or network.
import assert from 'node:assert/strict';
import test from 'node:test';
import {checkZoomRedirect,precheckZoomAuthorization} from '../src/zoom-redirect-check.js';

const start='https://zoom.us/oauth/authorize?client_id=public-client&redirect_uri=https%3A%2F%2Fmacmini.local%3A4388%2Fauth%2Fzoom%2Fcallback&state=private-state&code_challenge=private-challenge';
const fail={accepted:false,reason:'unknown_response'};
function redirects(locations){const calls=[];return {calls,fetcher:async(url,options)=>{calls.push({url,options});const location=locations.shift();assert(location,'Unexpected fetch');return new Response(null,{status:302,headers:{location}});}};}

test('The observed registered trace passes only on the redirect to trusted /signin',async()=>{
 const f=redirects(['/oauth/signin?state=private-state','/signin?continue=private']);
 assert.deepEqual(await checkZoomRedirect(start,f),{accepted:true});assert.equal(f.calls.length,2);
 for(const {options} of f.calls){assert.equal(options.method,'GET');assert.equal(options.redirect,'manual');assert.equal(options.credentials,'omit');assert.equal(options.referrerPolicy,'no-referrer');assert(!options.headers);assert(options.signal instanceof AbortSignal);}
});

test('A trusted Zoom regional subdomain and exact zoom.com sign-in are accepted',async()=>{
 for(const host of ['us06web.zoom.us','zoom.com']){
  const f=redirects(['https://'+host+'/signin']);assert.deepEqual(await checkZoomRedirect(start,f),{accepted:true});
 }
});

test('An explicit error on a sign-in redirect never produces success',async()=>{
 for(const query of ['error=4700&error_description=Invalid+redirect+url','status=false&errorCode=4700','error_message=Invalid+redirect+URI']){
  const f=redirects(['/signin?'+query]);assert.deepEqual(await checkZoomRedirect(start,f),{accepted:false,reason:'redirect_not_registered',code:4700});assert.equal(f.calls.length,1);
 }
 for(const query of ['error=invalid_scope','errorCode=4717','errorMsg=private-error','error_message=private-error','status=false','status=0','error=']){
  const f=redirects(['/signin?'+query]);assert.deepEqual(await checkZoomRedirect(start,f),{accepted:false,reason:'provider_error'});assert.equal(f.calls.length,1);
 }
 // A nested continuation URL is provider-owned state, not this page's error.
 const f=redirects(['/signin?continue=%2Foauth%2Fauthorize%3Ferror%3D4700']);assert.deepEqual(await checkZoomRedirect(start,f),{accepted:true});
});

test('HTTP 200 JSON redirect rejection is not confused with a successful page',async()=>{
 const f=redirects(['/oauth/signin']);const first=f.fetcher;f.fetcher=async(url,options)=>f.calls.length?Response.json({status:false,errorCode:4700,errorMessage:'Invalid redirect url',result:null}):first(url,options);
 assert.deepEqual(await checkZoomRedirect(start,f),{accepted:false,reason:'redirect_not_registered',code:4700});
});

test('A visible HTML invalid-redirect page fails without exposing page data',async()=>{
 const result=await checkZoomRedirect(start,{fetcher:async()=>new Response('<h1>Invalid redirect URI</h1><p>private-state private-code private-cookie</p>')});
 assert.deepEqual(result,{accepted:false,reason:'redirect_not_registered',code:4700});assert(!JSON.stringify(result).includes('private'));
});

test('Error strings hidden in script, style or comments cannot classify an unknown page',async()=>{
 const html='<!-- Invalid redirect url --><script>const error="Invalid redirect url"</script><style>/* Invalid redirect url */</style><div>Checking your browser</div>';
 assert.deepEqual(await checkZoomRedirect(start,{fetcher:async()=>new Response(html)}),fail);
});

test('Untrusted initial destinations are rejected before any request',async()=>{
 for(const url of ['http://zoom.us/oauth/authorize','https://zoom.us.evil.example/oauth/authorize','https://evilzoom.us/oauth/authorize','https://sub.zoom.com/oauth/authorize','https://zoom.us:443/oauth/authorize','https://zoom.us:8443/oauth/authorize','https://user:password@zoom.us/oauth/authorize','https://@zoom.us/oauth/authorize','https://zoom.us./oauth/authorize','https://zoom.us/oauth/authorize#fragment','https://zoom.us\\@evil.example/oauth/authorize']){
  let calls=0;assert.deepEqual(await checkZoomRedirect(url,{fetcher:async()=>{calls++;throw Error('Should not fetch');}}),{accepted:false,reason:'unsafe_redirect'});assert.equal(calls,0);
 }
});

test('An unsafe redirect never reaches its target and cannot pass via a /signin path',async()=>{
 for(const location of ['http://zoom.us/signin','https://zoom.us:443/signin','https://zoom.us:8443/signin','https://user@zoom.us/signin','https://@zoom.us/signin','//@zoom.us/signin','https://evil.example/signin','//zoom.us.evil.example/signin','https://sub.zoom.com/signin','https://zoom.us/signin#fragment']){
  const f=redirects([location]);assert.deepEqual(await checkZoomRedirect(start,f),{accepted:false,reason:'unsafe_redirect'});assert.equal(f.calls.length,1);
 }
});

test('An absent Location fails safely without following anything',async()=>{
 assert.deepEqual(await checkZoomRedirect(start,{fetcher:async()=>new Response(null,{status:302})}),{accepted:false,reason:'unsafe_redirect'});
});

test('A loop stops without repeated requests',async()=>{
 const f=redirects(['/oauth/signin',start]);assert.deepEqual(await checkZoomRedirect(start,f),fail);assert.equal(f.calls.length,2);
});

test('At most five requests are made even if the caller asks for more',async()=>{
 let calls=0;assert.deepEqual(await checkZoomRedirect(start,{maxHops:999,fetcher:async()=>new Response(null,{status:302,headers:{location:'/oauth/step'+(++calls)}})}),fail);assert.equal(calls,5);
});

test('A lower caller hop limit is honored',async()=>{
 const f=redirects(['/oauth/signin','/signin']);assert.deepEqual(await checkZoomRedirect(start,{...f,maxHops:1}),fail);assert.equal(f.calls.length,1);
});

test('Only the exact /signin redirect passes, not a lookalike or a 200 page',async()=>{
 for(const suffix of ['/signin/','/signin-extra','/wc/signin','/oauth/signin']){
  let calls=0;assert.deepEqual(await checkZoomRedirect(start,{fetcher:async()=>++calls===1?new Response(null,{status:302,headers:{location:suffix}}):new Response('<title>Sign In | Zoom</title>')}),fail);
 }
 assert.deepEqual(await checkZoomRedirect('https://zoom.us/signin',{fetcher:async()=>{throw Error('No request expected');}}),{accepted:false,reason:'unsafe_redirect'});
 assert.deepEqual(await checkZoomRedirect(start,{fetcher:async()=>new Response('<title>Sign In | Zoom</title>',{headers:{location:'/signin'}})}),fail);
});

test('Empty, challenge, unknown JSON and non-200 responses fail closed',async()=>{
 for(const response of [new Response(''),new Response('<h1>Verify you are human</h1>'),Response.json({status:true}),new Response('Temporarily unavailable',{status:503}),new Response(null,{status:204})])assert.deepEqual(await checkZoomRedirect(start,{fetcher:async()=>response}),fail);
});

test('Explicit redirect and OAuth errors block on non-200 bodies and intermediate redirects',async()=>{
 for(const status of [200,400,401,403,500]){
  assert.deepEqual(await checkZoomRedirect(start,{fetcher:async()=>Response.json({status:false,errorCode:4700,errorMessage:'Invalid redirect url'},{status})}),{accepted:false,reason:'redirect_not_registered',code:4700});
  assert.deepEqual(await checkZoomRedirect(start,{fetcher:async()=>Response.json({error:'invalid_scope',error_description:'private-provider-message'},{status})}),{accepted:false,reason:'provider_error'});
 }
 assert.deepEqual(await checkZoomRedirect(start,{fetcher:async()=>new Response('<h1>Invalid redirect url</h1>',{status:403})}),{accepted:false,reason:'redirect_not_registered',code:4700});
 assert.deepEqual(await checkZoomRedirect(start,{fetcher:async()=>new Response('<h1>Invalid scope</h1>',{status:400})}),{accepted:false,reason:'provider_error'});
 assert.deepEqual(await checkZoomRedirect(start,{fetcher:async()=>Response.json('Invalid redirect URL')}),{accepted:false,reason:'redirect_not_registered',code:4700});
 assert.deepEqual(await checkZoomRedirect(start,{fetcher:async()=>Response.json('invalid_scope')}),{accepted:false,reason:'provider_error'});
 const f=redirects(['/oauth/signin?error=invalid_scope','/signin']);assert.deepEqual(await checkZoomRedirect(start,f),{accepted:false,reason:'provider_error'});assert.equal(f.calls.length,1,'An explicit error is not followed or downgraded to an advisory');
});

test('Unused JSON UI error translations do not invent a provider rejection',async()=>{
 const config={translations:{invalid_redirect:'Invalid redirect URL',invalid_scope:'Invalid scope'},challenge:true};
 assert.deepEqual(await checkZoomRedirect(start,{fetcher:async()=>Response.json(config)}),fail);
 assert.deepEqual(await checkZoomRedirect(start,{fetcher:async()=>Response.json({code:200,message:'OK',translations:config.translations})}),fail);
 assert.deepEqual(await checkZoomRedirect(start,{fetcher:async()=>Response.json({error:{},translations:config.translations})}),fail);
});

test('Explicit provider code envelopes cannot be downgraded to an advisory',async()=>{
 for(const status of [200,400])for(const body of [{status:false,code:4711,message:'Permission unavailable'},{code:4711,message:'Permission unavailable'},{code:'124',message:'Private provider error'}, {error:{toString:'',message:'Private provider error'}}]){
  const result=await precheckZoomAuthorization(start,{fetcher:async()=>Response.json(body,{status})});
  assert.deepEqual(result,{canContinue:false,status:'blocked',advisory:false,diagnostic:'provider_error'});assert(!JSON.stringify(result).includes('Private'));
 }
});

test('A changed Marketplace UI or login path permits the real OAuth flow with an unverified advisory',async()=>{
 const f=redirects(['https://marketplace.zoom.us/oauth/new-login?state=private-state']);const first=f.fetcher;
 f.fetcher=async(url,options)=>f.calls.length?new Response('<title>Zoom Marketplace</title><main>Sign in to continue</main>'):first(url,options);
 assert.deepEqual(await precheckZoomAuthorization(start,f),{canContinue:true,status:'indeterminate',advisory:true,diagnostic:'unknown_response'});
 assert.equal(f.calls.length,1);assert.equal(f.calls[0].url,start,'Preflight uses the identical authorize URI, state, callback and PKCE challenge');
});

test('Challenge, rate limit and unavailable preflight remain advisory without claiming verification',async()=>{
 for(const response of [new Response('<title>Verify you are human</title>',{status:403}),new Response('Rate limited',{status:429}),Response.json({status:true})]){
  const result=await precheckZoomAuthorization(start,{fetcher:async()=>response});
  assert.deepEqual(result,{canContinue:true,status:'indeterminate',advisory:true,diagnostic:'unknown_response'});assert(!JSON.stringify(result).includes('verified'));
 }
 const result=await precheckZoomAuthorization(start,{fetcher:async()=>{throw Error('private-state private-cookie private-code');}});
 assert.deepEqual(result,{canContinue:true,status:'indeterminate',advisory:true,diagnostic:'verification_unavailable'});assert(!JSON.stringify(result).includes('private'));
});

test('The observed sign-in path permits continuation but does not claim a completed callback or grant',async()=>{
 const f=redirects(['/oauth/signin','/signin']);
 assert.deepEqual(await precheckZoomAuthorization(start,f),{canContinue:true,status:'signin_observed',advisory:false,diagnostic:'signin_redirect_observed'});
});

test('Advisory policy still blocks unsafe redirects, explicit errors and invalid initial inputs',async()=>{
 for(const [location,diagnostic] of [['https://evil.example/signin','unsafe_redirect'],['/signin?errorCode=4700','redirect_not_registered'],['/signin?error=invalid_scope','provider_error']]){
  const f=redirects([location]);assert.deepEqual(await precheckZoomAuthorization(start,f),{canContinue:false,status:'blocked',advisory:false,diagnostic});assert.equal(f.calls.length,1,'Unsafe or error redirects are never followed');
 }
 for(const url of ['https://evil.example/oauth/authorize','https://zoom.us/signin']){
  let calls=0;assert.deepEqual(await precheckZoomAuthorization(url,{fetcher:async()=>{calls++;throw Error('Must not fetch');}}),{canContinue:false,status:'blocked',advisory:false,diagnostic:'unsafe_redirect'});assert.equal(calls,0);
 }
 let calls=0;assert.deepEqual(await precheckZoomAuthorization(start,{timeoutMs:0,fetcher:async()=>{calls++;throw Error('Invalid configuration must not fetch');}}),{canContinue:false,status:'blocked',advisory:false,diagnostic:'invalid_precheck_configuration'});assert.equal(calls,0);
});

test('Advisory timeout is bounded and never exposes underlying request data',async()=>{
 const keepAlive=setTimeout(()=>{},1000),began=Date.now();
 try{
  assert.deepEqual(await precheckZoomAuthorization(start,{timeoutMs:15,fetcher:()=>new Promise(()=>{})}),{canContinue:true,status:'indeterminate',advisory:true,diagnostic:'verification_unavailable'});
  assert(Date.now()-began<500);
 }finally{clearTimeout(keepAlive);}
});

test('An oversized body is canceled and never examined beyond the byte cap',async()=>{
 let canceled=false,pulls=0;
 const stream=new ReadableStream({pull(controller){pulls++;controller.enqueue(new Uint8Array(32*1024));},cancel(){canceled=true;}});
 assert.deepEqual(await checkZoomRedirect(start,{maxBodyBytes:999999,fetcher:async()=>new Response(stream)}),fail);
 assert(canceled);assert(pulls<=4,'Body read must remain bounded');
});

test('Declared oversized bodies are canceled without reading them',async()=>{
 let canceled=false;const stream=new ReadableStream({cancel(){canceled=true;}});
 assert.deepEqual(await checkZoomRedirect(start,{fetcher:async()=>new Response(stream,{headers:{'content-length':'65537'}})}),fail);assert(canceled);
});

test('Transport failures return only a generic safe reason',async()=>{
 const result=await checkZoomRedirect(start,{fetcher:async()=>{throw Error('private-state private-cookie private-code https://evil.example');}});
 assert.deepEqual(result,{accepted:false,reason:'verification_unavailable'});
});

test('The overall deadline bounds even a fetch mock that ignores the abort signal',async()=>{
 const keepAlive=setTimeout(()=>{},1000),began=Date.now();
 try{assert.deepEqual(await checkZoomRedirect(start,{timeoutMs:15,fetcher:()=>new Promise(()=>{})}),{accepted:false,reason:'verification_unavailable'});assert(Date.now()-began<500);}finally{clearTimeout(keepAlive);}
});

test('The same deadline also bounds stalled response-body reads',async()=>{
 const keepAlive=setTimeout(()=>{},1000);let canceled=false;
 try{
  assert.deepEqual(await checkZoomRedirect(start,{timeoutMs:15,fetcher:async()=>new Response(new ReadableStream({cancel(){canceled=true;}}))}),{accepted:false,reason:'verification_unavailable'});assert(canceled);
 }finally{clearTimeout(keepAlive);}
});
