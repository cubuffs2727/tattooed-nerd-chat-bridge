// Preparation only: no storage, workers, message sends, token lookup or consent.
import crypto from 'node:crypto';
import {MAX_FILE_BYTES,repositoryUrl,trustedDownload,safeName} from './files.js';
import {giphyUrl} from './giphy.js';
import {extractCloudReferences,resolveCloudReference,teamsCloudReference} from './cloud-references.js';

const lower=value=>typeof value==='string'?value.toLowerCase():'';
const identifier=value=>typeof value==='string'&&value.trim()?value:null;
const sourceId=message=>{
 const ids=['id','msg_id','message_id'].map(key=>message[key]).filter(value=>value!==undefined&&value!==null);
 if(!ids.length||ids.some(value=>!identifier(value))||new Set(ids).size!==1)throw Error('Zoom DM source has a missing, malformed or conflicting message ID');
 return ids[0];
};
const parent=message=>{
 const values=['reply_main_message_id','parent_msg_id'].map(key=>message[key]).filter(value=>value!==undefined&&value!==null&&value!=='');
 if(values.some(value=>!identifier(value)))throw Error('Zoom DM reply parent ID is malformed');
 const normalized=values.map(value=>value===sourceId(message)?null:value);
 if(new Set(normalized).size>1)throw Error('Zoom DM has conflicting reply parent aliases');return normalized[0]||null;
};
const hasParent=message=>['reply_main_message_id','parent_msg_id'].some(key=>Object.hasOwn(message,key))||message.is_reply===false;
const selfParent=message=>[message.reply_main_message_id,message.parent_msg_id].includes(sourceId(message));
const fileType=message=>/file|image|picture|video|audio|gif|giphy|(?:^|_)jpe?g(?:_|$)|(?:^|_)png(?:_|$)|code_snippet/i.test(message.message_type||'')||/^.+ sent you a file$/.test(message.message||'');
// Only the known generic list classifications may be refined into plain text.
// An exact response must not erase an original media/unsupported type promise.
const textCompatibleOriginal=message=>message.message_type===undefined||message.message_type===null||message.message_type===''||['plain_text_message','file_and_text','Other','Others','other','others'].includes(message.message_type);
// A generic file_and_text/Other enum or files:[] is not evidence that media is
// absent. Such messages remain held unless exact detail identifies supported
// media or positively identifies plain_text_message without a file promise.
const plainType=message=>message.message_type==='plain_text_message';
const UNVERIFIED_MEDIA=Symbol('unverified-media');
export const DM_MEDIA_NOTICE='Attachment status is unverified.';
export function dmSourceTextHash(source){
 return crypto.createHash('sha256').update(JSON.stringify({message:typeof source.message==='string'?source.message:'',rich_text:Array.isArray(source.rich_text)?source.rich_text:[]})).digest('hex');
}

