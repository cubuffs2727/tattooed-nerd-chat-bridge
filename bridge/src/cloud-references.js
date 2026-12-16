// Cloud references only: no credentials, storage, downloads, grants or sends.
import crypto from 'node:crypto';

export function repositoryUrl(value){
 if(typeof value!=='string'||!value||/[\s\u0000-\u001f\u007f\\]/.test(value)||/%(?:00|0a|0d)/i.test(value))return null;
 try{
  const u=new URL(value);
  if(u.protocol!=='https:'||u.username||u.password||u.port&&u.port!=='443')return null;
  if(!u.hostname.endsWith('.sharepoint.com')&&!['1drv.ms','onedrive.live.com'].includes(u.hostname))return null;
  // Preserve the sender's exact link, including its existing sharing selection.
  return value;
 }catch{return null;}
}
const cleanName=value=>String(value||'Shared file').replace(/[\u0000-\u001f\u007f]/g,'_').slice(0,180);
const identity=item=>{
 if(!item||typeof item.id!=='string'||!item.id.trim()||typeof item.parentReference?.driveId!=='string'||!item.parentReference.driveId.trim()||typeof item.name!=='string'||!item.name.trim()||item.folder||item.deleted)throw Error('Cloud reference has no exact file and drive identity');
 return {id:item.id,driveId:item.parentReference.driveId};
};
function kindOf(item){
 const mime=typeof item.file?.mimeType==='string'?item.file.mimeType.toLowerCase():'';
 if(mime.startsWith('image/')||/\.(?:png|jpe?g|gif|webp|bmp|tiff?|heic)$/i.test(item.name))return 'image';
 if(mime==='application/pdf'||/\.pdf$/i.test(item.name))return 'pdf';
 if(mime.startsWith('text/')||/\.(?:txt|md|csv|log)$/i.test(item.name))return 'text';
 if(/\.(?:docx?|xlsx?|pptx?|odt|ods|odp)$/i.test(item.name))return 'document';
 return 'file';
}
function htmlDecode(value){
 return value.replace(/&(?:amp|quot|apos|lt|gt|#(?:[0-9]+|x[0-9a-f]+));/gi,entity=>{
  const key=entity.slice(1,-1).toLowerCase(),named={amp:'&',quot:'"',apos:"'",lt:'<',gt:'>'};
  if(Object.hasOwn(named,key))return named[key];
  const point=key.startsWith('#x')?parseInt(key.slice(2),16):parseInt(key.slice(1),10);
  return point<=0x10ffff?String.fromCodePoint(point):entity;
 });
}
// A bounded hyperlink label is display text, not a second file URL. Retain
// uncovered/ambiguous URL-looking text so malformed links cannot hide a file.
function zoomReferenceLabels(text,spans){
 const links=spans.filter(span=>span?.format_type==='AddLink');
 const interval=span=>Number.isInteger(span?.start_position)&&Number.isInteger(span?.end_position)&&span.start_position<=span.end_position;
 const boundary=at=>!(at>0&&at<text.length&&/[\uD800-\uDBFF]/.test(text[at-1])&&/[\uDC00-\uDFFF]/.test(text[at]));
 return links.filter(span=>repositoryUrl(span.format_attr)&&interval(span)&&span.start_position>=0&&span.end_position<text.length&&boundary(span.start_position)&&boundary(span.end_position+1)&&!/[\r\n]/.test(text.slice(span.start_position,span.end_position+1))&&
  links.every(other=>other===span||!interval(other)||other.end_position<span.start_position||other.start_position>span.end_position));
}
function htmlReferenceText(html){
 let depth=0,opening=null,ambiguous=false,cursor=0,out='';
 for(const tag of html.matchAll(/<(\/?)a\b([^<>]*)>/gi)){
  if(!tag[1]){if(depth===0){opening=tag;ambiguous=/\/\s*$/.test(tag[2]);}else ambiguous=true;depth++;}
  else if(depth){if(tag[2].trim())ambiguous=true;if(--depth===0){
   const hrefs=[...opening[2].matchAll(/(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)];
   if(!ambiguous&&hrefs.length===1&&repositoryUrl(htmlDecode(hrefs[0][1]??hrefs[0][2]??hrefs[0][3]))){out+=html.slice(cursor,opening.index)+' ';cursor=tag.index+tag[0].length;}
   opening=null;
  }}
 }
 return out+html.slice(cursor);
}
export function extractCloudReferences(message,platform){
 if(!message||typeof message!=='object'||!['ms','teams','zoom'].includes(platform))throw Error('Cloud reference source is invalid');
 const out=[],seen=new Set();
 const add=(value,name)=>{const url=repositoryUrl(value);if(url&&!seen.has(url)){seen.add(url);out.push({url,...(typeof name==='string'&&name?{name}:{} )});}};
 if(message.attachments!==undefined&&!Array.isArray(message.attachments))throw Error('Cloud reference attachments are invalid');
 for(const attachment of message.attachments||[]){if(attachment?.contentType==='reference')add(attachment.contentUrl,attachment.name);}
 if(message.files!==undefined&&!Array.isArray(message.files))throw Error('Cloud reference files are invalid');
 for(const file of message.files||[]){if(file&&typeof file==='object')add(file.download_url,file.file_name);}
 add(message.download_url,message.file_name);
 if(message.rich_text!==undefined&&!Array.isArray(message.rich_text))throw Error('Cloud reference rich text is invalid');
 for(const span of message.rich_text||[])if(span?.format_type==='AddLink')add(span.format_attr);
 const text=typeof message.message==='string'?message.message:'';
 const labels=platform==='zoom'?zoomReferenceLabels(text,message.rich_text||[]):[];
 for(const match of text.matchAll(/https:\/\/[^\s<>"']+/gi))if(!labels.some(span=>match.index>=span.start_position&&match.index+match[0].length-1<=span.end_position))add(match[0]);
 const html=typeof message.body?.content==='string'?message.body.content:'';
 // Decode only an href attribute, never interpret or fetch arbitrary markup.
 for(const match of html.matchAll(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi))add(htmlDecode(match[1]??match[2]??match[3]));
 const bodyText=message.body?.contentType==='html'?htmlDecode(htmlReferenceText(html).replace(/<[^>]*>/g,' ')):html;
 for(const match of bodyText.matchAll(/https:\/\/[^\s<>"']+/gi))add(match[0]);
 return out;
}
export async function resolveCloudReference(fileBridge,sender,recipients,reference){
 const url=repositoryUrl(reference?.url);
 if(!url||typeof sender!=='string'||!sender.trim()||!Array.isArray(recipients)||!recipients.length||recipients.some(recipient=>typeof recipient!=='string'||!recipient.trim()))throw Error('Cloud reference requires an exact sender, recipients and repository URL');
 if(typeof fileBridge?.resolve!=='function')throw Error('Cloud reference resolver is unavailable');
 const item=await fileBridge.resolve(sender,url),expected=identity(item);
 for(const recipient of new Set(recipients.map(value=>value.toLowerCase()))){
  const accessible=await fileBridge.resolve(recipient,url),actual=identity(accessible);
  if(actual.id!==expected.id||actual.driveId!==expected.driveId)throw Error('Cloud recipient resolved a different file or drive');
 }
 return {url,name:cleanName(item.name),kind:kindOf(item),item:{id:expected.id,name:item.name,parentReference:{driveId:expected.driveId},...(typeof item.file?.mimeType==='string'?{file:{mimeType:item.file.mimeType}}:{})}};
}
export function teamsCloudReference(reference){
 const url=repositoryUrl(reference?.url),item=reference?.item,ids=identity(item);
 if(!url)throw Error('Cloud card requires the original repository URL');
 // Graph requires a GUID attachment ID. UUIDv5 provides a stable identifier
 // for this exact original link and Microsoft drive/item without a new send.
 const namespace=Buffer.from('6ba7b8119dad11d180b400c04fd430c8','hex'); // RFC URL namespace
 const bytes=crypto.createHash('sha1').update(namespace).update(JSON.stringify(['mooz-cloud-reference-v1',url,ids.driveId,ids.id])).digest().subarray(0,16);
 bytes[6]=(bytes[6]&0x0f)|0x50;bytes[8]=(bytes[8]&0x3f)|0x80;
 const hex=bytes.toString('hex'),id=[hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
 // Private Microsoft webUrl is not an image source. Do not publish a bearer or
 // signed download/thumbnail URL to obtain an inline preview.
 return {id,contentType:'reference',contentUrl:url,name:cleanName(item.name)};
}
function replacementLabel(reference){
 const label={image:'Image',pdf:'PDF',text:'Text',document:'Document',file:'File'}[reference.kind]||'File';
 return label+': '+cleanName(reference.name||reference.item?.name);
}
export function appendZoomCloudReferences(payload,references){
 const result=structuredClone(payload),seen=new Set();
 if(typeof result.message!=='string')result.message='';
 if(result.rich_text!==undefined&&!Array.isArray(result.rich_text))throw Error('Zoom rich text is invalid');
 result.rich_text=result.rich_text||[];
 // Body links and attachment cards may use different original URLs for the
 // same already-verified Microsoft item. Only a bound existing body link can
 // represent an alias; names, URL similarity and unverified links never do.
 const fileByURL=new Map();
 for(const reference of references){
  let key;try{key=JSON.stringify(identity(reference?.item));}catch{continue;}
  const url=repositoryUrl(reference?.url);if(!url)continue;
  if(fileByURL.has(url)&&fileByURL.get(url)!==key)throw Error('Cloud reference URL has conflicting file identity');
  fileByURL.set(url,key);
 }
 const represented=new Set(zoomReferenceLabels(result.message,result.rich_text).map(span=>fileByURL.get(span.format_attr)).filter(Boolean));
 for(const reference of references){
  const url=repositoryUrl(reference?.url);if(!url)throw Error('Zoom cloud reference URL is invalid');if(seen.has(url))continue;seen.add(url);
  const label=replacementLabel(reference);
  const existing=result.rich_text.find(span=>span?.format_type==='AddLink'&&span.format_attr===url&&Number.isInteger(span.start_position)&&Number.isInteger(span.end_position)&&span.start_position>=0&&span.end_position>=span.start_position&&span.end_position<result.message.length);
  if(existing){
   // Replace an already converted raw URL with its named reference while
   // retaining the surrounding text and the offsets of other formatting.
   const start=existing.start_position,end=existing.end_position+1;
   if(result.message.slice(start,end)===url){
    const delta=label.length-(end-start);result.message=result.message.slice(0,start)+label+result.message.slice(end);
    for(const span of result.rich_text){
     if(span===existing){span.end_position=start+label.length-1;continue;}
     for(const key of ['start_position','end_position'])if(Number.isInteger(span[key])){
      if(span[key]>=end)span[key]+=delta;
      else if(span[key]>start)span[key]=key==='end_position'?start+label.length-1:start;
     }
    }
   }
   continue;
  }
  if(represented.has(fileByURL.get(url)))continue;
  result.message+=(result.message?'\n':'');const start=result.message.length;result.message+=label;
  result.rich_text.push({start_position:start,end_position:result.message.length-1,format_type:'AddLink',format_attr:url});
 }
 return result;
}
