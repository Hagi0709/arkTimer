import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {D1} from './d1.mjs';
import {CLOCK_DEFAULTS as P,CLOCK_FRESH,MS_MINUTE as M,isDragontopia,serverTitle,parseGameTime,phaseAt,minuteAtPhase,gamePosition,gameInstant,observeGameDay,effectiveClock,sanctumAt,windowForDay,correctClock,validateClockParams,validateSanctumPrefs,plannedSanctumAlerts} from '../sanctum-clock.js';
import {serverCardValues,cardMarkup,timeText,countdownText,scheduleText,parseJstDateTime} from '../server-info-view.js';
import {monitorAPI,runMonitor,monitorHash} from '../server-monitor.js';
import {sanctumDeliveryAllowed} from '../sanctum-service.js';
import worker,{runScheduled} from '../worker.js';
const NOW=1797523200000,token='d'.repeat(64),other='e'.repeat(64),uuid='11111111-1111-4111-8111-111111111111';
const row=(number='6564',extra={})=>({Name:'NA-PVE-Dragontopia'+number,MapName:'Dragontopia_WP',IsOfficial:1,LastUpdated:NOW,DayTime:'104',NumPlayers:51,MaxPlayers:100,SessionID:'session-a',...extra});
const state=(day=104,at=NOW)=>({uiStatus:'online',lastSuccessAt:at,sourceUpdatedAt:at,data:{day},gameClock:observeGameDay(null,{day,sourceAt:at,sessionId:'session-a'},'online',at).clock});
const manual=(day=104,time='00:00',at=NOW)=>correctClock({},state(day,at).gameClock,{day,time,requestId:uuid},at).user;
const close=(a,b,tolerance=1e-5)=>assert.ok(Math.abs(a-b)<tolerance,`${a} != ${b}`);
function setup(t){const DB=new D1();t.after(()=>DB.close());return {DB,VAPID_PUBLIC_KEY:'test',VAPID_PRIVATE_KEY:'test',VAPID_SUBJECT:'mailto:test@example.test'}}
async function call(env,path,body={},at=NOW){const response=await monitorAPI(new Request('https://ark.test/api/monitor/'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token,...body})}),env,null,{clock:()=>at,fetcher:async()=>Response.json([row(),row('7777',{Name:'EU-PVE-FutureMap7777',MapName:'FutureMap_WP'})])});return {status:response.status,body:await response.json()}}
async function seeded(t){const env=setup(t);await call(env,'add',{number:'6564'});await runMonitor(env,{clock:()=>NOW,fetcher:async()=>Response.json([row(),row('7777')])});return env}
const sql=(env,query,...values)=>env.DB.sql.prepare(query).get(...values);

