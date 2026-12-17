export const MINUTE=60000, HOUR=3600000, DAY=86400000, FRESH=5*MINUTE;
export const PERIODS=Object.freeze({'12h':12*HOUR,'24h':DAY,'48h':2*DAY,'7d':7*DAY,'30d':30*DAY});
export const parseJSON=(text,fallback={})=>{try{return JSON.parse(text)}catch{return fallback}};
export const numeric=value=>value===null||value===undefined||value===''?null:Number.isFinite(Number(value))?Number(value):null;
const count=value=>{const n=numeric(value);return n!==null&&Number.isInteger(n)&&n>=0?n:null};
export const cleanServerName=value=>String(value??'').replace(/\s*-\s*\(v[^)]*\)\s*$/i,'').trim();
export function serverNumber(value){return cleanServerName(value).match(/(?:^|\D)(\d{4})$/)?.[1]??null}
export function sourceTime(value){
 if(typeof value==='number')return value>=946684800000&&value<=4102444800000?value:value>=946684800&&value<=4102444800?value*1000:null;
 if(typeof value==='string'&&/^\d{13}$/.test(value))return sourceTime(Number(value));
 if(typeof value==='string'&&/(?:Z|[+-]\d\d:\d\d)$/i.test(value)){const t=Date.parse(value);return Number.isFinite(t)?t:null}
 return null; // Never silently assign a timezone to the API's unzoned SQL date strings.
}
export function officialInfo(row){
 if(!row||![true,1,'1'].includes(row.IsOfficial))return null;
 const name=cleanServerName(row.Name||row.SessionName),number=serverNumber(name);if(!number)return null;
 const pve=[true,1,'1'].includes(row.SessionIsPve)||/\bPVE\b/i.test(name),mode=pve?'PvE':/\bPVP\b/i.test(name)||[false,0,'0'].includes(row.SessionIsPve)?'PvP':null;
 const version=row.BuildId!==undefined&&row.MinorBuildId!==undefined?`${row.BuildId}.${row.MinorBuildId}`:String(row.SessionName??'').match(/\(v([^)]*)\)/i)?.[1]??null;
 return {number,name,map:String(row.MapName||'')||null,region:name.split('-')[0]||null,mode,
  sessionId:typeof row.SessionID==='string'?row.SessionID:null,version,
  characterTransfer:row.AllowDownloadChars==null?null:[true,1,'1'].includes(row.AllowDownloadChars),itemTransfer:row.AllowDownloadItems==null?null:[true,1,'1'].includes(row.AllowDownloadItems)};
}
export function officialCatalog(rows){
 if(!Array.isArray(rows)||rows.length===0)throw Error('invalid_official_list');
 const catalog={},duplicates=[];
 for(const row of rows){const info=officialInfo(row);if(!info)continue;if(catalog[info.number]){duplicates.push(info.number);catalog[info.number]=null}else if(!duplicates.includes(info.number))catalog[info.number]=info}
 return {catalog,duplicates,count:rows.length};
}
export function observationFor(row,now){
 if(!row)return {status:'offline',basis:'official_list_missing',at:now,data:null};
 const info=officialInfo(row),updatedAt=sourceTime(row.LastUpdated),age=updatedAt===null?null:now-updatedAt;
 if(!info)return {status:'unknown',error:'invalid_official_record',at:now};
 if(age===null||age< -MINUTE||age>FRESH)return {status:'unknown',error:'source_stale',at:now,sourceUpdatedAt:updatedAt};
 const day=count(row.DayTime),players=count(row.NumPlayers),capacity=count(row.MaxPlayers);
 return {status:'online',at:now,sourceUpdatedAt:updatedAt,basis:'official_live_advertisement',info,
  data:{players,capacity,free:players===null||capacity===null?null:Math.max(0,capacity-players),occupancy:players===null||!capacity?null:players/capacity*100,
   ping:numeric(row.ServerPing),version:info.version,day,gameTime:null,actualUptimeSeconds:null,
   characterTransfer:info.characterTransfer,itemTransfer:info.itemTransfer,sessionId:info.sessionId}};
}
export function advanceState(previous,observation,now){
 const old={...previous};
 if(old.lastAttemptAt&&now-old.lastAttemptAt>FRESH){old.candidateStatus=null;old.candidateCount=0;old.metricsCandidate=null;old.metricsCount=0;old.versionCandidate=null;old.versionCount=0;old.observedOnlineSince=null;if(old.confirmedStatus==='offline')old.outageUncertain=true}
 const state={...old,monitorSince:old.monitorSince||now,lastAttemptAt:now},events=[];
 const emit=(kind,data)=>{state.seq=(state.seq||0)+1;events.push({seq:state.seq,kind,at:now,...data})};
 if(observation.status==='unknown'){
  state.uiStatus='unknown';state.error=observation.error||'fetch_failed';state.candidateStatus=null;state.candidateCount=0;state.observedOnlineSince=null;
  state.metricsCandidate=null;state.metricsCount=0;state.versionCandidate=null;state.versionCount=0;
  if(old.confirmedStatus==='offline')state.outageUncertain=true;
  return {state,events};
 }
 state.error=null;state.lastSuccessAt=now;state.sourceUpdatedAt=observation.sourceUpdatedAt??old.sourceUpdatedAt??null;
 const status=observation.status,confirmed=old.confirmedStatus||'unknown';
 if(status===confirmed){state.candidateStatus=null;state.candidateCount=0;state.uiStatus=status}
 else{
  const same=old.candidateStatus===status;
  state.candidateStatus=status;state.candidateCount=same?(old.candidateCount||0)+1:1;state.candidateSince=same?old.candidateSince:now;
  state.uiStatus='checking';
  const required=status==='offline'?3:2;
  if((confirmed==='unknown'&&status==='online')||state.candidateCount>=required){
   state.confirmedStatus=status;state.uiStatus=status;state.candidateStatus=null;state.candidateCount=0;
   if(status==='offline'){
    state.outageSince=state.candidateSince;state.observedOnlineSince=null;state.outageUncertain=false;
    if(confirmed==='online')emit('down',{startedAt:state.outageSince,previousConfirmedAt:old.lastSuccessAt??null});
   }else{
    state.observedOnlineSince=state.candidateSince||now;
    if(confirmed==='offline')emit('up',{startedAt:old.outageSince??null,recoveredAt:state.candidateSince,uncertain:!!old.outageUncertain});
    state.outageSince=null;state.outageUncertain=false;
   }
  }
 }
 if(status==='online'){
  state.data=observation.data;state.lastDataAt=now;
  if(state.uiStatus==='online'&&!state.observedOnlineSince)state.observedOnlineSince=now;
  if(old.data?.sessionId&&observation.data?.sessionId&&old.data.sessionId!==observation.data.sessionId){state.observedOnlineSince=now;state.sessionChangedAt=now}
  const metrics={players:observation.data.players,capacity:observation.data.capacity},signature=JSON.stringify(metrics);
  if(!old.stableMetrics){state.stableMetrics=metrics;state.metricsCandidate=null;state.metricsCount=0}
  else if(signature!==JSON.stringify(old.stableMetrics)){
   state.metricsCount=old.metricsCandidate===signature?(old.metricsCount||0)+1:1;state.metricsCandidate=signature;
   if(state.metricsCount>=2){state.stableMetrics=metrics;state.metricsCandidate=null;state.metricsCount=0;if(confirmed==='online'&&state.uiStatus==='online')emit('metrics',{before:old.stableMetrics,after:metrics})}
  }else{state.metricsCandidate=null;state.metricsCount=0}
  const version=observation.data.version;
  if(!old.stableVersion)state.stableVersion=version;
  else if(version&&version!==old.stableVersion){
   state.versionCount=old.versionCandidate===version?(old.versionCount||0)+1:1;state.versionCandidate=version;
   if(state.versionCount>=2){state.stableVersion=version;state.versionCount=0;state.versionCandidate=null;emit('version',{before:old.stableVersion,after:version})}
  }else{state.versionCandidate=null;state.versionCount=0}
 }
 return {state,events};
}
export const DEFAULT_PREFS=Object.freeze({down:false,up:false,available:false,lowPlayers:false,minFree:false,version:false,playersThreshold:5,freeThreshold:1,discord:false,discordDown:false,discordUp:false});
export function validPrefs(value){
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('invalid_preferences');
 const prefs={...DEFAULT_PREFS};
 for(const key of Object.keys(prefs))if(key in value){
  if(typeof prefs[key]==='boolean'){if(typeof value[key]!=='boolean')throw Error('invalid_preferences');prefs[key]=value[key]}
  else if(Number.isSafeInteger(value[key])&&value[key]>=0&&value[key]<=100000)prefs[key]=value[key];else throw Error('invalid_threshold');
 }
 return prefs;
}
export function notificationKinds(event,prefs){
 if(['down','up','version'].includes(event.kind))return prefs[event.kind]?[event.kind]:[];
 if(event.kind!=='metrics')return [];
 const before=event.before,after=event.after,out=[];
 if([before.players,before.capacity,after.players,after.capacity].some(n=>n===null||!Number.isFinite(n)))return out;
 const a=Math.max(0,before.capacity-before.players),b=Math.max(0,after.capacity-after.players);
 if(prefs.available&&a===0&&b>0)out.push('available');
 if(prefs.lowPlayers&&before.players>prefs.playersThreshold&&after.players<=prefs.playersThreshold)out.push('lowPlayers');
 if(prefs.minFree&&a<prefs.freeThreshold&&b>=prefs.freeThreshold)out.push('minFree');
 return out;
}
export function emptyBucket(at){return {at,online:0,offline:0,unknown:0,playerSum:0,playerTime:0,playerMin:null,playerMax:null,pingSum:0,pingTime:0,pingMin:null,pingMax:null}}
function addPiece(bucket,status,players,ping,duration){
 bucket[status==='online'?'online':status==='offline'?'offline':'unknown']+=duration;
 if(status==='online'&&players!==null&&Number.isFinite(players)){bucket.playerSum+=players*duration;bucket.playerTime+=duration;bucket.playerMin=bucket.playerMin===null?players:Math.min(bucket.playerMin,players);bucket.playerMax=bucket.playerMax===null?players:Math.max(bucket.playerMax,players)}
 if(status==='online'&&ping!==null&&Number.isFinite(ping)){bucket.pingSum+=ping*duration;bucket.pingTime+=duration;bucket.pingMin=bucket.pingMin===null?ping:Math.min(bucket.pingMin,ping);bucket.pingMax=bucket.pingMax===null?ping:Math.max(bucket.pingMax,ping)}
}
export function aggregatePoints(points,start,end,step=HOUR){
 const buckets=[];for(let at=Math.floor(start/step)*step;at<end;at+=step)buckets.push(emptyBucket(at));
 const byTime=new Map(buckets.map(b=>[b.at,b]));
 const put=(from,to,status,players=null,ping=null)=>{for(let at=from;at<to;){const key=Math.floor(at/step)*step,next=Math.min(to,key+step);addPiece(byTime.get(key),status,players,ping,next-at);at=next}};
 const sorted=points.filter(p=>p.at<end).sort((a,b)=>a.at-b.at);let cursor=start;
 for(let index=0;index<sorted.length;index++){
  const point=sorted[index],next=sorted[index+1]?.at??end,from=Math.max(start,point.at),to=Math.min(end,next,point.at+FRESH);
  if(to<=from)continue;if(from>cursor)put(cursor,from,'unknown');
  put(Math.max(cursor,from),to,point.status,point.players,point.ping);cursor=Math.max(cursor,to);
 }
 if(cursor<end)put(cursor,end,'unknown');return buckets;
}
export function bucketStats(buckets){
 const total=emptyBucket(0);for(const b of buckets){for(const key of ['online','offline','unknown','playerSum','playerTime','pingSum','pingTime'])total[key]+=b[key]||0;for(const key of ['playerMin','pingMin'])if(b[key]!==null&&b[key]!==undefined)total[key]=total[key]===null?b[key]:Math.min(total[key],b[key]);for(const key of ['playerMax','pingMax'])if(b[key]!==null&&b[key]!==undefined)total[key]=total[key]===null?b[key]:Math.max(total[key],b[key])}
 const known=total.online+total.offline,all=known+total.unknown;
 return {...total,averagePlayers:total.playerTime?total.playerSum/total.playerTime:null,averagePing:total.pingTime?total.pingSum/total.pingTime:null,uptime:known?total.online/known*100:null,coverage:all?known/all*100:0};
}
export function predictOutage(outages,now){
 const starts=outages.filter(o=>o.recovered_at&&!o.uncertain).map(o=>o.started_at).sort((a,b)=>a-b);if(starts.length<8||starts.at(-1)-starts[0]<7*DAY)return null;
 const intervals=starts.slice(1).map((s,i)=>s-starts[i]);const mean=intervals.reduce((a,b)=>a+b,0)/intervals.length;
 const deviation=Math.sqrt(intervals.reduce((sum,n)=>sum+(n-mean)**2,0)/intervals.length);if(mean<30*MINUTE||deviation/mean>.2)return null;
 const expectedAt=starts.at(-1)+mean;if(expectedAt<=now||expectedAt>now+30*DAY)return null;
 return {expectedAt,intervalSpreadSeconds:Math.max(120,Math.round(deviation/1000)),sampleCount:starts.length,method:'observed_intervals',estimated:true};
}
export function patterns(buckets,outages){
 const week=Array.from({length:7},(_,day)=>({day,playerSum:0,playerTime:0,downs:0})),hours=Array.from({length:24},(_,hour)=>({hour,playerSum:0,playerTime:0,downs:0}));
 for(const b of buckets){const date=new Date(b.at+9*HOUR);for(const entry of [week[date.getUTCDay()],hours[date.getUTCHours()]]){entry.playerSum+=b.playerSum;entry.playerTime+=b.playerTime}}
 for(const o of outages){const date=new Date(o.started_at+9*HOUR);week[date.getUTCDay()].downs++;hours[date.getUTCHours()].downs++}
 return {weekdays:week.map(x=>({...x,averagePlayers:x.playerTime?x.playerSum/x.playerTime:null})),hours:hours.map(x=>({...x,averagePlayers:x.playerTime?x.playerSum/x.playerTime:null}))};
}
