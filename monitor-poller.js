import {monitorSchedule,monitorHash,runMonitor} from './server-monitor.js';

// One object for the shared official list, rather than one complete-list request
// per server or per client. Alarms survive closed apps and isolate eviction.
export class MonitorPoller {
 constructor(ctx,env){this.ctx=ctx;this.env=env;this.pending=null}
 async fetch(request){
  if(request.method!=='POST')return new Response('not found',{status:404});
  await this.tick();return Response.json({ok:true});
 }
 async alarm(){await this.tick()}
 tick(){
  if(this.pending)return this.pending;
  this.pending=this.work().finally(()=>{this.pending=null});return this.pending;
 }
 async work(){
  const storage=this.ctx.storage,now=Date.now();
  const persisted=await storage.get('flight');
  // Persist a crash lease before I/O. A replayed alarm cannot duplicate an
  // ambiguous in-flight fetch after a process restart.
  if(persisted?.until>now){await storage.setAlarm(persisted.until);return}
  await storage.put('flight',{until:now+30000});
  let failed=false;
  try{
   if(this.env.MONITOR_SELF&&this.env.MONITOR_WEBHOOK_KEY){
    const response=await this.env.MONITOR_SELF.fetch('https://monitor.internal/api/monitor/internal-run',{method:'POST',headers:{'X-Monitor-Run':await monitorHash('monitor-cron|'+this.env.MONITOR_WEBHOOK_KEY),'X-Monitor-Adaptive':'1'}});
    if(!response.ok)throw Error('poll_failed');
   }else await runMonitor(this.env,{adaptive:true});
  }catch{failed=true}
  try{
   const schedule=await monitorSchedule(this.env,Date.now());
   if(schedule.nextAt===null)await storage.deleteAlarm();
   else await storage.setAlarm(Math.max(Date.now()+(failed?60000:1000),schedule.nextAt));
  }catch{await storage.setAlarm(Date.now()+60000)}
  // Keep the recovery alarm if any later storage operation fails.
  await storage.delete('flight');
 }
}
