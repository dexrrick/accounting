// Offline, no credentials. Match journal categories and amounts, not model wording.
import {resolve} from 'node:path';
import {writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import journal from './journalCases.mjs';
import advice from './adviceCases.mjs';
const root = resolve(process.argv[2] || '.');
const {processAccountingQuery} = await import(root + '/src/services/geminiService.ts');
const {calculateDoubleEntries} = await import(root + '/src/engine/accountingEngine.ts');
globalThis.fetch = async () => new Response('', {status: 404});
const cases = [...journal, ...advice];
assert.equal(new Set(cases.map(c => c.id)).size, 100);
assert.equal(cases.length, 100);
const results = [];
for (const c of cases) {
  const row = {id:c.id, query:c.query};
  try {
    const {messageText,scenarioState} = await processAccountingQuery(c.query, null, 'SFRS_I', undefined);
    if (c.lines) {
      const groups = calculateDoubleEntries(scenarioState, 'SFRS_I').groups;
      const actual = groups.flatMap(g => g.lines.map(l => [l.category,l.debit,l.credit]));
      const sorted = lines => lines.map(line => JSON.stringify(line)).sort();
      Object.assign(row, {expected:c.lines, actual, events:groups.length,
        pass:groups.every(g => g.isBalanced) && JSON.stringify(sorted(c.lines)) === JSON.stringify(sorted(actual))});
    } else {
      const missing = c.expect.filter(re => !re.test(messageText)).map(String);
      Object.assign(row, {missing, pass:!missing.length, excerpt:messageText.slice(0,250)});
    }
  } catch (e) { Object.assign(row, {pass:false, error:e.message}); }
  results.push(row);
}
writeFileSync(process.argv[3] || '/tmp/accounting-benchmark.json',JSON.stringify(results,null,2));
for (const batch of [journal, advice]) {
  const rows = results.filter(row => batch.some(c => c.id === row.id));
  console.log(batch === journal ? 'Journal' : 'Advice', rows.filter(row => row.pass).length, '/', rows.length, 'errors', rows.filter(row => row.error).length);
}
