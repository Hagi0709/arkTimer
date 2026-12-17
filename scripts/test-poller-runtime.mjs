// Actual workerd + official API. Simulated HH:mm is used ONLY on localhost,
// to exercise alarm scheduling without misrepresenting a measured game time.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
const origin=new URL(process.argv[2]||'http://127.0.0.1:8791');
assert.ok(['127.0.0.1','localhost'].includes(origin.hostname),'Never calibrate a production server with a simulated time');
const token=randomBytes(32).toString('hex'),number='6564';
const api=async(path,body={})=>{const r=await fetch(new URL('/api/monitor/'+path,origin),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token,...body})});const data=await r.json();assert.equal(r.status,200,path+': '+data.error);return data};
try{
 await api('add',{number});await api('refresh');
 let item;for(let i=0;i<10;i++){item=(await api('list')).items.find(s=>s.number===number);if(item?.status==='online')break;await new Promise(r=>setTimeout(r,1000))}
 assert.equal(item.status,'online');const settings=await api('clock-settings',{number});
 await api('clock-correct',{number,revision:settings.revision,requestId:crypto.randomUUID(),day:item.data.day,time:'23:59'});
 const initial=item.lastAttemptAt,times=new Set([initial]);
 // Reading list does not trigger upstream polling. Alarms alone must update it.
 for(let i=0;i<14;i++){await new Promise(r=>setTimeout(r,2000));const s=(await api('list')).items.find(s=>s.number===number);times.add(s.lastAttemptAt)}
 const ordered=[...times].sort((a,b)=>a-b),gaps=ordered.slice(1).map((n,i)=>n-ordered[i]);
 assert.ok(ordered.length>=3,'Background alarms did not collect multiple observations');assert.ok(gaps.some(g=>g>=4500&&g<=10000),'No approximately 5-second interval');
 console.log(JSON.stringify({origin:origin.origin,source:'live official API',calibration:'LOCAL SIMULATION ONLY',observations:ordered.length,intervalsMs:gaps,alarmVerified:true}));
}finally{await api('remove',{number})}
