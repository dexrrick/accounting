import assert from 'node:assert/strict';
import {generateOptionAPracticalGuidance as generate} from '../../src/services/practicalAdvisorySynthesis.ts';
const input={query:'What is the accounting and tax treatment of a refundable performance bond?',
  provider:'mock-provider', standard:'SFRS_I', history:[], bookTreatmentOnly:true,
  bookSubjects:['Financial asset recognition']};
const directAnswer='The payer recognises a receivable if it has a contractual right to recover the funds.';
const run = result => generate(input,{call:async (payload,system,provider,options)=>{
  assert.deepEqual(options.responseJsonSchema.required,['directAnswer']);
  assert.deepEqual(Object.keys(options.responseJsonSchema.properties),['bookEffect','directAnswer']);
  assert.deepEqual(JSON.parse(payload).bookSubjects,input.bookSubjects);
  return JSON.stringify(result);
}});
assert.ok((await run({directAnswer})).messageText.includes(directAnswer));
for (const unsafe of [{directAnswer:directAnswer+' No GST is due.'},
  {directAnswer:directAnswer+' This is outside the scope of goods and services taxation.'},
  {directAnswer:directAnswer+' The amount is SGD 100.'},
  {directAnswer,conditionsToVerify:'none'},{directAnswer,relatedSourceIds:['invented']},
  {directAnswer,source:'unknown'},{directAnswer,directGroups:[]}]) await assert.rejects(run(unsafe));
assert.equal((await run({directAnswer,bookEffect:'FINANCIAL_POSITION_ONLY'})).bookEffect,'FINANCIAL_POSITION_ONLY');
await assert.rejects(run({directAnswer,bookEffect:'DEDUCTIBLE'}));
