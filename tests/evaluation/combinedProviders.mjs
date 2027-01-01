// Combined system benchmark. Run after the standalone jobs finish or pause.
// Share any outstanding Retry-After deadline with the application transport.
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {setTimeout as wait} from 'node:timers/promises';
import {processAccountingQuery} from '../../src/services/geminiService.ts';
import {calculateDoubleEntries} from '../../src/engine/accountingEngine.ts';
import {validateJournalGroups} from '../../src/verification/journalIntegrity.ts';
import {DEFAULT_PROVIDER_SETTINGS} from '../../src/types/provider.ts';
import {pacedFetch} from './providerPacing.mjs';
import {evaluate} from './directScore.mjs';
import journals from './journalCases.mjs';
import advice from './adviceCases.mjs';

const prefix=process.argv[2];
const geminiOnly=process.argv.includes('--gemini');
const adviceOnly=process.argv.includes('--advice');
if(!prefix || !process.env.GEMINI_API_KEY || (!geminiOnly && !process.env.GROQ_API_KEY)) throw Error('Need output prefix and selected provider keys');
const data={calls:[],rows:[]};
const resume={};
for(const provider of geminiOnly?['gemini']:['gemini','groq']){
  const file=prefix+'-'+provider+'.json';
  if(existsSync(file)) resume[provider]=JSON.parse(readFileSync(file)).calls.at(-1)?.resumeAt??0;
}
await wait(Math.max(0,...Object.values(resume).filter(t=>t-Date.now()<=5300).map(t=>t-Date.now())));
const original=globalThis.fetch;
const hosts=new Map([['api.groq.com','groq'],['generativelanguage.googleapis.com','gemini']]);
let row;
let groqExhausted = false;
let groqReady = 0;
const spillover = process.argv.includes('--gemini-on-groq-limit');
const dispatch=pacedFetch(async(url,...args)=>{
  const provider=hosts.get(new URL(url.url??url).hostname);
  const start=Date.now();
  const call={provider,id:row.id,start,status:0};
  data.calls.push(call);
  try {
    const res=await original(url,...args);
    call.status=res.status;
    if(provider==='groq'){
      const remaining=res.headers.get('x-ratelimit-remaining-requests');
      const tokens=res.headers.get('x-ratelimit-remaining-tokens');
      if(remaining!==null && Number(remaining)===0) groqExhausted=true;
      // Reserve prompt headroom between questions, outside the app deadline.
      const capacity=Number(res.headers.get('x-ratelimit-limit-tokens'));
      if(tokens!==null && capacity>0){
        const reserve=Math.min(4600, capacity);
        groqReady=Date.now()+Math.max(0,(reserve-Number(tokens))*60000/capacity);
      }
      call.remainingRequests=remaining;
      call.remainingTokens=tokens;
    }
    if(res.status===429){
      const retry=res.headers.get('retry-after');
      call.retrySeconds=Number(retry)||Math.max(0,(Date.parse(retry)-Date.now())/1000)||60;
      resume[provider]=Date.now()+call.retrySeconds*1000;
    }
    return res;
  } catch(error){call.error=error.name;throw error;} finally {call.ms=Date.now()-start;}
});
globalThis.fetch=async(url,...args)=>{
  const provider=hosts.get(new URL(url.url??url).hostname);
  if(!provider || provider!==row.provider) return new Response(null,{status:404});
  const remaining=(resume[provider]??0)-Date.now();
  if(remaining>0){
    row.cooldown=true;
    return new Response(null,{status:429,headers:{'retry-after':String(Math.ceil(remaining/1000))}});
  }
  return dispatch(url,...args);
};
const cases=adviceOnly?advice:[...journals,...advice];
const selected=process.argv.slice(3).filter(arg=>!arg.startsWith('--'));
if(selected.some(id=>!cases.some(c=>c.id===id))) throw Error('Unknown case ID');
for(const [i,c] of cases.entries()){
  if(selected.length&&!selected.includes(c.id)) continue;
  const assigned=!geminiOnly && [0,3].includes(i%4)?'groq':'gemini';
  const provider=assigned==='groq' && spillover && groqExhausted?'gemini':assigned;
  if(provider==='groq'){
    if(groqExhausted) break;
    await wait(Math.max(0,Math.max(groqReady,resume.groq||0)-Date.now()));
  }
  const settings=provider==='gemini'
    ?{...DEFAULT_PROVIDER_SETTINGS,activeProvider:provider,gemini:{apiKey:process.env.GEMINI_API_KEY.trim(),model:'gemini-3.5-flash-lite'}}
    :{...DEFAULT_PROVIDER_SETTINGS,activeProvider:provider,freeProviderKeys:{groq:process.env.GROQ_API_KEY.trim()}};
  const start=Date.now();
  row={id:c.id,query:c.query,assigned,provider};
  try{
    const r=await processAccountingQuery(c.query,null,'SFRS_I',settings);
    row.path=r.answerPath;
    row.providerStatus=r.providerStatus;
    row.failureStatus=r.advisoryFailureStatus;
    row.scenario=r.scenarioState.scenarioType;
    row.clarifications=r.clarifications?.length||0;
    if(c.lines){
      const groups=calculateDoubleEntries(r.scenarioState,'SFRS_I').groups;
      row.integrity=groups.length?validateJournalGroups(groups).isValid:null;
      row.events=groups.map(g=>g.lines.map(l=>[l.accountName,l.category,l.debit,l.credit]));
      Object.assign(row,evaluate(c,JSON.stringify({events:row.events})));
      if(groups.length&&!validateJournalGroups(groups).isValid){
        row.pass=false;
        row.failure='journal integrity';
      }
    }else{
      Object.assign(row,evaluate(c,r.messageText));
      Object.assign(row,{answer:r.messageText,complete:r.scenarioState.isComplete});
      row.referenceOnly=row.path==='LOCAL_ACCOUNTING_REFERENCE';
      row.illustrationOnly=r.messageText.includes('Illustration using your assumptions only');
    }
  }catch{
    row.pass=false;
    row.failure='exception';
  }
  row.ms=Date.now()-start;
  row.requests=data.calls.filter(x=>x.id===row.id).length;
  data.rows.push(row);
  writeFileSync(prefix+'-combined.json',JSON.stringify(data,null,2));
  if(process.argv.includes('--stop-on-quota') && data.calls.some(call=>call.status===429)) break;
}
