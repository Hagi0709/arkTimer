import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {D1} from './d1.mjs';
import {DRAGONTOPIA_HOUR_DURATION,DAY_DURATION,HOUR_CUMULATIVE,SANCTUM_OPEN_MINUTE,CYCLE_DURATION_MS,pollInterval,nextPollAt,secondsAtMinute,minuteAtSeconds,CLOCK_DEFAULTS as P,CLOCK_FRESH,MS_MINUTE as M,isDragontopia,serverTitle,parseGameTime,gamePosition,gameInstant,observeGameDay,effectiveClock,sanctumAt,windowForDay,correctClock,validateSanctumPrefs,plannedSanctumAlerts} from '../sanctum-clock.js';
import {serverCardValues,cardMarkup,timeText,countdownText,scheduleText,parseJstDateTime} from '../server-info-view.js';
import {monitorAPI,runMonitor,monitorHash} from '../server-monitor.js';
import {sanctumDeliveryAllowed} from '../sanctum-service.js';
import worker,{runScheduled} from '../worker.js';
const NOW=1797523200000,token='d'.repeat(64),other='e'.repeat(64),uuid='11111111-1111-4111-8111-111111111111';
const row=(number='6564',extra={})=>({Name:'NA-PVE-Dragontopia'+number,MapName:'Dragontopia_WP',IsOfficial:1,LastUpdated:NOW,DayTime:'104',NumPlayers:51,MaxPlayers:100,SessionID:'session-a',...extra});
const state=(day=104,at=NOW)=>({uiStatus:'online',lastSuccessAt:at,sourceUpdatedAt:at,data:{day},gameClock:observeGameDay(null,{day,sourceAt:at,sessionId:'session-a'},'online',at).clock});
const manual=(day=104,time='00:00',at=NOW)=>correctClock({},state(day,at).gameClock,{day,time,requestId:uuid},at).user;
const close=(a,b,tolerance=1e-5)=>assert.ok(Math.abs(a-b)<tolerance,`${a} != ${b}`);
const openDuration=anchor=>(2*DAY_DURATION-secondsAtMinute(SANCTUM_OPEN_MINUTE))*1000*(anchor.dayMs||P.dayMs)/P.dayMs;
function setup(t){const DB=new D1();t.after(()=>DB.close());return {DB,VAPID_PUBLIC_KEY:'test',VAPID_PRIVATE_KEY:'test',VAPID_SUBJECT:'mailto:test@example.test'}}
async function call(env,path,body={},at=NOW){const response=await monitorAPI(new Request('https://ark.test/api/monitor/'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token,...body})}),env,null,{clock:()=>at,fetcher:async()=>Response.json([row(),row('7777',{Name:'EU-PVE-FutureMap7777',MapName:'FutureMap_WP'})])});return {status:response.status,body:await response.json()}}
async function seeded(t){const env=setup(t);await call(env,'add',{number:'6564'});await runMonitor(env,{clock:()=>NOW,fetcher:async()=>Response.json([row(),row('7777')])});return env}
const sql=(env,query,...values)=>env.DB.sql.prepare(query).get(...values);

test('fixed 24-hour measurements sum exactly, switch rates and invert across multiple days',()=>{
 const measured=JSON.parse(readFileSync('data/dragontopia-time-profile.json','utf8'));
 assert.deepEqual(DRAGONTOPIA_HOUR_DURATION,measured.hourDurationSeconds);close(DAY_DURATION,measured.daySeconds,.000001);close(P.dayMs,DAY_DURATION*1000);
 const anchor={day:102,minute:0,at:NOW};
 for(let h=0;h<24;h++){close(secondsAtMinute(h*60),HOUR_CUMULATIVE[h]);close(gameInstant(anchor,102,h*60+30)-gameInstant(anchor,102,h*60),DRAGONTOPIA_HOUR_DURATION[h]*500,.001);close(minuteAtSeconds(secondsAtMinute(h*60+30)),h*60+30)}
 for(const delta of [-3,-1,0,1,3,30])for(const minute of [0,30,359,360,705,1080,1439]){const t=gameInstant(anchor,102+delta,minute),p=gamePosition(anchor,t);assert.equal(p.day,102+delta);close(p.minute,minute,.0001)}
 close(gamePosition(anchor,NOW+P.dayMs).minute,0,.0001);assert.equal(gamePosition(anchor,NOW+P.dayMs).day,103);
 assert.equal(parseGameTime('24:00'),null);assert.equal(parseGameTime('06:55'),415);
});
test('opening is Day before multiple of five at 11:45, closing at following midnight',()=>{
 const clock={...effectiveClock(state(),manual(),NOW),validUntil:NOW+10*P.dayMs},w=windowForDay(clock,106);
 assert.equal(SANCTUM_OPEN_MINUTE,705);close(w.opensAt-NOW,secondsAtMinute(705)*1000,.001);close(w.closesAt-w.opensAt,openDuration(clock.anchor),.001);
 assert.equal(sanctumAt(clock,w.opensAt-1).open,false);assert.equal(sanctumAt(clock,w.opensAt).open,true);assert.equal(sanctumAt(clock,w.closesAt-1).open,true);assert.equal(sanctumAt(clock,w.closesAt).open,false);
 close(windowForDay(clock,111).closesAt-w.closesAt,CYCLE_DURATION_MS,.001);
});

