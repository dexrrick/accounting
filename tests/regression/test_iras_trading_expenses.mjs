import assert from 'node:assert/strict';
import { tradingExpenseReference, supplementAdvisoryFallback } from '../../src/services/advisoryReferences.ts';
import { UNIFIED_SOURCE_REGISTRY } from '../../src/standards/unifiedSourceModel.ts';
import { processAccountingQuery } from '../../src/services/geminiService.ts';
import { updateCommittedJournalScenario } from '../../src/services/committedJournal.ts';

const base = 'For a trading company in Singapore, year of assessment 2025, how does the income tax computation handle ';
for (const [subject, cell] of [
  ['depreciation of office furniture', 'D35'],
  ['costs of operating an S-plate car', 'D39'],
  ['a regulatory penalty', 'D40']
]) {
  const request = base + subject + '?';
  const record = UNIFIED_SOURCE_REGISTRY['IRAS_BTC_YA2025_' + cell];
  assert.equal(record.documentHash, '1916373f2d234dd77c5c1c2103a8fb0bd3abbc6fe84aba27bca6120f1f49eee4');
  assert.equal(record.sourceStatus, 'HISTORICAL');
  const reference = tradingExpenseReference(request);
  assert.equal(reference.url, record.canonicalSourceUrl);
  assert.ok(reference.location.endsWith(cell));
  assert.ok(reference.explanation.includes(record.sourceText.split('\n').at(-1)));
  assert.equal(tradingExpenseReference(request.replace('2025', '2026')), undefined);
  assert.equal(tradingExpenseReference(request.replace('2025', '2024')), undefined);
  assert.equal(tradingExpenseReference(request + ' Compare with YA 2024.'), undefined);
  assert.equal(tradingExpenseReference(request.replace('trading company', 'partnership')), undefined);
}
for (const subject of ['a supplier penalty', 'a contractual penalty charged by a government customer',
  'depreciation and a statutory fine', 'interest', 'GST on an S-plate car']) {
  assert.equal(tradingExpenseReference(base + subject), undefined, subject);
}
const query = base + 'depreciation of our factory equipment?';
const response = {messageText:'Unresolved facts', scenarioState:{isComplete:false,directGroups:[]}};
supplementAdvisoryFallback(response,query,'SFRS_I',false);
assert.match(response.messageText,/D35/);
assert.ok(response.messageText.endsWith('Unresolved facts'));
assert.equal(response.scenarioState.isComplete,false);
const result = await processAccountingQuery(query,null,'SFRS_I');
assert.match(result.messageText,/btc-form-cs-ya2025/);
assert.equal(result.scenarioState.directGroups?.length ?? 0, 0);
assert.equal(updateCommittedJournalScenario(null,result.scenarioState,'SFRS_I'),null);
console.log('IRAS YA 2025 source scope and application passed');
