import assert from 'node:assert/strict';
import { supplementOutputGst } from '../../src/services/advisoryReferences.ts';
import { processAccountingQuery } from '../../src/services/geminiService.ts';

const query = 'Singapore GST-registered supplier, standard-rated local cleaning service. Performance, invoice and payment on 4 June 2026. Price SGD 250 excluding GST. Explain revenue and calculate output GST and invoice total.';
const failed = () => ({ messageText:'Timing remains unverified.', scenarioState:{isComplete:false,directGroups:[]} });
const response = failed();
supplementOutputGst(response,query);
supplementOutputGst(response,query);
assert.match(response.messageText,/22\.50.*272\.50/);
assert.match(response.messageText,/Timing remains unverified/);
assert.equal(response.scenarioState.officialAnswerLinks.length,1);
assert.equal(response.scenarioState.isComplete,false);
assert.deepEqual(response.scenarioState.directGroups,[]);
for (const q of [
  query.replace('2026','2023'), query.replace('2026','2099'),
  query.replace('4 June','31 June'), query.replace('GST-registered','non-GST-registered'),
  query.replace('standard-rated','zero-rated'),query.replace('excluding','including and excluding'),
  query + ' Payment on 7 June 2026.', query + ' Discount pending.'
]) {
  const r = failed();
  supplementOutputGst(r,q);
  assert.deepEqual(r,failed(),q);
}
const original = globalThis.fetch;
try {
  globalThis.fetch = async () => new Response('', {status:503});
  const answer = await processAccountingQuery(query,null,'SFRS_I','mock-transport-abcdef');
  assert.match(answer.messageText,/22\.50[\s\S]*272\.50/);
  assert.ok(!answer.scenarioState.directGroups?.length);
} finally { globalThis.fetch=original; }