test('manual corrections preserve the reference profile without a fixed real opening duration',()=>{
 const before=[...DRAGONTOPIA_HOUR_DURATION],a={day:84,minute:705,at:NOW};
 for(let repeat=0;repeat<1000;repeat++){const u=correctClock({params:{dayMs:1},durationMs:1},{epoch:0},{day:84,time:'11:45'},NOW).user;const w=windowForDay({known:true,anchor:u.anchor},86);close(w.closesAt-w.opensAt,openDuration(a),.001);close(gameInstant(a,86,0),NOW+openDuration(a),.001)}
 assert.deepEqual(DRAGONTOPIA_HOUR_DURATION,before);assert.equal(Object.isFrozen(DRAGONTOPIA_HOUR_DURATION),true);
});

test('every day including multiples of five uses the same hourly rates and no change at 11:45',()=>{
 const anchor={day:83,minute:0,at:NOW},span=(day,from,to)=>gameInstant(anchor,day,to)-gameInstant(anchor,day,from);
 for(const day of [81,82,83,84,85,86,89,90,91])for(let h=0;h<24;h++)close(span(day,h*60,(h+1)*60),DRAGONTOPIA_HOUR_DURATION[h]*1000,.001);
 close(span(84,660,705),DRAGONTOPIA_HOUR_DURATION[11]*750,.001);
 close(span(84,705,720),DRAGONTOPIA_HOUR_DURATION[11]*250,.001);
 close(span(85,360,420)/span(85,60,120),DRAGONTOPIA_HOUR_DURATION[6]/DRAGONTOPIA_HOUR_DURATION[1],1e-8);
 close(span(84,0,1440),span(85,0,1440),.001);close(span(85,0,1440),DAY_DURATION*1000,.001);
});

test('all anchors and server speeds keep the requested game dates with variable real durations',()=>{
 for(let i=0;i<300;i++){
  const a={day:80+i%30,minute:(i*13.731)%1440,at:NOW+i*.137,dayMs:P.dayMs*[.8,1,1.2][i%3]},clock={known:true,anchor:a,validUntil:Infinity};
  for(const endDay of [81,86,91,101]){
   const w=windowForDay(clock,endDay);close(w.closesAt-w.opensAt,openDuration(a),.001);
   const open=gamePosition(a,w.opensAt),end=gamePosition(a,w.closesAt);assert.equal(open.day,endDay-2);close(open.minute,705,.0002);assert.equal(end.day,endDay);close(end.minute,0,.0002);
   assert.equal(sanctumAt(clock,w.opensAt-1).open,false);assert.equal(sanctumAt(clock,w.opensAt).open,true);assert.equal(sanctumAt(clock,w.closesAt-1).open,true);assert.equal(sanctumAt(clock,w.closesAt).open,false);
  }
 }
});

test('one shared bidirectional clock crosses opening, midnight, closing and many cycles',()=>{
 const a={day:84,minute:705,at:NOW},midnight=gameInstant(a,85,0),end=gameInstant(a,86,0);
 close(end-NOW,openDuration(a),.001);assert.equal(gamePosition(a,midnight).day,85);close(gamePosition(a,midnight).minute,0,.0001);
 for(const day of [0,1,84,85,86,89,90,91,5084,5000084])for(const minute of [0,1,660,704,705,706,720,1439]){
  const at=gameInstant(a,day,minute),position=gamePosition(a,at);assert.equal(position.day,day);close(position.minute,minute,.001);
 }
 for(const cycles of [-15,-1,1,10,1000000]){const shifted={...a,day:a.day+cycles*5};if(shifted.day<0)continue;close(gameInstant(a,shifted.day,705)-NOW,cycles*CYCLE_DURATION_MS,.01);close(gameInstant(shifted,shifted.day+2,0)-shifted.at,openDuration(shifted),.001)}
 const currentAt=NOW+30*M,current=gamePosition(a,currentAt),reanchored={...current,at:currentAt};
 close(gameInstant(reanchored,86,0),end,.001);close(gameInstant(reanchored,84,705),NOW,.001);
 // Exact HH:mm inputs must not return e.g. 06:54:59.999999 after inversion.
 for(let day=81;day<=85;day++)for(let minute=0;minute<1440;minute++){const anchor={day,minute,at:NOW};assert.equal(Math.floor(gamePosition(anchor,NOW).minute),minute)}
});

