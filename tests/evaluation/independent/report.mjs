import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import cases from './cases.mjs';
import {score} from './score.mjs';
const hash=createHash('sha256').update(readFileSync(new URL('cases.mjs',import.meta.url))).update(readFileSync(new URL('score.mjs',import.meta.url))).digest('hex');
for(const input of process.argv.slice(2)){
  const data=JSON.parse(readFileSync(input));
  assert.equal(hash,data.fingerprint);
  assert.equal(data.rows.length,new Set(data.rows.map(r=>r.id)).size);
  for(const row of data.rows){
    const c=cases.find(x=>x.id===row.id);
    assert.equal(row.query,c.query);
    assert.equal(row.setup,c.setup);
    if(row.error){assert.equal(row.pass,false);continue;}
    assert.equal(row.turns.length,c.setup?2:1);
    assert.equal(row.pass,!row.turns.some(t=>t.invalid)&&!score(c,row.turns.at(-1)));
  }
  const stats=rows=>({
    questions:rows.length,turns:rows.flatMap(r=>r.turns).length,
    screenedPasses:rows.filter(r=>r.pass).length,
    reasons:Object.fromEntries(Object.entries(Object.groupBy(rows.filter(r=>!r.pass),r=>r.reason)).map(([k,a])=>[k,a.length])),
    invalid:rows.filter(r=>r.turns.some(t=>t.invalid)).map(r=>r.id),
    prematureCommit:rows.filter(r=>r.kind==='ambiguous'&&r.turns[0]?.committed).map(r=>r.id),
    setupWithJournal:rows.filter(r=>r.setup&&r.turns[0]?.events.length).length
  });
  console.log(JSON.stringify({mode:data.mode,total:stats(data.rows),
    byKind:Object.fromEntries(Object.entries(Object.groupBy(data.rows,r=>r.kind)).map(([k,a])=>[k,stats(a)])),
    requests:data.calls.length,successes:data.calls.filter(c=>c.status===200).length,
    minimumSpacingMs:data.calls.length>1?Math.min(...data.calls.slice(1).map((c,i)=>c.start-data.calls[i].start)):null,
    questionsWithSuccessfulCall:new Set(data.calls.filter(c=>c.status===200).map(c=>c.id)).size},null,2));
}