function envelope(message,actor,contact){
 if(!identifier(actor?.id)||!identifier(actor?.email)||!identifier(contact?.id)||!identifier(contact?.email)||actor.id===contact.id||lower(actor.email)===lower(contact.email))throw Error('Zoom DM requires two distinct enrolled identities');
 if(message.channel_id||message.to_channel||message.type==='to_channel')throw Error('Zoom channel payload cannot enter a direct chat');
 if(message.deletedDateTime||message.status==='Deleted')throw Error('Deleted Zoom DM cannot be relayed');
 parent(message);
 const ids=[message.sender_id,message.sender_user_id].filter(value=>value!==undefined&&value!==null);
 if(ids.some(value=>value!==actor.id))throw Error('Zoom DM has a different or unknown immutable sender');
 let verified=ids.length>0;
 for(const value of [message.sender,message.sender_email]){
  if(value===undefined||value===null||value==='')continue;
  if(value!==actor.id&&lower(value)!==lower(actor.email))throw Error('Zoom DM sender identity conflicts with the enrolled author');
  verified=true;
 }
 if(!verified)throw Error('Zoom DM native author is unverified');
 // The exact GET is made with the author's token and to_contact binding.
 // Provider responses may omit these fields; explicit contradictory fields fail.
 for(const value of [message.contact_email,message.contact_id,message.to_contact,message.receiver_id,message.recipient_id]){
  if(value!==undefined&&value!==null&&value!==''&&value!==contact.id&&lower(value)!==lower(contact.email))throw Error('Zoom DM belongs to a different contact');
 }
}
function filesOf(message){
 if(message.files!==undefined&&!Array.isArray(message.files))throw Error('Zoom DM files collection is invalid');
 const files=(message.files||[]).map(file=>typeof file==='string'?{file_id:file}:file&&typeof file==='object'&&!Array.isArray(file)?structuredClone(file):null);
 if(files.some(file=>!file))throw Error('Zoom DM contains an unknown attachment');
 if(message.file_id!==undefined&&message.file_id!==null&&!identifier(message.file_id))throw Error('Zoom DM has an invalid scalar file ID');
 const top={};for(const key of ['file_id','download_url','file_name','file_size','digest'])if(message[key]!==undefined&&message[key]!==null)top[key]=message[key];
 if(Object.keys(top).length)files.push(top);
 for(const key of ['attachments','attachment','file_ids','images','file','bot_message','interactive_cards'])if(message[key]!==undefined&&message[key]!==null&&(!Array.isArray(message[key])||message[key].length))throw Error('Zoom DM contains unsupported '+key+' metadata');
 return files;
}
function sizeOf(file){
 const raw=file.file_size??file.length;if(raw===undefined||raw===null)return null;
 if(!['number','string'].includes(typeof raw))throw Error('Zoom DM file size is invalid');
 const size=typeof raw==='string'&&raw.trim()===''?NaN:Number(raw);
 if(!Number.isSafeInteger(size)||size<0)throw Error('Zoom DM file size is invalid');
 if(size>MAX_FILE_BYTES)throw Error('File exceeds the 20 MB pilot limit');return size;
}
function validateFile(file){
 if(file.file_id!==undefined&&!identifier(file.file_id)||file.id!==undefined&&!identifier(file.id)||file.file_id&&file.id&&file.file_id!==file.id)throw Error('Zoom DM file has conflicting or invalid IDs');
 sizeOf(file);
 if(file.file_name!==undefined&&file.file_name!==null&&(typeof file.file_name!=='string'||!file.file_name.trim()))throw Error('Zoom DM file name is invalid');
 if(file.digest!==undefined&&(typeof file.digest!=='string'||!/^[a-fA-F0-9]{64}$/.test(file.digest)))throw Error('Zoom DM file digest is invalid');
 if(file.download_url!==undefined&&!giphyUrl(file.download_url)&&!repositoryUrl(file.download_url)&&!trustedDownload(file.download_url,'zoom'))throw Error('Zoom DM file download URL is untrusted');
 if(!file.file_id&&!file.id&&!file.download_url)throw Error('Zoom DM attachment has no immutable file reference');
}
function mergeFiles(files){
 const out=[];
 for(const incoming of files){
  validateFile(incoming);const fid=incoming.file_id||incoming.id;
  const previous=out.find(file=>fid&&(file.file_id||file.id)===fid||incoming.download_url&&file.download_url===incoming.download_url);
  if(previous){
   if(fid&&(previous.file_id||previous.id)&&(previous.file_id||previous.id)!==fid)throw Error('Zoom DM shared URL refers to different immutable file IDs');
   for(const key of ['file_name','digest'])if(previous[key]&&incoming[key]&&(key==='digest'?lower(previous[key])!==lower(incoming[key]):previous[key]!==incoming[key]))throw Error('Zoom DM file metadata conflicts for '+key);
   if(sizeOf(previous)!==null&&sizeOf(incoming)!==null&&sizeOf(previous)!==sizeOf(incoming))throw Error('Zoom DM file size conflicts with its source reference');
   for(const [key,value] of Object.entries(incoming))if(value!==undefined&&value!==null&&value!=='')previous[key]=value;
  }else out.push(structuredClone(incoming));
 }
 return out;
}
function gifsOf(message){
 if(message.giphy_information!==undefined&&!Array.isArray(message.giphy_information))throw Error('Zoom DM Giphy metadata is invalid');
 return (message.giphy_information||[]).map(gif=>{
  const url=giphyUrl(gif?.giphy_download_url);if(!url)throw Error('Zoom DM Giphy media metadata is incomplete or untrusted');
  return {...structuredClone(gif),giphy_download_url:url};
 });
}

