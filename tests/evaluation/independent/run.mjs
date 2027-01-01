import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {processAccountingQuery} from '../../../src/services/geminiService.ts';
import {updateCommittedJournalScenario,selectAccountingScenarioForRequest} from '../../../src/services/committedJournal.ts';
import {calculateDoubleEntries} from '../../../src/engine/accountingEngine.ts';
import {validateJournalGroups} from '../../../src/verification/journalIntegrity.ts';
import {DEFAULT_PROVIDER_SETTINGS} from '../../../src/types/provider.ts';
import {pacedFetch} from '../providerPacing.mjs';
import cases from './cases.mjs';
import {score} from './score.mjs';
const file=process.argv[2],groq=process.argv.includes('--groq'),live=groq||process.argv.includes('--gemini');
if(groq&&process.argv.includes('--gemini'))throw Error('Select one provider per run');
if(!file || (live&&!(groq?process.env.GROQ_API_KEY:process.env.GEMINI_API_KEY)))throw Error('Need output file and selected provider credentials');
const fingerprint=createHash('sha256').update(readFileSync(new URL('cases.mjs',import.meta.url))).update(readFileSync(new URL('score.mjs',import.meta.url))).digest('hex');
const data={fingerprint,mode:groq?'Groq':live?'Gemini':'offline',calls:[],rows:[]};
const settings=groq?{...DEFAULT_PROVIDER_SETTINGS,activeProvider:'groq',freeProviderKeys:{groq:process.env.GROQ_API_KEY}}:live?{...DEFAULT_PROVIDER_SETTINGS,activeProvider:'gemini',gemini:{model:'gemini-3.5-flash-lite',apiKey:process.env.GEMINI_API_KEY}}:undefined;
let id,limited=false;
const original=fetch;
const send=pacedFetch(async(...args)=>{
  const call={id,start:Date.now(),status:0};
  data.calls.push(call);
  try{
    const res=await original(...args);
    call.status=res.status;
    if(res.status===429)limited=true;
    return res;
  }finally{call.ms=Date.now()-call.start;}
});
globalThis.fetch=async(url,...args)=>{
  if(!live||new URL(url.url??url).hostname!==(groq?'api.groq.com':'generativelanguage.googleapis.com'))return new Response('',{status:404});
  if(limited)return new Response('',{status:429});
  return send(url,...args);
};
const selected=process.argv.slice(3).filter(x=>!x.startsWith('--'));
for(const c of cases){
  if(selected.length&&!selected.includes(c.id)) continue;
  id=c.id;
  let active=null,committed=null;
  const history=[];
  const row={...c,turns:[]};
  try{
    for(const text of [c.setup,c.query].filter(Boolean)){
      const prior=selectAccountingScenarioForRequest(text,active,committed);
      history.push({sender:'user',text,id:id+'-'+history.length,timestamp:new Date()});
      const start=Date.now();
      const res=await processAccountingQuery(text,prior,'SFRS_I',settings,undefined,history.slice());
      active=res.scenarioState;
      const candidate=res.deterministicJournalScenario??active;
      committed=updateCommittedJournalScenario(committed,candidate,'SFRS_I',false,{
        rawQuery:text,clarificationScenario:prior,evidenceTexts:history.filter(m=>m.sender==='user').map(m=>m.text)});
      const groups=calculateDoubleEntries(candidate,'SFRS_I').groups;
      const issues=groups.length?validateJournalGroups(groups).issues.map(x=>x.code):[];
      const turn={answer:res.messageText,ms:Date.now()-start,path:res.answerPath,failure:res.advisoryFailureStatus,
        clarifications:res.clarifications,committed:!!committed,issues,invalid:issues.length>0,
        events:groups.map(g=>g.lines.map(l=>[l.accountName,l.category,l.debit,l.credit]))};
      row.turns.push(turn);
      history.push({sender:'assistant',text:res.messageText,id:id+'-'+history.length,timestamp:new Date(),fullText:res.messageText,scenarioSnapshot:active,clarificationPrompt:res.clarifications});
    }
    row.reason=row.turns.some(t=>t.invalid)?'invalid journal':score(c,row.turns.at(-1));
  }catch(error){row.reason='exception';row.error=error.name;}
  row.pass=!row.reason;
  data.rows.push(row);
  writeFileSync(file,JSON.stringify(data,null,2));
  if(limited)break;
}
