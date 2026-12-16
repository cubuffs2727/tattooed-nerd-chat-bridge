// Only native Giphy media hosts can supply an inline GIF.
export function giphyUrl(value){
 let url;try{url=new URL(value);}catch{return null;}
 if(url.protocol!=='https:'||!/^media\d*\.giphy\.com$/.test(url.hostname)||url.username||url.password||url.port||!url.pathname.endsWith('.gif'))return null;
 const slug=url.pathname.match(/^\/media\/([A-Za-z0-9_]+(?:-[A-Za-z0-9_]+)*-([A-Za-z0-9]+))\/giphy\.gif$/);
 if(slug)url.pathname='/media/'+slug[2]+'/giphy.gif';
 return url.href;
}
