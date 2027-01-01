import {writeFileSync} from 'node:fs';
import {processAccountingQuery} from '../../src/services/geminiService.ts';
import {updateCommittedJournalScenario} from '../../src/services/committedJournal.ts';
import {calculateDoubleEntries} from '../../src/engine/accountingEngine.ts';
import {validateJournalGroups} from '../../src/verification/journalIntegrity.ts';
import {DEFAULT_PROVIDER_SETTINGS} from '../../src/types/provider.ts';
import {pacedFetch} from './providerPacing.mjs';
import {RequestProfiler} from '../../src/services/telemetry.ts';
import {existsSync} from 'node:fs';

// A small, separate screening set. Passing text checks does not certify legal correctness.
const cases = [
  ['iras','Does our company need to register for GST if annual taxable turnover reaches SGD 1.2 million?', [/1,200,000/, /exceeds/, /1,000,000/, /calendar year/i, /next 12 months/i, /reasonable grounds/i]],
  ['acra','What are the ACRA requirements for small company audit exemption under Section 205C?', [/private company/i,/at least two/i,/10 million/i,/50 employees/i,/group/i,/newly incorporated/i]],
  ['cpf','Under CPF Board guidance, what are Additional Wages?', [/ordinary wages/i,/bonus|annual wage supplement/i]],
  ['mom','Under MOM rules, when must an employer pay overtime after the salary period ends?', [/14 days/i,/salary period/i]],
  ['mas','Does an LFMC need a CMS licence?', [/fund management/i,/capital markets services|CMS licence/i]]
];
const [, ,mode,out,...agencies] = process.argv;
if (agencies.some(name => !cases.some(([id]) => id === name))) throw new Error("Unknown agency");
if (mode !== '--gemini' || !process.env.GEMINI_API_KEY || !out || existsSync(out)) {
  throw new Error('Specify --gemini and a new output path with GEMINI_API_KEY configured.');
}
const provider = {...DEFAULT_PROVIDER_SETTINGS,activeProvider:'gemini',
  gemini:{model:'gemini-3.5-flash-lite',apiKey:process.env.GEMINI_API_KEY}};
const original = fetch;
let stopped=false, row;
const send=pacedFetch(async (...args)=>{
  if(stopped) throw new Error('Quota exhausted');
  const request={start:Date.now()};
  row.requests.push(request);
  try {
    const response=await original(...args);
    request.status=response.status;
    if(response.status===429) stopped=true;
    return response;
  } catch(error) {
    request.error=error.name;
    throw error;
  } finally {
    request.ms=Date.now()-request.start;
  }
});
globalThis.fetch=(u,...args)=>new URL(u.url??u).hostname==='generativelanguage.googleapis.com'
  ? send(u,...args):original(u,...args);
RequestProfiler.prototype.logSummary=function(){row.telemetry=this.finalize()};
const results=[];
for (const [agency,query,checks] of cases) {
  if (agencies.length && !agencies.includes(agency)) continue;
  row={agency,query,requests:[]};
  const start=Date.now();
  try {
    const res=await processAccountingQuery(query,null,'SFRS_I',provider);
    const candidate=res.deterministicJournalScenario??res.scenarioState;
    const groups=calculateDoubleEntries(candidate,'SFRS_I').groups;
    row.proposals=groups.length;
    row.invalid=groups.length>0 && validateJournalGroups(groups).issues.length>0;
    row.committed=!!updateCommittedJournalScenario(null,candidate,'SFRS_I',false,{rawQuery:query,evidenceTexts:[query]});
    row.answer=res.messageText;
    row.missing=checks.filter(pattern=>!pattern.test(row.answer)).map(String);
    row.cited=res.scenarioState?.officialAnswerLinks?.some(link=>new URL(link.url).hostname.endsWith('.'+agency+'.gov.sg'))??false;
    row.jargon=/admitted evidence|issue-specific|unmapped residual/i.test(row.answer);
    row.pass=!stopped && row.requests.some(r=>r.status===200) && !row.missing.length && row.cited &&
      !row.jargon && !row.proposals && !row.committed && !row.invalid;
  } catch(error) { row.error=error.name; row.pass=false; }
  row.ms=Date.now()-start;
  results.push(row);
  writeFileSync(out,JSON.stringify(results,null,2));
  console.log(agency,row.pass,row.requests.map(r=>r.status),row.error);
  if(stopped) break;
}