test('manual correction and automatic midnight sync use the same daily profile and deadline',()=>{
 for(const [day,time] of [[104,'11:44'],[104,'11:45'],[104,'14:30'],[105,'06:55'],[106,'00:00']]){
  const s=state(day),u=manual(day,time),c=effectiveClock(s,u,NOW),event=sanctumAt(c,NOW);
  assert.equal(timeText(event.minute),time);assert.equal(event.day,day);
  close(event.closesAt-event.opensAt,openDuration(c.anchor),.001);close(c.nextMidnightAt,gameInstant(u.anchor,day+1,0),.001);
  const corrected=correctClock(u,s.gameClock,{day,time,requestId:uuid},NOW+30000).user;
  const latest=effectiveClock(state(day,NOW+30000),corrected,NOW+30000),w=windowForDay(latest,event.closeDay);close(w.closesAt-w.opensAt,openDuration(latest.anchor),.001);
 }
 let c=observeGameDay(null,{day:104,sourceAt:NOW,sessionId:'a'},'online',NOW).clock;
 c=observeGameDay(c,{day:105,sourceAt:NOW+5000,sessionId:'a'},'online',NOW+5000).clock;
 const clock=effectiveClock({...state(105,NOW+5000),gameClock:c},{},NOW+5000),w=windowForDay(clock,106);
 close(w.closesAt-w.opensAt,openDuration(clock.anchor),.001);assert.equal(clock.anchor.source,'midnight');close(gamePosition(clock.anchor,gameInstant(clock.anchor,106,0)).minute,0,.001);
});

test('stopped servers do not consume game time or publish progressing event estimates',()=>{
 const s=state(104),u=manual(104,'12:00'),active=effectiveClock(s,u,NOW);assert.equal(sanctumAt(active,NOW).open,true);
 const stopped=observeGameDay(s.gameClock,null,'offline',NOW+M).clock;
 const unavailable={...s,uiStatus:'offline',gameClock:stopped};assert.equal(effectiveClock(unavailable,u,NOW+10*M).known,false);assert.equal(sanctumAt(effectiveClock(unavailable,u,NOW+10*M),NOW+10*M).known,false);assert.equal(stopped.lastNormalAt,NOW);
 const recoveredAt=NOW+20*M,recovered=observeGameDay(stopped,{day:104,sourceAt:recoveredAt,sessionId:'b'},'online',recoveredAt).clock,recoveryState={...state(104,recoveredAt),gameClock:recovered};
 assert.equal(effectiveClock(recoveryState,u,recoveredAt).known,false,'must not add downtime to the old anchor');
 const fresh=correctClock(u,recovered,{day:104,time:'12:00'},recoveredAt).user,clock=effectiveClock(recoveryState,fresh,recoveredAt),w=windowForDay(clock,106);
 assert.equal(timeText(clock.minute),'12:00');close(w.closesAt-w.opensAt,openDuration(clock.anchor),.001);
});
test('60/15/5 second polling uses REAL boundary distance and keeps overdue boundary pinned',()=>{
 const end=NOW+10*M,model={known:true,nextMidnightAt:end};
 assert.equal(pollInterval(model,NOW),60000);assert.equal(pollInterval(model,end-5*M),15000);assert.equal(pollInterval(model,end-M),5000);assert.equal(pollInterval(model,end+5*M),5000);assert.equal(pollInterval(model,end+5*M+1),60000);
 assert.equal(nextPollAt(model,end-5*M-10000,end-5*M-10000),end-5*M);
 const anchor=manual(104,'23:59'),s=state();let clock=effectiveClock(s,anchor,NOW);const predicted=clock.nextMidnightAt;
 s.lastSuccessAt=predicted+10000;s.gameClock.observation.sourceAt=predicted+10000;
 clock=effectiveClock(s,anchor,predicted+10000);assert.equal(clock.nextMidnightAt,predicted);assert.equal(pollInterval(clock,predicted+10000),5000);
 s.lastSuccessAt=predicted+5*M+1;s.gameClock.observation.sourceAt=s.lastSuccessAt;assert.equal(effectiveClock(s,anchor,s.lastSuccessAt).reason,'prediction_overdue');
});
test('the first midnight synchronizes phase and retains the reference rate until a full day is observed',()=>{
 let c=observeGameDay(null,{day:104,sourceAt:NOW,sessionId:'a'},'online',NOW).clock;
 const result=observeGameDay(c,{day:105,sourceAt:NOW+5000,sessionId:'a'},'online',NOW+5000),r=result.records[0];
 assert.equal(r.data.estimatedAt,NOW+2500);assert.equal(r.data.beforeFetchedAt,NOW);assert.equal(r.data.afterFetchedAt,NOW+5000);assert.equal(result.clock.anchor.at,NOW+2500);assert.equal(result.clock.anchor.uncertaintyMs,2500);assert.equal(result.clock.lastSyncAt,NOW+5000);
 const s={...state(105,NOW+5000),gameClock:result.clock},model=effectiveClock(s,{},NOW+5000);assert.equal(pollInterval(model,NOW+5000),60000);assert.equal(model.params.dayMs,P.dayMs);assert.equal(result.clock.dayMs,undefined);
 assert.equal(observeGameDay(result.clock,{day:105,sourceAt:NOW+5000,sessionId:'a'},'online',NOW+10000).records.length,0);
 const fallback=observeGameDay(c,{day:105,sourceAt:NOW+2000,sourceTrusted:false,sessionId:'a'},'online',NOW+5000);assert.equal(fallback.clock.anchor.at,NOW+2500);
});
test('API failures suspend a clock; confirmed outages, session changes, skipped days and rollback require resynchronization',()=>{
 const original=state(),u=manual();assert.equal(effectiveClock(original,u,NOW).known,true);
 const missing=observeGameDay(original.gameClock,null,'unknown',NOW+M);assert.equal(effectiveClock({...original,gameClock:missing.clock},u,NOW+M).known,false);assert.equal(missing.clock.lastNormalAt,NOW);
 const recovery=observeGameDay(missing.clock,{day:104,sourceAt:NOW+2*M,sessionId:'session-a'},'online',NOW+2*M);assert.equal(effectiveClock({...state(104,NOW+2*M),gameClock:recovery.clock},u,NOW+2*M).known,true);
 const next=observeGameDay(recovery.clock,{day:105,sourceAt:NOW+3*M,sessionId:'session-a'},'online',NOW+3*M);assert.equal(effectiveClock({...state(105,NOW+3*M),gameClock:next.clock},u,NOW+3*M).known,true);
 const rollback=observeGameDay(original.gameClock,{day:100,sourceAt:NOW+M,sessionId:'session-a'},'online',NOW+M);assert.equal(rollback.clock.era,1);assert.equal(rollback.clock.anchor,null);
 assert.equal(observeGameDay(original.gameClock,{day:104,sourceAt:NOW+M,sessionId:'different'},'online',NOW+M).clock.epoch,1);
 assert.equal(observeGameDay(original.gameClock,{day:109,sourceAt:NOW+M,sessionId:'session-a'},'online',NOW+M).clock.anchor,null);
 assert.equal(effectiveClock(original,u,NOW+CLOCK_FRESH+1).known,false);
});

