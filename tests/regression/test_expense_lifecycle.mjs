import assert from 'node:assert/strict';
import { processAccountingQuery } from '../../src/services/geminiService.ts';
import { calculateDoubleEntries } from '../../src/engine/accountingEngine.ts';
import journalCases from '../evaluation/journalCases.mjs';

const cases = [
  ...['journal-utilities-1', 'journal-reversal-1'].map(id => journalCases.find(item => item.id === id)),
  {
    id: 'paid-bill',
    query: 'Paid the current electricity bill of SGD 245 by bank transfer. Record the journal entry.',
    lines: [['EXPENSE', 245, 0], ['ASSET', 0, 245]],
  },
  {
    id: 'expense-accrual',
    query: 'Accrue SGD 450 of cleaning expense for this month. Record the journal entry.',
    lines: [['EXPENSE', 450, 0], ['LIABILITY', 0, 450]],
  },
];

for (const { id, query, lines } of cases) {
  const { scenarioState } = await processAccountingQuery(query, null, 'SFRS_I');
  const { groups } = calculateDoubleEntries(scenarioState, 'SFRS_I');
  assert.equal(groups.length, 1, id);
  assert.equal(groups[0].isBalanced, true, id);
  assert.deepEqual(groups[0].lines.map(({ category, debit, credit }) => [category, debit, credit]), lines, id);
}

for (const [query, account, kind] of [
  ['Received unpaid advertising invoice #122 for SGD 130.', 'Trade Payables', 'LIABILITY'],
  ['Record an unpaid utilities bill of SGD 130.', 'Trade Payables', 'LIABILITY'],
  ['Paid SGD 130 for electricity by credit card.', 'Credit Card Payable', 'LIABILITY'],
  ['Paid the advertising invoice of SGD 130 by bank transfer.', 'Cash at Bank', 'ASSET'],
  ['Paid SGD 130 for marketing in cash.', 'Cash', 'ASSET']
]) {
  const {scenarioState, messageText} = await processAccountingQuery(query+' Give journal entries.',null,'SFRS_I');
  const {groups, financialImpact} = calculateDoubleEntries(scenarioState,'SFRS_I');
  const credit = groups[0]?.lines.find(l => l.credit);
  assert.deepEqual([credit?.accountName,credit?.category,credit?.credit],[account,kind,130],query);
  assert.equal(financialImpact.pnlImpact,-130);
  assert.ok(messageText.includes(account),messageText);
  if (kind === 'LIABILITY') assert.doesNotMatch(messageText,/current asset|funds flow out|total assets decrease/i);
}
for (const query of ['Advertising invoice #122 dated 2026-01-01.', 'Advertising expense SGD 130.', 'Partially paid advertising invoice of SGD 130 by bank.']) {
  const {scenarioState} = await processAccountingQuery(query+' Give journal entries.',null,'SFRS_I');
  assert.equal(calculateDoubleEntries(scenarioState,'SFRS_I').groups.length,0,query);
}

for (const query of [
  'How do I reverse the $450 cleaning expense accrual against accrued liabilities? No invoice yet.',
  'Record the reversal of the SGD 450 cleaning expense accrual.'
]) {
  const response = await processAccountingQuery(query,null,'SFRS_I');
  const {groups} = calculateDoubleEntries(response.scenarioState,'SFRS_I');
  assert.deepEqual(groups.flatMap(g => g.lines.map(l => [l.category,l.debit,l.credit])),
    [['LIABILITY',450,0],['EXPENSE',0,450]],query);
}

const shorthand = await processAccountingQuery('I pay for entertainment expenses 3.25k with bank',null,'SFRS_I');
const payment = calculateDoubleEntries(shorthand.scenarioState,'SFRS_I').groups[0];
assert.equal(payment.lines[1].credit,3250);
assert.equal(payment.lines[1].accountName,'Cash at Bank');
