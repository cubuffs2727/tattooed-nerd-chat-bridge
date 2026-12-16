import test from 'node:test';
import assert from 'node:assert/strict';
import {repositoryUrl,extractCloudReferences,resolveCloudReference,teamsCloudReference,appendZoomCloudReferences} from '../src/cloud-references.js';
import {createFileBridge} from '../src/files.js';

const original='https://pilot.sharepoint.com/:b:/s/Pilot/Existing?e=A%2Fb&web=1';
const item=(name='brief.pdf',id='item-a',driveId='drive-a')=>({id,name,parentReference:{driveId},file:{mimeType:name.endsWith('.png')?'image/png':'application/octet-stream'},'@microsoft.graph.downloadUrl':'https://private-download.invalid/signed-secret'});
const resolve=(value=item())=>({resolve:async()=>structuredClone(value)});

for(const url of [original,'https://1drv.ms/t/s!test?e=A%2Bb','https://onedrive.live.com/?id=x&authkey=keep','https://pilot.sharepoint.com:443/:i:/x']){
 test('preserves exact trusted reference URL '+url,()=>assert.equal(repositoryUrl(url),url));
}
for(const url of ['http://pilot.sharepoint.com/file','https://pilot.sharepoint.com:8443/file','https://user:pass@pilot.sharepoint.com/file','https://pilot.sharepoint.com.attacker.invalid/file','https://sharepoint.com/file','https://evilsharepoint.com/file','https://pilot.sharepoint.com./file','https://pilot.sharepoint.com\\@attacker.invalid/file','https://pilot.sharepoint.com/file%0aheader','https://pilot.sharepoint.com/file\n','data:image/png;base64,not-a-cloud-link',null,{}]){
 test('rejects unsafe reference shape '+String(url),()=>assert.equal(repositoryUrl(url),null));
}
test('deduplicates attachment/files/scalar/body/richtext without altering query or input',()=>{
 const source={attachments:[{id:'a',contentType:'reference',contentUrl:original,name:'spoof.pdf'}],files:[{download_url:original}],download_url:original,rich_text:[{format_type:'AddLink',format_attr:original}],message:original,body:{contentType:'html',content:'<a href="'+original.replaceAll('&','&amp;')+'">Existing</a>'}};
 const before=structuredClone(source);assert.deepEqual(extractCloudReferences(source,'teams'),[{url:original,name:'spoof.pdf'}]);assert.deepEqual(source,before);
});
test('extracts escaped href and visible HTML raw references',()=>{
 const second='https://1drv.ms/t/second?e=A&authkey=existing';
 const refs=extractCloudReferences({body:{contentType:'html',content:'<p><a href="'+original.replaceAll('&','&#38;')+'">a</a></p><p>'+second.replaceAll('&','&amp;')+'</p>'}},'ms');
 assert.deepEqual(refs.map(ref=>ref.url),[original,second]);
});
for(const broken of [{attachments:{}},{files:'bad'},{rich_text:{}}])test('malformed source collections hold '+JSON.stringify(broken),()=>assert.throws(()=>extractCloudReferences(broken,'zoom'),/invalid/));
test('cloud metadata requires exact sender/recipient id and drive and sanitizes projection',async()=>{
 const calls=[],bridge={resolve:async(email,url)=>{calls.push({email,url});return item();}};
 const ref=await resolveCloudReference(bridge,'teamsprimary@pilot.test',['zoomprimary@pilot.test','zoomprimary@pilot.test'],{url:original,name:'spoof.png'});
 assert.equal(ref.name,'brief.pdf');assert.equal(ref.kind,'pdf');assert.equal(ref.url,original);
 assert.deepEqual(calls,[{email:'teamsprimary@pilot.test',url:original},{email:'zoomprimary@pilot.test',url:original}]);
 assert.equal(JSON.stringify(ref).includes('signed-secret'),false);
});
for(const [id,driveId] of [['other','drive-a'],['item-a','other']])test('recipient mismatch blocks even with one matching identifier '+id+driveId,async()=>{
 let count=0;await assert.rejects(resolveCloudReference({resolve:async()=>++count===1?item():item('brief.pdf',id,driveId)},'sender',['recipient'],{url:original}),/different file or drive/);
});
for(const bad of [{id:'item-a',name:'brief.pdf'},item('brief.pdf',''),item('brief.pdf','item-a',''),{...item(),folder:{}},{...item(),deleted:{}}])test('missing/deleted/folder identity holds '+JSON.stringify(bad),async()=>{
 await assert.rejects(resolveCloudReference(resolve(bad),'sender',['recipient'],{url:original}),/exact file and drive identity/);
});
test('recipient missing access propagates; no retry or grant',async()=>{
 let calls=0;const bridge={resolve:async()=>{if(++calls===1)return item();throw Error('403 missing access');},ensureAccess:()=>assert.fail('No sharing grants'),content:()=>assert.fail('No bytes'),uploadZoom:()=>assert.fail('No upload')};
 await assert.rejects(resolveCloudReference(bridge,'sender',['recipient'],{url:original}),/403 missing access/);assert.equal(calls,2);
});
test('all channel recipients are checked, not just first',async()=>{
 const calls=[];await assert.rejects(resolveCloudReference({resolve:async email=>{calls.push(email);return item('brief.pdf','item-a',email==='second'?'wrong':'drive-a');}},'sender',['first','second'],{url:original}),/different file or drive/);
 assert.deepEqual(calls,['sender','first','second']);
});
for(const [name,kind] of [['report.docx','document'],['sheet.xlsx','document'],['slides.pptx','document'],['report.pdf','pdf'],['notes.txt','text'],['picture.png','image'],['picture.jpg','image'],['archive.zip','file']])test('file kind and Teams reference payload '+name,async()=>{
 const ref=await resolveCloudReference(resolve(item(name)),'sender',['recipient'],{url:original});assert.equal(ref.kind,kind);
 const card=teamsCloudReference(ref);assert.equal(card.contentType,'reference');assert.equal(card.contentUrl,original);assert.equal(card.name,name);assert.deepEqual(card,teamsCloudReference(ref));
 assert.deepEqual(Object.keys(card).sort(),['contentType','contentUrl','id','name']);
});
test('different drive/item identity produces different deterministic attachment ID',async()=>{
 const a=await resolveCloudReference(resolve(item()),'sender',['recipient'],{url:original});
 const b=await resolveCloudReference(resolve(item('brief.pdf','other')),'sender',['recipient'],{url:original});
 assert.notEqual(teamsCloudReference(a).id,teamsCloudReference(b).id);
});
test('Teams cloud attachment ID is a standards-valid stable UUIDv5 GUID',async()=>{
 const ref=await resolveCloudReference(resolve(item()),'sender',['recipient'],{url:original});
 const card=teamsCloudReference(ref),copy=structuredClone(ref);
 assert.match(card.id,/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
 // Independently derived with Python uuid.uuid5(uuid.NAMESPACE_URL, tupleJSON).
 assert.equal(card.id,'60489f71-4a38-5b07-806d-480aaef06885');
 assert.equal(teamsCloudReference(copy).id,card.id);assert.deepEqual(ref,copy);
 assert.equal(card.contentUrl,original);
 assert.equal(teamsCloudReference({...ref,item:{...ref.item,name:'renamed.pdf'}}).id,card.id,'Renaming the same file must not defeat stable deduplication');
});
test('Teams cloud attachment GUID binds the exact URL, drive and item separately',async()=>{
 const ref=await resolveCloudReference(resolve(item()),'sender',['recipient'],{url:original}),base=teamsCloudReference(ref).id;
 const variants=[
  {...ref,url:original+'&view=original'},
  {...ref,item:{...ref.item,parentReference:{driveId:'different-drive'}}},
  {...ref,item:{...ref.item,id:'different-item'}},
 ];
 const ids=variants.map(value=>teamsCloudReference(value).id);
 assert.equal(new Set([base,...ids]).size,4);
 for(const id of ids)assert.match(id,/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});
test('Zoom fallback uses filename label, exact URL and inclusive UTF16 offsets',async()=>{
 const ref=await resolveCloudReference(resolve(item('😀 picture.png')),'sender',['recipient'],{url:original});
 const before={message:'😀 hello',rich_text:[{start_position:3,end_position:7,format_type:'Bold'}]},copy=structuredClone(before);
 const out=appendZoomCloudReferences(before,[ref,ref]);assert.deepEqual(before,copy);assert.equal(out.message,'😀 hello\nImage: 😀 picture.png');
 const link=out.rich_text.find(span=>span.format_type==='AddLink');assert.equal(out.message.slice(link.start_position,link.end_position+1),'Image: 😀 picture.png');assert.equal(link.format_attr,original);assert.equal(out.rich_text.filter(span=>span.format_type==='AddLink').length,1);
});
test('Zoom raw-link replacement retains preceding/following text and shifts later formatting',async()=>{
 const ref=await resolveCloudReference(resolve(),'sender',['recipient'],{url:original});
 const text='Read '+original+' after';const input={message:text,rich_text:[{start_position:5,end_position:5+original.length-1,format_type:'AddLink',format_attr:original},{start_position:text.length-5,end_position:text.length-1,format_type:'Bold'}]};
 const out=appendZoomCloudReferences(input,[ref]);assert.equal(out.message,'Read PDF: brief.pdf after');
 const link=out.rich_text[0],bold=out.rich_text[1];assert.equal(out.message.slice(link.start_position,link.end_position+1),'PDF: brief.pdf');assert.equal(out.message.slice(bold.start_position,bold.end_position+1),'after');
});
test('existing friendly label is retained without duplicate AddLink',async()=>{
 const ref=await resolveCloudReference(resolve(),'sender',['recipient'],{url:original});const input={message:'Open report',rich_text:[{start_position:0,end_position:10,format_type:'AddLink',format_attr:original}]};
 assert.deepEqual(appendZoomCloudReferences(input,[ref]),input);
});
test('fileBridge Teams Chat Files and ordinary cloud refs remain in M365 with no grant or copy',async()=>{
 const calls=[];const bridge=createFileBridge({api:async(platform,email,route,body,retry,method)=>{calls.push({platform,email,route,body,method});assert.equal(body,undefined);return {...item(),parentReference:{driveId:'drive-a',path:'/drive/root:/Microsoft Teams Chat Files'}};},user:()=>assert.fail('No token lookup'),fetcher:()=>assert.fail('No file transfer')});
 const out=await bridge.teamsFiles({attachments:[{id:'a',contentType:'reference',contentUrl:original,name:'spoof.pdf'}]},{sender:'sender',recipient:'recipient',zoomSender:'zoom'});
 assert.deepEqual(out.copies,[]);assert.deepEqual(out.copiedAttachmentIds,['a']);assert.equal(out.refs[0].name,'brief.pdf');assert.equal(out.refs[0].url,original);assert.equal(calls.length,2);assert.ok(calls.every(call=>call.route.startsWith('/shares/u!')&&!call.route.includes('/invite')));
});
test('fileBridge Zoom cloud refs use read-only card resolution and never share/upload',async()=>{
 const calls=[];const bridge=createFileBridge({api:async(platform,email,route,body)=>{calls.push({platform,email,route,body});assert.equal(body,undefined);return item();},user:()=>assert.fail('No token lookup'),fetcher:()=>assert.fail('No file transfer')});
 const cards=await bridge.zoomFiles({files:[{download_url:original,file_name:'spoof.png'}],message:original},{sender:'sender',recipient:'recipient',zoomSender:'zoom'});
 assert.equal(cards.length,1);assert.equal(cards[0].contentUrl,original);assert.equal(cards[0].name,'brief.pdf');assert.equal(calls.length,2);assert.ok(calls.every(call=>call.route.startsWith('/shares/u!')));
});
