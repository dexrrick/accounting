import assert from 'node:assert/strict';
import {matchBasicTransaction,resolveBasicOwnerDrawingsFollowUp,unresolvedPostingFacts} from '../../src/engine/basicTransactions.ts';
import {updateCommittedJournalScenario} from '../../src/services/committedJournal.ts';
import {processAccountingQuery} from '../../src/services/geminiService.ts';
import {serviceRevenueNote} from '../../src/services/advisoryReferences.ts';
import {validateJournalGroups} from '../../src/verification/journalIntegrity.ts';

const initial=matchBasicTransaction('Record a loan of SGD 8400 from the bank');
const prior=updateCommittedJournalScenario(null,initial,'SFRS_I');
assert.ok(prior);
const snapshot=structuredClone(prior);
const query='Paid SGD 870.25 by bank to reduce the principal of the loan. No interest.';
const payment=matchBasicTransaction(query);
assert.equal(payment?.directGroups?.length,1);
assert.deepEqual(payment.directGroups[0].lines.map(x=>[x.category,x.debit,x.credit]),
  [['LIABILITY',870.25,0],['ASSET',0,870.25]]);
assert.ok(validateJournalGroups(payment.directGroups).isValid);

const saved=globalThis.fetch;
try {
  globalThis.fetch=async()=>{ throw Error('No provider should be required'); };
  for (const q of [
    'Record the sale of our van for SGD 7100. Its carrying amount is unknown.',
    'Book value and acquisition cost unavailable. Prepare the disposal journal for cash proceeds of $780.',
    'Record the interest accrual on a loan of SGD 31000. Rate unknown.',
    'Prepare the journal for SGD 94 received by bank. Unsure whether this clears an invoice or is an advance.',
    'Journal entry for a transfer of SGD 130. Direction unknown.',
    'Record SGD 900 in the bank. It might be capital or a loan.'
  ]) {
    assert.ok(unresolvedPostingFacts(q),q);
    assert.equal(matchBasicTransaction(q),undefined);
    const response=await processAccountingQuery(q,null,'SFRS_I');
    assert.equal(response.scenarioState.directGroups.length,0);
    assert.ok(response.clarifications?.length,q);
    // Even a structurally valid, otherwise committable candidate must be rejected.
    assert.equal(updateCommittedJournalScenario(prior,initial,'SFRS_I',false,{rawQuery:q}),prior);
  }
} finally { globalThis.fetch=saved; }
const amended=resolveBasicOwnerDrawingsFollowUp('Correction: the amount was SGD 8350. Show the revised entry.',prior);
const committed=updateCommittedJournalScenario(prior,amended,'SFRS_I');
assert.equal(committed.committedDirectGroups.length,1);
assert.equal(committed.committedDirectGroups[0].totalDebit,8350);
assert.equal(committed.factAmendments.at(-1).priorValue,8400);
assert.deepEqual(prior,snapshot);
for(const q of ['Correction: the amount was SGD 8700 or SGD 8900.',
  'Correction: the amount was SGD 8700. Show the revised entry if approved.']){
  const ambiguous=resolveBasicOwnerDrawingsFollowUp(q,prior);
  assert.equal(updateCommittedJournalScenario(prior,ambiguous,'SFRS_I'),prior);
}
const service='Explain service revenue and output GST.';
assert.match(serviceRevenueNote(service,'IFRS','Output GST is payable.'),/IFRS 15.*\n\nExclude GST/);
assert.equal(serviceRevenueNote(service+' Deposit received.','IFRS','Output GST'),undefined);
assert.equal(serviceRevenueNote(service,'IFRS','Evidence missing'),undefined);
assert.ok(unresolvedPostingFacts('Accrue interest on a loan of SGD 42000. No interest rate provided.'));
assert.equal(matchBasicTransaction('Accrue SGD 112 interest on our loan.').directGroups[0].lines[0].debit,112);
assert.equal(matchBasicTransaction('Received a bank loan of SGD 3000. No interest accrued.').directGroups[0].lines[0].accountName,'Cash at Bank');
assert.equal(matchBasicTransaction('The loan from the bank was repaid in cash SGD 500.').directGroups[0].lines[1].accountName,'Cash');
const reversed = structuredClone(payment);
for (const line of reversed.directGroups[0].lines) [line.debit,line.credit]=[line.credit,line.debit];
assert.ok(validateJournalGroups(reversed.directGroups).isValid);
assert.equal(updateCommittedJournalScenario(null,reversed,'SFRS_I',false,{rawQuery:query}),null);
assert.equal(updateCommittedJournalScenario(null,payment,'SFRS_I',false,{rawQuery:query}).amount,870.25);
const {createGroundedSynthesisFailureResponse}=await import('../../src/services/geminiService.ts');
const empty={...payment.directGroups[0],id:'empty',lines:[],authorityStatus:'CONDITIONAL'};
const proposal={...payment.directGroups[0],id:'proposal',authorityStatus:'AI_PROPOSED'};
const fallback=createGroundedSynthesisFailureResponse({
  scenarioState:{...payment,directGroups:[empty,proposal],committedDirectGroups:[proposal],projectedGroups:[empty]},messageText:''
},query,'SFRS_I',undefined,undefined,'OTHER');
assert.equal(fallback.scenarioState.directGroups.length,1);
assert.equal(fallback.scenarioState.committedDirectGroups.length,0);
assert.equal(fallback.scenarioState.projectedGroups.length,0);
const {reviseProposedAmount}=await import('../../src/services/committedJournal.ts');
const previous={...payment,authorityStatus:'AI_PROPOSED',directGroups:[proposal],committedDirectGroups:undefined,actualEvents:undefined,accountingEvents:undefined};
const correction='Correction to the previous entry: the actual amount was SGD 845. Replace the original amount and show only the corrected journal. No second transaction.';
const revised=reviseProposedAmount(correction,previous,'SFRS_I');
assert.equal(revised?.amount,845);
assert.equal(revised.directGroups[0].lines[0].debit,845);
assert.equal(revised.directGroups[0].lines[1].credit,845);
assert.equal(updateCommittedJournalScenario(null,revised,'SFRS_I'),null);
assert.equal(reviseProposedAmount(correction+' And paid SGD 32 more.',previous,'SFRS_I'),undefined);
assert.equal(reviseProposedAmount(correction,prior,'SFRS_I'),undefined);
assert.equal(reviseProposedAmount(correction,{...previous,projectedGroups:[proposal]},'SFRS_I'),undefined);
const history=[{sender:'user',text:previous.rawQuery,id:'1'},{sender:'assistant',text:'Proposal',scenarioSnapshot:previous,id:'2'},{sender:'user',text:correction,id:'3'}];
const revisedAnswer=await processAccountingQuery(correction,previous,'SFRS_I',undefined,undefined,history);
assert.equal(revisedAnswer.scenarioState.directGroups[0]?.totalCredit,845);
