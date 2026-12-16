import test from 'node:test';
import assert from 'node:assert/strict';
import {oauthCookie,consumeOAuthSession} from '../src/oauth-session.js';
const state='A'.repeat(43),origin='https://macmini.local:4388';
function fixture(){return new Map([[state,{origin,secure:true,expires:10000,redirectUri:origin+'/auth/zoom/callback'}]]);}
test('LAN OAuth cookies are host-only Secure/HttpOnly/Lax and clear with the same attributes',()=>{
 assert.equal(oauthCookie('zoom',{secure:true,value:state}),'__Host-tn-zoom='+state+'; HttpOnly; SameSite=Lax; Path=/; Max-Age=600; Secure');
 assert.equal(oauthCookie('zoom',{secure:true,maxAge:0}),'__Host-tn-zoom=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0; Secure');
 assert(!oauthCookie('zoom',{value:state}).includes('Secure'));assert(!oauthCookie('microsoft',{secure:true}).includes('Domain='));
 assert.throws(()=>oauthCookie('zoom',{value:'bad; Domain=evil'}),/Invalid/);
});
test('Exact-origin callback consumes once and retains its registered redirect',()=>{
 const store=fixture(),entry=consumeOAuthSession(store,{provider:'zoom',state,origin,secure:true,cookieHeader:'__Host-tn-zoom='+state,now:5000});
 assert.equal(entry.redirectUri,origin+'/auth/zoom/callback');assert.equal(store.size,0);
 assert.equal(consumeOAuthSession(store,{provider:'zoom',state,origin,secure:true,cookieHeader:'__Host-tn-zoom='+state,now:5000}),null);
});
test('Wrong origin, transport, cookie, duplicate cookie, provider and expiry never consume a valid flow',()=>{
 for(const change of [{origin:'http://macmini.local:4387'},{origin:'https://192.168.1.108:4388'},{origin:'https://macmini.local:4389'},{secure:false},{cookieHeader:'tn_zoom_oauth='+state},{cookieHeader:'__Host-tn-zoom='+state+'; __Host-tn-zoom='+state},{provider:'microsoft'},{now:10001},{state:'B'.repeat(43)}]){
  const store=fixture();assert.equal(consumeOAuthSession(store,{provider:'zoom',state,origin,secure:true,cookieHeader:'__Host-tn-zoom='+state,now:5000,...change}),null);assert.equal(store.size,1);
 }
});
test('Legacy loopback sessions remain pinned to their own origin and cookie',()=>{
 const loopback='http://127.0.0.1:4387',store=new Map([[state,{origin:loopback,secure:false,expires:10000}]]);
 assert.equal(consumeOAuthSession(store,{provider:'zoom',state,origin,secure:true,cookieHeader:'tn_zoom_oauth='+state,now:5000}),null);
 assert(consumeOAuthSession(store,{provider:'zoom',state,origin:loopback,secure:false,cookieHeader:'tn_zoom_oauth='+state,now:5000}));
});
