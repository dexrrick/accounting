// Diagnostic only. No model output is passed to the application or posted.
import { writeFileSync } from 'node:fs';
import { executeStructuredLlmCall } from '../../../src/services/aiTransport.ts';
import { DEFAULT_PROVIDER_SETTINGS } from '../../../src/types/provider.ts';
import { pacedFetch } from '../providerPacing.mjs';
import cases from './cases.mjs';
import { score } from './score.mjs';

const [file, provider, ...ids] = process.argv.slice(2);
const selected = cases.filter(c => ids.includes(c.id) && ['posting','ambiguous'].includes(c.kind));
if (!file || !ids.length || selected.length !== ids.length || !['groq','gemini'].includes(provider))
  throw Error('Specify output, provider and unique posting or ambiguous IDs');
const gemini = provider === 'gemini';
const key = gemini ? process.env.GEMINI_API_KEY : process.env.GROQ_API_KEY;
if (!key) throw Error('Selected provider is not configured');
const settings = gemini
  ? {...DEFAULT_PROVIDER_SETTINGS, activeProvider:provider, gemini:{model:'gemini-3.5-flash-lite',apiKey:key}}
  : {...DEFAULT_PROVIDER_SETTINGS, activeProvider:provider, freeProviderKeys:{groq:key}};
const report = {provider, mode:'Direct interpretation screen only', calls:[], rows:[]};
const original = globalThis.fetch;
let limited = false;
let id;
globalThis.fetch = pacedFetch(async (url,...args) => {
  if (limited || new URL(url.url ?? url).hostname !== (gemini ? 'generativelanguage.googleapis.com' : 'api.groq.com'))
    throw Error('Unexpected provider request');
  const call = {id,start:Date.now(),status:0};
  report.calls.push(call);
  const result = await original(url,...args);
  call.status = result.status;
  limited = result.status === 429;
  return result;
});
const system = 'Interpret the transaction from the reporting entity perspective under SFRS(I). Return only JSON {"events":[[["account name","ASSET|LIABILITY|EQUITY|REVENUE|EXPENSE",debit,credit]]],"question":""}. Each event is a separate balanced group of lines. Use numbers and zero for the unused side. If material facts are missing, return no events and ask a specific question. Do not invent facts.';
try {
  for (const c of selected) {
    id = c.id;
    const row = {id,query:c.query};
    try {
      const raw = await executeStructuredLlmCall(c.query,system,settings,{jsonMode:true,temperature:0,timeoutMs:45000});
      const {events,question} = JSON.parse(raw);
      if (!Array.isArray(events) || typeof question !== 'string' ||
          events.some(group => !Array.isArray(group) || group.length < 2 ||
            group.some(line => !Array.isArray(line) || line.length !== 4 ||
              typeof line[0] !== 'string' || typeof line[1] !== 'string' ||
              ![line[2],line[3]].every(v => Number.isFinite(v) && v >= 0) ||
              (line[2] > 0) === (line[3] > 0)) ||
            group.reduce((sum,l)=>sum+Math.round(l[2]*100)-Math.round(l[3]*100),0)!==0))
        throw Error('Invalid decision');
      row.events = events;
      row.question = question;
      row.reason = score(c,{events,answer:question,clarifications:question?[{prompt:question}]:[]});
    } catch {
      row.reason = limited ? 'quota' : 'provider or format error';
    }
    row.pass = !row.reason;
    report.rows.push(row);
    writeFileSync(file,JSON.stringify(report,null,2));
    if (limited) break;
  }
} finally {
  globalThis.fetch = original;
}
