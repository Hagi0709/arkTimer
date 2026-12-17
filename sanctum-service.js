import {CLOCK_DEFAULTS,CLOCK_FRESH,isDragontopia,serverTitle,parseGameTime,effectiveClock,sanctumAt,correctClock,validateSanctumPrefs,plannedSanctumAlerts} from './sanctum-clock.js';
const read=(text,fallback={})=>{try{return JSON.parse(text)}catch{return fallback}},q=(db,sql,...values)=>db.prepare(sql).bind(...values);
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store'}});
const hash=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),b=>b.toString(16).padStart(2,'0')).join('');
export function clockPublic(info,state,watch,now){if(!isDragontopia(info))return null;return effectiveClock(state,read(watch.clock_json),now)}
export function sanctumFlags(watch){const p=read(watch.sanctum_prefs_json);return validateSanctumPrefs(p.flags||{})}
function guardSQL(guard){return guard?{sql:` AND EXISTS(SELECT 1 FROM monitor_watches WHERE owner=? AND number=? AND ${guard.column}=?)`,values:[guard.owner,guard.number,guard.value]}:{sql:'',values:[]}}
export async function sanctumPlanStatements(env,rows,now,guard=null){
 const plans=[],scopes=[],audit=[];
 for(const w of rows){scopes.push(w.owner+'|'+w.number);const info=read(w.info_json);if(!isDragontopia(info))continue;const prefs=read(w.sanctum_prefs_json),state=read(w.state_json),user=read(w.clock_json),clock=effectiveClock(state,user,now);
  if(clock.reason==='day_mismatch'){const g=guardSQL(guard);audit.push(q(env.DB,`INSERT OR IGNORE INTO monitor_clock_history(number,id,owner,kind,at,epoch,data_json) SELECT ?,?,?,?,?,?,? WHERE 1=1${g.sql}`,w.number,w.owner+':mismatch:'+clock.epoch+':'+(user.revision||0)+':'+state.gameClock?.observation?.day,w.owner,'day_mismatch',now,clock.epoch,JSON.stringify({anchor:user.anchor??null,observed:state.gameClock?.observation??null}),...g.values))}
  for(const plan of plannedSanctumAlerts(clock,prefs.flags||{},now)){
   if(plan.due<(prefs.enabledAt?.[plan.kind]||0))continue;
   const id=await hash(`${w.owner}|sanctum|${w.number}|${plan.era}|${plan.closeDay}|${plan.kind}`),type=plan.kind.startsWith('open')?'解放':'閉鎖',offset=Number(plan.kind.replace(/\D/g,''));
   plans.push({...plan,id,owner:w.owner,number:w.number,title:'ARK Manager｜エレメント・サンクタム',body:serverTitle(info)+'：'+type+(offset?offset+'分前':'予定時刻')+'（推定）',url:'/#server-monitor='+w.number,payload:JSON.stringify({era:plan.era,epoch:plan.epoch,closeDay:plan.closeDay,kind:plan.kind})});
  }
 }
 if(!scopes.length)return [];
 const g=guardSQL(guard);
 return [...audit,
  q(env.DB,`UPDATE alerts SET cancelled_at=?,lease_until=NULL,lease_token=NULL WHERE category='sanctum' AND sent_at IS NULL AND cancelled_at IS NULL AND (subscriber_id||'|'||scope_key) IN(SELECT value FROM json_each(?)) AND id NOT IN(SELECT json_extract(value,'$.id') FROM json_each(?))${g.sql}`,now,JSON.stringify(scopes),JSON.stringify(plans),...g.values),
  q(env.DB,`INSERT INTO alerts(id,subscriber_id,due_at,title,body,expires_at,category,scope_key,event_kind,target_url,payload_json)
    SELECT json_extract(value,'$.id'),json_extract(value,'$.owner'),json_extract(value,'$.due'),json_extract(value,'$.title'),json_extract(value,'$.body'),json_extract(value,'$.expires'),'sanctum',json_extract(value,'$.number'),json_extract(value,'$.kind'),json_extract(value,'$.url'),json_extract(value,'$.payload') FROM json_each(?) WHERE EXISTS(SELECT 1 FROM subscribers WHERE id=json_extract(value,'$.owner') AND invalidated_at IS NULL)${g.sql}
    ON CONFLICT(id) DO UPDATE SET due_at=excluded.due_at,expires_at=excluded.expires_at,payload_json=excluded.payload_json,cancelled_at=NULL,failed_at=NULL,attempts=0,next_attempt_at=0,last_error=NULL,lease_until=NULL,lease_token=NULL
    WHERE alerts.sent_at IS NULL AND (alerts.due_at!=excluded.due_at OR alerts.payload_json!=excluded.payload_json OR alerts.cancelled_at IS NOT NULL)`,JSON.stringify(plans),...g.values)
 ];
}
export async function reconcileSanctum(env,now){
 const rows=(await q(env.DB,`SELECT w.*,t.name,t.info_json,t.state_json FROM monitor_watches w JOIN monitor_targets t ON t.number=w.number`).all()).results;
 const statements=await sanctumPlanStatements(env,rows,now);if(statements.length)await env.DB.batch(statements);
}
export function sanctumDeliveryAllowed(alert,now){
 if(alert.category!=='sanctum')return true;
 if(!alert.monitor_state_json||!alert.monitor_prefs_json||!isDragontopia(read(alert.monitor_info_json)))return false;
 const prefs=read(alert.monitor_prefs_json),payload=read(alert.payload_json),clock=effectiveClock(read(alert.monitor_state_json),read(alert.monitor_clock_json),now);
 return plannedSanctumAlerts(clock,prefs.flags||{},now).some(p=>p.kind===payload.kind&&p.closeDay===payload.closeDay&&p.era===payload.era&&p.epoch===payload.epoch&&p.due===alert.due_at&&p.due>=(prefs.enabledAt?.[p.kind]||0));
}
export async function sanctumAPI(path,body,env,watch,owner,now){
 if(!isDragontopia(read(watch.info_json)))return json({error:'このマップにはゲーム内時計の補正項目がありません'},400);
 const state=read(watch.state_json),current=read(watch.clock_json),number=watch.number;
 if(path==='clock-settings'){
  const model=effectiveClock(state,current,now),position=sanctumAt(model,now),minute=position.known?Math.floor(position.minute):null;
  return json({ok:true,revision:current.revision||0,day:position.day??state.data?.day??null,time:minute===null?'':String(Math.floor(minute/60)).padStart(2,'0')+':'+String(minute%60).padStart(2,'0'),params:model.params});
 }
 if(path==='sanctum-preferences'){
  let flags;try{flags=validateSanctumPrefs(body.flags)}catch(e){return json({error:e.message},400)}
  const previous=read(watch.sanctum_prefs_json),enabledAt={};for(const key of Object.keys(flags))if(flags[key])enabledAt[key]=previous.flags?.[key]?previous.enabledAt?.[key]||now:now;
  const value=JSON.stringify({flags,enabledAt}),changed={...watch,sanctum_prefs_json:value},guard={owner,number,column:'sanctum_prefs_json',value};
  const result=await env.DB.batch([q(env.DB,'UPDATE monitor_watches SET sanctum_prefs_json=?,updated_at=? WHERE owner=? AND number=? AND sanctum_prefs_json=?',value,now,owner,number,watch.sanctum_prefs_json),...await sanctumPlanStatements(env,[changed],now,guard)]);
  return result[0].meta?.changes?json({ok:true}):json({error:'設定が更新されています。開き直してください'},409);
 }
 if(path!=='clock-correct')return json({error:'not found'},404);
 if(typeof body.requestId!=='string'||!/^[-a-f0-9]{36}$/.test(body.requestId))return json({error:'補正操作を確認してください'},400);
 if(current.requestId===body.requestId)return json({ok:true});
 if(body.revision!==(current.revision||0))return json({error:'補正情報が更新されています。開き直してください'},409);
 if(body.reset!==true&&(state.uiStatus!=='online'||!state.lastSuccessAt||now-state.lastSuccessAt>CLOCK_FRESH||!state.sourceUpdatedAt||now-state.sourceUpdatedAt>CLOCK_FRESH||state.gameClock?.available===false))return json({error:'最新のサーバー情報を取得してから時刻を補正してください'},409);
 let user,events=[];
 try{
  if(body.reset===true)user={params:{...CLOCK_DEFAULTS},revision:(current.revision||0)+1,requestId:body.requestId,paramsAt:now};
  else ({user,events}=correctClock(current,state.gameClock,body,now));
 }catch(e){return json({error:e.message},400)}
 const value=JSON.stringify(user),guard={owner,number,column:'clock_json',value},changed={...watch,clock_json:value},records=[{kind:body.reset?'reset':'manual',at:now,data:{day:body.day??null,time:body.time??null,params:user.params}},...events.map(e=>({kind:e.type+'_observed',at:e.at,data:e}))];
 const statements=[q(env.DB,'UPDATE monitor_watches SET clock_json=?,updated_at=? WHERE owner=? AND number=? AND clock_json=?',value,now,owner,number,watch.clock_json)];
 for(const [i,record] of records.entries())statements.push(q(env.DB,`INSERT OR IGNORE INTO monitor_clock_history(number,id,owner,kind,at,epoch,data_json) SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM monitor_watches WHERE owner=? AND number=? AND clock_json=?)`,number,owner+':'+body.requestId+':'+i,owner,record.kind,record.at,state.gameClock?.epoch||0,JSON.stringify(record.data),owner,number,value));
 statements.push(...await sanctumPlanStatements(env,[changed],now,guard));
 const result=await env.DB.batch(statements);return result[0].meta?.changes?json({ok:true}):json({error:'補正情報が更新されています。開き直してください'},409);
}
