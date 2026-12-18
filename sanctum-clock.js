// Shared by Worker/browser. Real times are Unix timestamps in milliseconds.
export const MS_MINUTE=60000,MS_DAY=86400000,CLOCK_FRESH=5*MS_MINUTE;
export const DRAGONTOPIA_HOUR_DURATION=Object.freeze([
 239.20,241.47,242.48,238.27,238.18,276.37,288.53,284.11,
 287.32,289.34,284.88,286.28,289.24,285.91,286.67,289.03,
 286.17,287.03,288.42,289.55,256.30,242.35,240.73,239.63
]);
export const DAY_DURATION=DRAGONTOPIA_HOUR_DURATION.reduce((sum,seconds)=>sum+seconds,0);
// The measured inputs have hundredth-second precision. Integer milliseconds
// preserve those original measurements; corrected slots are never rounded.
const BASE_HOUR_MS=Object.freeze(DRAGONTOPIA_HOUR_DURATION.map(seconds=>Math.round(seconds*1000)));
const BASE_PREFIX_MS=Object.freeze(BASE_HOUR_MS.reduce((a,ms)=>[...a,a.at(-1)+ms],[0]));
const BASE_DAY_MS=BASE_PREFIX_MS.at(-1);
export const HOUR_CUMULATIVE=Object.freeze(BASE_PREFIX_MS.map(ms=>ms/1000));
export const CLOCK_DEFAULTS=Object.freeze({dayMs:DAY_DURATION*1000});
export const SANCTUM_OPEN_MINUTE=11*60+45;
export const SANCTUM_OPEN_DURATION_SECONDS=8040;
export const SANCTUM_OFFSETS=Object.freeze([60,30,10,5,0]);
export const isDragontopia=info=>String(info?.map||'').replace(/_WP$/i,'').toLowerCase()==='dragontopia';
export const serverTitle=info=>info?.map?`${String(info.map).replace(/_WP$/i,'').replaceAll('_',' ')} ${info.number||''}`.trim():String(info?.name||info?.number||'');
export const parseGameTime=text=>typeof text==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(text)?Number(text.slice(0,2))*60+Number(text.slice(3)):null;
const validDay=n=>Number.isSafeInteger(n)&&n>=0&&n<=100000000;
export function secondsAtMinute(minute){
 if(!Number.isFinite(minute)||minute<0||minute>1440)throw Error('Invalid game minute');
 if(minute===1440)return DAY_DURATION;
 return baseMillisAtMinute(minute)/1000;
}
function baseMillisAtMinute(minute){if(minute===1440)return BASE_DAY_MS;const hour=Math.floor(minute/60);return BASE_PREFIX_MS[hour]+(minute-hour*60)/60*BASE_HOUR_MS[hour]}
export function minuteAtSeconds(seconds){
 if(!Number.isFinite(seconds)||seconds<0||seconds>DAY_DURATION)throw Error('Invalid day seconds');
 if(seconds===DAY_DURATION)return 1440;
 let lo=0,hi=24;while(lo+1<hi){const mid=(lo+hi)>>1;if(HOUR_CUMULATIVE[mid]<=seconds)lo=mid;else hi=mid}
 return lo*60+(seconds-HOUR_CUMULATIVE[lo])/DRAGONTOPIA_HOUR_DURATION[lo]*60;
}
// A cycle starts at Day 5k+1 00:00 (closed). Days 5k+1..3 stay
// unscaled; Day 5k+4 switches at 11:45, including only the last quarter
// of the 11:00 hour. Day 5k+5 is entirely scaled, ending at Day 5k+6 00:00.
const OPEN_BASE_OFFSET_MS=3*BASE_DAY_MS+baseMillisAtMinute(SANCTUM_OPEN_MINUTE);
export const SANCTUM_BASE_OPEN_SECONDS=(5*BASE_DAY_MS-OPEN_BASE_OFFSET_MS)/1000;
export const SANCTUM_RATE_SCALE=SANCTUM_OPEN_DURATION_SECONDS/SANCTUM_BASE_OPEN_SECONDS;
const OPEN_DURATION_MS=SANCTUM_OPEN_DURATION_SECONDS*1000;
export const CYCLE_DURATION_MS=OPEN_BASE_OFFSET_MS+OPEN_DURATION_MS;
function correctedOffset(baseMs){
 if(baseMs<=OPEN_BASE_OFFSET_MS)return baseMs;
 // Integral of the baseline slots multiplied by SANCTUM_RATE_SCALE.
 // Normalized progress keeps the complete open interval exactly 8,040s,
 // without rounding individual hours or accumulating corrected tables.
 return OPEN_BASE_OFFSET_MS+(baseMs-OPEN_BASE_OFFSET_MS)/(SANCTUM_BASE_OPEN_SECONDS*1000)*OPEN_DURATION_MS;
}
const CYCLE_DAY_OFFSETS=Object.freeze(Array.from({length:6},(_,day)=>correctedOffset(day*BASE_DAY_MS)));
function cyclePosition(day,minute){
 const cycle=Math.floor((day-1)/5),index=day-1-cycle*5;
 return {cycle,offset:correctedOffset(index*BASE_DAY_MS+baseMillisAtMinute(minute))};
}
export function gamePosition(anchor,at){
 if(!anchor||!validDay(anchor.day)||!Number.isFinite(anchor.minute)||anchor.minute<0||anchor.minute>=1440||!Number.isFinite(anchor.at)||!Number.isFinite(at))return null;
 const start=cyclePosition(anchor.day,anchor.minute),elapsed=start.offset+(at-anchor.at);
 let cycles=Math.floor(elapsed/CYCLE_DURATION_MS),offset=elapsed-cycles*CYCLE_DURATION_MS;
 // Absorb binary64 Unix-ms representation error only at day boundaries.
 // Durations and correction coefficients are not quantized.
 const precisionMs=Math.max(.001,Number.EPSILON*Math.max(Math.abs(at),Math.abs(anchor.at))*2);
 for(const boundary of CYCLE_DAY_OFFSETS)if(Math.abs(offset-boundary)<precisionMs){offset=boundary;break}
 if(offset===CYCLE_DURATION_MS){cycles++;offset=0}
 let index=0;while(index<4&&offset>=CYCLE_DAY_OFFSETS[index+1])index++;
 const day=(start.cycle+cycles)*5+1+index;
 const baseMs=offset<=OPEN_BASE_OFFSET_MS?offset:OPEN_BASE_OFFSET_MS+(offset-OPEN_BASE_OFFSET_MS)/OPEN_DURATION_MS*(SANCTUM_BASE_OPEN_SECONDS*1000);
 const minute=minuteAtSeconds(Math.max(0,Math.min(BASE_DAY_MS,baseMs-index*BASE_DAY_MS))/1000);
 const nearestMinute=Math.round(minute),minutePrecision=precisionMs*60/(BASE_HOUR_MS[Math.min(23,Math.floor(minute/60))]*(offset>=OPEN_BASE_OFFSET_MS?SANCTUM_RATE_SCALE:1));
 const normalized=nearestMinute<1440&&Math.abs(minute-nearestMinute)<minutePrecision?nearestMinute:minute;
 return validDay(day)?{day,minute:normalized}:null;
}
export function gameInstant(anchor,day,minute){
 const start=cyclePosition(anchor.day,anchor.minute),target=cyclePosition(day,minute);
 // Shared cycle origin for every target, including midnight and event times.
 return (anchor.at-start.offset)+(target.cycle-start.cycle)*CYCLE_DURATION_MS+target.offset;
}
// DayTime is an integer day. Repeated cached samples do not narrow the SOURCE bracket.
export function observeGameDay(previous,observation,status,now){
 const c={epoch:0,era:0,available:false,...previous},records=[];
 for(const key of ['dayMs','periodSamples','learnedAt','points','previousBoundary'])delete c[key];
 const invalidate=reason=>{if(c.available||c.anchor||c.observation){c.epoch++;if(reason==='day_rollback')c.era++;records.push({kind:reason,id:`${c.epoch}:${reason}:${now}`,at:now,data:{previous:c.observation??null,observation:observation??null}})}c.available=false;c.anchor=null;c.observation=null;delete c.suspendedAt};
 if(status==='offline'){invalidate('offline');return {clock:c,records}}
 if(status!=='online'||!observation||!validDay(observation.day)||!Number.isFinite(observation.sourceAt)||now-observation.sourceAt>CLOCK_FRESH||observation.sourceAt>now+MS_MINUTE){
  // An unavailable API is not evidence that the game stopped. Suspend display
  // and notifications, retaining the last confirmed observation for recovery.
  // Repeated failures must not refresh the continuity window or erase midnight.
  if(c.available){c.suspendedAt=now;records.push({kind:'fetch_gap',id:`${c.epoch}:fetch_gap:${now}`,at:now,data:{previous:c.observation??null}})}
  c.available=false;return {clock:c,records};
 }
 let old=c.observation;
 if(old&&(now-old.fetchedAt>CLOCK_FRESH||old.sessionId&&observation.sessionId&&old.sessionId!==observation.sessionId||c.suspendedAt&&(!old.sessionId||!observation.sessionId))){invalidate('restart_or_gap');old=null}
 if(old&&observation.sourceAt<old.sourceAt){invalidate('source_time_rollback');return {clock:c,records}}
 if(old&&observation.day<old.day){invalidate('day_rollback');old=null}
 // A repeated cached snapshot cannot prove the interrupted feed has recovered.
 // Do not move fetchedAt forward until a genuinely newer source sample arrives.
 if(c.suspendedAt&&old&&observation.sourceAt===old.sourceAt)return {clock:c,records};
 c.available=true;c.lastNormalAt=now;
 if(old&&observation.day>old.day){
  const width=now-old.fetchedAt,sourceWidth=observation.sourceAt-old.sourceAt;
  if(observation.day-old.day===1&&width>0&&width<=CLOCK_FRESH&&sourceWidth>0&&sourceWidth<=CLOCK_FRESH){
   const fetchedMidpoint=(old.fetchedAt+now)/2,sourceMidpoint=(old.sourceAt+observation.sourceAt)/2;
   const at=observation.sourceTrusted===false||old.sourceTrusted===false?fetchedMidpoint:sourceMidpoint;
   const uncertaintyMs=Math.max(width,sourceWidth)/2+Math.max(0,now-observation.sourceAt,old.fetchedAt-old.sourceAt);
   c.anchor={day:observation.day,minute:0,at,epoch:c.epoch,source:'midnight',syncedAt:now,uncertaintyMs};c.lastSyncAt=now;c.syncLostAt=null;
   records.push({kind:'day_change',id:`${c.epoch}:day:${observation.day}`,at,data:{day:observation.day,beforeFetchedAt:old.fetchedAt,afterFetchedAt:now,beforeSourceAt:old.sourceAt,afterSourceAt:observation.sourceAt,estimatedAt:at,fetchedMidpoint,sourceMidpoint,lastSyncAt:now,uncertaintyMs}});
  }else{invalidate('day_jump');c.available=true}
 }
 if(c.suspendedAt){records.push({kind:'fetch_recovered',id:`${c.epoch}:fetch_recovered:${now}`,at:now,data:{suspendedAt:c.suspendedAt,previous:old??null,observation}});delete c.suspendedAt}
 c.observation={...observation,fetchedAt:now};return {clock:c,records};
}
export function effectiveClock(state,user={},now){
 const c=state?.gameClock||{epoch:0,era:0,available:state?.uiStatus==='online',observation:{day:state?.data?.day,sourceAt:state?.sourceUpdatedAt}},validUntil=Math.min((state?.lastSuccessAt||0)+CLOCK_FRESH,(c.observation?.sourceAt||state?.lastSuccessAt||0)+CLOCK_FRESH),empty={known:false,reason:'unanchored',params:CLOCK_DEFAULTS,epoch:c.epoch??0,era:c.era??0,anchor:null,validUntil};
 if(state?.uiStatus!=='online'||!state.lastSuccessAt||now>validUntil||!c.available)return {...empty,reason:'unavailable'};
 let anchor=user.anchor?.epoch===c.epoch?user.anchor:null;
 if(c.anchor?.epoch===c.epoch&&(!anchor||(c.anchor.syncedAt||c.lastSyncAt||c.anchor.at)>anchor.at))anchor=c.anchor;
 if(!anchor)return empty;
 if(c.syncLostAt&&anchor.at<=c.syncLostAt)return {...empty,reason:'prediction_overdue'};
 const current=gamePosition(anchor,now);if(!current)return {...empty,reason:'invalid_position'};
 const day=c.observation?.day;
 const nextMidnightAt=validDay(day)?gameInstant(anchor,day+1,0):gameInstant(anchor,current.day+1,0);
 let sourceMismatch=false;
 if(c.observation?.sourceAt>anchor.at){const atSource=gamePosition(anchor,c.observation.sourceAt);if(!atSource||Math.abs(atSource.day-day)>1)return {...empty,reason:'day_mismatch'};if(atSource.day!==day)sourceMismatch=Math.abs(c.observation.sourceAt-gameInstant(anchor,Math.max(atSource.day,day),0))>5*MS_MINUTE}
 if(now-nextMidnightAt>5*MS_MINUTE)return {...empty,reason:'prediction_overdue',nextMidnightAt};
 if(sourceMismatch)return {...empty,reason:'day_mismatch'};
 return {...empty,known:true,estimated:true,reason:null,anchor,...current,nextMidnightAt};
}
export function pollInterval(clock,now){
 if(!clock?.known||!Number.isFinite(clock.nextMidnightAt))return 60000;
 const remaining=clock.nextMidnightAt-now;if(remaining< -5*MS_MINUTE)return 60000;
 return remaining<=MS_MINUTE?5000:remaining<=5*MS_MINUTE?15000:60000;
}
export function nextPollAt(clock,lastPollAt,now){
 let next=lastPollAt+pollInterval(clock,now);
 if(clock?.known&&clock.nextMidnightAt>now+MS_MINUTE)next=Math.min(next,clock.nextMidnightAt-(clock.nextMidnightAt-now>5*MS_MINUTE?5*MS_MINUTE:MS_MINUTE));
 return Math.max(now,next);
}
export function windowForDay(clock,closeDay){
 if(!clock.known)return null;
 return {closeDay,opensAt:gameInstant(clock.anchor,closeDay-2,SANCTUM_OPEN_MINUTE),closesAt:gameInstant(clock.anchor,closeDay,0)};
}
export function sanctumAt(clock,now){
 if(!clock?.known||now>clock.validUntil)return {known:false,day:null,minute:null,open:null,opensAt:null,closesAt:null,nextAt:null};
 const position=gamePosition(clock.anchor,now);if(!position)return {known:false};
 let closeDay=5*Math.floor((position.day-1)/5)+6,window=windowForDay(clock,closeDay);if(window.closesAt<=now){closeDay+=5;window=windowForDay(clock,closeDay)}
 const open=now>=window.opensAt&&now<window.closesAt;return {known:true,estimated:true,...position,...window,open,nextAt:open?window.closesAt:window.opensAt};
}
export function validateSanctumPrefs(value){
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('通知条件を確認してください');
 const result={};for(const type of ['open','close'])for(const offset of SANCTUM_OFFSETS){const key=type+offset;if(key in value&&typeof value[key]!=='boolean')throw Error('通知条件を確認してください');result[key]=value[key]===true}return result;
}
export function plannedSanctumAlerts(clock,prefs,now){
 const current=sanctumAt(clock,now);if(!current.known)return [];
 const result=[];for(let cycle=-1;cycle<=1;cycle++){const closeDay=current.closeDay+5*cycle;if(closeDay<1)continue;const w=windowForDay(clock,closeDay);
  for(const type of ['open','close'])for(const offset of SANCTUM_OFFSETS){const kind=type+offset,due=(type==='open'?w.opensAt:w.closesAt)-offset*MS_MINUTE;if(prefs[kind]&&due>=now-90000&&due<=now+2*CYCLE_DURATION_MS)result.push({kind,closeDay,epoch:clock.epoch,era:clock.era,due,expires:due+90000})}
 }return result;
}
export function correctClock(current,globalClock,input,now){
 if(!validDay(input.day)||parseGameTime(input.time)===null)throw Error('ゲーム内日数と時刻を確認してください');
 const anchor={day:input.day,minute:parseGameTime(input.time),at:now,epoch:globalClock?.epoch??0,source:'manual'};
 return {user:{...current,anchor,revision:(current.revision||0)+1,requestId:input.requestId},events:[]};
}