test('initial 90.2 minute day, 451 minute cycle and close-minus-134-minute prior match requested countdown',()=>{
 const clock=effectiveClock(state(),manual(),NOW),s=sanctumAt(clock,NOW);assert.equal(s.known,true);assert.equal(s.day,104);assert.equal(s.open,false);assert.equal(countdownText(s.opensAt-NOW),'00:46:24');assert.equal(s.closesAt-s.opensAt,134*M);assert.equal(windowForDay(clock,111).closesAt-s.closesAt,451*M);
 assert.equal(sanctumAt(clock,s.opensAt).known,false,'stale snapshot must expire even if the mathematical window exists');
 const fresh={...clock,validUntil:NOW+10*P.dayMs};assert.equal(sanctumAt(fresh,s.opensAt).open,true);assert.equal(sanctumAt(fresh,s.closesAt-1).open,true);assert.equal(sanctumAt(fresh,s.closesAt).open,false);assert.equal(sanctumAt(fresh,s.closesAt).closeDay,111);
});
test('manual HH:mm is exact, midnight rollover and unequal day/night speeds are invertible',()=>{
 const u=manual(104,'14:30'),clock=effectiveClock(state(),u,NOW);assert.equal(timeText(sanctumAt(clock,NOW).minute),'14:30');
 const p={...P,daySpeed:2,nightSpeed:.7,profileExplicit:true};for(const minute of [0,30,359,360,690,1080,1439])close(minuteAtPhase(phaseAt(minute,p),p),minute,.0001);
 const anchor={day:104,minute:870,at:NOW};const instant=gameInstant(anchor,105,0,p),position=gamePosition(anchor,instant+.1,p);assert.equal(position.day,105);close(position.minute,0,.01);
 const measured=effectiveClock(state(),{...u,params:p},NOW);const window=windowForDay(measured,106);close(gamePosition(anchor,window.opensAt,p).minute,690,.001);assert.equal(gamePosition(anchor,window.opensAt,p).day,104);
 assert.equal(parseGameTime('24:00'),null);assert.equal(parseGameTime('14:30'),870);assert.throws(()=>validateClockParams({sunrise:0,sunset:0}));
});
test('no invented phase before first rollover; source and fetch midpoint plus lag are retained and duplicates omitted',()=>{
 let c=null,records=[];const initial=NOW-3*P.dayMs;for(let i=0;i<280;i++){const source=initial+i*M,day=103+Math.floor((source-initial+30*1000)/P.dayMs),r=observeGameDay(c,{day,sourceAt:source,sessionId:'a'},'online',source+2*M);c=r.clock;records.push(...r.records)}
 const changes=records.filter(r=>r.kind==='day_change');assert.ok(changes.length>=3);for(const r of changes){assert.equal(r.data.estimatedAt,(r.data.beforeFetchedAt+r.data.afterFetchedAt)/2);assert.equal(r.data.sourceMidpoint,(r.data.beforeSourceAt+r.data.afterSourceAt)/2);assert.equal(r.data.estimatedAt-r.data.sourceMidpoint,2*M)}
 assert.ok(Math.abs(c.dayMs-P.dayMs)<=M);assert.ok(c.periodSamples.length>=2);assert.equal(observeGameDay(c,c.observation,'online',c.observation.fetchedAt).records.length,0);
 assert.equal(effectiveClock(state(),{},NOW).known,false);assert.equal(effectiveClock({...state(),gameClock:c,lastSuccessAt:c.observation.fetchedAt,sourceUpdatedAt:c.observation.sourceAt},{},c.observation.fetchedAt).known,true);
});
test('outage/unknown, session changes, skipped days and rollback invalidate phase without assuming time keeps advancing',()=>{
 const original=state(),u=manual();assert.equal(effectiveClock(original,u,NOW).known,true);
 const missing=observeGameDay(original.gameClock,null,'unknown',NOW+M);assert.equal(effectiveClock({...original,gameClock:missing.clock},u,NOW+M).known,false);
 const recovery=observeGameDay(missing.clock,{day:104,sourceAt:NOW+2*M,sessionId:'session-a'},'online',NOW+2*M);assert.equal(effectiveClock({...state(104,NOW+2*M),gameClock:recovery.clock},u,NOW+2*M).known,false);
 const rollback=observeGameDay(original.gameClock,{day:100,sourceAt:NOW+M,sessionId:'session-a'},'online',NOW+M);assert.equal(rollback.clock.era,1);assert.ok(rollback.records.some(r=>r.kind==='day_rollback'));assert.equal(rollback.clock.anchor,null);
 const changed=observeGameDay(original.gameClock,{day:104,sourceAt:NOW+M,sessionId:'different'},'online',NOW+M);assert.equal(changed.clock.epoch,1);
 assert.equal(observeGameDay(original.gameClock,{day:109,sourceAt:NOW+M,sessionId:'session-a'},'online',NOW+M).clock.anchor,null);
 assert.equal(effectiveClock(original,u,NOW+CLOCK_FRESH+1).known,false);
});
test('multiple independent manual points can fit daylight speed; auto OFF preserves manual parameters',()=>{
 const actual={...P,daySpeed:2,nightSpeed:1},a={day:103,minute:0,at:NOW-P.dayMs},at=gameInstant(a,104,900,actual),points=[{...a,epoch:0},{day:104,minute:0,at:NOW,epoch:0}],samples=[360,720].map(minute=>({day:103,minute,at:gameInstant(a,103,minute,actual),epoch:0}));
 const u={...manual(104,'15:00',at),samples:[...samples,{day:104,minute:900,at,epoch:0}]},s={...state(104,at),gameClock:{...state(104,at).gameClock,points}};
 const fitted=effectiveClock(s,u,at);assert.equal(fitted.params.profileMeasured,true);close(fitted.params.nightSpeed,.5,.001);
 const off=effectiveClock({...s,gameClock:{...s.gameClock,dayMs:100*M,learnedAt:at}}, {...u,params:{...P,autoCorrect:false}},at);assert.equal(off.params.dayMs,P.dayMs);assert.equal(off.params.profileMeasured,undefined);
});
test('actual window records override their cycle and paired observations learn duration',()=>{
 const s=state(),open=NOW+46.4*M,closeAt=NOW+180.4*M,later=closeAt+M;
 const result=correctClock({},s.gameClock,{day:106,time:'00:20',requestId:uuid,openObservedAt:open,closeObservedAt:closeAt},later);
 assert.equal(result.events.length,2);close(result.user.durationMs,134*M);const clock=effectiveClock(state(106,later),result.user,later),window=windowForDay(clock,106);assert.equal(window.opensAt,open);assert.equal(window.closesAt,closeAt);
 assert.throws(()=>correctClock({},s.gameClock,{day:104,time:'12:00',openObservedAt:NOW+10*M},NOW));
});
test('simple card fields, generic maps omit clock, Japanese schedules show date changes and unknown is 取得中',()=>{
 const server={number:'6564',name:'NA-PVE-Dragontopia6564',map:'Dragontopia_WP',status:'online',lastSuccessAt:NOW,sourceUpdatedAt:NOW,metricsCurrent:true,data:{players:51,capacity:100,day:104},clock:effectiveClock(state(),manual(),NOW)};
 const v=serverCardValues(server,NOW);assert.equal(v.title,'Dragontopia 6564');assert.equal(v.time,'00:00');assert.equal(v.countdown,'00:46:24');assert.equal(v.sanctumState,'閉鎖中');assert.equal(v.players,'51');
 const markup=cardMarkup(server);assert.doesNotMatch(markup,/Ping|稼働率|バージョン|リージョン|空き|転送|周期|計測/);assert.match(markup,/エレメント・サンクタム/);
 const generic={...server,map:'FutureMap_WP'};assert.doesNotMatch(cardMarkup(generic),/ゲーム内|サンクタム|data-action="clock"/);assert.equal(serverCardValues(generic,NOW).dragon,false);
 assert.equal(serverCardValues({...server,status:'unknown'},NOW).statusLabel,'取得中');assert.equal(serverCardValues({...server,clock:{known:false}},NOW).countdown,'—:—:—');assert.equal(serverCardValues(server,NOW+CLOCK_FRESH+1).time,'—:—');
 assert.match(scheduleText(Date.parse('2027-01-01T00:00:00+09:00'),Date.parse('2026-12-31T23:00:00+09:00')),/01\/01/);
 const html=readFileSync('index.html','utf8');assert.match(html,/<strong>サーバー情報<\/strong><small>公式サーバーの稼働状況を確認<\/small>/);assert.doesNotMatch(html,/id="monitorDiscord"/);assert.match(html,/grid-auto-rows:1fr/);
});
test('default 6564 is initialized once, registered map comes from API, deleting it is persistent',async t=>{
 const env=setup(t);assert.equal((await call(env,'initialize')).status,200);assert.equal((await call(env,'list')).body.items[0].map,'Dragontopia_WP');assert.equal((await call(env,'initialize')).body.items.length,1);await call(env,'remove',{number:'6564'});assert.equal((await call(env,'initialize')).body.items.length,0);
});
test('clock correction persists history idempotently, protects other owners and rejects stale edits',async t=>{
 const env=await seeded(t);assert.equal((await call(env,'list')).body.items[0].clock.known,false);
 const payload={number:'6564',revision:0,requestId:uuid,day:104,time:'14:30'};
 assert.equal((await call(env,'clock-correct',payload)).status,200);let s=(await call(env,'list')).body.items[0];assert.equal(timeText(sanctumAt(s.clock,NOW).minute),'14:30');
 assert.equal((await call(env,'clock-correct',payload)).status,200);assert.equal(sql(env,'SELECT count(*) AS n FROM monitor_clock_history WHERE owner!=?', '').n,1);
 assert.equal((await call(env,'clock-correct',{...payload,token:other})).status,404);assert.equal((await call(env,'clock-correct',{...payload,requestId:'22222222-2222-4222-8222-222222222222'})).status,409);
 assert.equal((await call(env,'clock-correct',{...payload,revision:1,requestId:'33333333-3333-4333-8333-333333333333',reset:true})).status,200);assert.equal((await call(env,'list')).body.items[0].clock.known,false);
});
test('forecast alerts move on correction, retain sent IDs and vanish on unknown; timer sync does not cancel them',async t=>{
 const env=await seeded(t),owner=await monitorHash(token);env.DB.sql.prepare('INSERT INTO subscribers(id,endpoint,subscription,updated_at,sync_revision) VALUES(?,?,?,?,?)').run(owner,'https://push.example.test',JSON.stringify({endpoint:'https://push.example.test',keys:{p256dh:'B'.repeat(87),auth:'A'.repeat(22)}}),NOW,1);
 await call(env,'clock-correct',{number:'6564',revision:0,requestId:uuid,day:104,time:'00:00'});
 assert.equal((await call(env,'sanctum-preferences',{number:'6564',flags:{open0:true,close0:true,open30:true}})).status,200);
 let alerts=env.DB.sql.prepare("SELECT * FROM alerts WHERE category='sanctum' AND cancelled_at IS NULL ORDER BY due_at").all();assert.ok(alerts.length>=3);const chosen=alerts.find(a=>a.event_kind==='open0'),oldDue=chosen.due_at;
 await call(env,'clock-correct',{number:'6564',revision:1,requestId:'22222222-2222-4222-8222-222222222222',day:104,time:'01:00'});
 assert.ok(sql(env,'SELECT due_at FROM alerts WHERE id=?',chosen.id).due_at<oldDue);env.DB.sql.prepare('UPDATE alerts SET sent_at=? WHERE id=?').run(NOW,chosen.id);
 await call(env,'clock-correct',{number:'6564',revision:2,requestId:'33333333-3333-4333-8333-333333333333',day:104,time:'02:00'});assert.equal(sql(env,'SELECT sent_at FROM alerts WHERE id=?',chosen.id).sent_at,NOW);
 t.mock.method(Date,'now',()=>NOW);await worker.fetch(new Request('https://ark.test/api/push/sync',{method:'POST',body:JSON.stringify({token,revision:2,subscription:{endpoint:'https://push.example.test',keys:{p256dh:'B'.repeat(87),auth:'A'.repeat(22)}},timers:[],days:[],hours:[]})}),env);
 assert.ok(sql(env,"SELECT count(*) AS n FROM alerts WHERE category='sanctum' AND sent_at IS NULL AND cancelled_at IS NULL").n>0);
 await runMonitor(env,{clock:()=>NOW+M,fetcher:async()=>{throw Error('network')}});assert.equal(sql(env,"SELECT count(*) AS n FROM alerts WHERE category='sanctum' AND sent_at IS NULL AND cancelled_at IS NULL").n,0);
});
test('delivery validates fresh clock and current conditions immediately before push',async t=>{
 const env=await seeded(t),owner=await monitorHash(token);env.DB.sql.prepare('INSERT INTO subscribers(id,endpoint,subscription,updated_at,sync_revision) VALUES(?,?,?,?,?)').run(owner,'https://push.example.test','{}',NOW,1);
 await call(env,'clock-correct',{number:'6564',revision:0,requestId:uuid,day:104,time:'00:00'});await call(env,'sanctum-preferences',{number:'6564',flags:{open0:true}});
 const alert=sql(env,"SELECT * FROM alerts WHERE category='sanctum' ORDER BY due_at LIMIT 1"),w=sql(env,'SELECT * FROM monitor_watches WHERE owner=?',owner),target=sql(env,'SELECT * FROM monitor_targets WHERE number=?','6564');
 const currentState=JSON.parse(target.state_json);currentState.lastSuccessAt=alert.due_at;currentState.sourceUpdatedAt=alert.due_at;currentState.gameClock.observation.sourceAt=alert.due_at;
 const context={...alert,monitor_clock_json:w.clock_json,monitor_prefs_json:w.sanctum_prefs_json,monitor_info_json:target.info_json,monitor_state_json:JSON.stringify(currentState)};assert.equal(sanctumDeliveryAllowed(context,alert.due_at),true);assert.equal(sanctumDeliveryAllowed({...context,monitor_prefs_json:'{}'},alert.due_at),false);
 env.DB.sql.prepare('UPDATE monitor_targets SET state_json=? WHERE number=?').run(JSON.stringify({...currentState,uiStatus:'unknown'}),'6564');let sent=0;await runScheduled(env,{clock:()=>alert.due_at,send:async()=>{sent++;return 201}});assert.equal(sent,0);assert.ok(sql(env,'SELECT cancelled_at FROM alerts WHERE id=?',alert.id).cancelled_at);
});
test('a valid due prediction uses the existing encrypted push pipeline once',async t=>{
 const env=await seeded(t),owner=await monitorHash(token);env.DB.sql.prepare('INSERT INTO subscribers(id,endpoint,subscription,updated_at,sync_revision) VALUES(?,?,?,?,?)').run(owner,'https://push.example.test','{}',NOW,1);
 await call(env,'clock-correct',{number:'6564',revision:0,requestId:uuid,day:104,time:'00:00'});await call(env,'sanctum-preferences',{number:'6564',flags:{open0:true}});
 const alert=sql(env,"SELECT * FROM alerts WHERE category='sanctum' ORDER BY due_at LIMIT 1"),s=JSON.parse(sql(env,'SELECT state_json FROM monitor_targets WHERE number=?','6564').state_json);s.lastSuccessAt=alert.due_at;s.sourceUpdatedAt=alert.due_at;s.gameClock.observation.sourceAt=alert.due_at;env.DB.sql.prepare('UPDATE monitor_targets SET state_json=? WHERE number=?').run(JSON.stringify(s),'6564');
 let sent=0;const send=async(_subscription,payload)=>{sent++;assert.match(payload.body,/エレメント|解放/);assert.match(payload.body,/推定/);assert.equal(payload.url,'/#server-monitor=6564');return 201};await runScheduled(env,{clock:()=>alert.due_at,send});await runScheduled(env,{clock:()=>alert.due_at+1000,send});assert.equal(sent,1);
});
test('Worker day change writes its bracket once and starts an automatic phase without manual input',async t=>{
 const env=await seeded(t);await runMonitor(env,{clock:()=>NOW+M,fetcher:async()=>Response.json([row('6564',{DayTime:'105',LastUpdated:NOW+M}),row('7777')])});
 const s=(await call(env,'list',{},NOW+M)).body.items[0];assert.equal(s.clock.known,true);assert.equal(sanctumAt(s.clock,NOW+M).open,true);
 const record=sql(env,"SELECT * FROM monitor_clock_history WHERE kind='day_change'"),body=JSON.parse(record.data_json);assert.equal(body.estimatedAt,NOW+M/2);assert.equal(body.beforeFetchedAt,NOW);assert.equal(body.afterFetchedAt,NOW+M);
 await runMonitor(env,{clock:()=>NOW+2*M,fetcher:async()=>Response.json([row('6564',{DayTime:'105',LastUpdated:NOW+2*M}),row('7777')])});assert.equal(sql(env,"SELECT count(*) AS n FROM monitor_clock_history WHERE kind='day_change'").n,1);
});
test('advertised day disagreement is retained as one audit event and suppresses predictions',async t=>{
 const env=await seeded(t);await call(env,'clock-correct',{number:'6564',revision:0,requestId:uuid,day:200,time:'12:00'});
 for(let i=1;i<=2;i++)await runMonitor(env,{clock:()=>NOW+i*M,fetcher:async()=>Response.json([row('6564',{LastUpdated:NOW+i*M}),row('7777')])});
 const s=(await call(env,'list',{},NOW+2*M)).body.items[0];assert.equal(s.clock.known,false);assert.equal(s.clock.reason,'day_mismatch');assert.equal(sql(env,"SELECT count(*) AS n FROM monitor_clock_history WHERE kind='day_mismatch'").n,1);
});
test('actual timestamps are explicitly JST, invalid observations are rejected and all ten flags remain distinct',()=>{
 assert.equal(parseJstDateTime('2026-12-17T23:00'),Date.parse('2026-12-17T14:00:00Z'));assert.equal(parseJstDateTime('2026-12-17T23:00:00'),Date.parse('2026-12-17T14:00:00Z'));assert.throws(()=>parseJstDateTime('invalid'));
 const flags=validateSanctumPrefs({open60:true,close60:true});assert.equal(Object.keys(flags).length,10);assert.equal(flags.open60,true);assert.equal(flags.close60,true);assert.throws(()=>validateSanctumPrefs({open0:1}));
 assert.throws(()=>correctClock({},state().gameClock,{day:104,time:'12:00',openObservedAt:NOW-M,closeObservedAt:NOW-2*M},NOW));
});
test('cached day snapshots keep the last fetch bracket separate from the last source timestamp',()=>{
 let c=observeGameDay(null,{day:104,sourceAt:NOW,sessionId:'a'},'online',NOW).clock;
 c=observeGameDay(c,{day:104,sourceAt:NOW,sessionId:'a'},'online',NOW+M).clock;
 const result=observeGameDay(c,{day:105,sourceAt:NOW+1.5*M,sessionId:'a'},'online',NOW+2*M),record=result.records.find(r=>r.kind==='day_change');
 assert.equal(record.data.beforeFetchedAt,NOW+M);assert.equal(record.data.beforeSourceAt,NOW);assert.equal(record.data.estimatedAt,NOW+1.5*M);assert.equal(record.data.sourceMidpoint,NOW+.75*M);
});
test('16 Dragontopia servers with all notification offsets fit a batched D1 invocation',async t=>{
 const env=setup(t),rows=Array.from({length:16},(_,i)=>row(String(6600+i))),flags=Object.fromEntries(['open','close'].flatMap(type=>[60,30,10,5,0].map(offset=>[type+offset,true])));
 for(const [i,r] of rows.entries()){const number=String(6600+i),owner=String(i).padStart(64,'0');env.DB.sql.prepare('INSERT INTO monitor_targets(number,name,info_json,created_at) VALUES(?,?,?,?)').run(number,r.Name,JSON.stringify({number,name:r.Name,map:r.MapName}),NOW);env.DB.sql.prepare('INSERT INTO monitor_watches(owner,number,position,prefs_json,created_at,updated_at,clock_json,sanctum_prefs_json) VALUES(?,?,?,?,?,?,?,?)').run(owner,number,0,'{}',NOW,NOW,JSON.stringify(manual()),JSON.stringify({flags,enabledAt:{}}));env.DB.sql.prepare('INSERT INTO subscribers(id,endpoint,subscription,updated_at) VALUES(?,?,?,?)').run(owner,'https://push.example.test/'+i,'{}',NOW)}
 let calls=0,batching=false;const prepare=env.DB.prepare.bind(env.DB),batch=env.DB.batch.bind(env.DB);env.DB.prepare=query=>{const s=prepare(query);for(const name of ['run','first','all']){const method=s[name].bind(s);s[name]=async(...args)=>{if(!batching)calls++;return method(...args)}}return s};env.DB.batch=async statements=>{calls++;batching=true;try{return await batch(statements)}finally{batching=false}};
 await runMonitor(env,{clock:()=>NOW,fetcher:async()=>Response.json(rows)});assert.ok(calls<45,'D1 round trips: '+calls);assert.ok(sql(env,"SELECT count(*) AS n FROM alerts WHERE category='sanctum'").n>=16*10);
});
test('a calibration made while unavailable cannot start a clock that advances through downtime',async t=>{
 const env=await seeded(t),s=JSON.parse(sql(env,'SELECT state_json FROM monitor_targets WHERE number=?','6564').state_json);s.uiStatus='unknown';env.DB.sql.prepare('UPDATE monitor_targets SET state_json=? WHERE number=?').run(JSON.stringify(s),'6564');
 assert.equal((await call(env,'clock-correct',{number:'6564',revision:0,requestId:uuid,day:104,time:'14:30'})).status,409);
 assert.equal(sql(env,'SELECT clock_json FROM monitor_watches WHERE number=?','6564').clock_json,'{}');
 assert.equal((await call(env,'clock-correct',{number:'6564',revision:0,requestId:uuid,reset:true})).status,200);
});
