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
    const diagnostics = {
      onGroundedContext(context) {
        row.intent = context.classification.intent;
        row.evidence = context.evidenceQuality?.status;
      },
      onAuthorityWorkstreams(plan) {
        row.authorities = plan.workstreams.map(stream => stream.authority);
      }
    };
    const response = await processAccountingQuery(c.query, null, 'SFRS_I', undefined, undefined, [], undefined, diagnostics);
    const {messageText, scenarioState} = response;
    row.path = response.answerPath;
    row.intent ??= scenarioState.queryIntent;
    row.clarifications = response.clarifications?.length || 0;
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
  if (!row.pass) {
    row.failure = row.error ? 'exception' : row.clarifications ? 'clarification' :
      row.events === 0 ? 'no journal' : row.events ? 'posting mismatch' :
      row.evidence === 'INSUFFICIENT' ? 'insufficient evidence' : 'missing answer markers';
  }
  results.push(row);
}
writeFileSync(process.argv[3] || '/tmp/accounting-benchmark.json',JSON.stringify(results,null,2));
for (const batch of [journal, advice]) {
  const rows = results.filter(row => batch.some(c => c.id === row.id));
  console.log(batch === journal ? 'Journal' : 'Advice', rows.filter(row => row.pass).length, '/', rows.length, 'errors', rows.filter(row => row.error).length);
}

const paired = new Map();
for (const row of results) {
  const id = row.id.replace(/-[12]$/, '');
  paired.set(id, [...(paired.get(id) || []), row]);
}
assert.equal(paired.size, 50);
const pairs = [...paired.values()];
assert.ok(pairs.every(pair => pair.length === 2));
console.log('Both phrasings passed', pairs.filter(pair => pair.every(r => r.pass)).length,
  'one passed', pairs.filter(([a,b]) => a.pass !== b.pass).length);
console.log('Failed checks', Object.fromEntries(Object.entries(
  Object.groupBy(results.filter(row => !row.pass), row => row.failure)
).map(([reason, rows]) => [reason, rows.length])));
