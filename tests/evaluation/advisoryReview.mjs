// A marker match is a screening result. A factual verdict applies only
// to the exact case, question and response the reviewer inspected.
import { createHash } from 'node:crypto';
import advice from './adviceCases.mjs';

export function reviewKey(id,query,answer) {
  return createHash('sha256').update(JSON.stringify([id,query,answer])).digest('hex');
}

export function reviewAdvice(rows, reviews=[]) {
  const judgments=new Map();
  for(const item of reviews){
    if(judgments.has(item.key)||!['PASS','PARTIAL','FAIL','UNVERIFIED'].includes(item.verdict)||
        !item.reason?.trim()||!item.basis?.trim()) throw Error('Duplicate or incomplete review');
    judgments.set(item.key,item);
  }
  const answers=new Map();
  for(const row of rows){
    if(answers.has(row.id)) throw Error('Duplicate case '+row.id);
    answers.set(row.id,row);
  }
  const cases=advice.map(({id,query,expect})=>{
    const row=answers.get(id);
    if(row?.query && row.query!==query) throw Error('Question changed for '+id);
    const answer=row?.answer??'';
    const key=reviewKey(id,query,answer);
    const review=answer.trim()?judgments.get(key):undefined;
    const verdict=review?.verdict??'PENDING';
    const markerPass=expect.every(re=>re.test(answer));
    return {id,key,query,answer,markerPass,verdict,basis:review?.basis,reason:review?.reason};
  });
  const count=fn=>cases.filter(fn).length;
  const summary=Object.fromEntries(['PASS','PARTIAL','FAIL','UNVERIFIED','PENDING'].map(v=>[v,count(r=>r.verdict===v)]));
  summary.markerPasses=count(r=>r.markerPass);
  summary.bothPhrasingsPass=count((r,i)=>i%2===0&&r.verdict==='PASS'&&cases[i+1].verdict==='PASS');
  return {summary,cases};
}
