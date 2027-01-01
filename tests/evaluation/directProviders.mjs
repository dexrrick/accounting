// Run once, without other live jobs using the same keys. No application calls.
import { writeFileSync, readFileSync, existsSync, renameSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { pacedFetch } from './providerPacing.mjs';
import journals from './journalCases.mjs';
import advice from './adviceCases.mjs';

const send = pacedFetch(fetch);
const flags = process.argv.slice(3);
if (flags.some(flag=>!['--journals','--gemini'].includes(flag))) throw Error('Unknown provider or case flag');
const journalOnly = flags.includes('--journals');
const providers = flags.includes('--gemini') ? ['gemini'] : ['gemini','groq'];
const cases = journalOnly ? journals : [...journals, ...advice];
const journalSchema = {
  type:'object',additionalProperties:false,required:['events'],
  properties:{
    events:{type:'array',items:{type:'array',minItems:2,items:{
      type:'array',minItems:4,maxItems:4,prefixItems:[
        {type:'string'},{type:'string',enum:['ASSET','LIABILITY','EQUITY','REVENUE','EXPENSE']},
        {type:'number',minimum:0},{type:'number',minimum:0}
      ]
    }}},
    clarify:{type:'string',description:'Only when events is empty and essential information is missing'}
  }
};
const prefix = process.argv[2];
if (!prefix || !process.env.GEMINI_API_KEY || (providers.includes('groq') && !process.env.GROQ_API_KEY)) throw Error('Output prefix and selected provider keys required');
const journalPrompt = 'Singapore accounting, SFRS(I). Return JSON only, {"events":[[["account name","ASSET",100,0],["account name","LIABILITY",0,100]]]}. Each event is a separate balanced array of lines [name,category,debit,credit], numeric SGD, categories ASSET LIABILITY EQUITY REVENUE EXPENSE. If essential facts missing use {"events":[],"clarify":"question"}.';
const advicePrompt = 'Singapore accounting and tax. Answer directly in under 100 words. Include applicable calculations, amounts and qualifications. Follow the framework in the question. Flag uncertainty.';

async function run(provider) {
  const gemini = provider === 'gemini';
  const model = gemini ? 'gemini-3.5-flash-lite' : 'openai/gpt-oss-20b';
  const path = prefix + '-' + provider + '.json';
  const data = existsSync(path) ? JSON.parse(readFileSync(path,'utf8')) : {provider,model,rows:[],calls:[]};
  if (gemini && data.rows.length && data.schemaVersion !== 2) throw Error('Use a fresh prefix for the journal schema');
  if(data.rows.length && Boolean(data.journalOnly)!==journalOnly) throw Error('Case selection changed');
  data.journalOnly=journalOnly;
  data.schemaVersion=gemini?2:1;
  if (data.rows.length>cases.length) throw Error('Use a fresh prefix for this case selection');
  function save() {
    writeFileSync(path+'.tmp',JSON.stringify(data,null,2),{mode:0o600});
    renameSync(path+'.tmp',path);
  }
  // Checkpoint every dispatch outcome. Resume only with the same case order.
  for (const [i,c] of cases.entries()) {
    if (data.rows[i]) {
      if (data.rows[i].id !== c.id) throw Error('Case order changed');
      continue;
    }
    const system = c.lines ? journalPrompt : advicePrompt;
    const body = gemini ? {
      systemInstruction:{parts:[{text:system}]}, contents:[{role:'user',parts:[{text:c.query}]}],
      generationConfig:{temperature:0,...(c.lines?{responseMimeType:'application/json',responseJsonSchema:journalSchema}:{})}
    } : {model,temperature:0,reasoning_effort:'low',messages:[{role:'system',content:system},{role:'user',content:c.query}],
      ...(c.lines?{response_format:{type:'json_object'}}:{})};
    for (let attempt=0;attempt<3;attempt++) {
      const previous=data.calls.at(-1);
      if(previous) await wait(Math.max(0,previous.resumeAt-Date.now()));
      const call={id:c.id,start:Date.now(),status:0};
      data.calls.push(call);
      let answer;
      try {
        const res=await send(gemini ? 'https://generativelanguage.googleapis.com/v1beta/models/'+model+':generateContent' : 'https://api.groq.com/openai/v1/chat/completions',{
          method:'POST',redirect:'error',signal:AbortSignal.timeout(45000),
          headers:{'content-type':'application/json',...(gemini?{'x-goog-api-key':process.env.GEMINI_API_KEY.trim()}:{Authorization:'Bearer '+process.env.GROQ_API_KEY.trim()})},
          body:JSON.stringify(body)
        });
        call.status=res.status;
        const retry=res.headers.get('retry-after');
        call.retrySeconds=Number(retry)||Math.max(0,(Date.parse(retry)-Date.now())/1000)||0;
        const payload=await res.json();
        if(res.ok){
          answer=gemini?payload.candidates?.[0]?.content?.parts?.filter(p=>!p.thought).map(p=>p.text).join(''):payload.choices?.[0]?.message?.content;
          call.tokens=payload.usage?.total_tokens??payload.usageMetadata?.totalTokenCount;
        }
      } catch { call.transportError=true; }
      call.ms=Date.now()-call.start;
      call.resumeAt=Math.max(call.start+5120,Date.now()+1000*(call.retrySeconds || (call.status===429?60:0)));
      save();
      if ([400,401,403,404].includes(call.status)) return;
      if(attempt<2 && [0,429,500,502,503,504].includes(call.status)) continue;
      data.rows.push({id:c.id,answer:typeof answer==='string'?answer.trim():null,status:call.status,ms:call.ms});
      save();
      break;
    }
  }
}
await Promise.all(providers.map(run));