test('a short API interruption preserves midnight and resumes only on fresh source data',()=>{
 let c=observeGameDay(null,{day:103,sourceAt:NOW,sessionId:'a'},'online',NOW).clock;
 c=observeGameDay(c,{day:104,sourceAt:NOW+M,sessionId:'a'},'online',NOW+M).clock;
 const anchor={...c.anchor},epoch=c.epoch,lastNormalAt=c.lastNormalAt;
 const gap=observeGameDay(c,null,'unknown',NOW+2*M);
 assert.equal(gap.clock.available,false);assert.deepEqual(gap.clock.anchor,anchor);assert.equal(gap.clock.epoch,epoch);
 assert.equal(gap.clock.lastNormalAt,lastNormalAt);assert.equal(gap.records[0].kind,'fetch_gap');
 assert.equal(effectiveClock({...state(104,NOW+2*M),gameClock:gap.clock},{},NOW+2*M).known,false);
 const cached=observeGameDay(gap.clock,{day:104,sourceAt:NOW+M,sessionId:'a'},'online',NOW+2*M+5000);
 assert.equal(cached.clock.available,false);assert.equal(cached.clock.observation.fetchedAt,NOW+M);
 const fresh=observeGameDay(cached.clock,{day:104,sourceAt:NOW+3*M,sessionId:'a'},'online',NOW+3*M);
 assert.equal(fresh.clock.available,true);assert.deepEqual(fresh.clock.anchor,anchor);assert.equal(fresh.clock.epoch,epoch);
 assert.equal(fresh.clock.suspendedAt,undefined);assert.equal(fresh.records[0].kind,'fetch_recovered');
 assert.equal(effectiveClock({...state(104,NOW+3*M),gameClock:fresh.clock},{},NOW+3*M).known,true);
 assert.equal(c.available,true,'must not mutate the previous persisted state');
});

test('midnight during a temporary API gap still synchronizes from the actual observation bracket',()=>{
 let c=observeGameDay(null,{day:103,sourceAt:NOW,sessionId:'a'},'online',NOW).clock;
 c=observeGameDay(c,null,'unknown',NOW+M).clock;
 const resumed=observeGameDay(c,{day:104,sourceAt:NOW+2*M,sessionId:'a'},'online',NOW+2*M);
 assert.equal(resumed.clock.anchor.day,104);assert.equal(resumed.clock.anchor.minute,0);
 assert.equal(resumed.clock.anchor.at,NOW+M);assert.equal(resumed.clock.anchor.uncertaintyMs,M);
 assert.equal(resumed.clock.epoch,0);assert.equal(resumed.records.filter(r=>r.kind==='day_change').length,1);
 assert.equal(effectiveClock({...state(104,NOW+2*M),gameClock:resumed.clock},{},NOW+2*M).known,true);
});

