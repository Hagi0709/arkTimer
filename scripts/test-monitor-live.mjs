// Explicit live integration test: registers only this test device, never alters another owner.
// Tokens are stored under ignored .wrangler/, never logged or committed.
import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
const origin=new URL(process.argv[2]||'http://127.0.0.1:8789').origin,mode=process.argv[3]||'start',number=process.argv[4]||'6564';
assert.match(number,/^\d{4}$/);assert.ok(['start','check','remove'].includes(mode));
await mkdir('.wrangler',{recursive:true});const path='.wrangler/monitor-qa-'+createHash('sha256').update(origin).digest('hex').slice(0,10)+'.json';
let saved;try{saved=JSON.parse(await readFile(path,'utf8'))}catch{saved={token:randomBytes(32).toString('hex')}}
const api=async(action,body={})=>{const r=await fetch(origin+'/api/monitor/'+action,{method:'POST',headers:{'content-type':'application/json',origin},body:JSON.stringify({token:saved.token,...body}),signal:AbortSignal.timeout(30000)});let result;try{result=await r.json()}catch{throw Error('Non-JSON '+action+' HTTP '+r.status)}return {status:r.status,...result}};
if(mode==='remove'){const result=await api('remove',{number});assert.ok([200,404].includes(result.status));console.log('Removed only live QA device watch '+number);process.exit(0)}
if(mode==='start'){
 await writeFile(path,JSON.stringify(saved));const added=await api('add',{number});assert.ok([200,409].includes(added.status),JSON.stringify(added));await api('refresh');
}
let list,item;for(let attempt=0;attempt<10;attempt++){list=await api('list');assert.equal(list.status,200);item=list.items.find(i=>i.number===number);if(item?.lastSuccessAt&&(mode!=='start'||Date.now()-item.lastSuccessAt<120000))break;await new Promise(resolve=>setTimeout(resolve,1500))}
assert.ok(item?.lastSuccessAt,'No live observation');assert.ok(item.name.endsWith(number));assert.equal(item.number,number);assert.equal(item.data.gameTime,null);assert.equal(item.actualUptimeSeconds,null);
if(mode==='check'){assert.ok(saved.lastSuccessAt,'Run start first');assert.ok(item.lastSuccessAt>saved.lastSuccessAt,'Cron observation did not advance');}
const history=[];for(const period of ['12h','24h','48h','7d','30d']){const h=await api('history',{number,period});assert.equal(h.status,200);assert.ok(Array.isArray(h.series));assert.ok(h.stats.coverage>=0&&h.stats.coverage<=100);history.push({period,points:h.series.length,coverage:h.stats.coverage})}
const denied=await fetch(origin+'/api/monitor/internal-run',{method:'POST'});assert.equal(denied.status,404);
const report={at:new Date().toISOString(),origin,number,name:item.name,map:item.map,region:item.region,mode:item.mode,status:item.status,players:item.data.players,capacity:item.data.capacity,ping:item.data.ping,version:item.data.version,sourceUpdatedAt:item.sourceUpdatedAt,lastSuccessAt:item.lastSuccessAt,previousSuccessAt:saved.lastSuccessAt??null,cronAdvanced:mode==='check',arkStatusConfigured:list.arkStatusConfigured,discordAvailable:list.discordAvailable,history};
await writeFile(path,JSON.stringify({...saved,lastSuccessAt:item.lastSuccessAt}));await writeFile(path.replace('.json','-report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
