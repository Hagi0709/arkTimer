import test from 'node:test';
import assert from 'node:assert/strict';
import {D1} from './d1.mjs';
import {MINUTE,HOUR,DAY,FRESH,serverNumber,sourceTime,officialCatalog,officialInfo,observationFor,advanceState,DEFAULT_PREFS,validPrefs,notificationKinds,aggregatePoints,bucketStats,predictOutage,patterns} from '../server-monitor-core.js';
import {monitorAPI,runMonitor,loadArkBatch,monitorHash,sealWebhook,openWebhook,validWebhook,runDiscord,discordEmbed,dispatchMonitor} from '../server-monitor.js';
import worker from '../worker.js';
const NOW=1797505800000,token='b'.repeat(64),other='c'.repeat(64);
const row=(number='6564',extra={})=>({IsOfficial:1,Name:'NA-PVE-NewFutureMap'+number,MapName:'NewFutureMap_WP',SessionIsPve:1,SessionID:'session-live',BuildId:102,MinorBuildId:6,AllowDownloadChars:1,AllowDownloadItems:0,LastUpdated:NOW,NumPlayers:70,MaxPlayers:100,ServerPing:194,DayTime:83,...extra});
const upstream=rows=>async url=>{assert.match(String(url),/^https:\/\/cdn2\.arkdedicated\.com\//);return Response.json(rows)};
const stmt=(env,sql,...values)=>env.DB.prepare(sql).bind(...values);
function setup(t){const DB=new D1();t.after(()=>DB.close());return {DB,MONITOR_WEBHOOK_KEY:'test-only-ephemeral-key'}}
async function call(env,path,body={},options={}){const res=await monitorAPI(new Request('https://ark.test/api/monitor/'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token,...body})}),env,null,{clock:()=>NOW,fetcher:upstream([row(),row('7777')]),...options});return {status:res.status,body:await res.json()}}
async function add(env,number='6564'){return call(env,'add',{number})}