test('repeated API errors cannot extend the resumption window or resume across a restarted session',()=>{
 const original=state(),u=manual();
 let c=observeGameDay(original.gameClock,null,'unknown',NOW+M).clock;
 for(let i=2;i<=6;i++)c=observeGameDay(c,null,'unknown',NOW+i*M).clock;
 assert.equal(c.observation.fetchedAt,NOW);assert.equal(c.lastNormalAt,NOW);
 const expired=observeGameDay(c,{day:104,sourceAt:NOW+7*M,sessionId:'session-a'},'online',NOW+7*M).clock;
 assert.equal(expired.anchor,null);assert.notEqual(expired.epoch,u.anchor.epoch);
 assert.equal(effectiveClock({...state(104,NOW+7*M),gameClock:expired},u,NOW+7*M).known,false);
 const restarted=observeGameDay(observeGameDay(original.gameClock,null,'unknown',NOW+M).clock,
  {day:104,sourceAt:NOW+2*M,sessionId:'new-session'},'online',NOW+2*M).clock;
 assert.equal(effectiveClock({...state(104,NOW+2*M),gameClock:restarted},u,NOW+2*M).known,false);
 const unverifiable=observeGameDay(observeGameDay(original.gameClock,null,'unknown',NOW+M).clock,
  {day:104,sourceAt:NOW+2*M},'online',NOW+2*M).clock;
 assert.equal(effectiveClock({...state(104,NOW+2*M),gameClock:unverifiable},u,NOW+2*M).known,false);
});

test('confirmed offline while the API is suspended invalidates its anchor and never adds downtime',()=>{
 const s=state(),u=manual(104,'12:00');
 const gap=observeGameDay(s.gameClock,null,'unknown',NOW+M).clock;
 const stopped=observeGameDay(gap,null,'offline',NOW+2*M).clock;
 assert.equal(stopped.observation,null);assert.equal(stopped.anchor,null);
 assert.notEqual(stopped.epoch,u.anchor.epoch);
 const resumed=observeGameDay(stopped,{day:104,sourceAt:NOW+3*M,sessionId:'session-a'},'online',NOW+3*M).clock;
 assert.equal(effectiveClock({...state(104,NOW+3*M),gameClock:resumed},u,NOW+3*M).known,false);
});

test('stale API samples suspend without discarding the last normal day or recording duplicate failures',()=>{
 const s=state(),u=manual();
 const gap=observeGameDay(s.gameClock,{day:104,sourceAt:NOW-10*M,sessionId:'session-a'},'online',NOW+M);
 assert.equal(gap.clock.available,false);assert.deepEqual(gap.clock.observation,s.gameClock.observation);
 const again=observeGameDay(gap.clock,null,'unknown',NOW+2*M);
 assert.equal(again.records.length,0);assert.equal(again.clock.suspendedAt,NOW+M);
 assert.equal(effectiveClock({...state(104,NOW+2*M),gameClock:again.clock},u,NOW+2*M).known,false);
});
test('legacy learned/manual rate settings cannot change fixed table; newer midnight wins over manual',()=>{
 const u={...manual(104,'14:30'),params:{dayMs:1,daySpeed:100,autoCorrect:false},durationMs:1,events:[]},s=state();
 assert.equal(effectiveClock(s,u,NOW).params.dayMs,P.dayMs);assert.equal(timeText(effectiveClock(s,u,NOW).minute),'14:30');
 s.gameClock.anchor={day:105,minute:0,at:NOW+M,epoch:0};s.gameClock.observation={day:105,sourceAt:NOW+M};s.lastSuccessAt=NOW+M;assert.equal(effectiveClock(s,u,NOW+M).anchor.source,undefined);assert.equal(effectiveClock(s,u,NOW+M).day,105);
});
test('simple card fields, generic maps omit clock, Japanese schedules show date changes and unknown is 取得中',()=>{
 const server={number:'6564',name:'NA-PVE-Dragontopia6564',map:'Dragontopia_WP',status:'online',lastSuccessAt:NOW,sourceUpdatedAt:NOW,metricsCurrent:true,data:{players:51,capacity:100,day:104},clock:effectiveClock(state(),manual(),NOW)};
 const v=serverCardValues(server,NOW);assert.equal(v.title,'Dragontopia 6564');assert.equal(v.time,'00:00');assert.equal(v.countdown,countdownText(secondsAtMinute(705)*1000));assert.equal(v.sanctumState,'閉鎖中');assert.equal(v.players,'51');
 const markup=cardMarkup(server);assert.doesNotMatch(markup,/Ping|稼働率|バージョン|リージョン|空き|転送|周期|計測/);assert.match(markup,/エレメント・サンクタム/);
 const generic={...server,map:'FutureMap_WP'};assert.doesNotMatch(cardMarkup(generic),/ゲーム内|サンクタム|data-action="clock"/);assert.equal(serverCardValues(generic,NOW).dragon,false);
 assert.equal(serverCardValues({...server,status:'unknown'},NOW).statusLabel,'取得中');assert.equal(serverCardValues({...server,clock:{known:false}},NOW).countdown,'—:—:—');assert.equal(serverCardValues(server,NOW+CLOCK_FRESH+1).time,'—:—');
 assert.match(scheduleText(Date.parse('2027-01-01T00:00:00+09:00'),Date.parse('2026-12-31T23:00:00+09:00')),/01\/01/);
 const html=readFileSync('index.html','utf8');assert.match(html,/<strong>サーバー情報<\/strong><small>公式サーバーの稼働状況を確認<\/small>/);assert.doesNotMatch(html,/id="monitorDiscord"/);assert.match(html,/grid-auto-rows:1fr/);
});

