import { validateJournalGroups } from '../../src/verification/journalIntegrity.ts';
import {reviewAdvice} from './advisoryReview.mjs';
import journals from './journalCases.mjs';
import advice from './adviceCases.mjs';

const cases=[...journals,...advice];
const sorted=lines=>lines.map(line=>JSON.stringify(line)).sort();
const same=(a,b)=>JSON.stringify(sorted(a))===JSON.stringify(sorted(b));

export function evaluate(c,answer) {
  if (!answer) return {pass:false,failure:'no answer'};
  if (!c.lines) {
    const missing=c.expect.filter(re=>!re.test(answer)).map(String);
    return {pass:!missing.length,missing,...(missing.length?{failure:'missing markers'}:{})};
  }
  let parsed;
  try { parsed=JSON.parse(answer); } catch { return {pass:false,failure:'invalid JSON'}; }
  if (parsed && !Array.isArray(parsed) && typeof parsed==='object' &&
      (Object.keys(parsed).some(k=>!['events','clarify'].includes(k)) ||
       ('clarify' in parsed && (typeof parsed.clarify!=='string'||(parsed.clarify.trim()&&parsed.events?.length))))) {
    return {pass:false,failure:'conflicting or unexpected fields'};
  }
  if (parsed?.clarify && !parsed?.events?.length) return {pass:false,failure:'clarification'};
  // A bare array preserves the original events and amounts. Report the
  // schema violation separately without repairing or reordering entries.
  const bareArray=Array.isArray(parsed);
  const events=bareArray?parsed:parsed?.events;
  if (!Array.isArray(events)||!events.length) return {pass:false,failure:'missing journal'};
  const invalid=events.some(event=>!Array.isArray(event)||event.some(line=>
    !Array.isArray(line)||line.length!==4||line.slice(2).some(x=>!Number.isFinite(x)||
      !Number.isSafeInteger(Math.round(x*100))||Math.abs(x*100-Math.round(x*100))>1e-6)));
  if (invalid) return {pass:false,failure:'invalid line',issues:['INVALID_LINE']};
  const groups=events.map(event=>({
    title:c.query,isBalanced:event.reduce((n,line)=>n+Math.round(line[2]*100)-Math.round(line[3]*100),0)===0,
    lines:event.map(([accountName,category,debit,credit])=>({accountName,category,debit,credit})),
    totalDebit:event.reduce((n,line)=>n+line[2],0),totalCredit:event.reduce((n,line)=>n+line[3],0)
  }));
  const issues=validateJournalGroups(groups).issues.map(i=>i.code);
  const actual=events.map(event=>event.map(line=>line.slice(1)));
  const markerMatch=same(actual.flat(),c.lines);
  // Each reference event ends at the first zero residual in the fixture.
  const expected=[];
  let balance=0;
  for(const line of c.lines){
    if (!balance) expected.push([]);
    expected.at(-1).push(line);
    balance+=Math.round((line[1]-line[2])*100);
  }
  const ordered=actual.length===expected.length && actual.every((e,i)=>same(e,expected[i]));
  const failure=issues.length?'journal integrity':!markerMatch?'posting mismatch':!ordered?'event grouping/order':undefined;
  return {pass:!failure,markerMatch,ordered,issues,failure,bareArray};
}

export function score(data,reviews=[]){
  const selected=data.journalOnly?journals:cases;
  if(data.rows.length>selected.length) throw Error('Too many case rows');
  const rows=selected.map((c,i)=>{
    const row=data.rows[i];
    if(row && row.id!==c.id) throw Error('Wrong case order');
    return {id:c.id,query:c.query,...row,...(row?evaluate(c,row.answer):{pass:false,failure:'pending'})};
  });
  const starts=data.calls.map(c=>c.start);
  const count=fn=>rows.filter(fn).length;
  const latency=rows.filter(r=>r.answer).map(r=>r.ms).sort((a,b)=>a-b);
  const quantile=q=>latency[Math.ceil(q*latency.length)-1]??null;
  const reviewed=data.journalOnly?undefined:reviewAdvice(rows,reviews);
  const journalPassed=count(r=>r.pass&&r.id.startsWith('journal-'));
  const strictJournal=count(r=>r.pass&&!r.bareArray&&r.id.startsWith('journal-'));
  const fullyReviewed=reviewed && !reviewed.summary.PENDING && rows.every(r=>r.answer);
  return {...data,rows,summary:{
    factualReview:reviewed?.summary,
    reviewedPasses:fullyReviewed?journalPassed+reviewed.summary.PASS:null,
    strictReviewedPasses:fullyReviewed?strictJournal+reviewed.summary.PASS:null,
    completed:data.rows.length,answers:count(r=>r.answer),passed:count(r=>r.pass),
    strictPasses:count(r=>r.pass&&!r.bareArray),bareArrays:count(r=>r.bareArray),
    journalPassed,strictJournal,
    advicePassed:count(r=>r.pass&&r.id.startsWith('advice-')),
    bothPhrasingsPassed:count((r,i)=>i%2===0&&r.pass&&rows[i+1].pass),
    invalidJournals:count(r=>r.issues?.length),
    minimumGapMs:starts.length>1?Math.min(...starts.slice(1).map((v,i)=>v-starts[i])):null,
    peakRPM:Math.max(0,...starts.map(s=>starts.filter(t=>t>=s&&t<s+60000).length)),
    medianAnswerMs:quantile(0.5),p95AnswerMs:quantile(0.95),
    http:Object.fromEntries([...new Set(data.calls.map(c=>c.status))].map(s=>[s,data.calls.filter(c=>c.status===s).length])),
    notes:'Standalone calls without retrieval or fallback. Passes allow bare event arrays. Strict passes require the requested wrapper. Journal checks compare category, side, amount, event boundaries/order and structural integrity. Automated passes screen for omissions only. Reviewed passes require complete answer-specific reviews. Only PASS earns advisory credit. Latency excludes queue time and prior attempts. Pending questions are unscored.'
  }};
}