test('dynamic official-only exact terminal four digits, version suffixes and no guessed missing transfer flags',()=>{
 assert.equal(serverNumber('NA-PVE-Map6564 - (v102.6)'),'6564');assert.equal(serverNumber('Map16564'),null);assert.equal(serverNumber('Map6564extra'),null);
 assert.equal(officialInfo(row()).map,'NewFutureMap_WP');assert.equal(officialInfo(row('1234',{IsOfficial:0})),null);
 assert.equal(officialInfo(row('1234',{AllowDownloadChars:undefined})).characterTransfer,null);
 const catalog=officialCatalog([row(),row('7777'),row('9999',{IsOfficial:0})]);assert.deepEqual(Object.keys(catalog.catalog),['6564','7777']);assert.equal(officialCatalog([row(),row()]).catalog['6564'],null);
 assert.equal(sourceTime('2026-12-17 10:30:00'),null);assert.equal(sourceTime('2026-12-17T10:30:00Z'),Date.parse('2026-12-17T10:30:00Z'));
 const observation=observationFor(row(),NOW);assert.equal(observation.data.gameTime,null);assert.equal(observation.data.actualUptimeSeconds,null);assert.equal(observation.data.free,30);
 assert.equal(observationFor(row('6564',{LastUpdated:NOW-FRESH-1}),NOW).status,'unknown');
});
test('HTTP failure/staleness does not confirm down; down needs 3 observations and recovery 2',()=>{
 let state=advanceState({},observationFor(row(),NOW),NOW).state;assert.equal(state.uiStatus,'online');
 let result=advanceState(state,{status:'unknown',error:'official_fetch_failed'},NOW+MINUTE);assert.equal(result.state.confirmedStatus,'online');assert.equal(result.events.length,0);
 state=result.state;
 for(let i=2;i<=4;i++){result=advanceState(state,observationFor(null,NOW+i*MINUTE),NOW+i*MINUTE);state=result.state;assert.equal(result.events.length,i===4?1:0)}
 assert.equal(state.uiStatus,'offline');assert.equal(result.events[0].kind,'down');
 result=advanceState(state,{status:'unknown'},NOW+5*MINUTE);state=result.state;assert.equal(state.outageUncertain,true);
 result=advanceState(state,observationFor(row('6564',{LastUpdated:NOW+6*MINUTE}),NOW+6*MINUTE),NOW+6*MINUTE);state=result.state;assert.equal(result.events.length,0);
 result=advanceState(state,observationFor(row('6564',{LastUpdated:NOW+7*MINUTE}),NOW+7*MINUTE),NOW+7*MINUTE);assert.equal(result.state.uiStatus,'online');assert.equal(result.events[0].kind,'up');assert.equal(result.events[0].uncertain,true);
});
test('threshold edges, confirmed changes and repeated values produce one event',()=>{
 let state=advanceState({},observationFor(row('6564',{NumPlayers:100}),NOW),NOW).state;
 let events=[];for(let i=1;i<=4;i++){const r=advanceState(state,observationFor(row('6564',{NumPlayers:4,LastUpdated:NOW+i*MINUTE}),NOW+i*MINUTE),NOW+i*MINUTE);state=r.state;events.push(...r.events)}
 assert.equal(events.length,1);assert.deepEqual(notificationKinds(events[0],{...DEFAULT_PREFS,available:true,lowPlayers:true,minFree:true}),['available','lowPlayers','minFree']);
 assert.throws(()=>validPrefs({playersThreshold:-1}));assert.throws(()=>validPrefs({down:'true'}));
});
test('time weighted observations leave cache gaps unknown; outage prediction requires adequate regular history',()=>{
 const points=[{at:NOW,status:'online',players:10,ping:100},{at:NOW+10*MINUTE,status:'offline',players:null,ping:null}];
 const stats=bucketStats(aggregatePoints(points,NOW,NOW+15*MINUTE));assert.equal(stats.online,5*MINUTE);assert.equal(stats.offline,5*MINUTE);assert.equal(stats.unknown,5*MINUTE);assert.equal(stats.averagePlayers,10);assert.equal(stats.uptime,50);
 assert.equal(predictOutage([],NOW),null);assert.equal(predictOutage(Array.from({length:7},(_,i)=>({started_at:NOW-i*DAY,recovered_at:NOW-i*DAY+MINUTE})),NOW),null);
 const regular=Array.from({length:9},(_,i)=>({started_at:NOW-(8-i)*DAY-HOUR,recovered_at:NOW-(8-i)*DAY-HOUR+MINUTE}));assert.equal(predictOutage(regular,NOW).estimated,true);
 const p=patterns(aggregatePoints([{at:Date.parse('2026-12-16T15:00:00Z'),status:'online',players:42,ping:20}],Date.parse('2026-12-16T15:00:00Z'),Date.parse('2026-12-16T15:01:00Z')),[]);assert.equal(p.hours[0].averagePlayers,42);
});
test('D1 register/multiple/reorder/delete/isolation, duplicates and unknown number errors',async t=>{
 const env=setup(t);assert.equal((await add(env)).status,200);assert.equal((await add(env)).status,409);assert.equal((await add(env,'656')).status,400);assert.equal((await add(env,'0000')).status,404);assert.equal((await add(env,'7777')).status,200);
 assert.equal((await call(env,'list',{token:other})).body.items.length,0);
 assert.equal((await call(env,'history',{token:other,number:'6564'})).status,404);
 assert.equal((await call(env,'reorder',{numbers:['7777','6564']})).status,200);assert.deepEqual((await call(env,'list')).body.items.map(i=>i.number),['7777','6564']);
 assert.equal((await call(env,'reorder',{numbers:['7777','7777']})).status,400);
 assert.equal((await call(env,'remove',{number:'6564'})).status,200);assert.equal((await call(env,'list')).body.items.length,1);
});
test('one shared poll, real shape normalization, stale retention, outage/history and no duplicate push events',async t=>{
 const env=setup(t);await add(env);const owner=await monitorHash(token);
 await stmt(env,'INSERT INTO subscribers(id,endpoint,subscription,updated_at,sync_revision) VALUES(?,?,?,?,?)',owner,'https://push.example.test',JSON.stringify({endpoint:'https://push.example.test',keys:{p256dh:'B'.repeat(87),auth:'A'.repeat(22)}}),NOW,1).run();
 await call(env,'preferences',{number:'6564',prefs:{...DEFAULT_PREFS,down:true,up:true,available:true}});
 let at=NOW,rows=[row(),row('7777')],requests=0;const fetcher=async()=>{requests++;return Response.json(rows)};const tick=async()=>runMonitor(env,{fetcher,clock:()=>at});
 await tick();assert.equal((await tick()).skipped,'already_polled');assert.equal(requests,1);
 let current=(await call(env,'list')).body.items[0];assert.equal(current.status,'online');assert.equal(current.data.players,70);assert.equal(current.data.gameTime,null);
 // Preserve catalog completeness: unrelated row substitutes for the target during absence.
 rows=[row('8888'),row('7777')];for(let i=1;i<=3;i++){at=NOW+i*MINUTE;await tick()}
 assert.equal(env.DB.sql.prepare("SELECT count(*) AS n FROM alerts WHERE category='monitor'").get().n,1);
 at+=MINUTE;rows=[row('6564',{LastUpdated:at}),row('7777')];await tick();at+=MINUTE;rows=[row('6564',{LastUpdated:at}),row('7777')];await tick();
 assert.equal(env.DB.sql.prepare("SELECT count(*) AS n FROM alerts WHERE category='monitor'").get().n,2);
 at+=MINUTE;await runMonitor(env,{fetcher:async()=>{throw Error('network')},clock:()=>at});
 current=(await call(env,'list',{}, {clock:()=>at})).body.items[0];assert.equal(current.status,'unknown');assert.equal(current.data.players,70);
 const history=(await call(env,'history',{number:'6564',period:'7d'},{clock:()=>at})).body;assert.equal(history.outages.length,1);assert.ok(history.outages[0].recovered_at);assert.ok(history.stats.coverage<1);assert.equal(history.prediction,null);
 const before=env.DB.sql.prepare('SELECT count(*) AS n FROM monitor_points').get().n;at+=MINUTE;await runMonitor(env,{fetcher:async()=>{throw Error('network')},clock:()=>at});assert.equal(env.DB.sql.prepare('SELECT count(*) AS n FROM monitor_points').get().n,before);
 // Timer sync must not cancel server monitor notifications.
 t.mock.method(Date,'now',()=>NOW);await worker.fetch(new Request('https://ark.test/api/push/sync',{method:'POST',body:JSON.stringify({token,revision:2,subscription:{endpoint:'https://push.example.test',keys:{p256dh:'B'.repeat(87),auth:'A'.repeat(22)}},timers:[],days:[],hours:[]})}),{...env,VAPID_PUBLIC_KEY:'test',VAPID_PRIVATE_KEY:'test',VAPID_SUBJECT:'mailto:test@example.test'});
 assert.equal(env.DB.sql.prepare("SELECT count(*) AS n FROM alerts WHERE category='monitor' AND cancelled_at IS NULL").get().n,2);
 await call(env,'preferences',{number:'6564',prefs:DEFAULT_PREFS});assert.equal(env.DB.sql.prepare("SELECT count(*) AS n FROM alerts WHERE category='monitor' AND cancelled_at IS NULL").get().n,0);
});
test('API failure and truncated official catalog cannot generate server-down events',async t=>{
 const env=setup(t);await add(env);await runMonitor(env,{fetcher:upstream([row(),row('7777')]),clock:()=>NOW});
 for(let i=1;i<=4;i++)await runMonitor(env,{fetcher:upstream([row('7777')]),clock:()=>NOW+i*MINUTE});
 assert.equal(env.DB.sql.prepare('SELECT count(*) AS n FROM monitor_outages').get().n,0);
 assert.equal((await call(env,'list',{}, {clock:()=>NOW+4*MINUTE})).body.items[0].status,'unknown');
});
test('hourly retention boundary and absent old buckets still cover exactly the selected period',async t=>{
 const env=setup(t);await add(env);await runMonitor(env,{fetcher:upstream([row(),row('7777')]),clock:()=>NOW});
 const later=NOW+HOUR+17*MINUTE;await runMonitor(env,{fetcher:upstream([row('6564',{LastUpdated:later}),row('7777')]),clock:()=>later});
 const h=(await call(env,'history',{number:'6564',period:'7d'},{clock:()=>later+MINUTE})).body;
 assert.ok(Math.abs(h.stats.online+h.stats.offline+h.stats.unknown-7*DAY)<1);assert.ok(h.stats.coverage<.1);
});
test('ARK Status names are batch queried, numeric-key responses accepted, 429 respected',async t=>{
 const env={...setup(t),ARK_STATUS_API_KEY:'test-only-key'};let count=0;
 const fetcher=async(url,opts)=>{count++;assert.equal(url,'https://arkstatus.com/api/v1/servers/batch');assert.deepEqual(JSON.parse(opts.body),{names:[row().Name]});assert.equal(opts.headers['X-API-Key'],'test-only-key');return Response.json({data:{0:{id:11310023827,name:row().Name,stats_7d:{uptime:99.8}},_from_cache:true}})};
 const result=await loadArkBatch(env,[{name:row().Name}],{fetcher,clock:()=>NOW});assert.equal(result.items.get(row().Name).id,'11310023827');assert.equal(result.items.get(row().Name).uptime7d,99.8);
 await loadArkBatch(env,[{name:row().Name}],{fetcher:async()=>Response.json({retry_after:120},{status:429}),clock:()=>NOW});
 const gated=await loadArkBatch(env,[{name:row().Name}],{fetcher,clock:()=>NOW+MINUTE});assert.equal(gated.available,false);assert.equal(count,1);
});
test('Webhook encryption, no URL in API responses, edit in place and deleted message recreation',async t=>{
 const env=setup(t),hook='https://discord.com/api/webhooks/123456789012345678/'+'x'.repeat(65);assert.equal(validWebhook(hook+'.evil.test'),null);assert.equal(validWebhook('https://evil.test/api/webhooks/123/'+'x'.repeat(65)),null);
 const encrypted=await sealWebhook(env,hook);assert.ok(!encrypted.includes('discord'));assert.equal(await openWebhook(env,encrypted),hook);await assert.rejects(openWebhook({...env,MONITOR_WEBHOOK_KEY:'wrong'},encrypted));
 await add(env);assert.equal((await call(env,'discord',{webhook:hook})).status,200);await call(env,'preferences',{number:'6564',prefs:{...DEFAULT_PREFS,discord:true}});
 const bodies=[],calls=[];const fetcher=async(url,opts)=>{calls.push({url,method:opts.method});bodies.push(JSON.parse(opts.body));return Response.json({id:'987654321098765432'})};
 await runDiscord(env,{fetcher,clock:()=>NOW});await runDiscord(env,{fetcher,clock:()=>NOW+MINUTE});assert.equal(calls[0].method,'POST');assert.ok(calls[0].url.endsWith('?wait=true'));assert.equal(calls[1].method,'PATCH');assert.ok(calls[1].url.endsWith('/messages/987654321098765432'));assert.deepEqual(bodies[0].allowed_mentions,{parse:[]});
 await call(env,'discord',{webhook:hook});await runDiscord(env,{fetcher,clock:()=>NOW+2*MINUTE});assert.equal(calls.at(-1).method,'PATCH','saving identical URL keeps message identity');
 assert.ok(!JSON.stringify((await call(env,'list')).body).includes(hook));assert.ok(!env.DB.sql.prepare('SELECT ciphertext FROM monitor_discord').get().ciphertext.includes(hook));
 await runDiscord(env,{fetcher:async()=>Response.json({code:10008},{status:404}),clock:()=>NOW+3*MINUTE});await runDiscord(env,{fetcher,clock:()=>NOW+4*MINUTE});assert.equal(calls.at(-1).method,'POST');
});
test('ambiguous Discord creation never blindly reposts and 429 delays further requests',async t=>{
 const env=setup(t),hook='https://discord.com/api/webhooks/123456789012345678/'+'x'.repeat(65);await add(env);await call(env,'discord',{webhook:hook});await call(env,'preferences',{number:'6564',prefs:{discord:true}});
 let count=0;const fail=async()=>{count++;throw Error('timeout')};await runDiscord(env,{fetcher:fail,clock:()=>NOW});await runDiscord(env,{fetcher:fail,clock:()=>NOW+10*MINUTE});assert.equal(count,1);
 await call(env,'discord-recreate',{number:'6564'});await runDiscord(env,{fetcher:async()=>{count++;return Response.json({retry_after:125},{status:429})},clock:()=>NOW+11*MINUTE});await runDiscord(env,{fetcher:fail,clock:()=>NOW+12*MINUTE});assert.equal(count,2);
});
test('16 target first-time Discord updates and hourly maintenance stay below Free D1 invocation budget',async t=>{
 const env=setup(t),rows=Array.from({length:16},(_,i)=>row(String(6500+i))),hook='https://discord.com/api/webhooks/123456789012345678/'+'x'.repeat(65),cipher=await sealWebhook(env,hook);
 for(const [i,r] of rows.entries()){const owner=String(i).padStart(64,'0'),info=officialInfo(r);await stmt(env,`INSERT INTO monitor_targets(number,name,info_json,created_at) VALUES(?,?,?,?)`,info.number,info.name,JSON.stringify(info),NOW).run();await stmt(env,`INSERT INTO monitor_watches(owner,number,position,prefs_json,created_at,updated_at) VALUES(?,?,?,?,?,?)`,owner,info.number,0,JSON.stringify({...DEFAULT_PREFS,discord:true}),NOW,NOW).run();await stmt(env,'INSERT INTO monitor_discord(owner,ciphertext,updated_at) VALUES(?,?,?)',owner,cipher,NOW).run()}
 let queries=0,inBatch=false;const originalPrepare=env.DB.prepare.bind(env.DB),originalBatch=env.DB.batch.bind(env.DB);
 env.DB.prepare=sql=>{const s=originalPrepare(sql);for(const method of ['run','all','first']){const original=s[method].bind(s);s[method]=async(...args)=>{if(!inBatch)queries++;return original(...args)}}return s};
 env.DB.batch=async statements=>{queries++;inBatch=true;try{return await originalBatch(statements)}finally{inBatch=false}};
 await runMonitor(env,{clock:()=>NOW,fetcher:async(url,opts)=>{assert.equal(opts.redirect,'manual');return String(url).includes('arkdedicated')?Response.json(rows):Response.json({id:'987654321098765432'})}});
 assert.ok(queries<45,'D1 calls: '+queries);assert.equal(env.DB.sql.prepare("SELECT count(*) AS n FROM monitor_watches WHERE discord_state='ready'").get().n,16);
});
test('Cron dispatch uses a separate authenticated invocation and private route rejects public requests',async t=>{
 const env=setup(t);assert.equal((await worker.fetch(new Request('https://ark.test/api/monitor/internal-run',{method:'POST'}),env)).status,404);
 let called=0;env.MONITOR_SELF={async fetch(url,opts){called++;assert.equal(url,'https://monitor.internal/api/monitor/internal-run');assert.equal(opts.headers['X-Monitor-Run'],await monitorHash('monitor-cron|'+env.MONITOR_WEBHOOK_KEY));return Response.json({targets:1})}};
 assert.equal((await dispatchMonitor(env)).targets,1);assert.equal(called,1);
});
