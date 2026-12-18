import {MINUTE,HOUR,DAY,FRESH,PERIODS,parseJSON,numeric,cleanServerName,officialInfo,officialCatalog,observationFor,advanceState,DEFAULT_PREFS,validPrefs,notificationKinds,emptyBucket,aggregatePoints,bucketStats,patterns,predictOutage} from './server-monitor-core.js';
import {isDragontopia,serverTitle,observeGameDay,sanctumAt,effectiveClock,nextPollAt} from './sanctum-clock.js';
import {clockPublic,sanctumFlags,sanctumAPI,reconcileSanctum,sanctumPreferencesValue,sanctumPlanStatements} from './sanctum-service.js';
const OFFICIAL='https://cdn2.arkdedicated.com/servers/asa/officialserverlist.json',ARK='https://arkstatus.com/api/v1';
const q=(db,sql,...values)=>db.prepare(sql).bind(...values);
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store'}});
export const monitorHash=async text=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),n=>n.toString(16).padStart(2,'0')).join('');
const limit=env=>Math.min(50,Math.max(1,Number(env.MONITOR_MAX_TARGETS)||16));
const atJST=at=>new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Tokyo',dateStyle:'short',timeStyle:'short'}).format(new Date(at));
const safeError=error=>error?.code||'upstream_unavailable';
async function control(env,key){const row=await q(env.DB,'SELECT value,updated_at FROM monitor_control WHERE key=?',key).first();return row?{...parseJSON(row.value),updatedAt:row.updated_at}:null}
async function setControl(env,key,value,now){await q(env.DB,'INSERT INTO monitor_control(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at',key,JSON.stringify(value),now).run()}
async function request(fetcher,url,options={}){
 try{
  // Workers supports manual/follow; reject redirects without forwarding credentials.
  const response=await fetcher(url,{...options,redirect:'manual',signal:AbortSignal.timeout(12000)});
  const text=await response.text();let data;try{data=JSON.parse(text)}catch{}
  const retry=numeric(data?.retry_after)??numeric(response.headers.get('retry-after'))??numeric(response.headers.get('x-ratelimit-reset-after'));
  return {ok:response.ok,status:response.status,data,retryMs:Math.max(1000,(retry??60)*1000),exhausted:response.headers.get('x-ratelimit-remaining')==='0'};
 }catch{return {ok:false,status:0,data:null,retryMs:MINUTE}}
}
export async function loadOfficial(env,{force=false,fast=false,fetcher=fetch,clock=Date.now}={}){
 const now=clock(),cached=await control(env,'catalog');
 if(!force&&cached&&now-cached.updatedAt<MINUTE)return {...cached,records:null,cached:true};
 const gate=await control(env,'official_gate');if(gate?.retryAt>now)throw Object.assign(Error('official_backoff'),{code:'official_backoff'});
 const response=await request(fetcher,OFFICIAL);
 if(!response.ok){const failures=Math.min(6,(gate?.failures||0)+1);await setControl(env,'official_gate',{failures,retryAt:now+Math.max(response.retryMs,Math.min(15*MINUTE,MINUTE*2**(failures-1))),status:response.status},now)}else if(gate?.failures)await setControl(env,'official_gate',{failures:0,retryAt:0},now);
 if(!response.ok||!Array.isArray(response.data))throw Object.assign(Error('official_fetch_failed'),{code:'official_fetch_failed'});
 if(fast&&cached&&now-cached.updatedAt<MINUTE&&response.data.length>=cached.count*.8)return {...cached,records:response.data,cached:false};
 const parsed=officialCatalog(response.data);
 if(cached?.count&&parsed.count<cached.count*.8)throw Object.assign(Error('official_list_incomplete'),{code:'official_list_incomplete'});
 const signature=await monitorHash(JSON.stringify(parsed));
 if(cached?.signature!==signature)await setControl(env,'catalog',{...parsed,signature},now);
 else await q(env.DB,'UPDATE monitor_control SET updated_at=? WHERE key=?',now,'catalog').run();
 return {...parsed,signature,updatedAt:now,records:response.data,cached:false};
}
function arkExtras(row,at){
 const rate=numeric(row.statistics?.['7_days']?.uptime_percentage??row.stats_7d?.uptime);
 return {id:row.id===undefined?null:String(row.id),at,uptime7d:rate!==null&&rate>=0&&rate<=100?rate:null,
  lastSnapshot:row.last_snapshot??null,lastUpdated:row.last_updated??null};
}
export async function loadArkBatch(env,targets,{fetcher=fetch,clock=Date.now}={}){
 if(!env.ARK_STATUS_API_KEY)return {available:false,error:'not_configured',items:new Map()};
 const now=clock(),gate=await control(env,'ark_gate');if(gate?.lastBatchAt&&now-gate.lastBatchAt<MINUTE)return {available:true,cached:true,items:new Map()};if(gate?.retryAt>now)return {available:false,error:gate.error,items:new Map()};
 await setControl(env,'ark_gate',{...gate,lastBatchAt:now},now);
 const items=new Map();
 for(let offset=0;offset<targets.length;offset+=25){
  // Free tier: <=25 exact names in one batch, at most two batches for the configured hard ceiling.
  const names=targets.slice(offset,offset+25).map(t=>t.name);
  const response=await request(fetcher,ARK+'/servers/batch',{method:'POST',headers:{'content-type':'application/json','X-API-Key':env.ARK_STATUS_API_KEY},body:JSON.stringify({names})});
  if(!response.ok||response.data?.success===false){const error=response.status===401||response.status===403?'ark_authorization_failed':response.status===429?'ark_rate_limited':'ark_fetch_failed';
   await setControl(env,'ark_gate',{retryAt:now+(response.status===401||response.status===403?HOUR:Math.max(MINUTE,response.retryMs)),error},now);
   return {available:false,error,items};
  }
  const data=response.data?.data,rows=Array.isArray(data)?data:data&&typeof data==='object'?Object.values(data).filter(x=>x&&typeof x==='object'&&!Array.isArray(x)):[];
  for(const row of rows){const name=cleanServerName(row.name||row.server_name);if(names.some(n=>cleanServerName(n)===name))items.set(name,arkExtras(row,now))}
 }
 return {available:true,error:null,items};
}
function publicTarget(target,watch,now){
 const state=parseJSON(target.state_json),info=parseJSON(target.info_json),prefs=parseJSON(watch.prefs_json,DEFAULT_PREFS);
 let status=state.uiStatus||'unknown',error=state.error||null;
 if(!state.lastSuccessAt||now-state.lastSuccessAt>FRESH){status='unknown';error=error||'monitor_stale'}
 const metricsCurrent=status==='online'||(status==='checking'&&state.candidateStatus==='online');
 const ark=state.ark&&now-state.ark.at<=10*MINUTE?state.ark:null;
 return {number:target.number,...info,status,error,lastKnownStatus:state.confirmedStatus||'unknown',data:state.data||null,metricsCurrent,
  lastSuccessAt:state.lastSuccessAt??null,lastAttemptAt:state.lastAttemptAt??null,sourceUpdatedAt:state.sourceUpdatedAt??null,
  monitorSince:state.monitorSince??target.created_at,observedOnlineSince:status==='online'?state.observedOnlineSince??null:null,
  actualUptimeSeconds:null,arkStatusId:ark?.id??state.ark?.id??null,uptime7d:ark?.uptime7d??null,
  observedRates:state.historyRates&&now-state.historyRates.through<=2*HOUR?state.historyRates:null,
  enrichment:{available:!!ark,error:state.arkError||null,lastSuccessAt:state.ark?.at??null},
  sources:['Studio Wildcard',...(ark?['ARK Status']:[])],prefs:{...prefs,discord:false,discordDown:false,discordUp:false},position:watch.position,
  clock:clockPublic(info,state,watch,now),sanctumPrefs:sanctumFlags(watch),
  updatedAt:now};
}
async function ownerWatches(env,owner){return (await q(env.DB,`SELECT w.*,t.name,t.info_json,t.state_json,t.created_at AS target_created_at FROM monitor_watches w JOIN monitor_targets t ON t.number=w.number WHERE w.owner=? ORDER BY w.position,w.created_at`,owner).all()).results}
async function ownerList(env,owner,now){
 const rows=await ownerWatches(env,owner);
 return {ok:true,items:rows.map(row=>publicTarget({...row,created_at:row.target_created_at},row,now)),arkStatusConfigured:!!env.ARK_STATUS_API_KEY,maxTargets:limit(env),serverTime:now};
}
async function history(env,number,period,now){
 const span=PERIODS[period]??DAY,start=now-span,rawStart=span>2*DAY?Math.ceil((now-2*DAY)/HOUR)*HOUR:start;
 const points=(await q(env.DB,'SELECT * FROM monitor_points WHERE number=? AND at>=? AND at<=? ORDER BY at',number,rawStart-FRESH,now).all()).results;
 const stored=span>2*DAY?(await q(env.DB,'SELECT * FROM monitor_hours WHERE number=? AND at>=? AND at<? ORDER BY at',number,Math.floor(start/HOUR)*HOUR,rawStart).all()).results.map(r=>parseJSON(r.data_json)).map(b=>{const ratio=Math.max(0,Math.min(b.at+HOUR,now)-Math.max(b.at,start))/HOUR;return Object.fromEntries(Object.entries(b).map(([key,value])=>[key,['online','offline','unknown','playerSum','playerTime','pingSum','pingTime'].includes(key)?value*ratio:value]))}):[];
 const older=[],storedByTime=new Map(stored.map(b=>[b.at,b]));
 if(span>2*DAY)for(let at=Math.floor(start/HOUR)*HOUR;at<rawStart;at+=HOUR){const b=storedByTime.get(at)||emptyBucket(at);if(!storedByTime.has(at))b.unknown=Math.min(rawStart,at+HOUR)-Math.max(start,at);older.push(b)}
 const raw=aggregatePoints(points,rawStart,now,span>2*DAY?HOUR:5*MINUTE),buckets=[...older,...raw];
 const outages=(await q(env.DB,'SELECT * FROM monitor_outages WHERE number=? AND started_at<=? AND (recovered_at IS NULL OR recovered_at>=?) ORDER BY started_at DESC',number,now,start).all()).results;
 const starts=outages.filter(o=>o.started_at>=start);
 const completed=outages.filter(o=>o.recovered_at&&!o.uncertain),durations=completed.map(o=>o.recovered_at-o.started_at),ordered=[...completed].sort((a,b)=>a.started_at-b.started_at),intervals=ordered.slice(1).map((o,i)=>o.started_at-ordered[i].started_at);
 const sum=bucketStats(buckets),trend=patterns(buckets,starts),predictionRows=(await q(env.DB,'SELECT * FROM monitor_outages WHERE number=? AND started_at>=? ORDER BY started_at',number,now-30*DAY).all()).results;
 // Explicit unknown coverage prevents an hour/day of missing observations becoming fake uptime.
 return {ok:true,number,period,start,end:now,resolution:span>2*DAY?'1時間':'5分',stats:sum,
  series:buckets.map(b=>({at:b.at,players:b.playerTime?b.playerSum/b.playerTime:null,ping:b.pingTime?b.pingSum/b.pingTime:null,min:b.playerMin,max:b.playerMax,coverage:bucketStats([b]).coverage})),
  patterns:trend,outages,downStats:{count:starts.length,averageDurationMs:durations.length?durations.reduce((a,b)=>a+b,0)/durations.length:null,
   averageIntervalMs:intervals.length?intervals.reduce((a,b)=>a+b,0)/intervals.length:null,frequencyPerDay:starts.length/(span/DAY)},prediction:predictOutage(predictionRows,now)};
}
function b64(bytes){return btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')}
function unb64(text){return Uint8Array.from(atob(text.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0))}
async function encryptionKey(env){if(!env.MONITOR_WEBHOOK_KEY)throw Error('discord_secret_missing');return crypto.subtle.importKey('raw',await crypto.subtle.digest('SHA-256',new TextEncoder().encode(env.MONITOR_WEBHOOK_KEY)),{name:'AES-GCM'},false,['encrypt','decrypt'])}
export function validWebhook(value){try{const url=new URL(value);return url.protocol==='https:'&&url.hostname==='discord.com'&&!url.search&&!url.hash&&!url.username&&!url.password&&/^\/api(?:\/v10)?\/webhooks\/\d{15,25}\/[\w-]{30,200}$/.test(url.pathname)?url.href:null}catch{return null}}
export async function sealWebhook(env,url){const iv=crypto.getRandomValues(new Uint8Array(12)),encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv},await encryptionKey(env),new TextEncoder().encode(url));return b64(iv)+'.'+b64(new Uint8Array(encrypted))}
export async function openWebhook(env,value){const [iv,body]=value.split('.');const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:unb64(iv)},await encryptionKey(env),unb64(body));const url=validWebhook(new TextDecoder().decode(plain));if(!url)throw Error('invalid_webhook');return url}
export async function dispatchMonitor(env,options={}){
 if(env.MONITOR_POLLER){const stub=env.MONITOR_POLLER.get(env.MONITOR_POLLER.idFromName('official-server-poller-v1'));const response=await stub.fetch('https://poller.internal/wake',{method:'POST'});if(!response.ok)throw Error('monitor_poller_failed');return response.json()}
 if(env.MONITOR_SELF&&env.MONITOR_WEBHOOK_KEY){
  const response=await env.MONITOR_SELF.fetch('https://monitor.internal/api/monitor/internal-run',{method:'POST',headers:{'X-Monitor-Run':await monitorHash('monitor-cron|'+env.MONITOR_WEBHOOK_KEY)}});
  if(!response.ok)throw Error('monitor_dispatch_failed');return response.json();
 }
 return runMonitor(env,options);
}
export function discordEmbed(target,now){
 // Retained for stored legacy message data; automatic Discord delivery is disabled.
 const info=parseJSON(target.info_json),s=publicTarget(target,{...target,prefs_json:'{}',position:0,discord_state:'ready'},now),d=s.data||{};
 const embed={title:serverTitle(info),color:s.status==='online'?0x55c890:s.status==='offline'?0xe66565:0x8593a4,fields:[{name:'状態',value:s.status==='online'?'ONLINE':s.status==='offline'?'OFFLINE':'取得中',inline:true},{name:'接続人数',value:s.metricsCurrent?String(d.players??'—')+' / '+String(d.capacity??'—'):'— / —',inline:true}]};
 return {embeds:[embed],allowed_mentions:{parse:[]}};
}
export async function monitorAPI(req,env,ctx,{fetcher=fetch,clock=Date.now}={}){
 if(!env.DB)return json({error:'監視データベースが未設定です'},503);
 const url=new URL(req.url),path=url.pathname.replace('/api/monitor/',''),now=clock();
 if(req.method!=='POST')return json({error:'method not allowed'},405);
 if((req.headers.get('origin')&&req.headers.get('origin')!==url.origin)||req.headers.get('sec-fetch-site')==='cross-site')return json({error:'origin mismatch'},403);
 const content=await req.text();if(new TextEncoder().encode(content).length>16000)return json({error:'too large'},413);
 let body;try{body=JSON.parse(content)}catch{return json({error:'invalid JSON'},400)}
 if(!/^[a-f0-9]{64}$/.test(body?.token||''))return json({error:'端末情報を確認できません'},400);
 const owner=await monitorHash(body.token),number=body.number;
 if(path==='initialize'){
  const key='defaults:'+owner,applied=await control(env,key);
  if(!applied){
   const already=await q(env.DB,'SELECT number FROM monitor_watches WHERE owner=? AND number=?',owner,'6564').first();
   if(!already){const result=await monitorAPI(new Request(url.origin+'/api/monitor/add',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token:body.token,number:'6564'})}),env,ctx,{fetcher,clock});if(!result.ok&&!(result.status===409&&await q(env.DB,'SELECT number FROM monitor_watches WHERE owner=? AND number=?',owner,'6564').first()))return result}
   await setControl(env,key,{applied:true},now);
  }
  return json(await ownerList(env,owner,now));
 }
 if(path==='list')return json(await ownerList(env,owner,now));
 if(path==='add'){
  if(typeof number!=='string'||!/^\d{4}$/.test(number))return json({error:'4桁のサーバー番号を入力してください'},400);
  if(await q(env.DB,'SELECT number FROM monitor_watches WHERE owner=? AND number=?',owner,number).first())return json({error:'登録済みのサーバーです'},409);
  let catalog;try{catalog=await loadOfficial(env,{fetcher,clock})}catch{return json({error:'公式一覧を取得できません。時間をおいて再度お試しください'},503)}
  if(catalog.duplicates.includes(number))return json({error:'公式一覧で番号が重複しているため登録できません'},409);
  const info=catalog.catalog[number];if(!info)return json({error:'この番号のASA公式サーバーが見つかりません'},404);
  const active=await q(env.DB,'SELECT COUNT(DISTINCT number) AS count FROM monitor_watches').first();
  const exists=await q(env.DB,'SELECT number FROM monitor_watches WHERE number=? LIMIT 1',number).first();
  if(!exists&&active.count>=limit(env))return json({error:'監視サーバーの上限に達しています（'+limit(env)+'件）'},409);
  const owned=await q(env.DB,'SELECT COUNT(*) AS count FROM monitor_watches WHERE owner=?',owner).first();
  const all=await q(env.DB,'SELECT COUNT(*) AS count FROM monitor_watches').first();
  if(owned.count>=limit(env)||all.count>=128)return json({error:'監視登録の上限に達しています'},409);
  const inserted=await env.DB.batch([
   q(env.DB,`INSERT INTO monitor_targets(number,name,info_json,state_json,created_at) VALUES(?,?,?,'{}',?) ON CONFLICT(number) DO UPDATE SET name=excluded.name,info_json=excluded.info_json`,number,info.name,JSON.stringify(info),now),
   q(env.DB,`INSERT OR IGNORE INTO monitor_watches(owner,number,position,prefs_json,created_at,updated_at) SELECT ?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM monitor_watches WHERE owner=?)<? AND (SELECT COUNT(*) FROM monitor_watches)<128 AND (EXISTS(SELECT 1 FROM monitor_watches WHERE number=?) OR (SELECT COUNT(DISTINCT number) FROM monitor_watches)<?)`,owner,number,owned.count,JSON.stringify(DEFAULT_PREFS),now,now,owner,limit(env),number,limit(env))
  ]);
  if(!inserted[1].meta?.changes)return json({error:'登録済み、または監視登録の上限に達しています'},409);
  ctx?.waitUntil(dispatchMonitor(env,{fetcher,clock}).catch(()=>{}));return json(await ownerList(env,owner,now));
 }
 if(path==='reorder'){
  const current=await ownerWatches(env,owner),numbers=body.numbers;
  if(!Array.isArray(numbers)||numbers.length!==current.length||new Set(numbers).size!==numbers.length||numbers.some(n=>!current.some(w=>w.number===n)))return json({error:'並び順を確認してください'},400);
  await env.DB.batch(numbers.map((n,i)=>q(env.DB,'UPDATE monitor_watches SET position=?,updated_at=? WHERE owner=? AND number=?',i,now,owner,n)));return json({ok:true});
 }
 if(path==='discord'){
  if(body.remove===true){
   await q(env.DB,'DELETE FROM monitor_discord WHERE owner=?',owner).run();
   await q(env.DB,`UPDATE monitor_watches SET prefs_json=json_set(prefs_json,'$.discord',json('false'),'$.discordDown',json('false'),'$.discordUp',json('false')) WHERE owner=?`,owner).run();return json({ok:true});
  }
  if(!env.MONITOR_WEBHOOK_KEY)return json({error:'Discord連携用のサーバー設定が不足しています'},503);
  const hook=validWebhook(body.webhook);if(!hook)return json({error:'DiscordのWebhook URLを確認してください'},400);
  const existing=await q(env.DB,'SELECT ciphertext FROM monitor_discord WHERE owner=?',owner).first();
  let same=false;try{same=!!existing&&await openWebhook(env,existing.ciphertext)===hook}catch{}
  const encrypted=await sealWebhook(env,hook);
  await env.DB.batch([q(env.DB,`INSERT INTO monitor_discord(owner,ciphertext,updated_at) VALUES(?,?,?) ON CONFLICT(owner) DO UPDATE SET ciphertext=excluded.ciphertext,updated_at=excluded.updated_at,invalid=0,retry_at=0`,owner,encrypted,now),
   q(env.DB,`UPDATE monitor_watches SET discord_message_id=CASE WHEN ?=1 THEN discord_message_id ELSE NULL END,discord_state=CASE WHEN ?=1 THEN discord_state ELSE 'new' END,discord_error=CASE WHEN ?=1 THEN discord_error ELSE NULL END,discord_retry_at=0 WHERE owner=?`,same?1:0,same?1:0,same?1:0,owner)]);
  return json({ok:true}); // Never return even a masked webhook/token.
 }
 const watch=await q(env.DB,'SELECT w.*,t.info_json,t.state_json FROM monitor_watches w JOIN monitor_targets t ON t.number=w.number WHERE owner=? AND w.number=?',owner,number??'').first();
 if(path==='refresh'){ctx?.waitUntil(dispatchMonitor(env,{fetcher,clock}).catch(()=>{}));return json(await ownerList(env,owner,now))}
 if(!watch)return json({error:'監視登録が見つかりません'},404);
 if(['clock-settings','clock-correct','sanctum-preferences'].includes(path)){const response=await sanctumAPI(path,body,env,watch,owner,now);if(path==='clock-correct'&&response.ok)ctx?.waitUntil(dispatchMonitor(env,{fetcher,clock}).catch(()=>{}));return response;}
 if(path==='remove'){
  const statements=[q(env.DB,'DELETE FROM monitor_watches WHERE owner=? AND number=?',owner,number),q(env.DB,`UPDATE alerts SET cancelled_at=? WHERE subscriber_id=? AND category IN('monitor','sanctum') AND scope_key=? AND sent_at IS NULL`,now,owner,number)];
  if(watch.discord_message_id)statements.push(q(env.DB,`INSERT OR IGNORE INTO monitor_discord_jobs(id,owner,number,kind,data_json,created_at,due_at) VALUES(?,?,?,?,?,?,?)`,await monitorHash(owner+'|delete|'+watch.discord_message_id),owner,number,'delete',JSON.stringify({messageId:watch.discord_message_id}),now,now));
  await env.DB.batch(statements);return json({ok:true});
 }
 if(path==='preferences'){
  let prefs;try{prefs=validPrefs(body.prefs)}catch{return json({error:'通知条件を確認してください'},400)}
  let sanctumValue=watch.sanctum_prefs_json;
  if(body.flags!==undefined){if(!isDragontopia(parseJSON(watch.info_json)))return json({error:'このマップにはエレメント・サンクタムの通知設定がありません'},400);try{sanctumValue=sanctumPreferencesValue(watch,body.flags,now)}catch(e){return json({error:e.message},400)}}
  if(prefs.discord||prefs.discordDown||prefs.discordUp){const hook=await q(env.DB,'SELECT owner FROM monitor_discord WHERE owner=? AND invalid=0',owner).first();if(!hook)return json({error:'先にDiscord Webhookを保存してください'},400)}
  if(prefs.discord){
   const total=await q(env.DB,`SELECT COUNT(*) AS count FROM monitor_watches WHERE json_extract(prefs_json,'$.discord')=1 AND NOT(owner=? AND number=?)`,owner,number).first();if(total.count>=16)return json({error:'Discordカードの同時更新上限（16件）に達しています'},409)}
  const value=JSON.stringify(prefs),changed={...watch,prefs_json:value,sanctum_prefs_json:sanctumValue},guard={owner,number,columns:{prefs_json:value,sanctum_prefs_json:sanctumValue}};
  // Save both groups and their schedules atomically; reject a concurrent edit.
  const result=await env.DB.batch([q(env.DB,'UPDATE monitor_watches SET prefs_json=?,sanctum_prefs_json=?,updated_at=? WHERE owner=? AND number=? AND prefs_json=? AND sanctum_prefs_json=?',value,sanctumValue,now,owner,number,watch.prefs_json,watch.sanctum_prefs_json),
   q(env.DB,`UPDATE alerts SET cancelled_at=? WHERE subscriber_id=? AND category='monitor' AND scope_key=? AND sent_at IS NULL AND json_extract(?, '$.'||event_kind) IS NOT 1 AND EXISTS(SELECT 1 FROM monitor_watches WHERE owner=? AND number=? AND prefs_json=? AND sanctum_prefs_json=?)`,now,owner,number,value,owner,number,value,sanctumValue),
   ...(isDragontopia(parseJSON(watch.info_json))?await sanctumPlanStatements(env,[changed],now,guard):[])]);
  return result[0].meta?.changes?json({ok:true}):json({error:'通知設定が更新されています。開き直してください'},409);
 }
 if(path==='history')return json(await history(env,number,body.period,now));
 if(path==='discord-recreate'){
  await q(env.DB,`UPDATE monitor_watches SET discord_state='new',discord_message_id=NULL,discord_error=NULL,discord_retry_at=0 WHERE owner=? AND number=?`,owner,number).run();return json({ok:true});
 }
 return json({error:'not found'},404);
}

