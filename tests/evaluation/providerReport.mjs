import {readFileSync,writeFileSync} from 'node:fs';
import {score} from './directScore.mjs';
const [prefix,out]=process.argv.slice(2);
const read=name=>JSON.parse(readFileSync(prefix+'-'+name+'.json'));
const combined=read('combined');
const results={gemini:score(read('gemini')),groq:score(read('groq')),combined};
const rows=combined.rows;
const count=fn=>rows.filter(fn).length;
const summary=combined.summary={
  completed:rows.length,passed:count(r=>r.pass),
  journalPassed:count(r=>r.pass&&r.id.startsWith('journal-')),
  advicePassed:count(r=>r.pass&&r.id.startsWith('advice-')),
  bothPhrasingsPassed:count((r,i)=>i%2===0&&r.pass&&rows[i+1]?.pass),
  invalidJournals:count(r=>r.failure==='journal integrity'),
  referencePasses:count(r=>r.pass&&r.referenceOnly),
  illustrationPasses:count(r=>r.pass&&r.illustrationOnly),
  passesExcludingReferencesAndIllustrations:count(r=>r.pass&&!r.referenceOnly&&!r.illustrationOnly),
  withRequest:count(r=>r.requests),passedWithRequest:count(r=>r.requests&&r.pass),
  notes:'Alternating pairs. Includes local fallbacks. API dispatch does not establish authorship. External lookup disabled as in previous phases. Uses the same journal and advisory checks as standalone runs.',
  pacing:{}
};
for(const name of ['gemini','groq']){
  const starts=[...results[name].calls,...combined.calls.filter(c=>c.provider===name)].map(c=>c.start).sort((a,b)=>a-b);
  summary.pacing[name]={allRunsDispatches:starts.length,
    minimumGapMs:starts.length>1?Math.min(...starts.slice(1).map((v,i)=>v-starts[i])):null,
    peakRPM:Math.max(0,...starts.map(s=>starts.filter(t=>t>=s&&t<s+60000).length))};
}
for(const [name,data] of Object.entries(results)){
  console.log(name,JSON.stringify(data.summary));
  writeFileSync(out+'-'+name+'.json',JSON.stringify(data,null,2));
}
const csv=[['Case','Question','Gemini','Groq','Combined','Combined answer path','Provider requests']];
const label=r=>r?.pass?'pass':r?.failure??'pending';
for(const [i,r] of results.gemini.rows.entries()){
  const system=rows[i];
  csv.push([r.id,r.query,label(r),label(results.groq.rows[i]),label(system),system?.path||system?.scenario||'',system?.requests??'']);
}
writeFileSync(out+'-cases.csv',csv.map(row=>row.map(v=>'"'+String(v).replaceAll('"','""')+'"').join(',')).join('\r\n'));
