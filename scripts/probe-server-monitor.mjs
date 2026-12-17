import {mkdir,writeFile} from 'node:fs/promises';
import {officialCatalog,officialInfo,observationFor} from '../server-monitor-core.js';
const url='https://cdn2.arkdedicated.com/servers/asa/officialserverlist.json';
const response=await fetch(url,{signal:AbortSignal.timeout(20000)});
if(!response.ok)throw Error('Official list HTTP '+response.status);
const rows=await response.json(),catalog=officialCatalog(rows),number=process.argv[2]||'6564';
const matches=rows.filter(r=>officialInfo(r)?.number===number);
const result={at:new Date().toISOString(),status:response.status,servers:rows.length,catalogBytes:new TextEncoder().encode(JSON.stringify(catalog)).length,number,matches:matches.map(r=>({info:officialInfo(r),observation:observationFor(r,Date.now()),raw:r}))};
await mkdir('.wrangler',{recursive:true});await writeFile('.wrangler/monitor-live-probe.json',JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result,null,2));
