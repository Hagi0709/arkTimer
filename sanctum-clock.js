// Shared by the Worker and browser. All wall-clock times are UTC milliseconds.
export const MS_MINUTE=60000,MS_DAY=86400000,CLOCK_FRESH=5*MS_MINUTE;
export const CLOCK_DEFAULTS=Object.freeze({dayMs:90.2*MS_MINUTE,daySpeed:1,nightSpeed:1,sunrise:360,sunset:1080,autoCorrect:true,profileExplicit:false});
export const SANCTUM_OFFSETS=Object.freeze([60,30,10,5,0]);
export const isDragontopia=info=>String(info?.map||'').replace(/_WP$/i,'').toLowerCase()==='dragontopia';
export const serverTitle=info=>info?.map?`${String(info.map).replace(/_WP$/i,'').replaceAll('_',' ')} ${info.number||''}`.trim():String(info?.name||info?.number||'');
export const parseGameTime=text=>typeof text==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(text)?Number(text.slice(0,2))*60+Number(text.slice(3)):null;
const median=values=>{const v=[...values].sort((a,b)=>a-b),m=Math.floor(v.length/2);return v.length%2?v[m]:(v[m-1]+v[m])/2};
const validDay=n=>Number.isSafeInteger(n)&&n>=0&&n<=100000000;
const clamp=(n,lo,hi)=>Math.min(hi,Math.max(lo,n));
function daylightUntil(minute,p){
 const m=clamp(minute,0,1440),a=p.sunrise,b=p.sunset;
 return a<b?Math.max(0,Math.min(m,b)-Math.min(m,a)):Math.min(m,b)+Math.max(0,m-a);
}
export function phaseAt(minute,p=CLOCK_DEFAULTS){const light=daylightUntil(minute,p),total=daylightUntil(1440,p)/p.daySpeed+(1440-daylightUntil(1440,p))/p.nightSpeed;return (light/p.daySpeed+(minute-light)/p.nightSpeed)/total}
export function minuteAtPhase(phase,p=CLOCK_DEFAULTS){let lo=0,hi=1440;for(let i=0;i<36;i++){const mid=(lo+hi)/2;if(phaseAt(mid,p)<phase)lo=mid;else hi=mid}return (lo+hi)/2}
export function gamePosition(anchor,at,p=CLOCK_DEFAULTS){
 if(!anchor||!validDay(anchor.day)||!Number.isFinite(anchor.minute)||!Number.isFinite(anchor.at)||!Number.isFinite(at))return null;
 const absolute=anchor.day+phaseAt(anchor.minute,p)+(at-anchor.at)/p.dayMs,day=Math.floor(absolute);
 return validDay(day)?{day,minute:minuteAtPhase(absolute-day,p)}:null;
}
export function gameInstant(anchor,day,minute,p){return anchor.at+(day+phaseAt(minute,p)-anchor.day-phaseAt(anchor.minute,p))*p.dayMs}
export function validateClockParams(value={}){
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('補正値を確認してください');
 const p={...CLOCK_DEFAULTS};
 for(const key of Object.keys(p))if(key in value){if(typeof p[key]==='boolean'){if(typeof value[key]!=='boolean')throw Error('補正値を確認してください');p[key]=value[key]}else{if(typeof value[key]!=='number'||!Number.isFinite(value[key]))throw Error('補正値を確認してください');p[key]=value[key]}}
 if(p.dayMs<MS_MINUTE||p.dayMs>1440*MS_MINUTE||p.daySpeed<.01||p.daySpeed>100||p.nightSpeed<.01||p.nightSpeed>100||![p.sunrise,p.sunset].every(v=>Number.isInteger(v)&&v>=0&&v<1440)||p.sunrise===p.sunset)throw Error('補正値を確認してください');
 return p;
}
// DayTime is the integer advertised day, never fractional hours or minutes.
export function observeGameDay(previous,observation,status,now){
 const c={epoch:0,era:0,available:false,dayMs:CLOCK_DEFAULTS.dayMs,periodSamples:[],points:[],...previous},records=[];
 const invalidate=reason=>{if(c.available||c.anchor){c.epoch++;if(reason==='day_rollback')c.era++;records.push({kind:reason,id:`${c.epoch}:${reason}:${now}`,at:now,data:{previous:c.observation??null,observation:observation??null}})}c.available=false;c.anchor=null;c.previousBoundary=null;c.observation=null;c.points=[]};
 if(status!=='online'||!observation||!validDay(observation.day)||!Number.isFinite(observation.sourceAt)||now-observation.sourceAt>CLOCK_FRESH||observation.sourceAt>now+MS_MINUTE){invalidate('unavailable');return {clock:c,records}}
 let old=c.observation;
 if(old&&(now-old.fetchedAt>CLOCK_FRESH||old.sessionId&&observation.sessionId&&old.sessionId!==observation.sessionId)){invalidate('restart_or_gap');old=null}
 if(old&&observation.sourceAt<old.sourceAt){invalidate('source_time_rollback');return {clock:c,records}}
 if(old&&observation.day<old.day){invalidate('day_rollback');old=null}
 c.available=true;
 if(old&&observation.day>old.day){
  const jump=observation.day-old.day,width=now-old.fetchedAt,sourceWidth=observation.sourceAt-old.sourceAt;
  if(jump===1&&width>0&&width<=CLOCK_FRESH&&sourceWidth>0&&sourceWidth<=CLOCK_FRESH){
   const estimatedAt=(old.fetchedAt+now)/2,sourceMidpoint=(old.sourceAt+observation.sourceAt)/2;
   const boundary={day:observation.day,at:sourceMidpoint,minute:0,epoch:c.epoch,uncertaintyMs:Math.max(width,sourceWidth)/2+Math.max(0,now-observation.sourceAt,old.fetchedAt-old.sourceAt),fetchedMidpoint:estimatedAt};
   records.push({kind:'day_change',id:`${c.epoch}:day:${observation.day}`,at:estimatedAt,data:{day:observation.day,beforeFetchedAt:old.fetchedAt,afterFetchedAt:now,beforeSourceAt:old.sourceAt,afterSourceAt:observation.sourceAt,estimatedAt,sourceMidpoint,uncertaintyMs:boundary.uncertaintyMs}});
   if(c.previousBoundary&&c.previousBoundary.epoch===c.epoch){const dayDelta=boundary.day-c.previousBoundary.day,measured=(boundary.at-c.previousBoundary.at)/dayDelta;
    const base=c.dayMs||CLOCK_DEFAULTS.dayMs;
    if(dayDelta===1&&measured>=base*.6&&measured<=base*1.5&&measured>=10*MS_MINUTE&&boundary.uncertaintyMs<base*.12){
     const values=[...(c.periodSamples||[]),measured].slice(-12),mid=median(values),mad=median(values.map(n=>Math.abs(n-mid))),normal=values.filter(n=>Math.abs(n-mid)<=Math.max(3*mad,mid*.08));
     c.periodSamples=values;c.dayMs=median(normal);c.learnedAt=now;
    }else records.push({kind:'abnormal_period',id:`${c.epoch}:period:${observation.day}`,at:now,data:{measured,dayDelta}});
   }
   c.anchor=boundary;c.previousBoundary=boundary;c.points=[...(c.points||[]),boundary].slice(-24);
  }else{invalidate('day_jump');c.available=true}
 }
 c.observation={...observation,fetchedAt:now};
 return {clock:c,records};
}
function fitDayNight(points,p,epoch){
 const unique=[...new Map(points.filter(s=>s.epoch===epoch&&validDay(s.day)&&Number.isFinite(s.minute)).map(s=>[s.at,s])).values()].sort((a,b)=>a.at-b.at);
 let dd=0,dn=0,nn=0,dt=0,nt=0,count=0;
 for(let i=1;i<unique.length;i++){
  const a=unique[i-1],b=unique[i],days=b.day-a.day,total=days*1440+b.minute-a.minute,real=b.at-a.at;
  if(total<30||total>4320||real<MS_MINUTE||real>p.dayMs*3.5)continue;
  const light=days*daylightUntil(1440,p)+daylightUntil(b.minute,p)-daylightUntil(a.minute,p),night=total-light;
  if(light<0||night<0)continue;dd+=light*light;dn+=light*night;nn+=night*night;dt+=light*real;nt+=night*real;count++;
 }
 const determinant=dd*nn-dn*dn;if(count<3||determinant<=dd*nn*.005)return null;
 const x=(dt*nn-nt*dn)/determinant,y=(nt*dd-dt*dn)/determinant,ratio=x/y,dayMs=daylightUntil(1440,p)*x+(1440-daylightUntil(1440,p))*y;
 if(x<=0||y<=0||ratio<.1||ratio>10||dayMs<p.dayMs*.65||dayMs>p.dayMs*1.4)return null;
 // Check residuals rather than accepting a fitted but inconsistent clock correction.
 const predicted={...p,dayMs,daySpeed:1,nightSpeed:ratio},errors=unique.slice(1).map((b,i)=>Math.abs(gameInstant(unique[i],b.day,b.minute,predicted)-b.at));
 if(median(errors)>Math.max(2*MS_MINUTE,p.dayMs*.04))return null;
 return {dayMs,daySpeed:1,nightSpeed:ratio};
}
export function effectiveClock(state,user={},now){
 const c=state?.gameClock||{epoch:0,era:0,available:state?.uiStatus==='online',observation:{day:state?.data?.day,sourceAt:state?.sourceUpdatedAt}},p=validateClockParams(user.params||{}),validUntil=Math.min((state?.lastSuccessAt||0)+CLOCK_FRESH,(c.observation?.sourceAt||state?.lastSuccessAt||0)+CLOCK_FRESH),empty={known:false,reason:'unanchored',params:p,epoch:c?.epoch??0,era:c?.era??0,anchor:null,validUntil};
 if(state?.uiStatus!=='online'||!state.lastSuccessAt||now>validUntil||!c?.available)return {...empty,reason:'unavailable'};
 if(p.autoCorrect&&c.learnedAt>(user.paramsAt||0)&&Number.isFinite(c.dayMs))p.dayMs=c.dayMs;
 if(p.autoCorrect){const closes=(user.events||[]).filter(e=>e.epoch===c.epoch&&e.type==='close').sort((a,b)=>a.at-b.at),samples=[];for(let i=1;i<closes.length;i++){const delta=closes[i].closeDay-closes[i-1].closeDay,period=(closes[i].at-closes[i-1].at)/delta;if(delta>=5&&delta%5===0&&period>p.dayMs*.6&&period<p.dayMs*1.5&&closes[i].at>Math.max(c.learnedAt||0,user.paramsAt||0))samples.push(period)}if(samples.length)p.dayMs=median(samples.slice(-8))}
 if(p.autoCorrect&&!p.profileExplicit){const fitted=fitDayNight([...(c.points||[]),...(user.samples||[])],p,c.epoch);if(fitted){Object.assign(p,fitted);p.profileMeasured=true}}
 let anchor=user.anchor?.epoch===c.epoch?user.anchor:null;
 if(c.anchor?.epoch===c.epoch&&(!anchor||p.autoCorrect&&c.anchor.at>anchor.at))anchor=c.anchor;
 if(!anchor)return {...empty,params:p};
 const current=gamePosition(anchor,now,p);if(!current)return {...empty,reason:'invalid_position'};
 const o=c.observation;
 if(o&&o.sourceAt>anchor.at){const atSource=gamePosition(anchor,o.sourceAt,p);if(!atSource||Math.abs(atSource.day-o.day)>1||atSource.day!==o.day&&Math.min(atSource.minute,1440-atSource.minute)>90)return {...empty,reason:'day_mismatch',params:p}}
 const duration=Number.isFinite(user.durationMs)?user.durationMs:134/90.2*p.dayMs;
 return {known:true,estimated:true,params:p,anchor,epoch:c.epoch,era:c.era||0,day:current.day,minute:current.minute,validUntil,
  durationMs:clamp(duration,p.dayMs*.1,p.dayMs*4.8),events:(user.events||[]).filter(e=>e.epoch===c.epoch),openingMode:Number.isFinite(user.durationMs)?'measured_duration':p.profileMeasured||p.profileExplicit?'game_time':'duration_prior'};
}
export function windowForDay(clock,closeDay){
 if(!clock.known)return null;
 const close=clock.events?.findLast(e=>e.closeDay===closeDay&&e.type==='close'),open=clock.events?.findLast(e=>e.closeDay===closeDay&&e.type==='open');
 const closesAt=close?.at??gameInstant(clock.anchor,closeDay,0,clock.params),opensAt=open?.at??(clock.openingMode==='game_time'?gameInstant(clock.anchor,closeDay-2,690,clock.params):closesAt-clock.durationMs);
 return {closeDay,opensAt:Math.round(opensAt),closesAt:Math.round(closesAt)};
}
export function sanctumAt(clock,now){
 if(!clock?.known||now>clock.validUntil)return {known:false,day:null,minute:null,open:null,opensAt:null,closesAt:null,nextAt:null};
 const position=gamePosition(clock.anchor,now,clock.params);if(!position)return {known:false};
 let closeDay=5*Math.floor((position.day-1)/5)+6,window=windowForDay(clock,closeDay);if(window.closesAt<=now){closeDay+=5;window=windowForDay(clock,closeDay)}const open=now>=window.opensAt&&now<window.closesAt;
 return {known:true,estimated:true,...position,...window,open,nextAt:open?window.closesAt:window.opensAt};
}
export function validateSanctumPrefs(value){
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('通知条件を確認してください');
 const result={};for(const type of ['open','close'])for(const offset of SANCTUM_OFFSETS){const key=type+offset;if(key in value&&typeof value[key]!=='boolean')throw Error('通知条件を確認してください');result[key]=value[key]===true}return result;
}
export function plannedSanctumAlerts(clock,prefs,now){
 const current=sanctumAt(clock,now);if(!current.known)return [];
 const result=[];
 const ahead=Math.ceil(60*MS_MINUTE/(5*clock.params.dayMs))+1;
 for(let cycle=-1;cycle<=ahead;cycle++){const closeDay=current.closeDay+5*cycle;if(closeDay<1)continue;const w=windowForDay(clock,closeDay);
  for(const type of ['open','close'])for(const offset of SANCTUM_OFFSETS){const kind=type+offset,due=(type==='open'?w.opensAt:w.closesAt)-offset*MS_MINUTE;if(prefs[kind]&&due>=now-90000&&due<=now+clock.params.dayMs*10)result.push({kind,closeDay,epoch:clock.epoch,era:clock.era,due,expires:due+90000})}
 }
 return result;
}
export function correctClock(current,globalClock,input,now){
 const p=validateClockParams(input.params||current.params||{});
 if(!validDay(input.day)||parseGameTime(input.time)===null)throw Error('ゲーム内日数と時刻を確認してください');
 if(Number.isFinite(input.openObservedAt)&&Number.isFinite(input.closeObservedAt)&&input.openObservedAt>=input.closeObservedAt)throw Error('解放・閉鎖の実測日時の順序を確認してください');
 const minute=parseGameTime(input.time),epoch=globalClock?.epoch??0,anchor={day:input.day,minute,at:now,epoch,source:'manual'},u={...current,params:p,anchor,revision:(current.revision||0)+1,requestId:input.requestId};
 if(JSON.stringify(p)!==JSON.stringify(current.params||CLOCK_DEFAULTS))u.paramsAt=now;
 u.samples=[...(current.samples||[]).filter(s=>s.epoch===epoch),anchor].slice(-24);
 const events=[];
 for(const type of ['open','close']){const at=input[type+'ObservedAt'];if(at===undefined||at===null)continue;if(!Number.isFinite(at)||at>now+MS_MINUTE||at<now-30*MS_DAY)throw Error('実測日時を確認してください');const pos=gamePosition(anchor,at,p);if(!pos)throw Error('実測日時を確認してください');const closeDay=type==='close'?5*Math.round((pos.day-1)/5)+1:5*Math.round((pos.day+2-1)/5)+1;if(closeDay<1)throw Error('実測日時を確認してください');const gameDay=type==='close'?closeDay:closeDay-2,gameMinute=type==='close'?0:690;if(Math.abs(gameInstant(anchor,gameDay,gameMinute,p)-at)>p.dayMs*.35)throw Error('実測日時とゲーム内日時が一致しません。補正値を確認してください');events.push({type,at,closeDay,epoch});u.samples.push({day:gameDay,minute:gameMinute,at,epoch,source:type+'_observed'})}
 const all=[...new Map([...(current.events||[]).filter(e=>e.epoch===epoch),...events].map(e=>[e.type+':'+e.closeDay,e])).values()].slice(-24),durations=[];
 for(const close of all.filter(e=>e.type==='close').sort((a,b)=>a.at-b.at)){const open=all.find(e=>e.type==='open'&&e.closeDay===close.closeDay&&e.at<close.at);if(open&&close.at-open.at>p.dayMs*.2&&close.at-open.at<p.dayMs*3)durations.push(close.at-open.at)}
 if(durations.length)u.durationMs=median(durations.slice(-8));u.events=all;u.samples=u.samples.slice(-32);
 return {user:u,events};
}
