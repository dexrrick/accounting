import assert from 'node:assert/strict';
import {processAccountingQuery} from '../../src/services/geminiService.ts';
import {paymentFacts, resolvePaymentChoice} from '../../src/engine/paymentDraft.ts';
import {getDisplayableUncommittedJournalGroups, updateCommittedJournalScenario} from '../../src/services/committedJournal.ts';
import {extractAccountingContext} from '../../src/services/conversationAccountingState.ts';
import cases from '../evaluation/journalCases.mjs';

const standard = 'SFRS_I';
const ask = (query, preference) => processAccountingQuery(query,null,standard,undefined,undefined,[],preference);
const draftCases = cases.filter(c => ['journal-bank-fee-1','journal-bank-fee-2','journal-repairs-1','journal-collection-1','journal-payable-2','journal-collection-2','journal-interest-1'].includes(c.id));
assert.equal(draftCases.length,7);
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
const receipt = await ask(advance.query);
assert.deepEqual(checkDraft(receipt.scenarioState, advance.query), advance.lines);
assert.equal(receipt.scenarioState.directGroups[0].lines[1].accountName, 'Customer Advances');
assert.equal(paymentFacts('Received SGD 250 in cash upfront for next week’s class.').suggested, 'Customer Advances');
for (const purpose of ['a loan', 'an invoice', 'last month’s workshop', 'a refundable deposit']) {
  assert.notEqual(paymentFacts('Received SGD 250 by bank in advance for ' + purpose)?.suggested, 'Customer Advances');
}
const unclear = 'Received SGD 3,000 by bank. Give journal entries in SGD, ignoring GST.';
const review = await ask(unclear);
assert.equal(review.scenarioState.scenarioType,'PAYMENT_REVIEW');
assert.equal(review.scenarioState.directGroups.length,0);
assert.equal(resolvePaymentChoice(review.scenarioState,'Bank Charges'),undefined);
const selected = resolvePaymentChoice(review.scenarioState,'Customer Advances');
assert.deepEqual(checkDraft(selected.scenarioState,unclear),advance.lines);
assert.equal(resolvePaymentChoice(selected.scenarioState,'Service Revenue'),undefined);
for (const query of [
  'Customer wired SGD 89 to another business for an invoice booked last week.',
  'Sent our vendor SGD 24 from the bank against a bill already in our books but it failed.',
  'Client wired SGD 94 against an invoice not recorded.',
  'Bank credited SGD 72 interest income previously accrued and not previously accrued.',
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
  let groqCalls=0;
  globalThis.fetch=async(url,init)=>{
    if (new URL(url).hostname !== 'api.groq.com') return new Response(null,{status:404});
    groqCalls++;
    assert.match(init.body,/Interpret this question/);
    return Response.json({choices:[{message:{content:JSON.stringify(interpretation)}}]});
  };
  const {DEFAULT_PROVIDER_SETTINGS}=await import('../../src/types/provider.ts');
  const groqDraft=await processAccountingQuery(q,null,standard,{...DEFAULT_PROVIDER_SETTINGS,
    activeProvider:'groq',freeProviderKeys:{groq:'synthetic-groq-test-key'}});
  assert.deepEqual(checkDraft(groqDraft.scenarioState,q),draftCases[0].lines);
  assert.equal(groqCalls,1);
  for (const stage of ['interpretation','generation','timeout','success','reversed','choice','single','normalized','malformed','badSide','amount','wrongPurpose','wrongFlow','unknown','conflict','missing']) {
    const calls=[];
    globalThis.fetch = async (url,init) => {
      const prompt = String(init.body);
      const interpret = prompt.includes('Interpret this question:');
      calls.push(interpret ? 'interpret' : 'generate');
      if(stage==='timeout' && !interpret) throw new Error('Gemini request timed out after 45s.');
      if(stage==='interpretation' || (stage==='generation' && !interpret)) return new Response('{}',{status:429});
      if(!interpret) assert.ok(!prompt.includes('journalEvents') && prompt.includes('requiredAccounts'));
      const choices = {
        single:{requiredAccounts:[{accountName:'Bank Charges',category:'EXPENSE',debitCredit:'DEBIT'}]},
        normalized:{requiredAccounts:[
          {accountName:'Bank Charges',category:' expense ',debitCredit:'Dr'},
          {accountName:'Cash at Bank',category:'asset',debitCredit:' cr '}]},
        malformed:{requiredAccounts:[null]},
        badSide:{requiredAccounts:[{accountName:'Bank Charges',category:'EXPENSE',debitCredit:'CREDIT'}]},
        amount:{requiredAccounts:[{accountName:'Bank Charges',category:'EXPENSE',debitCredit:'DEBIT',amount:99}]},
        choice:{counterAccount:'Bank Charges'}, wrongPurpose:{counterAccount:'Trade Payables'}, wrongFlow:{counterAccount:'Interest Income'},
        unknown:{counterAccount:'Unlisted'}, conflict:{counterAccount:'Bank Charges',requiredAccounts:[{}]},
        missing:{counterAccount:'Bank Charges',missingFacts:['Was the payment reversed?']}
      };
      if(!interpret) assert.match(prompt,/counterAccount/);
      const value = interpret ? interpretation : choices[stage] ?? {transactionNature:'Bank fee',treatment:'Fee reduces the bank balance.',
        requiredAccounts:[
          {accountName:'Bank fees',category:'EXPENSE',debitCredit:stage==='reversed'?'CREDIT':'DEBIT'},
          {accountName:'Cash at Bank',category:'ASSET',debitCredit:stage==='reversed'?'DEBIT':'CREDIT'}
        ]};
      const data={candidates:[{content:{parts:[{text:JSON.stringify(value)}]}}]};
      return String(url).includes('streamGenerateContent') ? new Response('data: '+JSON.stringify(data)+'\n') : Response.json(data);
    };
    const response = await processAccountingQuery(q,null,standard,'synthetic-test-gemini');
    if(['amount','badSide','malformed','wrongPurpose','wrongFlow','unknown','conflict','missing'].includes(stage)){
      assert.deepEqual(response.scenarioState.directGroups??[],[],stage);
    } else if(['choice','single','normalized'].includes(stage)){
      const lines=response.scenarioState.directGroups[0].lines;
      assert.deepEqual(lines.map(l=>[l.accountName,l.debit,l.credit]),[['Bank Charges',12.5,0],['Cash at Bank',0,12.5]]);
      assert.equal(updateCommittedJournalScenario(null,response.scenarioState,standard),null);
    } else if(stage==='success' || stage==='reversed'){
      assert.deepEqual(calls,['interpret','generate']);
      if(stage==='success') assert.equal(response.scenarioState.directGroups[0].lines[1].credit,12.5);
      else assert.equal(response.answerPath,'ACCOUNTING_JOURNAL_VALIDATION_REJECTION');
    } else {
      assert.equal(response.advisoryFailureStatus,stage==='timeout'?'TIMEOUT':'RATE_LIMIT',stage);
      assert.deepEqual(checkDraft(response.scenarioState,q),draftCases[0].lines);
      assert.match(response.messageText,/Calculated offline/);
    }
  }
} finally { globalThis.fetch=fetchOriginal; }

const repair = cases.find(c => c.id === 'journal-repairs-2');
const pending = await ask(repair.query);
assert.equal(pending.scenarioState.directGroups.length, 0);
assert.equal(pending.clarifications[0].fieldKey, 'paymentMethod');
assert.equal(resolvePaymentChoice(pending.scenarioState, 'Trade Receivables'), undefined);
for (const funding of ['Cash at Bank', 'Cash']) {
  const resolved = resolvePaymentChoice(pending.scenarioState, funding);
  assert.deepEqual(checkDraft(resolved.scenarioState, repair.query), repair.lines);
  assert.equal(resolved.scenarioState.directGroups[0].lines[1].accountName, funding);
}
assert.equal(resolvePaymentChoice({...pending.scenarioState, rawQuery:repair.query.replace('fix','upgrade')},'Cash'),undefined);
