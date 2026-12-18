import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {D1} from './d1.mjs';
import {MonitorPoller} from '../monitor-poller.js';
import {runMonitor,monitorSchedule,dispatchMonitor} from '../server-monitor.js';
import {correctClock,CLOCK_DEFAULTS,gameInstant} from '../sanctum-clock.js';
const NOW=1797523200000,M=60000;
const row=(number='6564',extra={})=>({Name:'NA-PVE-Dragontopia'+number,MapName:'Dragontopia_WP',IsOfficial:1,LastUpdated:NOW,DayTime:'104',NumPlayers:51,MaxPlayers:100,SessionID:'a',...extra});
const readState=env=>JSON.parse(env.DB.sql.prepare("SELECT state_json FROM monitor_targets WHERE number='6564'").get().state_json);
async function setup(t){
 const env={DB:new D1()};t.after(()=>env.DB.close());
 for(const [number,map] of [['6564','Dragontopia_WP'],['7777','FutureMap_WP']]){env.DB.sql.prepare('INSERT INTO monitor_targets(number,name,info_json,created_at) VALUES(?,?,?,?)').run(number,'NA-PVE-'+map+number,JSON.stringify({number,map}),NOW);env.DB.sql.prepare('INSERT INTO monitor_watches(owner,number,position,prefs_json,created_at,updated_at) VALUES(?,?,?,?,?,?)').run('a'.repeat(64),number,0,'{}',NOW,NOW)}
 await runMonitor(env,{clock:()=>NOW,fetcher:async()=>Response.json([row(),row('7777',{MapName:'FutureMap_WP'})])});return env;
}
function setManual(env,at,time){env.DB.sql.prepare('UPDATE monitor_watches SET clock_json=? WHERE number=?').run(JSON.stringify(correctClock({},readState(env).gameClock,{day:104,time},at).user),'6564')}
test('shared scheduler polls only due servers at 60/15/5 seconds, reschedules manual correction and returns to 60 after midnight',async t=>{
 const env=await setup(t);let count=0,day=104,at=NOW;
 const fetcher=async()=>{count++;return Response.json([row('6564',{LastUpdated:at,DayTime:String(day)}),row('7777',{MapName:'FutureMap_WP',LastUpdated:at})])};
 await runMonitor(env,{adaptive:true,clock:()=>NOW+5000,fetcher});assert.equal(count,0);
 setManual(env,NOW,'23:59');const schedule=await monitorSchedule(env,NOW);assert.equal(schedule.targets.find(t=>t.number==='6564').dueAt,NOW+5000);assert.equal(schedule.targets.find(t=>t.number==='7777').dueAt,NOW+M);
 at=NOW+5000;await Promise.all([runMonitor(env,{adaptive:true,clock:()=>at,fetcher}),runMonitor(env,{adaptive:true,clock:()=>at,fetcher})]);assert.equal(count,1);assert.equal(readState(env).pollAt,at);
 day=105;at=NOW+10000;await runMonitor(env,{adaptive:true,clock:()=>at,fetcher});assert.equal(count,2);
 const after=await monitorSchedule(env,at);assert.equal(after.targets.find(t=>t.number==='6564').dueAt,at+M);
 const saved=env.DB.sql.prepare("SELECT data_json FROM monitor_clock_history WHERE kind='day_change'").get();assert.equal(JSON.parse(saved.data_json).estimatedAt,NOW+7500);
 const generic=JSON.parse(env.DB.sql.prepare("SELECT state_json FROM monitor_targets WHERE number='7777'").get().state_json);assert.equal(generic.pollAt,NOW);assert.equal(generic.gameClock,undefined);
});
test('429 backoff is shared, cannot turn into offline and cannot be bypassed by another client',async t=>{
 const env=await setup(t);setManual(env,NOW,'23:59');let count=0;
 const fetcher=async()=>{count++;return Response.json({}, {status:429,headers:{'retry-after':'120'}})};
 await runMonitor(env,{adaptive:true,clock:()=>NOW+5000,fetcher});const state=readState(env);assert.equal(state.uiStatus,'unknown');assert.notEqual(state.confirmedStatus,'offline');
 await runMonitor(env,{adaptive:true,clock:()=>NOW+10000,fetcher});assert.equal(count,1);assert.ok((await monitorSchedule(env,NOW+10000)).nextAt>=NOW+125000);
});
test('a new source day overrides an earlier manual correction even when its source midpoint is older',async t=>{
 const env=await setup(t);setManual(env,NOW+30000,'23:59');
 await runMonitor(env,{adaptive:true,clock:()=>NOW+60000,fetcher:async()=>Response.json([row('6564',{LastUpdated:NOW+40000,DayTime:'105'}),row('7777',{MapName:'FutureMap_WP',LastUpdated:NOW+60000})])});
 const {effectiveClock}=await import('../sanctum-clock.js');const s=readState(env),u=JSON.parse(env.DB.sql.prepare("SELECT clock_json FROM monitor_watches WHERE number='6564'").get().clock_json),c=effectiveClock(s,u,NOW+60000);
 assert.equal(c.anchor.source,'midnight');assert.equal(c.anchor.at,NOW+20000);assert.equal(c.anchor.syncedAt,NOW+60000);assert.equal(c.day,105);
});
test('Durable Object merges concurrent wakes, persists recovery lease, arms next poll and survives alarm replay',async t=>{
 const env=await setup(t),values=new Map();let alarm=null,calls=0,release,started;const ready=new Promise(r=>{started=r});
 t.mock.method(Date,'now',()=>NOW);
 const storage={get:async k=>values.get(k),put:async(k,v)=>values.set(k,v),delete:async k=>values.delete(k),setAlarm:async n=>{alarm=n},deleteAlarm:async()=>{alarm=null}};
 env.MONITOR_WEBHOOK_KEY='ephemeral';env.MONITOR_SELF={fetch:async()=>{calls++;started();await new Promise(r=>{release=r});return Response.json({ok:true})}};
 const object=new MonitorPoller({storage},env),a=object.fetch(new Request('https://internal/wake',{method:'POST'})),b=object.alarm();
 await ready;assert.equal(calls,1);release();await Promise.all([a,b]);assert.equal(alarm,NOW+M);assert.equal(values.has('flight'),false);
 values.set('flight',{until:NOW+30000});await new MonitorPoller({storage},env).alarm();assert.equal(calls,1);assert.equal(alarm,NOW+30000);
});
test('Cron and clients address the same singleton; failed alarms reschedule without loops',async t=>{
 let ids=[],alarm=null;
 const env={MONITOR_POLLER:{idFromName:name=>{ids.push(name);return name},get:()=>({fetch:async()=>Response.json({ok:true})})}};
 await Promise.all([dispatchMonitor(env),dispatchMonitor(env)]);assert.deepEqual(ids,['official-server-poller-v1','official-server-poller-v1']);
 const storage={get:async()=>null,put:async()=>{},delete:async()=>{},setAlarm:async at=>{alarm=at}};
 await new MonitorPoller({storage},{DB:{prepare(){throw Error('temporary')}}}).alarm();assert.ok(alarm>=Date.now()+59000);
});
test('correction UI has exactly two aligned fields and no advanced or saved-server import controls',()=>{
 const client=readFileSync('monitor-client.js','utf8'),html=readFileSync('index.html','utf8'),css=readFileSync('monitor.css','utf8');
 const form=client.slice(client.indexOf('<form id="siClockForm"'),client.indexOf('</form>',client.indexOf('<form id="siClockForm"')));
 assert.deepEqual([...form.matchAll(/<input name="([^"]+)"/g)].map(m=>m[1]),['day']);assert.match(form,/class="si-clock-field"/);assert.match(form,/clockTimeSelectMarkup\(\)/);assert.doesNotMatch(form,/<details|詳細設定|data-reset/);
 assert.doesNotMatch(client,/monitorSaved|data-import|daySpeed|dayMinutes|profileExplicit/);assert.doesNotMatch(html,/id="monitorSaved/);
 assert.match(css,/grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);assert.doesNotMatch(form,/type="time"/);assert.match(css,/height:48px/);
});