async function enqueueEvents(env,now){
 const events=(await q(env.DB,'SELECT * FROM monitor_events WHERE processed_at IS NULL ORDER BY at LIMIT 100').all()).results;if(!events.length)return;
 const watches=(await q(env.DB,`SELECT w.*,t.name FROM monitor_watches w JOIN monitor_targets t ON t.number=w.number`).all()).results;
 const alerts=[],jobs=[];
 for(const row of events){const event={...parseJSON(row.data_json),kind:row.kind,at:row.at};
  for(const watch of watches.filter(w=>w.number===row.number&&w.created_at<row.at)){
   const prefs=parseJSON(watch.prefs_json,DEFAULT_PREFS),base=watch.name+'（'+row.number+'）',descriptions={down:'のダウンを確認しました',up:'の復旧を確認しました',available:'に空き枠が発生しました',lowPlayers:'が'+prefs.playersThreshold+'人以下になりました',minFree:'の空き枠が'+prefs.freeThreshold+'以上になりました',version:'のバージョンが'+event.after+'に更新されました'};
   for(const kind of notificationKinds(event,prefs))alerts.push({id:await monitorHash(watch.owner+'|monitor|'+row.number+'|'+row.seq+'|'+kind),owner:watch.owner,number:row.number,kind,title:'ARK Manager｜サーバー監視',body:base+descriptions[kind]+'（'+atJST(row.at)+'）',url:'/#server-monitor='+row.number});
  }
 }
 await env.DB.batch([
  q(env.DB,`INSERT OR IGNORE INTO alerts(id,subscriber_id,due_at,title,body,expires_at,category,scope_key,event_kind,target_url)
   SELECT json_extract(value,'$.id'),json_extract(value,'$.owner'),?,json_extract(value,'$.title'),json_extract(value,'$.body'),?,'monitor',json_extract(value,'$.number'),json_extract(value,'$.kind'),json_extract(value,'$.url') FROM json_each(?) WHERE EXISTS(SELECT 1 FROM subscribers WHERE id=json_extract(value,'$.owner') AND invalidated_at IS NULL)`,now,now+30*MINUTE,JSON.stringify(alerts)),
  q(env.DB,`INSERT OR IGNORE INTO monitor_discord_jobs(id,owner,number,kind,data_json,created_at,due_at) SELECT json_extract(value,'$.id'),json_extract(value,'$.owner'),json_extract(value,'$.number'),json_extract(value,'$.kind'),json_extract(value,'$.data'),?,? FROM json_each(?)`,now,now,JSON.stringify(jobs)),
  q(env.DB,'UPDATE monitor_events SET processed_at=? WHERE (number||\':\'||seq) IN (SELECT value FROM json_each(?))',now,JSON.stringify(events.map(e=>e.number+':'+e.seq)))
 ]);
}
async function maintain(env,now){
 const previous=await control(env,'maintenance'),hour=Math.floor(now/HOUR)*HOUR;if(previous?.updatedAt>=hour)return;
 const targets=(await q(env.DB,'SELECT number FROM monitor_targets').all()).results;
 const from=Math.max(hour-48*HOUR,previous?.through??hour-HOUR),statements=[];
 const pointSets=targets.length?await env.DB.batch(targets.map(target=>q(env.DB,'SELECT * FROM monitor_points WHERE number=? AND at>=? AND at<? ORDER BY at',target.number,from-FRESH,hour))):[];
 for(const [index,target] of targets.entries()){
  const rows=pointSets[index].results;
  for(const bucket of aggregatePoints(rows,from,hour,HOUR))statements.push(q(env.DB,'INSERT INTO monitor_hours(number,at,data_json) VALUES(?,?,?) ON CONFLICT(number,at) DO UPDATE SET data_json=excluded.data_json',target.number,bucket.at,JSON.stringify(bucket)));
  statements.push(q(env.DB,`UPDATE monitor_targets SET state_json=json_set(state_json,'$.historyRates',json((SELECT json_object('through',?,'uptime7d',100.0*SUM(json_extract(data_json,'$.online'))/NULLIF(SUM(json_extract(data_json,'$.online'))+SUM(json_extract(data_json,'$.offline')),0),'coverage7d',100.0*(COALESCE(SUM(json_extract(data_json,'$.online')),0)+COALESCE(SUM(json_extract(data_json,'$.offline')),0)) / ?) FROM monitor_hours WHERE number=? AND at>=? AND at<?))) WHERE number=?`,hour,7*DAY,target.number,hour-7*DAY,hour,target.number));
  statements.push(q(env.DB,'DELETE FROM monitor_points WHERE number=? AND at<?',target.number,now-2*DAY-FRESH),q(env.DB,'DELETE FROM monitor_hours WHERE number=? AND at<?',target.number,now-30*DAY),q(env.DB,'DELETE FROM monitor_outages WHERE number=? AND recovered_at IS NOT NULL AND started_at<?',target.number,now-30*DAY),q(env.DB,'DELETE FROM monitor_events WHERE number=? AND processed_at IS NOT NULL AND at<?',target.number,now-2*DAY));
  statements.push(q(env.DB,'DELETE FROM monitor_clock_history WHERE number=? AND at<?',target.number,now-30*DAY));
 }
 statements.push(q(env.DB,`DELETE FROM monitor_discord_jobs WHERE state!='pending' AND created_at<?`,now-2*DAY));
 statements.push(q(env.DB,`UPDATE monitor_discord_jobs SET state='expired' WHERE state='pending' AND created_at<?`,now-HOUR));
 statements.push(q(env.DB,`DELETE FROM monitor_targets WHERE created_at<? AND NOT EXISTS(SELECT 1 FROM monitor_watches w WHERE w.number=monitor_targets.number)`,now-30*DAY));
 for(const table of ['monitor_points','monitor_hours','monitor_outages','monitor_events','monitor_clock_history'])statements.push(q(env.DB,`DELETE FROM ${table} WHERE number NOT IN(SELECT number FROM monitor_targets)`));
 if(statements.length)await env.DB.batch(statements);
 await setControl(env,'maintenance',{through:hour},now);
}
export async function monitorSchedule(env,now){
 const targets=(await q(env.DB,`SELECT t.*,(SELECT clock_json FROM monitor_watches w WHERE w.number=t.number ORDER BY COALESCE(json_extract(clock_json,'$.anchor.at'),0) DESC LIMIT 1) AS poll_clock,(SELECT json_group_array(json(prefs_json)) FROM monitor_watches w WHERE w.number=t.number) AS watch_prefs FROM monitor_targets t WHERE EXISTS(SELECT 1 FROM monitor_watches w WHERE w.number=t.number) ORDER BY number LIMIT ?`,limit(env)).all()).results;
 const gate=await control(env,'official_gate');let nextAt=now+MINUTE;
 for(const target of targets){const state=parseJSON(target.state_json),dragon=isDragontopia(parseJSON(target.info_json)),last=state.pollAt||state.lastSuccessAt||0;
  target.dueAt=Math.max(gate?.retryAt||0,dragon?nextPollAt(effectiveClock(state,parseJSON(target.poll_clock),now),last,now):last+MINUTE);
  nextAt=Math.min(nextAt,target.dueAt);
 }
 return {targets,nextAt:targets.length?Math.max(now,nextAt,gate?.retryAt||0):null};
}
export async function runMonitor(env,{fetcher=fetch,clock=Date.now,adaptive=false}={}){
 if(!env.DB)return {skipped:'missing_database'};
 const now=clock(),schedule=adaptive?await monitorSchedule(env,now):null;
 if(adaptive&&!schedule.targets.some(t=>t.dueAt<=now))return {skipped:'not_due',nextAt:schedule.nextAt};
 const lease=await q(env.DB,`INSERT INTO monitor_control(key,value,updated_at) VALUES('run',?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at WHERE monitor_control.updated_at<=? AND COALESCE(json_extract(monitor_control.value,'$.leaseUntil'),0)<=?`,JSON.stringify({leaseUntil:now+2*MINUTE}),now,now-(adaptive?5000:MINUTE),now).run();
 if(!lease.meta?.changes)return {skipped:'already_polled'};
 try{
  const targets=adaptive?schedule.targets.filter(t=>t.dueAt<=now):(await q(env.DB,`SELECT t.*,(SELECT json_group_array(json(prefs_json)) FROM monitor_watches w WHERE w.number=t.number) AS watch_prefs FROM monitor_targets t WHERE EXISTS(SELECT 1 FROM monitor_watches w WHERE w.number=t.number) ORDER BY number LIMIT ?`,limit(env)).all()).results;
  if(!targets.length){await maintain(env,now);return {targets:0}}
  let official,error=null;try{official=await loadOfficial(env,{force:true,fast:adaptive,fetcher,clock})}catch(e){error=safeError(e)}
  const fetchedAt=clock(); // confirmation time is response completion, not request start
  const enrichment=await loadArkBatch(env,schedule?.targets||targets,{fetcher,clock}),byNumber=new Map(),duplicates=new Set();
  for(const row of official?.records||[]){const info=officialInfo(row);if(info){if(byNumber.has(info.number))duplicates.add(info.number);byNumber.set(info.number,row)}}
  const changes=[];
  for(const target of targets){
   const old=parseJSON(target.state_json),raw=byNumber.get(target.number),observation=error?{status:'unknown',error}:duplicates.has(target.number)?{status:'unknown',error:'official_number_conflict'}:observationFor(raw,now);
   const {state,events}=advanceState(old,observation,now),info=observation.info||parseJSON(target.info_json);
   if(isDragontopia(info)){
    const sample=observation.status==='online'?{day:observation.data.day,sourceAt:observation.sourceUpdatedAt,sessionId:observation.data.sessionId}:null;
    const clockStatus=state.uiStatus==='offline'?'offline':state.uiStatus==='online'&&observation.status==='online'?'online':'unknown';
    const measured=observeGameDay(old.gameClock,sample,clockStatus,fetchedAt);state.gameClock=measured.clock;
    for(const r of measured.records)changes.push(q(env.DB,'INSERT OR IGNORE INTO monitor_clock_history(number,id,kind,at,epoch,data_json) VALUES(?,?,?,?,?,?)',target.number,r.id,r.kind,r.at,measured.clock.epoch,JSON.stringify(r.data)));
   }
   const extra=enrichment.items.get(cleanServerName(target.name));if(extra)state.ark=extra;if(!enrichment.cached)state.arkError=enrichment.error;state.pollAt=now;
   changes.push(q(env.DB,'UPDATE monitor_targets SET name=?,info_json=?,state_json=? WHERE number=?',info.name||target.name,JSON.stringify(info),JSON.stringify(state),target.number));
   const data=state.data||{},metricStatus=state.uiStatus==='online'?'online':state.uiStatus==='offline'?'offline':'unknown';
   const signature=JSON.stringify([metricStatus,metricStatus==='online'?data.players:null,metricStatus==='online'?data.capacity:null,metricStatus==='online'?data.ping:null]);
   if(old.pointSignature!==signature||now-(old.pointAt||0)>=FRESH){
    state.pointSignature=signature;state.pointAt=now;
    changes[changes.length-1]=q(env.DB,'UPDATE monitor_targets SET name=?,info_json=?,state_json=? WHERE number=?',info.name||target.name,JSON.stringify(info),JSON.stringify(state),target.number);
    changes.push(q(env.DB,'INSERT OR IGNORE INTO monitor_points(number,at,status,players,capacity,ping) VALUES(?,?,?,?,?,?)',target.number,now,metricStatus,metricStatus==='online'?data.players:null,metricStatus==='online'?data.capacity:null,metricStatus==='online'?data.ping:null));
   }
   if(state.outageUncertain&&!old.outageUncertain&&old.outageSince)changes.push(q(env.DB,'UPDATE monitor_outages SET uncertain=1 WHERE number=? AND started_at=?',target.number,old.outageSince));
   for(const event of events){
    const preferences=parseJSON(target.watch_prefs,[]);
    if(event.kind==='metrics'&&!preferences.some(p=>notificationKinds(event,p).length))continue;
    if(event.kind==='version'&&!preferences.some(p=>p.version))continue;
    changes.push(q(env.DB,'INSERT OR IGNORE INTO monitor_events(number,seq,at,kind,data_json) VALUES(?,?,?,?,?)',target.number,event.seq,now,event.kind,JSON.stringify(event)));
    if(event.kind==='down')changes.push(q(env.DB,'INSERT OR IGNORE INTO monitor_outages(number,started_at,confirmed_at) VALUES(?,?,?)',target.number,event.startedAt,now));
    if(event.kind==='up'&&event.startedAt)changes.push(q(env.DB,'UPDATE monitor_outages SET recovered_at=?,recovery_confirmed_at=?,uncertain=MAX(uncertain,?) WHERE number=? AND started_at=?',event.recoveredAt,now,event.uncertain?1:0,target.number,event.startedAt));
   }
  }
  if(changes.length)await env.DB.batch(changes);
  await enqueueEvents(env,now);await reconcileSanctum(env,now);await maintain(env,now);
  return {targets:targets.length,official:error?'failed':'ok',arkStatus:enrichment.available?'ok':enrichment.error};
 }finally{await q(env.DB,`UPDATE monitor_control SET value=json_set(value,'$.leaseUntil',0) WHERE key='run' AND updated_at=?`,now).run()}
}

