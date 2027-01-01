import assert from 'node:assert/strict';
import {matchBasicTransaction, unresolvedPostingFacts} from '../../src/engine/basicTransactions.ts';
import {validateJournalGroups} from '../../src/verification/journalIntegrity.ts';
import {serviceRevenueNote} from '../../src/services/advisoryReferences.ts';

for (const query of [
  'We transferred SGD 301.45 from our till into our business bank account.',
  'Moved $301.45 of till cash into the bank.',
  'I moved SGD 301.45 from cash on hand to the bank.'
]) {
  const state = matchBasicTransaction(query);
  assert.equal(state.directGroups.length, 1);
  assert.ok(validateJournalGroups(state.directGroups,{rawQuery:query}).isValid);
  assert.deepEqual(state.directGroups[0].lines.map(l=>[l.accountName,l.debit,l.credit]),
    [['Cash at Bank',301.45,0],['Cash',0,301.45]]);
}
for (const query of [
  'A customer moved SGD 400 from cash on hand to the bank.',
  'Moved SGD 400 from cash on hand to the bank. This was cancelled.',
  'Transferred SGD 400 from the bank to the till.',
  'Moved SGD 400 from cash on hand into a personal bank account.',
  'Moved SGD 400 from cash on hand to the bank. Fees SGD 2.'
]) assert.notEqual(matchBasicTransaction(query)?.transactionTitle,'Cash deposited into bank');
assert.equal(unresolvedPostingFacts('Accrue overtime. Hours are unknown.')?.fieldKey,'overtimeAmount');
assert.equal(unresolvedPostingFacts('Accrue SGD 350 overtime. Hours are unknown.'),undefined);
const mixed='Explain service revenue and output GST.';
assert.match(serviceRevenueNote(mixed,'SFRS_I','Evidence incomplete',true),/SFRS\(I\) 15/);
assert.equal(serviceRevenueNote(mixed+' A refundable deposit was received.','IFRS','Evidence incomplete',true),undefined);
