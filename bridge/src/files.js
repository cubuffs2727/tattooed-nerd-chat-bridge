import crypto from 'node:crypto';
import {guardedFileWrite,guardedFileRead} from './release-boundary.js';
import {releaseBytesHash} from './release-controls.js';
import {repositoryUrl,extractCloudReferences,resolveCloudReference,teamsCloudReference} from './cloud-references.js';
export {repositoryUrl} from './cloud-references.js';
export const MAX_FILE_BYTES=20*1024*1024;
export const escapeHtml=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function safeName(value){const n=String(value||'Shared file').replace(/[\x00-\x1f/\\:*?"<>|]/g,'_').replace(/[. ]+$/,'').slice(0,180);return n||'Shared file';}
// Zoom can return its first file at the top level as well as in files[]. Keep
// array order/metadata and merge that alias rather than transferring it twice.
export function zoomMessageFiles(message){
 const files=(Array.isArray(message.files)?message.files:[]).filter(file=>file&&typeof file==='object').map(file=>({...file}));
 const top={};for(const field of ['file_id','download_url','file_name','file_size'])if(message[field]!==undefined&&message[field]!==null)top[field]=message[field];
 const out=[];
 for(const file of [...files,...(top.file_id||top.download_url?[top]:[])]){
  const same=out.find(old=>(file.file_id||file.id)&&(file.file_id||file.id)===(old.file_id||old.id)||file.download_url&&file.download_url===old.download_url);
  if(same){for(const [key,value] of Object.entries(file))if(same[key]===undefined||same[key]===null||same[key]==='')same[key]=value;}
  else out.push({...file});
 }
 return out;
}
export function trustedDownload(value,kind){try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password&&(kind==='zoom'?(u.hostname==='zoom.us'||u.hostname.endsWith('.zoom.us')):(u.hostname.endsWith('.sharepoint.com')||u.hostname.endsWith('.1drv.com')||u.hostname==='onedrive.live.com'));}catch{return false;}}
export async function downloadBytes(url,{kind,token,fetcher=fetch,maxBytes=MAX_FILE_BYTES}={}){
 for(let hop=0;hop<6;hop++){
  if(!trustedDownload(url,kind))throw Error('Untrusted file download destination');
  const r=await fetcher(url,{redirect:'manual',headers:token?{Authorization:'Bearer '+token}:{},signal:AbortSignal.timeout(30000)});
  if([301,302,303,307,308].includes(r.status)){url=new URL(r.headers.get('location'),url).href;token=undefined;continue;}
  if(!r.ok)throw Error('File download failed ('+r.status+')');
  if(Number(r.headers.get('content-length'))>maxBytes){await r.body?.cancel();throw Error('File exceeds the 20 MB pilot limit');}
  const parts=[];let size=0;
  for await(const b of r.body){size+=b.length;if(size>maxBytes){throw Error('File exceeds the 20 MB pilot limit');}parts.push(b);}
  const bytes=Buffer.concat(parts);if(!bytes.length)throw Error('File download was empty');
  if(/text\/html/i.test(r.headers.get('content-type')||''))throw Error('File download returned a sign-in page');
  return bytes;
 }
 throw Error('Too many file download redirects');
}
export function createFileBridge({api,user,fetcher=fetch,release}){
 const graph=(email,route,body,method)=>api('ms',email,route,body,0,method);
 async function resolve(email,url){if(!repositoryUrl(url))throw Error('Unsupported repository link');return graph(email,'/shares/u!'+Buffer.from(url).toString('base64url')+'/driveItem');}
 async function ensureAccess(sender,recipient,item,url=item.webUrl){
  try{return await resolve(recipient,url);}catch(e){if(!/403|404/.test(e.message))throw e;}
  await graph(sender,'/drives/'+encodeURIComponent(item.parentReference.driveId)+'/items/'+encodeURIComponent(item.id)+'/invite',{recipients:[{email:recipient}],roles:['read'],requireSignIn:true,sendInvitation:false});
  return resolve(recipient,url);
 }
 async function content(email,item){
  // Obtain the download URL using this recipient's identity, never another user's URL.
  const fresh=await graph(email,'/drives/'+encodeURIComponent(item.parentReference.driveId)+'/items/'+encodeURIComponent(item.id));
  if(!fresh['@microsoft.graph.downloadUrl'])throw Error('Recipient cannot download this file');
  const url=fresh['@microsoft.graph.downloadUrl'];
  return downloadBytes(url,{kind:'microsoft',fetcher:(target,options)=>guardedFileRead(release,{platform:'ms',email,url:target},()=>fetcher(target,options))});
 }
 async function downloadZoom(email,url){
  if(!trustedDownload(url,'zoom'))throw Error('Unsupported Zoom file source');
  if(typeof email!=='string'||!email.trim())throw Error('Zoom source actor is required for file download');
  const actor=await user('zoom',email),token=actor.tokens?.access_token;
  if(!token)throw Error('Zoom source actor has no download credential');
  return downloadBytes(url,{kind:'zoom',token,fetcher:(target,options)=>guardedFileRead(release,{platform:'zoom',email,url:target},()=>fetcher(target,options))});
 }
 async function uploadZoom(email,name,bytes){
  bytes=Buffer.from(bytes);name=safeName(name);
  if(bytes.length>MAX_FILE_BYTES)throw Error('File exceeds the 20 MB pilot limit');
  const u=await user('zoom',email);if(!u.tokens.scope?.split(' ').includes('team_chat:write:files'))throw Error('Zoom file upload permission required');
  const form=new FormData();form.set('file',new Blob([bytes]),name);const target='https://file.zoom.us/v2/chat/users/me/files?postToPersonalChat=false';
  if(!trustedDownload(target,'zoom'))throw Error('Untrusted Zoom upload destination');
  const result=await guardedFileWrite(release,{platform:'zoom',email,url:target,semanticBody:{name,bytesSHA256:releaseBytesHash(bytes),size:bytes.length}},async()=>{
   const r=await fetcher(target,{method:'POST',headers:{Authorization:'Bearer '+u.tokens.access_token},body:form,redirect:'error',signal:AbortSignal.timeout(60000)});
   if(!r.ok)throw Error('Zoom file upload failed ('+r.status+')');const data=await r.json();if(!data.id)throw Error('Zoom upload returned no file ID');return data;
  });
  return result.id;
 }

 async function folder(email,parent,name){
  try{return await graph(email,parent+':/'+encodeURIComponent(name));}catch(e){if(!/404/.test(e.message))throw e;}
  return graph(email,parent+'/children',{name,folder:{},'@microsoft.graph.conflictBehavior':'fail'});
 }
 async function uploadMicrosoft(email,recipient,sourceId,name,bytes){
  bytes=Buffer.from(bytes);name=safeName(name);
  if(bytes.length>MAX_FILE_BYTES)throw Error('File exceeds the 20 MB pilot limit');
  const root=await folder(email,'/me/drive/root','Chat Bridge Files');
  const source=crypto.createHash('sha256').update(sourceId).digest('hex').slice(0,24);
  const sub=await folder(email,'/me/drive/items/'+root.id,source);
  const u=await user('ms',email);
  const url='https://graph.microsoft.com/v1.0/me/drive/items/'+encodeURIComponent(sub.id)+':/'+encodeURIComponent(name)+':/content';
  const item=await guardedFileWrite(release,{platform:'ms',email,url,semanticBody:{name,bytesSHA256:releaseBytesHash(bytes),size:bytes.length}},async()=>{
  const r=await fetcher(url,{method:'PUT',headers:{Authorization:'Bearer '+u.tokens.access_token,'Content-Type':'application/octet-stream'},body:bytes,redirect:'error',signal:AbortSignal.timeout(60000)});
  if(!r.ok)throw Error('OneDrive file upload failed ('+r.status+')');return r.json();});
  if(email.toLowerCase()!==recipient.toLowerCase())await graph(email,'/me/drive/items/'+encodeURIComponent(item.id)+'/invite',{recipients:[{email:recipient}],roles:['read'],requireSignIn:true,sendInvitation:false});
  return item;
 }
 function card(item,url=item.webUrl){const id=crypto.randomUUID();return {id,contentType:'reference',contentUrl:url,name:safeName(item.name)};}
 return {resolve,ensureAccess,content,downloadZoom,uploadZoom,uploadMicrosoft,card,
  async teamsFiles(message,{sender,recipient,zoomSender}){
   const copies=[];const refs=[];const copiedAttachmentIds=[];
   for(const reference of extractCloudReferences(message,'teams'))refs.push(await resolveCloudReference({resolve},sender,[recipient],reference));
   for(const a of message.attachments||[])if(a?.contentType==='reference'&&repositoryUrl(a.contentUrl))copiedAttachmentIds.push(a.id);
   return {copies,refs,copiedAttachmentIds};
  },
  async zoomFiles(message,{sender,recipient,zoomSender}){
   const cards=[];
   for(const reference of extractCloudReferences(message,'zoom'))cards.push(teamsCloudReference(await resolveCloudReference({resolve},sender,[recipient],reference)));
   for(const f of zoomMessageFiles(message)){
    // Giphy attachments are rendered inline by markup.py, not copied as files.
    try{const u=new URL(f.download_url);if(u.protocol==='https:'&&/^media\d*\.giphy\.com$/.test(u.hostname)&&u.pathname.endsWith('.gif'))continue;}catch{}
    if(repositoryUrl(f.download_url))continue;
    if(!trustedDownload(f.download_url,'zoom'))throw Error('Unsupported Zoom file source');
    if(Number(f.file_size)>MAX_FILE_BYTES)throw Error('File exceeds the 20 MB pilot limit');
    const bytes=await downloadZoom(zoomSender,f.download_url);
    const item=await uploadMicrosoft(sender,recipient,message.id+':'+f.file_id,f.file_name,bytes);cards.push(card(item));
   }return cards;
  }
 };
}
