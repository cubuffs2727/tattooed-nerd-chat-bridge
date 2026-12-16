import {syntheticPNG} from './synthetic-media.js';
// Gateway regression tests: injected fake providers and disposable in-memory
// credential/forwarding stores. No live module, queue, browser or network access.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createFreshService} from '../src/fresh-service.js';
import crypto from 'node:crypto';
import {extractCloudReferences,appendZoomCloudReferences} from '../src/cloud-references.js';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import fs from 'node:fs';
const pngBytes=syntheticPNG;

const NOW=Date.parse('2026-12-15T23:30:00Z');
const zoomPrimary='zoom.user@example.test',teamsPrimary='teams.user@example.test';
const people=[{teamsUserId:'teamsPrimary-ms',zoomUserId:'teamsPrimary-z',microsoftEmail:teamsPrimary,zoomEmail:teamsPrimary},{teamsUserId:'zoomPrimary-ms',zoomUserId:'zoomPrimary-z',microsoftEmail:zoomPrimary,zoomEmail:zoomPrimary}];
const url='https://pilot.sharepoint.com/:t:/s/Team/ExactOriginal?e=synthetic%2Bsame&web=1';
const clone=value=>structuredClone(value);
function fixture(kind='channel',swapped=false,referenceURL=url){
 const url=referenceURL;
 const sourceMS=swapped?zoomPrimary:teamsPrimary,sourceZoom=swapped?teamsPrimary:zoomPrimary,sourceMSId=swapped?'zoomPrimary-ms':'teamsPrimary-ms',sourceZoomId=swapped?'teamsPrimary-z':'zoomPrimary-z';
 const route={id:'fresh-pilot',kind,teams:kind==='channel'?{teamId:'test-team',channelId:'test-channel'}:{chatId:'19:test-chat@thread.v2'},zoom:kind==='channel'?{channelId:'test-zoom-channel'}:{contact:sourceMS},participants:clone(people),...(swapped?{sourceUsers:{ms:zoomPrimary,zoom:teamsPrimary},notBefore:new Date(NOW-5000).toISOString()}:{})};
 const cutover=new Date(NOW-10000).toISOString();
 const token=(platform,who)=>platform+'-'+(who===zoomPrimary?'zoomPrimary':'teamsPrimary');
 const profile=(platform,who)=>({id:(who===zoomPrimary?'zoomPrimary':'teamsPrimary')+(platform==='ms'?'-ms':'-z'),email:who,userPrincipalName:who,clientId:'existing_public_client',expiresAt:NOW+3600000,tokens:{access_token:token(platform,who),refresh_token:'never-used-refresh',scope:platform==='ms'?'openid https://graph.microsoft.com/User.Read https://graph.microsoft.com/Chat.ReadWrite https://graph.microsoft.com/ChannelMessage.Read.All https://graph.microsoft.com/ChannelMessage.Send https://graph.microsoft.com/Files.Read.All':'user:read:user team_chat:write:user_message team_chat:read:list_user_messages team_chat:read:user_message'}});
 const state={'fresh-forwarding-policy':{version:1,enabled:true,cutover,routes:[route]},users:{teamsPrimary:profile('ms',teamsPrimary),zoomPrimary:profile('ms',zoomPrimary)},'zoom-users':{teamsPrimary:profile('zoom',teamsPrimary),zoomPrimary:profile('zoom',zoomPrimary)}};
 const created=new Date(NOW-1000).toISOString();
 const teamsSource={id:'teams-source',messageType:'message',createdDateTime:created,lastModifiedDateTime:created,from:{user:{id:sourceMSId}},...(kind==='channel'?{channelIdentity:{teamId:'test-team',channelId:'test-channel'}}:{}),body:{contentType:'html',content:'<attachment id="reference-a"></attachment>'},attachments:[{id:'reference-a',contentType:'reference',contentUrl:url,name:'Harmless.txt'}]};
 const zoomSource={id:'zoom-source',sender:sourceZoom,sender_email:sourceZoom,sender_id:sourceZoomId,date_time:created,timestamp:NOW-1000,message_type:'plain_text_message',message:'Open original '+url,...(kind==='channel'?{channel_id:'test-zoom-channel',to_channel:'test-zoom-channel'}:{to_contact:sourceMS,contact_email:sourceMS})};
 const item={id:'original-item',name:'Harmless.txt',webUrl:url,parentReference:{driveId:'original-drive'},file:{mimeType:'text/plain'}};
 const calls=[],reads=[],writes=[],sent={teams:[],zoom:[]};
 const f={state,route,teams:[teamsSource],zoom:[zoomSource],item,calls,reads,writes,sent,denyRecipient:false,mismatchRecipient:false,missingRecipient:false,clock:NOW};
 const teamsPath=kind==='channel'?'/teams/test-team/channels/test-channel/messages':'/chats/19%3Atest-chat%40thread.v2/messages';
 const convert=(direction,message)=>f.convert?f.convert(direction,message):direction==='teams'?{message:'',rich_text:[],media:[]}:{body:{contentType:'html',content:'<p>Original reference</p>'}};
 const fetcher=async(target,options={})=>{
  const u=new URL(target),method=options.method||'GET',headers=new Headers(options.headers),bearer=headers.get('authorization'),actor=bearer==='Bearer '+token('ms',zoomPrimary)||bearer==='Bearer '+token('zoom',zoomPrimary)?zoomPrimary:bearer==='Bearer '+token('ms',teamsPrimary)||bearer==='Bearer '+token('zoom',teamsPrimary)?teamsPrimary:null;
  const body=options.body===undefined?undefined:options.body instanceof FormData?options.body:JSON.parse(options.body);
  calls.push({host:u.hostname,path:u.pathname,search:u.search,method,actor,body,headers});
  assert.equal(options.redirect,['file.zoom.us','southcentralus1-mediap.svc.ms'].includes(u.hostname)?'manual':'error','No implicit provider retry');assert(actor||u.hostname==='media3.giphy.com'||u.hostname==='southcentralus1-mediap.svc.ms','Only enrolled tokens or the credential-free GIF source may be used');
  if(u.hostname==='southcentralus1-mediap.svc.ms'){assert.equal(method,'GET');assert.equal(bearer,null);return new Response(f.previewBytes||pngBytes,{headers:{'Content-Type':f.previewMime||'image/png'}});}
  if(u.hostname==='media3.giphy.com'){assert.equal(method,'GET');assert.equal(bearer,null);return new Response(gifBytes,{headers:{'Content-Type':'image/gif'}});}
  if(u.hostname==='file.zoom.us'&&['image/png','image/jpeg'].includes(body.get('files')?.type)){assert(Object.values(state['fresh-forwarding-state'].records).some(e=>e.status==='pending'));assert(Object.values(state['fresh-office-preview-state'].entries).some(e=>e.status==='pending'&&e.images.some(i=>i.status==='pending')));assert.deepEqual(Buffer.from(await body.get('files').arrayBuffer()),f.previewBytes||pngBytes);if(f.unknownPreview)throw Error('unknownpreview');const n=sent.zoom.filter(m=>m.message_type==='png_image_file').length+1,destination={id:'zoom-preview-'+n,sender:sourceMS,sender_id:sourceMSId.replace('-ms','-z'),message_type:body.get('files').type==='image/png'?'png_image_file':'jpg_image_file',message:'',...(kind==='channel'?{to_channel:'test-zoom-channel'}:{}),files:[{file_id:'preview-file-'+n,file_name:body.get('files').name,file_size:(f.previewBytes||pngBytes).length}]};sent.zoom.push(destination);return Response.json({id:destination.id},{status:201});}
  if(u.hostname==='file.zoom.us'){assert.equal(method,'POST');assert.equal(actor,sourceMS);assert.equal(u.pathname,'/v2/chat/users/me/messages/files');assert.equal(u.search,'');assert(Object.values(state['fresh-gif-direct-state'].entries).some(e=>e.status==='pending'&&e.phase==='gif-pending'));assert(Object.values(state['fresh-forwarding-state'].records).some(e=>e.status==='pending'),'Core durable intent before publishing');assert.deepEqual(Buffer.from(await body.get('files').arrayBuffer()),gifBytes);assert.equal(body.get('file'),null);if(kind==='channel')assert.equal(body.get('to_channel'),'test-zoom-channel');else assert.equal(body.get('to_contact'),sourceZoomId);if(f.unknownUpload)throw Error('Unknown direct send');const destination={id:'zoom-gif'+(sent.zoom.filter(m=>m.message_type==='gif_file').length?'-'+(sent.zoom.filter(m=>m.message_type==='gif_file').length+1):''),sender:sourceMS,sender_id:sourceMSId.replace('-ms','-z'),message_type:'gif_file',message:'',...(body.get('reply_main_message_id')?{reply_main_message_id:body.get('reply_main_message_id')}:{}) ,...(kind==='channel'?{to_channel:'test-zoom-channel'}:{}),files:[{file_id:'new-gif-file',file_name:'giphy.gif',file_size:gifBytes.length}]};sent.zoom.push(destination);return Response.json({id:destination.id},{status:201});}
  assert(!/\/(?:invite|createLink|permissions|children|subscriptions|presence|setReaction|unsetReaction)(?:\/|$)/i.test(u.pathname),'No sharing, file, subscription, presence or reaction write surface');
  assert(!headers.has('Prefer'),'No access redemption or permission-changing Prefer header');
  if(u.hostname==='graph.microsoft.com'){
   const path=u.pathname.replace(/^\/v1\.0/,'');
   if(path.startsWith('/drives/')){assert.equal(method,'GET');assert(path.endsWith('/thumbnails'));return Response.json({value:f.noThumbnail?[]:[{id:'0',large:{url:'https://southcentralus1-mediap.svc.ms/transform/thumbnail?signed=fake-only'}}]});}
   if(path.startsWith('/shares/u!')){
    assert.equal(method,'GET');const encoded=path.slice('/shares/u!'.length).split('/')[0],reference=Buffer.from(encoded,'base64url').toString();assert((f.metadataURLs||[url]).includes(reference),'Only explicit original or received reference aliases may be resolved');
    if(f.referenceResolution){const result=f.referenceResolution(actor,reference,clone(item));if(result instanceof Response)return result;if(result!==undefined)return Response.json(result);}
    if(f.denyRecipient&&actor===zoomPrimary||f.deniedUser===actor)return Response.json({error:{code:'accessDenied'}},{status:403});
    const result=clone(item);if(f.mismatchRecipient&&actor===zoomPrimary)result.parentReference.driveId='wrong-drive';if(f.missingRecipient&&actor===zoomPrimary)delete result.parentReference.driveId;return Response.json(result);
   }
   if(method==='GET'&&path===teamsPath)return Response.json({value:clone(f.teams)});
   if(method==='POST'&&path===teamsPath){
    assert.equal(actor,sourceZoom,'Zoom source is represented by its enrolled Microsoft shadow identity');
    const destination={id:'teams-destination'+(sent.teams.length?'-'+(sent.teams.length+1):''),messageType:'message',createdDateTime:new Date(NOW).toISOString(),from:{user:{id:sourceZoomId.replace('-z','-ms')}},...(kind==='channel'?{channelIdentity:{teamId:'test-team',channelId:'test-channel'}}:{}),...clone(body)};
    sent.teams.push(destination);if(f.unknownPost)throw Error('Isolated unknown send outcome');return Response.json(destination,{status:201});
   }
   if(method==='GET'&&path.startsWith(teamsPath+'/teams-destination')){const message=clone(sent.teams.find(value=>value.id===path.slice(teamsPath.length+1)));return Response.json(f.teamsReceipt?f.teamsReceipt(message):message);}
   if(method==='GET'&&path===teamsPath+'/teams-source')return Response.json(clone(f.teams.find(v=>v.id==='teams-source')));
  }
  if(u.hostname==='api.zoom.us'){
   const path=u.pathname.replace(/^\/v2/,'');
   if(method==='GET'&&path==='/chat/users/me/messages'){
    if(f.zoomPages){const page=u.searchParams.get('next_page_token')==='next-fresh-page'?1:0;return Response.json({messages:clone(f.zoomPages[page]),page_size:10,...(page===0?{next_page_token:'next-fresh-page'}:{})});}
    return Response.json({messages:clone(f.zoom),page_size:10});
   }
   if(method==='GET'&&path==='/chat/users/me/messages/zoom-source')return Response.json(clone(f.zoom.find(v=>v.id==='zoom-source')));
   if(method==='POST'&&path==='/chat/users/me/messages'){
    assert.equal(actor,sourceMS,'Teams source is represented by its enrolled Zoom shadow identity');
    if(kind==='channel'){assert.equal(body.to_channel,'test-zoom-channel');assert.equal(body.to_contact,undefined);}else{assert.equal(body.to_contact,sourceZoom);assert.equal(body.to_channel,undefined);}
    const destination={id:'zoom-destination'+(sent.zoom.filter(m=>m.message_type!=='gif_file').length?'-'+(sent.zoom.filter(m=>m.message_type!=='gif_file').length+1):''),sender:sourceMS,sender_email:sourceMS,sender_id:sourceMSId.replace('-ms','-z'),message_type:'plain_text_message',date_time:new Date(NOW).toISOString(),timestamp:NOW,...clone(body),...(body.file_ids?{files:body.file_ids.map(file_id=>({file_id,file_name:'giphy.gif',file_size:gifBytes.length}))}:{})};
    sent.zoom.push(destination);if(f.unknownPost)throw Error('Isolated unknown post outcome');return Response.json(destination,{status:201});
   }
   if(method==='GET'&&(/^\/chat\/users\/me\/messages\/zoom-(?:destination|gif|preview)(?:-\d+)?$/).test(path))return Response.json({...clone(sent.zoom.find(m=>m.id===path.split('/').at(-1))),...clone(path.includes('/zoom-gif')||path.includes('/zoom-preview')?f.zoomReceiptOverride||{}:f.captionReceiptOverride||{})});
  }
  throw Error('Unexpected fake provider request '+u.hostname+u.pathname);
 };
 f.make=()=>createFreshService({read:(name,fallback)=>{reads.push(name);assert(['fresh-forwarding-policy','fresh-forwarding-state','fresh-native-file-state','users','zoom-users','fresh-credential-state','fresh-gif-upload-state','fresh-gif-direct-state','fresh-office-preview-state'].includes(name),'No legacy queue/configuration read: '+name);return Object.hasOwn(state,name)?clone(state[name]):clone(fallback);},save:(name,value)=>{assert(['fresh-forwarding-state','fresh-credential-state','users','zoom-users','fresh-gif-upload-state','fresh-gif-direct-state','fresh-office-preview-state'].includes(name),'No legacy queue write: '+name);writes.push(name);state[name]=clone(value);},fetcher,convert,clock:()=>f.clock,setIntervalFn:()=>{throw Error('Automatic worker start is forbidden in factory/poll tests');},clearIntervalFn:()=>{}});
 return f;
}



