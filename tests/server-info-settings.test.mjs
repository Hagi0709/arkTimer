import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {D1} from './d1.mjs';
import {monitorAPI,runMonitor,monitorHash} from '../server-monitor.js';
import {clockTimeSelectMarkup,serverSettingsMarkup} from '../server-info-view.js';
import {validPrefs} from '../server-monitor-core.js';
const NOW=1797523200000,token='f'.repeat(64),number='6564';
const row={Name:'NA-PVE-Dragontopia6564',MapName:'Dragontopia_WP',IsOfficial:1,LastUpdated:NOW,DayTime:'104',NumPlayers:51,MaxPlayers:100,SessionID:'a'};
async function call(env,path,body={},at=NOW){const r=await monitorAPI(new Request('https://ark.test/api/monitor/'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token,number,...body})}),env,null,{clock:()=>at,fetcher:async()=>Response.json([row])});return {status:r.status,body:await r.json()}}
async function setup(t){const env={DB:new D1()},owner=await monitorHash(token);t.after(()=>env.DB.close());await call(env,'add');await runMonitor(env,{clock:()=>NOW,fetcher:async()=>Response.json([row])});env.DB.sql.prepare('INSERT INTO subscribers(id,endpoint,subscription,updated_at) VALUES(?,?,?,?)').run(owner,'https://push.example.test','{}',NOW);await call(env,'clock-correct',{revision:0,requestId:'11111111-1111-4111-8111-111111111111',day:104,time:'00:00'});return {env,owner}}
const watch=env=>env.DB.sql.prepare('SELECT * FROM monitor_watches WHERE number=?').get(number);

test('clock correction offers 00–23 hours and 00–59 minutes without free time input',()=>{
 const html=clockTimeSelectMarkup(),selects=[...html.matchAll(/<select name="(hour|minute)"[^>]*>([\s\S]*?)<\/select>/g)];
 assert.equal(selects.length,2);
 for(const [index,select] of selects.entries()){
  assert.match(select[0],/required/);assert.match(select[2],/<option value="" disabled selected>/);
  const values=[...select[2].matchAll(/<option value="(\d\d)">/g)].map(m=>m[1]);
  assert.deepEqual(values,Array.from({length:index?60:24},(_,n)=>String(n).padStart(2,'0')));
 }
 const client=readFileSync('monitor-client.js','utf8'),form=client.slice(client.indexOf('<form id="siClockForm"'),client.indexOf('</form>',client.indexOf('<form id="siClockForm"')));
 assert.match(form,/clockTimeSelectMarkup\(\)/);assert.doesNotMatch(form,/<input name="time"|type="time"/);assert.match(form,/novalidate/);
 assert.match(client,/form\.elements\.hour\.value=data\.time\?\.slice\(0,2\)\|\|''/);
 assert.match(client,/form\.elements\.minute\.value=data\.time\?\.slice\(3,5\)\|\|''/);
 assert.match(client,/time:form\.elements\.hour\.value\+':'\+form\.elements\.minute\.value/);
});

test('each server settings screen has one notification form and one save, without a global notification shortcut',()=>{
 for(const map of ['Dragontopia_WP','TheIsland_WP']){
  const html=serverSettingsMarkup({map,prefs:{up:true,playersThreshold:20},sanctumPrefs:{open5:true}},true,false);
  assert.equal((html.match(/<form\b/g)||[]).length,1);assert.equal((html.match(/type="submit"/g)||[]).length,1);assert.equal((html.match(/通知を保存/g)||[]).length,1);
  assert.doesNotMatch(html,/data-push|通知の許可|全体設定/);assert.match(html,/name="up" type="checkbox" checked/);assert.match(html,/value="20"/);
  assert.equal(html.includes('name="open5"'),map==='Dragontopia_WP');assert.match(html,/data-remove/);assert.match(html,/data-move="-1" disabled/);
 }
});

