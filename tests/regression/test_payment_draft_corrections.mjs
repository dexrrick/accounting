import assert from 'node:assert/strict';
import {buildPaymentDraft} from '../../src/engine/paymentDraft.ts';
import {unresolvedPostingFacts} from '../../src/engine/basicTransactions.ts';
import {reviseProposedAmount,updateCommittedJournalScenario} from '../../src/services/committedJournal.ts';
import {validateJournalGroups} from '../../src/verification/journalIntegrity.ts';

for (const text of [
  'Our bank deducted SGD 36.50 for a bank charge.',
  'A bank service charge of SGD 36.50 was debited.'
]) {
  const draft = buildPaymentDraft(text).scenarioState;
  const original = structuredClone(draft);
  const revise = prior => reviseProposedAmount('Actually, the amount was SGD 41.75.',prior,'SFRS_I');
  const revised = revise(draft);
  assert.equal(revised.scenarioType,'PAYMENT_DRAFT');
  assert.equal(revised.authorityStatus,'CONDITIONAL');
  assert.equal(revised.directGroups.length,1);
  assert.equal(revised.directGroups[0].authorityStatus,'CONDITIONAL');
  assert.deepEqual(revised.directGroups[0].lines.map(l=>[l.accountName,l.debit,l.credit]),
    [['Bank Charges',41.75,0],['Cash at Bank',0,41.75]]);
  assert.ok(validateJournalGroups(revised.directGroups).isValid);
  assert.equal(updateCommittedJournalScenario(null,revised,'SFRS_I'),null);
  assert.deepEqual(draft,original);
  for (const change of [{isComplete:false},{isHypothetical:true},{scenarioType:'UNIVERSAL'},
    {committedDirectGroups:draft.directGroups},{missingFacts:['Which bank?']},
    {transactionCurrency:'USD'},{projectedGroups:draft.directGroups}]) {
    assert.equal(revise({...draft,...change}),undefined);
  }
}
for (const query of [
  'A bank service charge of SGD 49 was disputed.',
  'The bank deducted SGD 60 as a bank fee and refunded SGD 25.',
  'The bank deducted SGD 60 as a bank fee. This was reversed.',
  'A bank charge of SGD 39 was invoiced.'
]) assert.equal(buildPaymentDraft(query),undefined);
assert.equal(unresolvedPostingFacts('An unknown payer deposited SGD 300 in our bank.').fieldKey,'receiptPurpose');
assert.equal(unresolvedPostingFacts('Settled a bill. The total is missing.').fieldKey,'amount');
assert.equal(unresolvedPostingFacts('Scrapped equipment with unknown accumulated depreciation.').fieldKey,'carryingAmount');
assert.equal(unresolvedPostingFacts('Paid SGD 310 against a bill. The invoice total is unknown.'),undefined);

// A bank is the payment method. The model must still choose a supported asset.
const {processAccountingQuery} = await import('../../src/services/geminiService.ts');
const query='Paid SGD 840 by bank for next year’s insurance coverage. Give the journal entries in SGD.';
const issue={subject:'Payment for future insurance coverage',population:'COMPANY',domain:'ACCOUNTING',
  governingAuthorities:['ACCOUNTING_STANDARDS'],contextualAuthorities:[],operation:'PREPARE_JOURNAL',
  mappedTopicIds:[],evidenceRequirement:'CASE_FACTS',confidence:0.99};
const interpretation={schemaVersion:2,jurisdiction:['Singapore'],authorityCandidates:issue.governingAuthorities,
  contextualAuthorities:[],domain:issue.domain,population:issue.population,primarySubject:issue.subject,
  concepts:[{concept:issue.subject,role:'PRIMARY'}],requestedOperation:issue.operation,
  factsExplicitlyProvided:[query],confidence:0.99,issues:[issue]};
const originalFetch=globalThis.fetch;
try {
  for (const counterAccount of ['Bank Charges','Prepayments']) {
    let generated=false;
    globalThis.fetch=async(url,init)=>{
      const semantic=String(init.body).includes('Interpret this question:');
      if (!semantic) generated=true;
      const value=semantic ? interpretation : {counterAccount};
      const data={candidates:[{content:{parts:[{text:JSON.stringify(value)}]}}]};
      return String(url).includes('streamGenerateContent') ? new Response('data: '+JSON.stringify(data)+'\n') : Response.json(data);
    };
    const result=await processAccountingQuery(query,null,'SFRS_I','synthetic-test-gemini');
    assert.ok(generated);
    const groups=result.scenarioState.directGroups||[];
    if(counterAccount==='Bank Charges') assert.equal(groups.length,0);
    else assert.equal(groups[0]?.lines[0].accountName,'Prepayments');
  }
} finally {globalThis.fetch=originalFetch;}
const repair=buildPaymentDraft('Settled SGD 83 in cash for a routine repair.');
assert.deepEqual(repair.scenarioState.directGroups[0].lines.map(l=>l.accountName),['Repairs and Maintenance','Cash']);
assert.equal(buildPaymentDraft('A customer settled SGD 83 in cash for a routine repair.'),undefined);
assert.equal(buildPaymentDraft('Settled SGD 83 in cash.'),undefined);