const gifURL='https://media3.giphy.com/media/pilot/giphy.gif';
const gifBytes=Buffer.concat([Buffer.from('47494638396101000100800000000000ffffff','hex'),Buffer.from('2c0000000001000100000202440100','hex'),Buffer.from('2c0000000001000100000202440100','hex'),Buffer.from([0x3b])]);
function markup(direction,message){const r=spawnSync('/usr/bin/python3',[fileURLToPath(new URL('../src/markup.py',import.meta.url))],{input:JSON.stringify({direction,message}),encoding:'utf8'});assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);}
function gifFixture(kind){const f=fixture(kind);f.zoom=[];f.convert=markup;f.teams[0].body={contentType:'html',content:'<p>Fresh native GIF caption</p><img src="'+gifURL+'" alt="GIF">'};f.teams[0].attachments=[];f.state['zoom-users'].teamsPrimary.tokens.scope+=' team_chat:write:message_files';return f;}


function officeFixture(kind='dm',count=1){const f=fixture(kind);f.zoom=[];f.convert=markup;f.item.name='Proof.docx';f.item.eTag='v1';f.item.cTag='v1';f.item.size=1234;f.item.file.mimeType='application/vnd.openxmlformats-officedocument.wordprocessingml.document';f.state['zoom-users'].teamsPrimary.tokens.scope+=' team_chat:write:message_files';if(count>1){const urls=Array.from({length:count},(_,i)=>url+'&item='+i),names=['Word.docx','Excel.xlsx','PowerPoint.pptx'];f.metadataURLs=urls;f.teams[0].body.content='<p>Office caption</p>'+urls.map((u,i)=>'<a href="'+u.replaceAll('&','&amp;')+'">'+names[i]+'</a>').join(' ');f.teams[0].attachments=[];f.referenceResolution=(actor,u,item)=>({...item,id:'item-'+urls.indexOf(u),name:names[urls.indexOf(u)]});}return f;}

test('existing Microsoft reference path still relays bothways without entering native upload',async()=>{const f=fixture('dm');const service=f.make();await service.poll();assert.equal(service.status().confirmed,2);assert.equal(f.sent.zoom.length,1);assert.equal(f.sent.teams.length,1);assert.equal(f.sent.teams[0].attachments[0].contentType,'reference');assert.equal(f.sent.teams[0].attachments[0].contentUrl,url);assert(f.sent.zoom[0].rich_text.some(span=>span.format_attr===url));assert.equal(f.state['fresh-native-file-state'],undefined);assert(!f.calls.some(c=>['synthetic.zoom.us','file.zoom.us'].includes(c.host)));});
test('existing Teams-to-Zoom inlineGIF path keeps its separate durable receipt and exact native image send',async()=>{const f=gifFixture('dm'),service=f.make();await service.poll();assert.equal(service.status().confirmed,1);assert.equal(f.sent.zoom.at(-1).message_type,'gif_file');assert.equal(f.state['fresh-native-file-state'],undefined);assert.equal(Object.values(f.state['fresh-gif-direct-state'].entries)[0].status,'sent');});