export function createDmZoomPreparation({api,convert,fileBridge,fileTransfersReady}){
 async function hydrate(source,{actor,contact},{allowTextComponent=false}={}){
  const original=structuredClone(source),id=sourceId(original);envelope(original,actor,contact);
  const initialFiles=filesOf(original),initialGifs=gifsOf(original);
  for(const file of initialFiles)validateFile(file);
  let direct=original;
  if(!plainType(original)||initialFiles.length||initialGifs.length||fileType(original)||original.is_reply===true&&!parent(original)&&!selfParent(original)){
   direct=await api('zoom',actor.email,'/chat/users/me/messages/'+encodeURIComponent(id)+'?'+new URLSearchParams({to_contact:contact.email}));
   if(sourceId(direct)!==id)throw Error('Zoom DM hydration returned a different source message ID');
   envelope(direct,actor,contact);
   if(hasParent(original)&&hasParent(direct)&&parent(original)!==parent(direct))throw Error('Zoom DM hydration returned a different reply parent');
  }
  const verifiedParent=hasParent(direct)?parent(direct):parent(original);
  if((original.is_reply===true||direct.is_reply===true)&&!verifiedParent&&!selfParent(original)&&!selfParent(direct))throw Error('Zoom DM hydration did not identify the promised reply parent');
  const files=mergeFiles([...initialFiles,...filesOf(direct)]),gifs=[...initialGifs,...gifsOf(direct)];
  for(let i=0;i<files.length;i++){
   const file=files[i];if(giphyUrl(file.download_url)||repositoryUrl(file.download_url))continue;
   const fid=file.file_id||file.id;if(!fid)throw Error('Zoom DM native attachment is missing its exact file ID');
   if(!file.download_url||!file.file_name||sizeOf(file)===null){
    const info=await api('zoom',actor.email,'/chat/files/'+encodeURIComponent(fid));
    if(info?.file_id!==fid)throw Error('Zoom DM file-info returned a different file ID');
    if(!info.file_name||typeof info.file_name!=='string'||!trustedDownload(info.download_url,'zoom')||!info.digest)throw Error('Zoom DM file-info metadata is incomplete or untrusted');
    const fresh={file_id:fid,file_name:info.file_name,file_size:info.length,download_url:info.download_url,digest:info.digest};validateFile(fresh);
    if(sizeOf(fresh)===null)throw Error('Zoom DM file-info size is missing');
    files[i]=mergeFiles([file,fresh])[0];
   }
  }
  const merged={...original,...structuredClone(direct),id,message:typeof direct.message==='string'?direct.message:typeof original.message==='string'?original.message:'',files,giphy_information:[...new Map(gifs.map(gif=>[gif.giphy_download_url,gif])).values()]};
  // This is not a media-absence classifier. The exact authenticated message
  // supplies verified text; its generic envelope leaves media unresolved.
  // Explicit media promises, malformed fields and provider failures above do
  // not enter this path. Existing strict callers still hold the whole message.
  const placeholder=value=>/^.+\s+sent\s+you\s+a\s+file\s*$/i.test(value||'');
  if(allowTextComponent&&direct.message_type==='file_and_text'&&textCompatibleOriginal(original)&&
    (!fileType(original)||original.message_type==='file_and_text')&&!initialFiles.length&&!initialGifs.length&&!files.length&&!gifs.length&&
    typeof direct.message==='string'&&direct.message.trim()&&!placeholder(original.message)&&!placeholder(direct.message)){
   Object.defineProperty(merged,UNVERIFIED_MEDIA,{value:{sourceId:id,actorZoomId:actor.id,contactZoomId:contact.id,sourceType:'file_and_text',sourceTextHash:dmSourceTextHash(original)}});
   return merged;
  }
  const positivelyPlain=plainType(direct)&&textCompatibleOriginal(original)&&!initialFiles.length&&!initialGifs.length&&!/^.+ sent you a file$/.test(original.message||'');
  if((fileType(original)||fileType(direct))&&!files.length&&!gifs.length&&!positivelyPlain)throw Error('Zoom DM attachment metadata is missing; preparation must finish before relay');
  if(!files.length&&!gifs.length&&(!plainType(direct)||!textCompatibleOriginal(original)))throw Error('Zoom DM message type is not verified as text or supported media');
  if(merged.bot_message||merged.interactive_cards?.length)throw Error('Zoom DM contains unsupported structured content');
  return merged;
 }
 async function preparePayload(message,context){
  const native=message.files.filter(file=>!giphyUrl(file.download_url)&&!repositoryUrl(file.download_url));
  const ready=fileTransfersReady();if(native.length&&!ready)throw Error('Microsoft file permissions are required before Zoom DM attachment relay');
  const references=[];
  for(const ref of extractCloudReferences(message,'zoom'))references.push(await resolveCloudReference(fileBridge,context.referenceSender||context.storageSender,[context.storageRecipient],ref));
  const conversionMessage={...structuredClone(message),message:(native.length||references.length)&&/^.+ sent you a file$/.test(message.message)?'':message.message};
  const payload=convert('zoom',conversionMessage),attachments=[],linked=new Set();
  for(const reference of references){attachments.push(teamsCloudReference(reference));linked.add(reference.url);}
  async function card(item,url=item.webUrl){
   if(!item?.id||!repositoryUrl(url))throw Error('Zoom DM copied file has no supported repository identity');
   const accessible=await fileBridge.resolve(context.storageRecipient,url);
   if(accessible.id!==item.id||accessible.parentReference?.driveId&&item.parentReference?.driveId&&accessible.parentReference.driveId!==item.parentReference.driveId)throw Error('Zoom DM recipient resolved a different file');
   attachments.push(fileBridge.card(item,url));linked.add(url);
  }
  for(const file of native){
   const url=repositoryUrl(file.download_url);
   if(url)continue;
   const bytes=await fileBridge.downloadZoom(context.actor.email,file.download_url);
   if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>MAX_FILE_BYTES)throw Error('Zoom DM file bytes are empty, invalid or exceed the 20 MB pilot limit');
   if(sizeOf(file)!==null&&sizeOf(file)!==bytes.length)throw Error('Zoom DM downloaded file size does not match its source metadata');
   if(file.digest&&crypto.createHash('sha256').update(bytes).digest('hex')!==file.digest.toLowerCase())throw Error('Zoom DM file SHA-256 integrity check failed');
   const item=await fileBridge.uploadMicrosoft(context.storageSender,context.storageRecipient,message.id+':'+(file.file_id||file.id),safeName(file.file_name),bytes);await card(item);
  }
  if(attachments.length){
   payload.attachments=attachments;payload.body.content+=attachments.map(item=>'<attachment id="'+item.id+'"></attachment>').join('');
  }
  if(!payload.body?.content?.trim())return null;
  return {body:payload.body,...(attachments.length?{attachments}:{} )};
 }
 async function prepare(source,context){return preparePayload(await hydrate(source,context),context);}
 async function prepareComponents(source,context){
  const message=await hydrate(source,context,{allowTextComponent:true}),pending=message[UNVERIFIED_MEDIA];
  if(!pending)return {phase:'complete',payload:await preparePayload(message,context)};
  // Explicit Microsoft references can be verified independently of unresolved
  // supplemental media. Resolve only these URLs without grants or file copies;
  // the internal pending-media receipt still tracks the unknown remainder.
  const converted=convert('zoom',structuredClone(message)),payload={body:converted.body};
  if(!payload?.body?.content?.trim())throw Error('Verified Zoom text component could not be rendered');
  const attachments=[];
  const references=extractCloudReferences(message,'zoom');
  if(references.length>6)throw Error('Too many explicit Microsoft references in a partial DM');
  for(const reference of references){
   const verified=await resolveCloudReference(fileBridge,context.referenceSender||context.storageSender,[context.storageRecipient],reference);
   attachments.push(teamsCloudReference(verified));
  }
  if(attachments.length){
   payload.attachments=attachments;
   payload.body.content+=attachments.map(item=>'<attachment id="'+item.id+'"></attachment>').join('');
  }
  // Generic file_and_text is also returned for ordinary chat. Keep unresolved
  // media tracking internal rather than adding bridge diagnostics to user text.
  return {phase:'text-media-unverified',payload,pendingMedia:{...pending,payloadHash:crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex')}};
 }
 return {hydrate,prepare,prepareComponents};
}
