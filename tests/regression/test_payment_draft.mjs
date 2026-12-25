import assert from 'node:assert/strict';
import {processAccountingQuery} from '../../src/services/geminiService.ts';
import {paymentFacts, resolvePaymentChoice} from '../../src/engine/paymentDraft.ts';
import {getDisplayableUncommittedJournalGroups, updateCommittedJournalScenario} from '../../src/services/committedJournal.ts';
import {extractAccountingContext} from '../../src/services/conversationAccountingState.ts';
import cases from '../evaluation/journalCases.mjs';

const standard = 'SFRS_I';
const ask = (query, preference) => processAccountingQuery(query,null,standard,undefined,undefined,[],preference);
const draftCases = cases.filter(c => ['journal-bank-fee-1','journal-bank-fee-2','journal-repairs-1','journal-collection-1'].includes(c.id));
assert.equal(draftCases.length,4);
function checkDraft(s, query) {
  assert.equal(s.rawQuery,query);
  assert.equal(s.authorityStatus,'CONDITIONAL');
  assert.equal(updateCommittedJournalScenario(null,s,standard),null);
  assert.deepEqual(extractAccountingContext(s).actualEvents,[]);
  const groups = getDisplayableUncommittedJournalGroups(s,standard);
  assert.equal(groups.length,1);
  assert.equal(groups[0].authorityStatus,'CONDITIONAL');
  return groups[0].lines.map(l=>[l.category,l.debit,l.credit]);
}
for(const c of draftCases){
  const r = await ask(c.query);
  assert.deepEqual(checkDraft(r.scenarioState,c.query),c.lines);
  assert.match(r.messageText,/draft for review/i);
}
const advance = cases.find(c=>c.id==='journal-advance-1');
const review = await ask(advance.query);
assert.equal(review.scenarioState.scenarioType,'PAYMENT_REVIEW');
assert.equal(review.scenarioState.directGroups.length,0);
assert.equal(resolvePaymentChoice(review.scenarioState,'Bank Charges'),undefined);
const selected = resolvePaymentChoice(review.scenarioState,'Customer Advances');
assert.deepEqual(checkDraft(selected.scenarioState,advance.query),advance.lines);
assert.equal(resolvePaymentChoice(selected.scenarioState,'Service Revenue'),undefined);
for (const query of [
  'Bank debited USD 10 bank charge.', 'Bank debited SGD 12.50 and SGD 2 for service fees.',
  'Bank debited SGD 12.50 for a bank charge but it was reversed.',
  'We will pay SGD 88 by bank for routine repairs.',
  'Paid SGD 88 in cash and by bank for routine repairs.',
  'Received a bill for SGD 80. We paid it by bank later.',
  'If we paid SGD 35 by bank for maintenance expense, what happens?',
  'Paid SGD 90 by bank for director personal expenses.',
  'Bank credited SGD 35 for bank charges.',
  'A shareholder paid SGD 35 by bank for routine repairs.',
  'Bank debited SGD 25 for a bank fee. We disputed it.',
  'Paid SGD 80 by bank for interest income.',
]) assert.equal(paymentFacts(query),undefined,query);
const optOut = await ask(draftCases[0].query,{journal:false,statutory:true});
assert.notEqual(optOut.scenarioState.scenarioType,'PAYMENT_DRAFT');

// A provider outage must not be represented as a successful live answer.
const fetchOriginal = globalThis.fetch;
try {
  const q = draftCases[0].query;
  const issue = { subject:'Bank service fees',population:'COMPANY',domain:'ACCOUNTING',
    governingAuthorities:['ACCOUNTING_STANDARDS'],contextualAuthorities:[],operation:'PREPARE_JOURNAL',
    mappedTopicIds:[],evidenceRequirement:'CASE_FACTS',confidence:0.99 };
  const interpretation = {schemaVersion:2,jurisdiction:['Singapore'],authorityCandidates:issue.governingAuthorities,
    contextualAuthorities:[],domain:issue.domain,population:issue.population,primarySubject:issue.subject,
    concepts:[{concept:issue.subject,role:'PRIMARY'}],requestedOperation:issue.operation,
    factsExplicitlyProvided:['Bank service fee SGD 12.50'],confidence:0.99,issues:[issue]};
  for (const stage of ['interpretation','generation','success','reversed']) {
    const calls=[];
    globalThis.fetch = async (url,init) => {
      const prompt = String(init.body);
      const interpret = prompt.includes('Interpret this question:');
      calls.push(interpret ? 'interpret' : 'generate');
      if(stage==='interpretation' || (stage==='generation' && !interpret)) return new Response('{}',{status:429});
      if(!interpret) assert.ok(!prompt.includes('journalEvents') && prompt.includes('requiredAccounts'));
      const value = interpret ? interpretation : {transactionNature:'Bank fee',treatment:'Fee reduces the bank balance.',
        requiredAccounts:[
          {accountName:'Bank fees',category:'EXPENSE',debitCredit:stage==='reversed'?'CREDIT':'DEBIT'},
          {accountName:'Cash at Bank',category:'ASSET',debitCredit:stage==='reversed'?'DEBIT':'CREDIT'}
        ]};
      const data={candidates:[{content:{parts:[{text:JSON.stringify(value)}]}}]};
      return String(url).includes('streamGenerateContent') ? new Response('data: '+JSON.stringify(data)+'\n') : Response.json(data);
    };
    const response = await processAccountingQuery(q,null,standard,'synthetic-test-gemini');
    if(stage==='success' || stage==='reversed'){
      assert.deepEqual(calls,['interpret','generate']);
      if(stage==='success') assert.equal(response.scenarioState.directGroups[0].lines[1].credit,12.5);
      else assert.equal(response.answerPath,'ACCOUNTING_JOURNAL_VALIDATION_REJECTION');
    } else {
      assert.equal(response.advisoryFailureStatus,'RATE_LIMIT',stage);
      assert.deepEqual(checkDraft(response.scenarioState,q),draftCases[0].lines);
      assert.match(response.messageText,/Calculated offline/);
    }
  }
} finally { globalThis.fetch=fetchOriginal; }
