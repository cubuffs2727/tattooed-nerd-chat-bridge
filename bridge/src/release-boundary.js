// Provider mutation classification is derived at the sink, never from caller
// claims about a message's activity. There is no unscoped/default write path.
import {ReleaseDenied,releaseBodyHash} from './release-controls.js';
export const denyReleaseControls={
 read(){throw new ReleaseDenied('An explicit release read scope is required');},
 request(){throw new ReleaseDenied('An explicit release write scope is required');},
 assertScope(){throw new ReleaseDenied('An explicit release scope is required');}
};
export function mutationActivity(platform,route,method){
 let path=route;
 if(/^https:\/\//.test(route)){
  const url=new URL(route);
  const allowed=platform==='ms'?url.hostname==='graph.microsoft.com':platform==='zoom'&&(url.hostname==='zoom.us'||url.hostname.endsWith('.zoom.us'));
  if(!allowed||url.port||url.username||url.password||url.hash)throw new ReleaseDenied('Unapproved mutation origin');
  path=url.pathname.replace(/^\/v[12]\.0(?=\/)|^\/v2(?=\/)/,'')+url.search;
 }
 path=path.split('?')[0];method=String(method).toUpperCase();
 if(platform==='ms'){
  if(method==='POST'&&/^\/(?:chats\/[^/]+|teams\/[^/]+\/channels\/[^/]+)\/messages(?:\/[^/]+\/replies)?$/.test(path))return 'message';
  if(method==='POST'&&/^\/(?:chats\/[^/]+|teams\/[^/]+\/channels\/[^/]+)\/messages\/[^/]+(?:\/replies\/[^/]+)?\/(?:setReaction|unsetReaction)$/.test(path))return 'reaction';
  if(method==='POST'&&/^\/(?:me|users\/[^/]+)\/presence\/(?:setPresence|clearPresence|setUserPreferredPresence|clearUserPreferredPresence)$/.test(path))return 'presence';
  if(method==='POST'&&path==='/subscriptions'||['PATCH','DELETE'].includes(method)&&/^\/subscriptions\/[^/]+$/.test(path))return 'subscription';
  if(method==='POST'&&/^\/(?:me\/drive|drives\/[^/]+)(?:\/root|\/items\/[^/]+)\/(?:children|invite)$/.test(path)||method==='PUT'&&/^\/(?:me\/drive|drives\/[^/]+)\/items\/[^/]+:\/[^/]+:\/content$/.test(path))return 'file';
 }
 if(platform==='zoom'){
  if(method==='POST'&&path==='/chat/users/me/messages')return 'message';
  if(method==='PATCH'&&/^\/chat\/users\/me\/messages\/[^/]+\/emoji_reactions$/.test(path))return 'reaction';
  if(method==='PUT'&&path==='/users/me/presence_status')return 'presence';
  if(method==='POST'&&path==='/chat/users/me/files')return 'file';
 }
 throw new ReleaseDenied('Provider mutation has no reviewed release activity');
}
export function assertTextPayload(body){
 if(!body||typeof body!=='object'||Array.isArray(body))throw new ReleaseDenied('Message payload must be a reviewed text object');
 if(['file_ids','files','attachments','media','giphy_information','bot_message','interactive_cards'].some(key=>body[key]!==undefined&&(!Array.isArray(body[key])||body[key].length)))throw new ReleaseDenied('Media messages require a separate reviewed file workflow');
 if(typeof body.body?.content==='string'&&/<\s*(?:img|video|audio|attachment|iframe|object)\b/i.test(body.body.content))throw new ReleaseDenied('Inline media requires a separate reviewed file workflow');
}
export async function guardedApi(controls,{platform,email,route,body,method},callback){
 controls||=denyReleaseControls;
 method=String(method).toUpperCase();
 if(method==='GET'){
  if(body!==undefined)throw new ReleaseDenied('Read request cannot contain a body');
  return controls.read({platform,email,route},callback);
 }
 const activity=mutationActivity(platform,route,method);
 if(activity==='message'){
  assertTextPayload(body);
  if(platform==='ms'&&!/^\/teams\/[^/]+\/channels\/[^/]+\/messages$/.test(route)||platform==='zoom'&&(!body.to_channel||body.to_contact!==undefined))throw new ReleaseDenied('Existing DM routes and threaded sends remain held; independent channel roots only');
 }
 return controls.request({activity,platform,email,method,route,bodyHash:releaseBodyHash(body??null),...(body!==undefined?{body}:{})},callback);
}
export function guardedFileWrite(controls,{platform,email,url,semanticBody},callback){
 if(mutationActivity(platform,url,platform==='ms'?'PUT':'POST')!=='file')throw new ReleaseDenied('Unreviewed direct file sink');
 return (controls||denyReleaseControls).request({activity:'file',platform,email,method:platform==='ms'?'PUT':'POST',route:url,bodyHash:releaseBodyHash(semanticBody)},callback);
}
export function guardedFileRead(controls,{platform,email,url},callback){
 return (controls||denyReleaseControls).read({platform,email,route:url},callback);
}
