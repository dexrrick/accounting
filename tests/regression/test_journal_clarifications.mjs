import assert from 'node:assert/strict';
import {assembleDeterministicResponse} from '../../src/engine/responseAssembler.ts';
import {inferExpectedCashSide} from '../../src/engine/paymentDirection.ts';
import {updateCommittedJournalScenario} from '../../src/services/committedJournal.ts';

const ctx = {
  classification: {intent:'TRANSACTION',journalEntryRequired:true},
  primaryEvidence:[],officialGuidance:[],curatedSummaries:[],missingFacts:[],assumptions:[],
  semanticUnderstanding:{amount:882,provenance:{isFallback:true}}
};
const query = 'A receipt for SGD 882 appeared in our account. Prepare a journal if possible.';
const assemble = (facts, extra={}) => assembleDeterministicResponse({
  missingFacts:facts, ...extra
},query,null,ctx,null,'SFRS_I');
const pending = assemble(['Who sent the money?', 'Reason for payment', 'Reason for payment'],{
  requiredAccounts:[
    {accountName:'Bank',category:'ASSET',debitCredit:'DEBIT'},
    {accountName:'Revenue',category:'REVENUE',debitCredit:'CREDIT'}
  ]
});
assert.equal(pending.clarifications.length,2);
assert.equal(pending.clarifications[0].prompt,'Who sent the money?');
assert.match(pending.clarifications[1].prompt,/confirm.*Reason for payment/);
assert.deepEqual(pending.clarifications,pending.scenarioState.missingFields);
assert.equal(pending.scenarioState.isComplete,false);
assert.deepEqual(pending.scenarioState.directGroups,[]);
assert.equal(updateCommittedJournalScenario(null,pending.scenarioState,'SFRS_I'),null);
assert.doesNotMatch(pending.messageText,/credit|revenue/i);
assert.doesNotMatch(assemble(['Password', 'Visit https://example.com']).messageText,/password|example/i);
assert.equal(inferExpectedCashSide('Later they paid SGD 370 via bank.'),undefined);
assert.equal(inferExpectedCashSide('Later they paid SGD 370 via bank.', 'We billed our client SGD 500.'),'DEBIT');
assert.equal(inferExpectedCashSide('They paid a vendor by bank.', 'We billed a customer.'),undefined);
assert.equal(inferExpectedCashSide('We returned the refundable rental deposit to our tenant by bank.'),'CREDIT');
assert.equal(inferExpectedCashSide('We received an unearned SGD 740 advance via bank.'),'DEBIT');
console.log('Journal clarification and linked payer tests passed');
