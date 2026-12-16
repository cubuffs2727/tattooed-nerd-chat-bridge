// Only the human's home platform is authoritative for that person's reactions.
// TeamsPrimary: Teams → Zoom. ZoomPrimary: Zoom → Teams. Mirrored reactions never feed back.
export function canonicalEmoji(value){
  if(typeof value!=='string')return null;
  const aliases={like:'👍',heart:'❤',love:'❤',laugh:'😆',surprised:'😮',sad:'😢',angry:'😠'};
  let text=aliases[value]||value;
  if(text.startsWith('U+')){
    const points=text.replace(/U\+/g,'').split(/[ -]+/);
    if(!points.every(p=>/^[0-9A-Fa-f]{1,6}$/.test(p)))return null;
    try{text=String.fromCodePoint(...points.map(x=>parseInt(x,16)));}catch{return null;}
  }
  // VS16 changes presentation, not which reaction it represents.
  text=text.replace(/\uFE0F/g,'');
  return /\p{Extended_Pictographic}/u.test(text)?text:null;
}
export function teamsEmoji(value){return value.replace(/[\u{1F3FB}-\u{1F3FF}]/gu,'');}
export function zoomEmoji(value){return 'U+'+[...value].map(c=>c.codePointAt(0).toString(16).toUpperCase()).join('-');}
export function changes(previous,current){
  const a=new Set(previous),b=new Set(current);
  return [...a].filter(x=>!b.has(x)).map(emoji=>({action:'remove',emoji})).concat([...b].filter(x=>!a.has(x)).map(emoji=>({action:'add',emoji})));
}
export function teamsActorReactions(message,id){return [...new Set((message.reactions||[]).filter(r=>r.user?.user?.id===id).map(r=>canonicalEmoji(r.reactionType)).filter(Boolean))].sort();}
export function zoomActorReactions(message,ids){
  return [...new Set((message.reactions||[]).filter(r=>r.is_sender===true||[...(r.user_ids||[]),...(r.member_ids||[]),...(r.senders||[]).flatMap(s=>[s.user_id,s.member_id])].some(id=>ids.has(id))).map(r=>canonicalEmoji(r.emoji||r.emoji_id)).filter(Boolean))].sort();
}
export async function syncReactions({tm,zm,state,api,pair,zoomPrimary,teamsPrimary,teamsPrimaryMS,zoomPrimaryMS,teamsPrimaryZoom,zoomPrimaryZoom,save}){
  state.reactionSnapshots ||= {};
  state.unsupportedTeamsReactions ||= [];
  const ts=new Map(tm.map(m=>[m.id,m])),zs=new Map(zm.map(m=>[m.id,m]));
  const markIds=new Set([zoomPrimary.id,...zm.filter(m=>m.sender===zoomPrimaryZoom).map(m=>m.send_member_id)].filter(Boolean));
  let operations=0,pendingPermission=false;
  for(const link of state.messagePairs||[]){
    const t=ts.get(link.teams),z=zs.get(link.zoom);if(!t||!z||t.deletedDateTime)continue;
    const snapshot=state.reactionSnapshots[link.teams] ||= {teamsPrimary:[],zoomPrimary:[]};
    const wantedPatrick=teamsActorReactions(t,pair.teamsUserId),wantedMark=[...new Set(zoomActorReactions(z,markIds).map(teamsEmoji))].filter(e=>!state.unsupportedTeamsReactions.includes(e));
    const edits=changes(snapshot.teamsPrimary,wantedPatrick);
    if(edits.length&&!teamsPrimary.tokens.scope?.split(' ').includes('team_chat:update:message_emoji'))pendingPermission=true;
    else{
      for(const op of edits){
        await api('zoom',teamsPrimaryZoom,'/chat/users/me/messages/'+encodeURIComponent(link.zoom)+'/emoji_reactions',{action:op.action,emoji:zoomEmoji(op.emoji),to_contact:zoomPrimaryZoom},0,'PATCH');
        snapshot.teamsPrimary=op.action==='add'?[...new Set([...snapshot.teamsPrimary,op.emoji])]:snapshot.teamsPrimary.filter(e=>e!==op.emoji);
        save('delivery-state',state);operations++;
      }
    }
    for(const op of changes(snapshot.zoomPrimary,wantedMark)){
      try{
        await api('ms',zoomPrimaryMS,'/chats/'+encodeURIComponent(pair.teamsChatId)+'/messages/'+encodeURIComponent(link.teams)+'/'+(op.action==='add'?'setReaction':'unsetReaction'),{reactionType:op.emoji});
      }catch(e){
        if(e.message.includes('ms API 400')&&e.message.includes('Unicode')&&e.message.includes('not support')){
          state.unsupportedTeamsReactions=[...new Set([...state.unsupportedTeamsReactions,op.emoji])];
          snapshot.zoomPrimary=snapshot.zoomPrimary.filter(x=>x!==op.emoji);save('delivery-state',state);continue;
        }
        throw e;
      }
      snapshot.zoomPrimary=op.action==='add'?[...new Set([...snapshot.zoomPrimary,op.emoji])]:snapshot.zoomPrimary.filter(e=>e!==op.emoji);
      save('delivery-state',state);operations++;
    }
  }
  return {operations,pendingPermission,unsupportedTeamsReactions:state.unsupportedTeamsReactions};
}