test('one request saves both notification groups, reschedules Sanctum and preserves prior activation times',async t=>{
 const {env,owner}=await setup(t);env.DB.sql.prepare("INSERT INTO alerts(id,subscriber_id,due_at,title,body,expires_at,category,scope_key,event_kind) VALUES(?,?,?,?,?,?,'monitor',?,'down')").run('monitor-down',owner,NOW+1000,'test','test',NOW+60000,number);
 assert.equal((await call(env,'preferences',{prefs:{up:true,playersThreshold:20,freeThreshold:3},flags:{open0:true}})).status,200);
 let w=watch(env);assert.equal(JSON.parse(w.prefs_json).up,true);assert.equal(JSON.parse(w.prefs_json).playersThreshold,20);assert.equal(JSON.parse(w.sanctum_prefs_json).flags.open0,true);
 assert.equal(env.DB.sql.prepare("SELECT cancelled_at FROM alerts WHERE id='monitor-down'").get().cancelled_at,NOW);
 assert.ok(env.DB.sql.prepare("SELECT COUNT(*) AS n FROM alerts WHERE category='sanctum' AND cancelled_at IS NULL").get().n>0);
 await call(env,'preferences',{prefs:{up:false,down:true},flags:{open0:true,close0:true}},NOW+60000);w=watch(env);const flags=JSON.parse(w.sanctum_prefs_json);assert.equal(flags.enabledAt.open0,NOW);assert.equal(flags.enabledAt.close0,NOW+60000);assert.equal(JSON.parse(w.prefs_json).down,true);
});

test('invalid inputs and failed D1 transactions leave both groups and existing schedules intact',async t=>{
 const {env}=await setup(t);await call(env,'preferences',{prefs:{up:true},flags:{open0:true}});const original=watch(env),alerts=env.DB.sql.prepare('SELECT * FROM alerts ORDER BY id').all();
 assert.equal((await call(env,'preferences',{prefs:{up:false},flags:{open0:'invalid'}})).status,400);assert.equal((await call(env,'preferences',{prefs:{playersThreshold:-1},flags:{close0:true}})).status,400);
 assert.equal(watch(env).prefs_json,original.prefs_json);assert.equal(watch(env).sanctum_prefs_json,original.sanctum_prefs_json);
 const prepare=env.DB.prepare.bind(env.DB);env.DB.prepare=query=>{const statement=prepare(query);if(query.includes('INSERT INTO alerts('))statement.run=async()=>{throw Error('simulated database failure')};return statement};
 await assert.rejects(call(env,'preferences',{prefs:{down:true},flags:{close0:true}}),/simulated database failure/);
 assert.equal(watch(env).prefs_json,original.prefs_json);assert.equal(watch(env).sanctum_prefs_json,original.sanctum_prefs_json);assert.deepEqual(env.DB.sql.prepare('SELECT * FROM alerts ORDER BY id').all(),alerts);
});

test('a concurrent edit returns conflict without applying stale notification plans or cancellations',async t=>{
 const {env,owner}=await setup(t),desiredPrefs=JSON.stringify(validPrefs({up:true})),rivalFlags=JSON.stringify({flags:{close0:true},enabledAt:{close0:NOW}});
 env.DB.sql.prepare("INSERT INTO alerts(id,subscriber_id,due_at,title,body,expires_at,category,scope_key,event_kind) VALUES(?,?,?,?,?,?,'monitor',?,'down')").run('monitor-down',owner,NOW+1000,'test','test',NOW+60000,number);
 const prepare=env.DB.prepare.bind(env.DB);let raced=false;
 env.DB.prepare=query=>{const s=prepare(query);if(query.startsWith('UPDATE monitor_watches SET prefs_json=?,sanctum_prefs_json=?')){const run=s.run.bind(s);s.run=async()=>{if(!raced){raced=true;env.DB.sql.prepare('UPDATE monitor_watches SET prefs_json=?,sanctum_prefs_json=? WHERE number=?').run(desiredPrefs,rivalFlags,number)}return run()}}return s};
 assert.equal((await call(env,'preferences',{prefs:{up:true},flags:{open0:true}})).status,409);assert.equal(watch(env).sanctum_prefs_json,rivalFlags);
 assert.equal(env.DB.sql.prepare("SELECT cancelled_at FROM alerts WHERE id='monitor-down'").get().cancelled_at,null);assert.equal(env.DB.sql.prepare("SELECT COUNT(*) AS n FROM alerts WHERE category='sanctum'").get().n,0);
});

test('base-only clients retain Sanctum selections and other maps reject irrelevant flags',async t=>{
 const {env}=await setup(t);await call(env,'preferences',{prefs:{up:true},flags:{open0:true}});const prior=watch(env).sanctum_prefs_json;
 assert.equal((await call(env,'preferences',{prefs:{down:true}})).status,200);assert.equal(watch(env).sanctum_prefs_json,prior);
 env.DB.sql.prepare('UPDATE monitor_targets SET info_json=? WHERE number=?').run(JSON.stringify({number,map:'TheIsland_WP'}),number);
 assert.equal((await call(env,'preferences',{prefs:{up:true},flags:{open0:true}})).status,400);assert.equal((await call(env,'preferences',{prefs:{up:true}})).status,200);
});
