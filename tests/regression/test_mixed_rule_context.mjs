import assert from 'node:assert/strict';
import {addMixedRuleContext} from '../../src/services/advisoryReferences.ts';

const company = 'Company YA 2026. Explain book treatment and corporate tax deductibility of office rent.';
const supply = 'GST registered supplier. Explain accounting and GST for a local design service on 15 June 2026.';
const fallback = () => ({messageText:'Case unresolved.', scenarioState:{isComplete:false,directGroups:[]}});
for(const [query,rule,host] of [
  [company,/wholly and exclusively/, 'sso.agc.gov.sg'],
  [supply,/standard-rated supply/, 'www.iras.gov.sg']
]) {
  const response=fallback();
  addMixedRuleContext(response,query);
  assert.match(response.messageText,rule);
  assert.ok(response.messageText.endsWith('Case unresolved.'));
  assert.equal(response.scenarioState.isComplete,false);
  assert.deepEqual(response.scenarioState.directGroups,[]);
  assert.equal(new URL(response.scenarioState.officialAnswerLinks[0].url).hostname,host);
  const snapshot=structuredClone(response);
  addMixedRuleContext(response,query);
  assert.deepEqual(response,snapshot);
}
for(const q of [company+' Compare YA 2027.', supply.replace('2026','2023'),
  supply.replace('local','exempt local'),supply.replace('2026','2099'),
  supply.replace('local','zero-rated local'),supply+' Include input tax.']) {
  const response=fallback();
  addMixedRuleContext(response,q);
  assert.deepEqual(response,fallback(),q);
}
for(const extra of [{calculation:{}},{clarifications:[{}]},{scenarioState:{directGroups:[{}]}}]) {
  const response={...fallback(),...extra};
  const snapshot=structuredClone(response);
  addMixedRuleContext(response,company);
  assert.deepEqual(response,snapshot);
}