test('card shows three consecutive opening/closing pairs and advances them together at closing',()=>{
 const anchor={day:104,minute:0,at:NOW,dayMs:P.dayMs*.8},clock={known:true,anchor,validUntil:Infinity};
 for(const [at,firstCloseDay] of [[NOW,106],[gameInstant(anchor,104,705),106],[gameInstant(anchor,105,720),106],[gameInstant(anchor,106,0),111]]){
  const server={number:'6564',map:'Dragontopia_WP',status:'online',lastSuccessAt:at,sourceUpdatedAt:at,data:{players:51,capacity:100},clock},values=serverCardValues(server,at);
  for(const [index,suffix] of ['', 'Next','AfterNext'].entries()){
   const closeDay=firstCloseDay+5*index;
   assert.equal(values['opensAt'+suffix],scheduleText(gameInstant(anchor,closeDay-2,705),at));
   assert.equal(values['closesAt'+suffix],scheduleText(gameInstant(anchor,closeDay,0),at));
  }
  const event=sanctumAt(clock,at);assert.equal(values.countdown,countdownText(event.nextAt-at));
 }
 const markup=cardMarkup({number:'6564',map:'Dragontopia_WP'});
 assert.equal([...markup.matchAll(/data-value="countdown"/g)].length,1);
 assert.equal([...markup.matchAll(/data-value="(?:opensAt|closesAt)(?:Next|AfterNext)?"/g)].length,6);
});

test('future schedules follow manual phase and server rate changes without adding countdowns',()=>{
 const anchor={day:104,minute:0,at:NOW,dayMs:P.dayMs},server={number:'6564',map:'Dragontopia_WP',status:'online',lastSuccessAt:NOW,sourceUpdatedAt:NOW,clock:{known:true,anchor,validUntil:Infinity}};
 const before=serverCardValues(server,NOW),shifted=serverCardValues({...server,clock:{...server.clock,anchor:{...anchor,at:NOW+M}}},NOW),slower=serverCardValues({...server,clock:{...server.clock,anchor:{...anchor,dayMs:P.dayMs*1.2}}},NOW);
 for(const suffix of ['Next','AfterNext']){
  assert.notEqual(before['opensAt'+suffix],shifted['opensAt'+suffix]);assert.notEqual(before['closesAt'+suffix],shifted['closesAt'+suffix]);
  assert.notEqual(before['opensAt'+suffix],slower['opensAt'+suffix]);assert.notEqual(before['closesAt'+suffix],slower['closesAt'+suffix]);
 }
});

