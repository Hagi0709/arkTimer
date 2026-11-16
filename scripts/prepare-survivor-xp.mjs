import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
// The three source columns are index, survivor level, cumulative XP.
const rows=readFileSync(new URL('../data/survivor-xp.tsv',import.meta.url),'utf8').trim().split(/\r?\n/).map(line=>line.split('\t').map(Number));
assert.equal(rows.length,245,'Survivor XP table must cover levels 1–245');
for(let i=0;i<rows.length;i++){
 const row=rows[i];assert.equal(row.length,3);assert.equal(row[0],i);assert.equal(row[1],i+1);
 assert.ok(Number.isSafeInteger(row[2])&&row[2]>=0&&(i===0||row[2]>rows[i-1][2]),'Invalid cumulative XP at level '+(i+1));
}
assert.equal(rows[0][2],0);
const knownMaximum=rows.length,maximum=300,cumulativeXP=rows.map(row=>row[2]),sample=20;
// Continue the geometric growth of the latest 20 per-level costs, preserving all supplied rows.
const costs=cumulativeXP.slice(-sample).map((xp,index)=>xp-cumulativeXP[knownMaximum-sample+index-1]);
const growthRate=(costs.at(-1)/costs[0])**(1/(costs.length-1));
assert.ok(Number.isFinite(growthRate)&&growthRate>=1);
let cost=costs.at(-1);
for(let level=knownMaximum+1;level<=maximum;level++){
 cost*=growthRate;const xp=cumulativeXP.at(-1)+Math.round(cost);
 assert.ok(Number.isSafeInteger(xp)&&xp>cumulativeXP.at(-1));cumulativeXP.push(xp);
}
const meta={source:'https://wikily.gg/ja/ark-survival-ascended/xp-calculator',checkedAt:'2026-11-02',knownMaximum,estimate:{method:'geometric-growth-of-level-costs',sample,growthRate}};
const output='// Supplied XP through Lv245; Lv246–300 estimates follow recent per-level cost growth.\nwindow.ARKSurvivorXPData=Object.freeze({\n ...'+JSON.stringify(meta)+',\n cumulativeXP:Object.freeze('+JSON.stringify(cumulativeXP)+')\n});\n';
writeFileSync(new URL('../survivor-xp-data.js',import.meta.url),output);
