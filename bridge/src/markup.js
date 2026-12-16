import {spawnSync} from 'node:child_process';import {fileURLToPath} from 'node:url';
export function convert(platform,message){
 if(!['teams','zoom'].includes(platform))throw Error('Unsupported markup platform');const input=JSON.stringify({direction:platform,message});if(Buffer.byteLength(input)>4*1024*1024)throw Error('Message exceeds markup bound');
 const r=spawnSync('/usr/bin/python3',[fileURLToPath(new URL('./markup.py',import.meta.url))],{input,encoding:'utf8',timeout:10000,maxBuffer:8*1024*1024,env:{PATH:'/usr/bin:/bin'}});if(r.error||r.status!==0)throw Error('Local markup conversion failed');return JSON.parse(r.stdout);
}
