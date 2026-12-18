// Live data only. Never inject a guessed/manual time into a production watch.
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {randomBytes,createHash} from 'node:crypto';
import {serverCardValues} from '../server-info-view.js';
import {sanctumAt,gamePosition,SANCTUM_OPEN_MINUTE,gameInstant} from '../sanctum-clock.js';
const origin=new URL(process.argv[2]||'http://127.0.0.1:8789').origin,mode=process.argv[3]||'start';
const file='.wrangler/sanctum-qa-'+createHash('sha256').update(origin).digest('hex').slice(0,10)+'.json';await mkdir('.wrangler',{recursive:true});let saved;try{saved=JSON.parse(await readFile(file,'utf8'))}catch{saved={token:randomBytes(32).toString('hex')}}await writeFile(file,JSON.stringify(saved));
const api=async(path,body={})=>{const r=await fetch(origin+'/api/monitor/'+path,{method:'POST',headers:{'content-type':'application/json',origin},body:JSON.stringify({token:saved.token,...body}),signal:AbortSignal.timeout(30000)});return {status:r.status,...await r.json()}};
if(mode==='remove'){const r=await api('remove',{number:'6564'});assert.ok([200,404].includes(r.status));console.log('Removed only sanctum QA device registration');process.exit(0)}
if(mode==='start'){const r=await api('initialize');assert.equal(r.status,200);if(!r.items.some(s=>s.number==='6564'))assert.equal((await api('add',{number:'6564'})).status,200);await api('refresh')}
let list,server;for(let i=0;i<12;i++){list=await api('list');assert.equal(list.status,200);server=list.items.find(s=>s.number==='6564');if(server?.clock&&server.lastSuccessAt&&Date.now()-server.lastSuccessAt<120000)break;await new Promise(resolve=>setTimeout(resolve,1500))}
assert.ok(server);assert.equal(server.map,'Dragontopia_WP');assert.ok(Number.isSafeInteger(server.data.day));assert.ok(server.clock);assert.equal(server.discord,undefined);assert.equal(list.discordAvailable,undefined);
const settings=await api('clock-settings',{number:'6564'});assert.equal(settings.status,200);assert.equal(settings.params,undefined);
if(!server.clock.known)assert.equal(settings.time,'');
assert.equal((await api('clock-correct',{number:'6564',requestId:randomBytes(16).toString('hex').replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/,'$1-$2-$3-$4-$5'),revision:settings.revision,day:server.data.day,time:'25:00'})).status,400);
assert.equal((await api('clock-settings',{number:'6564'})).revision,settings.revision,'invalid calibration cannot alter live state');
if(mode==='check')assert.ok(server.lastSuccessAt>saved.lastSuccessAt,'Background Cron did not advance');
for(const path of ['/monitor-client.js','/sanctum-clock.js','/server-info-view.js','/monitor.css']){const r=await fetch(origin+path);assert.equal(r.status,200,path)}
const html=await(await fetch(origin+'/')).text();assert.match(html,/<strong>サーバー情報<\/strong><small>公式サーバーの稼働状況を確認<\/small>/);assert.doesNotMatch(html,/id="monitorDiscord"/);
const window=sanctumAt(server.clock,list.serverTime);if(window.known){assert.equal(window.opensAt,gameInstant(server.clock.anchor,window.closeDay-2,SANCTUM_OPEN_MINUTE));assert.equal(window.closesAt,gameInstant(server.clock.anchor,window.closeDay,0));const open=gamePosition(server.clock.anchor,window.opensAt),close=gamePosition(server.clock.anchor,window.closesAt);assert.equal(open.day,window.closeDay-2);assert.ok(Math.abs(open.minute-SANCTUM_OPEN_MINUTE)<.0001);assert.equal(close.day,window.closeDay);assert.equal(close.minute,0)}
const report={openDurationSeconds:window.known?(window.closesAt-window.opensAt)/1000:null,at:new Date().toISOString(),origin,server:serverCardValues(server,Date.now()),lastSuccessAt:server.lastSuccessAt,previousSuccessAt:saved.lastSuccessAt??null,clockAnchored:server.clock.known,backgroundVerified:mode==='check'};
await writeFile(file,JSON.stringify({...saved,lastSuccessAt:server.lastSuccessAt}));await writeFile(file.replace('.json','-report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