test('unknown, stale and offline clocks never expose future schedules; other maps have no extra rows',()=>{
 const clock={known:true,anchor:{day:104,minute:0,at:NOW},validUntil:Infinity},server={number:'6564',map:'Dragontopia_WP',status:'online',lastSuccessAt:NOW,sourceUpdatedAt:NOW,clock};
 for(const change of [{clock:{known:false}},{status:'offline'},{lastSuccessAt:NOW-CLOCK_FRESH-1},{metricsCurrent:false}]){
  const values=serverCardValues({...server,...change},NOW);
  for(const key of ['opensAt','closesAt','opensAtNext','closesAtNext','opensAtAfterNext','closesAtAfterNext'])assert.equal(values[key],'—');
 }
 assert.doesNotMatch(cardMarkup({...server,map:'TheIsland_WP'}),/opensAt|closesAt|countdown/);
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
 assert.equal((await call(env,'clock-settings',{number:'6564'})).body.params,undefined);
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

test('fractional timestamps survive D1/JSON and use existing notification delivery without rounding the window',async t=>{
 const env=await seeded(t),owner=await monitorHash(token);env.DB.sql.prepare('INSERT INTO subscribers(id,endpoint,subscription,updated_at,sync_revision) VALUES(?,?,?,?,?)').run(owner,'https://push.example.test','{}',NOW,1);
 env.DB.sql.prepare('UPDATE monitor_targets SET state_json=? WHERE number=?').run(JSON.stringify(state(105)),'6564');
 assert.equal((await call(env,'clock-correct',{number:'6564',revision:0,requestId:uuid,day:105,time:'23:59'})).status,200);
 await call(env,'sanctum-preferences',{number:'6564',flags:{close0:true}});
 const alert=sql(env,"SELECT * FROM alerts WHERE category='sanctum' AND cancelled_at IS NULL ORDER BY due_at LIMIT 1"),w=sql(env,'SELECT * FROM monitor_watches WHERE owner=?',owner),target=sql(env,'SELECT * FROM monitor_targets WHERE number=?','6564');
 assert.equal(Number.isInteger(alert.due_at),false);
 const clock=effectiveClock(JSON.parse(target.state_json),JSON.parse(w.clock_json),NOW),window=windowForDay(clock,106);close(window.closesAt-window.opensAt,openDuration(clock.anchor),.001);assert.equal(alert.due_at,window.closesAt);
 const context={...alert,monitor_clock_json:w.clock_json,monitor_prefs_json:w.sanctum_prefs_json,monitor_info_json:target.info_json,monitor_state_json:target.state_json};assert.equal(sanctumDeliveryAllowed(context,Math.ceil(alert.due_at)),true);
 let sent=0;const send=async()=>{sent++;return 201};await runScheduled(env,{clock:()=>Math.ceil(alert.due_at),send});await runScheduled(env,{clock:()=>Math.ceil(alert.due_at)+1000,send});assert.equal(sent,1);
});
test('Worker day change writes its bracket once and starts an automatic phase without manual input',async t=>{
 const env=await seeded(t);await runMonitor(env,{clock:()=>NOW+M,fetcher:async()=>Response.json([row('6564',{DayTime:'105',LastUpdated:NOW+M}),row('7777')])});
 const s=(await call(env,'list',{},NOW+M)).body.items[0];assert.equal(s.clock.known,true);assert.equal(sanctumAt(s.clock,NOW+M).open,true);
 const record=sql(env,"SELECT * FROM monitor_clock_history WHERE kind='day_change'"),body=JSON.parse(record.data_json);assert.equal(body.estimatedAt,NOW+M/2);assert.equal(body.beforeFetchedAt,NOW);assert.equal(body.afterFetchedAt,NOW+M);
 await runMonitor(env,{clock:()=>NOW+2*M,fetcher:async()=>Response.json([row('6564',{DayTime:'105',LastUpdated:NOW+2*M}),row('7777')])});assert.equal(sql(env,"SELECT count(*) AS n FROM monitor_clock_history WHERE kind='day_change'").n,1);
});

test('Worker persists server-specific day speed and reschedules the existing notification IDs',async t=>{
 const env=await seeded(t),owner=await monitorHash(token);
 env.DB.sql.prepare('INSERT INTO subscribers(id,endpoint,subscription,updated_at,sync_revision) VALUES(?,?,?,?,?)').run(owner,'https://push.example.test','{}',NOW,1);
 await call(env,'clock-correct',{number:'6564',revision:0,requestId:uuid,day:104,time:'11:45'});
 await call(env,'sanctum-preferences',{number:'6564',flags:{close0:true}});
 const oldAlert=sql(env,"SELECT * FROM alerts WHERE category='sanctum' AND event_kind='close0' AND cancelled_at IS NULL ORDER BY due_at LIMIT 1"),s=state();
 s.gameClock.anchor={day:104,minute:0,at:NOW-90*M+M/2,epoch:0,source:'midnight',uncertaintyMs:2500};
 env.DB.sql.prepare('UPDATE monitor_targets SET state_json=? WHERE number=?').run(JSON.stringify(s),'6564');
 await runMonitor(env,{clock:()=>NOW+M,fetcher:async()=>Response.json([row('6564',{DayTime:'105',LastUpdated:NOW+M}),row('7777')])});
 const server=(await call(env,'list',{},NOW+M)).body.items[0],window=windowForDay(server.clock,106),alert=sql(env,'SELECT * FROM alerts WHERE id=?',oldAlert.id);
 close(server.clock.params.dayMs,90*M);assert.equal(server.clock.params.source,'observed');assert.equal(server.clock.anchor.source,'midnight');
 assert.equal(alert.id,oldAlert.id);assert.notEqual(alert.due_at,oldAlert.due_at);close(alert.due_at,window.closesAt);
 assert.equal(JSON.parse(sql(env,'SELECT state_json FROM monitor_targets WHERE number=?','6564').state_json).gameClock.rate.samples.length,1);
 assert.equal(sql(env,"SELECT count(*) AS n FROM monitor_clock_history WHERE number='6564' AND kind='day_rate'").n,1);
});

test('Worker restores the same clock and notification plan after a short API failure, without another midnight',async t=>{
 const env=await seeded(t);
 const owner=await monitorHash(token);env.DB.sql.prepare('INSERT INTO subscribers(id,endpoint,subscription,updated_at,sync_revision) VALUES(?,?,?,?,?)').run(owner,'https://push.example.test','{}',NOW,1);
 await call(env,'clock-correct',{number:'6564',revision:0,requestId:uuid,day:104,time:'14:30'});
 await call(env,'sanctum-preferences',{number:'6564',flags:{close0:true}});
 const before=(await call(env,'list')).body.items[0];assert.equal(before.clock.known,true);
 const alert=sql(env,"SELECT id,due_at FROM alerts WHERE category='sanctum' AND cancelled_at IS NULL ORDER BY due_at LIMIT 1");assert.ok(alert);
 await runMonitor(env,{clock:()=>NOW+M,fetcher:async()=>{throw Error('temporary_network_error')}});
 const hidden=(await call(env,'list',{},NOW+M)).body.items[0];assert.equal(hidden.clock.known,false);
 assert.equal(sql(env,'SELECT cancelled_at FROM alerts WHERE id=?',alert.id).cancelled_at,NOW+M);
 await runMonitor(env,{clock:()=>NOW+2*M,fetcher:async()=>Response.json([row('6564',{LastUpdated:NOW+2*M}),row('7777',{LastUpdated:NOW+2*M})])});
 const after=(await call(env,'list',{},NOW+2*M)).body.items[0];assert.equal(after.clock.known,true);
 assert.deepEqual(after.clock.anchor,before.clock.anchor);assert.equal(after.clock.epoch,before.clock.epoch);
 assert.equal(sql(env,"SELECT count(*) AS n FROM monitor_clock_history WHERE kind='day_change'").n,0);
 assert.equal(sql(env,'SELECT cancelled_at FROM alerts WHERE id=?',alert.id).cancelled_at,null);
 assert.equal(sql(env,'SELECT due_at FROM alerts WHERE id=?',alert.id).due_at,alert.due_at);
});

test('Worker can automatically synchronize a day change interrupted by an API failure',async t=>{
 const env=await seeded(t);
 await runMonitor(env,{clock:()=>NOW+M,fetcher:async()=>{throw Error('temporary')}});
 await runMonitor(env,{clock:()=>NOW+2*M,fetcher:async()=>Response.json([row('6564',{LastUpdated:NOW+2*M,DayTime:'105'}),row('7777',{LastUpdated:NOW+2*M})])});
 const server=(await call(env,'list',{},NOW+2*M)).body.items[0];
 assert.equal(server.clock.known,true);assert.equal(server.clock.anchor.day,105);assert.equal(server.clock.anchor.at,NOW+M);
 assert.equal(sql(env,"SELECT count(*) AS n FROM monitor_clock_history WHERE kind='day_change'").n,1);
});

test('Worker distinguishes missing official server records from failed API requests and clears confirmed downtime',async t=>{
 const env=await seeded(t);
 await call(env,'clock-correct',{number:'6564',revision:0,requestId:uuid,day:104,time:'14:30'});
 for(let i=1;i<=3;i++){
  await runMonitor(env,{clock:()=>NOW+i*M,fetcher:async()=>Response.json([row('7777',{LastUpdated:NOW+i*M}),row('8888',{LastUpdated:NOW+i*M})])});
  const saved=JSON.parse(sql(env,"SELECT state_json FROM monitor_targets WHERE number='6564'").state_json);
  assert.equal(saved.gameClock.epoch,i<3?0:1);
  assert.equal(saved.uiStatus,i<3?'checking':'offline');
 }
 for(let i=4;i<=5;i++)await runMonitor(env,{clock:()=>NOW+i*M,fetcher:async()=>Response.json([row('6564',{LastUpdated:NOW+i*M}),row('7777',{LastUpdated:NOW+i*M})])});
 const server=(await call(env,'list',{},NOW+5*M)).body.items[0];assert.equal(server.status,'online');assert.equal(server.clock.known,false);
 const record=sql(env,"SELECT kind FROM monitor_clock_history WHERE kind='offline'");assert.equal(record.kind,'offline');
});
test('advertised day disagreement is retained as one audit event and suppresses predictions',async t=>{
 const env=await seeded(t);await call(env,'clock-correct',{number:'6564',revision:0,requestId:uuid,day:200,time:'12:00'});
 for(let i=1;i<=2;i++)await runMonitor(env,{clock:()=>NOW+i*M,fetcher:async()=>Response.json([row('6564',{LastUpdated:NOW+i*M}),row('7777')])});
 const s=(await call(env,'list',{},NOW+2*M)).body.items[0];assert.equal(s.clock.known,false);assert.equal(s.clock.reason,'day_mismatch');assert.equal(sql(env,"SELECT count(*) AS n FROM monitor_clock_history WHERE kind='day_mismatch'").n,1);
});
test('actual timestamps are explicitly JST, invalid observations are rejected and all ten flags remain distinct',()=>{
 assert.equal(parseJstDateTime('2026-12-17T23:00'),Date.parse('2026-12-17T14:00:00Z'));assert.equal(parseJstDateTime('2026-12-17T23:00:00'),Date.parse('2026-12-17T14:00:00Z'));assert.throws(()=>parseJstDateTime('invalid'));
 const flags=validateSanctumPrefs({open60:true,close60:true});assert.equal(Object.keys(flags).length,10);assert.equal(flags.open60,true);assert.equal(flags.close60,true);assert.throws(()=>validateSanctumPrefs({open0:1}));
 assert.throws(()=>correctClock({},state().gameClock,{day:104,time:'25:00'},NOW));
});
test('cached day snapshots keep the last fetch bracket separate from the last source timestamp',()=>{
 let c=observeGameDay(null,{day:104,sourceAt:NOW,sessionId:'a'},'online',NOW).clock;
 c=observeGameDay(c,{day:104,sourceAt:NOW,sessionId:'a'},'online',NOW+M).clock;
 const result=observeGameDay(c,{day:105,sourceAt:NOW+1.5*M,sessionId:'a'},'online',NOW+2*M),record=result.records.find(r=>r.kind==='day_change');
 assert.equal(record.data.beforeFetchedAt,NOW+M);assert.equal(record.data.beforeSourceAt,NOW);assert.equal(record.data.fetchedMidpoint,NOW+1.5*M);assert.equal(record.data.estimatedAt,NOW+.75*M);assert.equal(record.data.sourceMidpoint,NOW+.75*M);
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
 assert.equal((await call(env,'clock-correct',{number:'6564',revision:0,requestId:uuid,reset:true})).status,409);
});
