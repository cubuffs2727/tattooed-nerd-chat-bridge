// Pure preparation with injected dependencies; no storage, startup, sends or workers.
import {repositoryUrl} from './files.js';
import {extractCloudReferences,resolveCloudReference,appendZoomCloudReferences} from './cloud-references.js';

export function createDmTeamsPreparation({convert,fileBridge,uploadGif}){
 async function prepare(message,{storageSender,storageRecipient,zoomSender}){
  const refs=[];
  for(const ref of extractCloudReferences(message,'teams'))refs.push(await resolveCloudReference(fileBridge,storageSender,[storageRecipient],ref));
  const urls=new Set(refs.map(ref=>ref.url));
  const {media=[],...converted}=convert('teams',{...message,attachments:(message.attachments||[]).filter(attachment=>attachment.contentType!=='reference'||!urls.has(repositoryUrl(attachment.contentUrl)))});
  const payload=appendZoomCloudReferences(converted,refs),ids=[];
  // Existing non-cloud GIF handling is retained; cloud references never enter it.
  for(const gif of media.slice(0,6)){
   const id=await uploadGif(zoomSender,gif.url);
   if(id)ids.push(id);else payload.message+=(payload.message?'\n':'')+gif.url;
  }
  if(ids.length>6)throw Error('A message may contain at most six transferred files');
  if(ids.length)payload.file_ids=ids;
  if(!payload.message?.trim()&&!ids.length)return null;
  return {...payload,message:payload.message||'File'};
 }
 return {prepare};
}
