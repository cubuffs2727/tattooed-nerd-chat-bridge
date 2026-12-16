const names={zoom:'tn_zoom_oauth',microsoft:'tn_bridge_oauth'};
export function oauthCookie(provider,{secure=false,value='',maxAge=600}={}){
 if(!names[provider]||!/^[-_a-zA-Z0-9]*$/.test(value)||![0,600].includes(maxAge))throw Error('Invalid OAuth cookie');
 const name=secure?'__Host-tn-'+provider:names[provider];
 return `${name}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure?'; Secure':''}`;
}
export function consumeOAuthSession(store,{provider,state,origin,secure=false,cookieHeader='',now=Date.now()}){
 if(!names[provider]||typeof state!=='string'||!/^[-_a-zA-Z0-9]{43}$/.test(state))return null;
 const entry=store.get(state);
 if(!entry||entry.expires<now||entry.origin!==origin||entry.secure!==secure)return null;
 const name=secure?'__Host-tn-'+provider:names[provider],cookies=String(cookieHeader).split(';').map(x=>x.trim()).filter(x=>x.startsWith(name+'='));
 if(cookies.length!==1||cookies[0].slice(name.length+1)!==state)return null;
 store.delete(state);return entry;
}
