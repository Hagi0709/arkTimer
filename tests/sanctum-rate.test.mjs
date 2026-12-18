import test from 'node:test';
import assert from 'node:assert/strict';
import {DAY_DURATION,CLOCK_DEFAULTS,MS_MINUTE as M,observeGameDay,effectiveClock,gameInstant,gamePosition,windowForDay,correctClock,pollInterval,plannedSanctumAlerts} from '../sanctum-clock.js';

const NOW=1797523200000,BASE=DAY_DURATION*1000;
const close=(a,b)=>assert.ok(Math.abs(a-b)<.002,`${a} != ${b}`);
const sample=(clock,day,at,status='online')=>observeGameDay(clock,status==='online'?{day,sourceAt:at,sessionId:'same'}:null,status,at);
const state=(clock,at)=>({uiStatus:'online',lastSuccessAt:at,sourceUpdatedAt:at,gameClock:clock});
function observeDays(durations,{interrupt=false}={}){
 let day=103,boundary=NOW,at=NOW-2500,clock=sample(null,day,at).clock;
 const records=[],snapshots=[];
 const feed=(d,t,status)=>{const result=sample(clock,d,t,status);clock=result.clock;records.push(...result.records);at=t};
 feed(++day,NOW+2500);snapshots.push(clock);
 for(const duration of durations){
  boundary+=duration;
  let missed=false;
  while(at+M<boundary-2500){
   if(interrupt&&!missed){feed(day,at+M,'unknown');missed=true}else feed(day,at+M);
  }
  feed(day,boundary-2500);feed(++day,boundary+2500);snapshots.push(clock);
 }
 return {clock,records,snapshots,at};
}

test('two real midnights learn each server independently and share one speed across all five days',()=>{
 for(const duration of [88*M,BASE,120*M]){
  const {clock,at,records}=observeDays([duration]),model=effectiveClock(state(clock,at),{},at);
  assert.equal(model.params.source,'observed');assert.equal(model.params.samples,1);
  close(model.params.dayMs,duration);close(model.anchor.dayMs,duration);
  assert.equal(records.filter(r=>r.kind==='day_rate').length,1);
  for(const day of [104,105,106,109,110])close(gameInstant(model.anchor,day+1,0)-gameInstant(model.anchor,day,0),duration);
  const window=windowForDay(model,106),start=gamePosition(model.anchor,window.opensAt),end=gamePosition(model.anchor,window.closesAt);
  assert.deepEqual(start,{day:104,minute:705});assert.deepEqual(end,{day:106,minute:0});
  close(window.closesAt-window.opensAt,(2*BASE-gameInstant({day:104,minute:0,at:0},104,705))*duration/BASE);
  assert.notEqual(window.closesAt-window.opensAt,134*M);
 }
});

test('recent five measurements use their median and repeated samples cannot relearn a day',()=>{
 const {clock,at}=observeDays([90*M,90*M,130*M,91*M,90*M,92*M]);
 const model=effectiveClock(state(clock,at),{},at);close(model.params.dayMs,91*M);assert.equal(clock.rate.samples.length,5);
 const repeated=sample(clock,clock.observation.day,at+5000);
 assert.deepEqual(repeated.clock.rate,clock.rate);assert.equal(repeated.records.filter(r=>r.kind==='day_rate').length,0);
 assert.equal(CLOCK_DEFAULTS.dayMs,BASE);
});

test('missing observations, offline, restarts and invalid day durations never become a slower server rate',()=>{
 const interrupted=observeDays([90*M],{interrupt:true});assert.equal(interrupted.clock.rate,undefined);
 const rejected=observeDays([10*M]);assert.equal(rejected.clock.rate,undefined);assert.equal(rejected.records.filter(r=>r.kind==='day_rate_rejected').length,1);
 const {clock,at}=observeDays([90*M]);
 for(const result of [sample(clock,clock.observation.day,at+M,'offline'),observeGameDay(clock,{day:clock.observation.day,sourceAt:at+M,sessionId:'restarted'},'online',at+M),sample(clock,clock.observation.day-1,at+M),sample(clock,clock.observation.day+2,at+M)]){
  assert.equal(result.clock.anchor,null);assert.equal(result.clock.rate,undefined);
 }
 const gap=sample(clock,clock.observation.day,at+M,'unknown').clock;
 assert.deepEqual(gap.rate,clock.rate);assert.equal(effectiveClock(state(gap,at+M),{},at+M).known,false);
 assert.equal(clock.available,true,'learning must not mutate the prior persisted state');
});

test('manual phase correction keeps server rate, updates schedules and polling, and ignores legacy speed settings',()=>{
 const {clock,at}=observeDays([88*M]);
 const user=correctClock({params:{dayMs:1},durationMs:1},clock,{day:105,time:'23:59'},at).user;
 const model=effectiveClock(state(clock,at),user,at),window=windowForDay(model,106);
 close(model.params.dayMs,88*M);assert.equal(model.day,105);close(model.minute,1439);
 assert.equal(pollInterval(model,at),5000);
 const next=gamePosition(model.anchor,at+1000);assert.equal(next.day,105);assert.ok(next.minute>1439);
 close(window.closesAt,model.nextMidnightAt);
 const alerts=plannedSanctumAlerts(model,{close0:true,close5:true},at);
 close(alerts.find(a=>a.kind==='close0'&&a.closeDay===106).due,window.closesAt);
 const restored=effectiveClock(JSON.parse(JSON.stringify(state(clock,at))),JSON.parse(JSON.stringify(user)),at);
 close(windowForDay(restored,106).closesAt,window.closesAt);
});

test('an updated real daily measurement changes schedules and all clients use the same server-owned rate',()=>{
 const {snapshots,at}=observeDays([90*M,100*M]),clock=snapshots.at(-1);
 const model=effectiveClock(state(clock,at),{},at);close(model.params.dayMs,95*M);
 const other=effectiveClock(state(clock,at),{params:{dayMs:1},anchor:{...clock.anchor,dayMs:1}},at);
 close(other.params.dayMs,model.params.dayMs);close(other.nextMidnightAt,model.nextMidnightAt);
 const old={...model.anchor,dayMs:90*M};assert.notEqual(windowForDay(model,111).closesAt,gameInstant(old,111,0));
});
