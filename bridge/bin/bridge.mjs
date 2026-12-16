#!/usr/bin/env node
import fs from 'node:fs';import path from 'node:path';import {createInterface} from 'node:readline/promises';
import {initialize,configure,readyConfig,certificate,buildNative,installService,defaultHome,discover,verifyRelease} from '../src/commands.js';
import {openInstallation,acquireLock} from '../src/installation.js';
const argv=process.argv.slice(2),command=argv.shift()||'help';let file=path.join(defaultHome(),'config.json');
for(let n=0;n<argv.length;n++){if(argv[n]==='--config'&&argv[n+1])file=path.resolve(argv[++n]);else throw Error('Unknown command option');}
if(Number(process.versions.node.split('.')[0])<22)throw Error('Install Node.js 22 or later');process.umask(0o077);
try{
 if(command==='help'){console.log('Chat Bridge 0.1.0\nCommands: init, configure, check, certificate, build-native, serve, install, discover, verify\nOptional: --config /absolute/path/config.json\nSee README.md and docs/SETUP.md.');}
 else if(command==='init')console.log('Created '+initialize(file)+'\nNext: edit it or run configure. No provider calls or service installation occurred.');
 else if(command==='configure'){const rl=createInterface({input:process.stdin,output:process.stdout});try{await configure(file,q=>rl.question(q));console.log('Saved '+file+'\nNext: run certificate, follow docs/SETUP.md, then serve or install.');}finally{rl.close();}}
 else if(command==='verify')console.log(JSON.stringify({releaseVerified:true,version:verifyRelease().version}));
 else if(command==='check'){const config=readyConfig(file);console.log(JSON.stringify({valid:true,name:config.name,origin:config.server.origin,users:config.users.map(u=>({name:u.displayName,primary:u.primary})),routes:config.routes.map(r=>({id:r.id,kind:r.kind})),forwardingStarted:false,providerCalls:0},null,2));}
 else if(command==='certificate')console.log(JSON.stringify(certificate(readyConfig(file)),null,2));
 else if(command==='build-native')console.log(JSON.stringify(buildNative(readyConfig(file)),null,2));
 else if(command==='install'){const installed=installService(file);console.log('Installed '+installed.appRoot+'\nOpen '+installed.origin+' in this Mac’s browser to connect accounts. Forwarding starts only when explicitly activated.');}
 else if(command==='discover'){const config=readyConfig(file),store=openInstallation(config.dataDir);console.log(JSON.stringify(await discover(config,store),null,2));}
 else if(command==='serve'){
  const config=readyConfig(file);process.env.TN_BRIDGE_CONFIG=path.resolve(file);const store=openInstallation(config.dataDir),release=acquireLock(config.dataDir);const {createApplication}=await import('../src/application.js');const app=createApplication({config,store});let stopping=false;
  async function stop(){if(stopping)return;stopping=true;try{await app.stop();release();process.exit(0);}catch{console.error('Shutdown could not confirm all workers stopped; preserve the private state for review.');process.exit(1);}}
  process.once('SIGTERM',stop);process.once('SIGINT',stop);await app.listen();console.log('Bridge setup: '+config.server.origin);app.resume().catch(e=>console.error('Automatic start held: '+e.message));
 }else throw Error('Unknown command; run help');
}catch(error){console.error(error.message||'Operation failed');process.exitCode=1;}