export async function runDiscord(env,{fetcher=fetch,clock=Date.now}={}){
 if(!env.MONITOR_WEBHOOK_KEY)return;
 const now=clock(),sets=await env.DB.batch([
  q(env.DB,'SELECT * FROM monitor_discord WHERE invalid=0 AND retry_at<=?',now),
  q(env.DB,`SELECT w.*,t.name,t.info_json,t.state_json,t.created_at AS target_created_at FROM monitor_watches w JOIN monitor_targets t ON t.number=w.number ORDER BY w.position`),
  q(env.DB,`SELECT * FROM monitor_discord_jobs WHERE state='pending' AND due_at<=? ORDER BY created_at LIMIT 4`,now)
 ]),hooks=sets[0].results,watches=sets[1].results,jobs=sets[2].results,updates=[];
 const gate=(owner,response)=>{
  if(response.status===429||response.ok&&response.exhausted){updates.push(q(env.DB,'UPDATE monitor_discord SET retry_at=? WHERE owner=?',now+response.retryMs,owner));return true}
  if(response.status===401||response.status===403||response.status===404&&response.data?.code===10015){updates.push(q(env.DB,'UPDATE monitor_discord SET invalid=1 WHERE owner=?',owner));return true}return false;
 };
 // Buffer result writes; creating/attempting is persisted BEFORE each non-idempotent request.
 // On interruption, an uncommitted result stays uncertain and cannot blindly create duplicates.
 try{for(const hook of hooks){
  let url;try{url=await openWebhook(env,hook.ciphertext)}catch{continue}
  let blocked=false;
  for(const watch of watches.filter(w=>w.owner===hook.owner&&parseJSON(w.prefs_json).discord).slice(0,16)){
   if(clock()-now>=20000)return;
   if(watch.discord_retry_at>now)continue;
   if(watch.discord_state==='uncertain'||watch.discord_state==='creating'){
    if(watch.discord_state==='creating'&&now-(watch.discord_attempted_at||0)>2*MINUTE)updates.push(q(env.DB,`UPDATE monitor_watches SET discord_state='uncertain',discord_error='作成結果を確認できません。Discordで確認してから再作成してください' WHERE owner=? AND number=?`,hook.owner,watch.number));
    continue;
   }
   const editing=!!watch.discord_message_id,payload=discordEmbed({...watch,created_at:watch.target_created_at},now);
   if(!editing){const claimed=await q(env.DB,`UPDATE monitor_watches SET discord_state='creating',discord_attempted_at=? WHERE owner=? AND number=? AND discord_state IN('new','ready') AND discord_message_id IS NULL`,now,hook.owner,watch.number).run();if(!claimed.meta?.changes)continue}
   const response=await request(fetcher,url+(editing?'/messages/'+watch.discord_message_id:'?wait=true'),{method:editing?'PATCH':'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});
   if(response.ok&&response.data?.id){
    if(!editing||watch.discord_error)updates.push(q(env.DB,`UPDATE monitor_watches SET discord_message_id=?,discord_state='ready',discord_error=NULL,discord_retry_at=0 WHERE owner=? AND number=?`,String(response.data.id),hook.owner,watch.number));
   }else if(editing&&response.status===404&&response.data?.code===10008){
    updates.push(q(env.DB,`UPDATE monitor_watches SET discord_message_id=NULL,discord_state='new',discord_error=NULL WHERE owner=? AND number=?`,hook.owner,watch.number));
   }else{
    const ambiguous=!editing&&(response.ok||response.status===0||response.status>=500),message=ambiguous?'作成結果を確認できません。Discordで確認してから再作成してください':response.status===429?'Discordの更新待ちです':'Discordへ接続できません';
    updates.push(q(env.DB,'UPDATE monitor_watches SET discord_state=?,discord_error=?,discord_retry_at=? WHERE owner=? AND number=?',ambiguous?'uncertain':editing?'ready':'new',message,now+Math.max(MINUTE,response.retryMs),hook.owner,watch.number));
   }
   blocked=gate(hook.owner,response);
   if(blocked)break;
  }
  if(blocked)continue;
  for(const job of jobs.filter(j=>j.owner===hook.owner)){
   if(clock()-now>=20000)return;
   if(now-job.created_at>HOUR){updates.push(q(env.DB,`UPDATE monitor_discord_jobs SET state='expired' WHERE id=?`,job.id));continue}
   const data=parseJSON(job.data_json);
   if(job.kind==='event'){
    const current=watches.find(w=>w.owner===job.owner&&w.number===job.number),prefs=parseJSON(current?.prefs_json);
    if(!current||!prefs[data.eventKind==='down'?'discordDown':'discordUp']){updates.push(q(env.DB,`UPDATE monitor_discord_jobs SET state='cancelled' WHERE id=?`,job.id));continue}
   }
   const claimed=await q(env.DB,`UPDATE monitor_discord_jobs SET state='attempting',attempts=attempts+1 WHERE id=? AND state='pending'`,job.id).run();if(!claimed.meta?.changes)continue;
   const response=await request(fetcher,url+(job.kind==='delete'?'/messages/'+data.messageId:'?wait=true'),{method:job.kind==='delete'?'DELETE':'POST',...(job.kind==='delete'?{}:{headers:{'content-type':'application/json'},body:JSON.stringify({content:data.content,allowed_mentions:{parse:[]}})})});
   const success=response.ok||job.kind==='delete'&&response.status===404;
   const safeRetry=response.status===429||job.kind==='delete';
   updates.push(q(env.DB,'UPDATE monitor_discord_jobs SET state=?,due_at=?,last_error=? WHERE id=?',success?'done':safeRetry&&job.attempts<5?'pending':'uncertain',now+Math.max(MINUTE,response.retryMs),success?null:'discord_request_failed',job.id));
   if(gate(hook.owner,response))break;
  }
 }}finally{if(updates.length)await env.DB.batch(updates)}
}
