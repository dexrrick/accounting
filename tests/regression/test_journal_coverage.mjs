// Replay semantic account choices only. Money, balances and allocations must come from the engine.
import {planAccountingRequest} from '../../src/services/accountingRequestPlan.ts';
import {getDisplayableUncommittedJournalGroups,updateCommittedJournalScenario} from '../../src/services/committedJournal.ts';
import {compileJournalPlan,eventClauseSources} from '../../src/engine/journalPlan.ts';
import {matchBasicTransaction} from '../../src/engine/basicTransactions.ts';
import assert from 'node:assert/strict';
import cases from '../evaluation/journalCases.mjs';
import {processAccountingQuery} from '../../src/services/geminiService.ts';
import {validateJournalGroups} from '../../src/verification/journalIntegrity.ts';

const asset = name => ({name,category:'ASSET'});
const liability = name => ({name,category:'LIABILITY'});
const expense = name => ({name,category:'EXPENSE'});
const income = name => ({name,category:'REVENUE'});
const bank = asset('Cash at Bank'), cash = asset('Cash'), ar = asset('Trade Receivables');
const ap = liability('Trade Payables'), advance = liability('Unearned Revenue');
const sales = income('Service Revenue'), stock = asset('Inventory');
const deposit = asset('Refundable Deposits'), prepaid = asset('Prepaid Insurance');
const director = liability('Amount Due to Director'), insurance = expense('Insurance Expense');
const single = {
  repairs:[expense('Repairs and Maintenance'),bank],
  utilities:[expense('Utilities Expense'),ap],
  payable:[ap,bank], invoice:[ar,sales], collection:[bank,ar],
  'cash-sale':[cash,sales], advance:[bank,advance], earned:[advance,sales],
  // Replay the observed wrong liability credit. The engine must supersede it.
  deposit:[deposit,liability('Deposit Payable')], loan:[bank,liability('Bank Loan')],
  capital:[bank,{name:'Share Capital',category:'EQUITY'}], stock:[stock,ap],
  director:[expense('Office Supplies Expense'),director], refund:[sales,bank],
  interest:[bank,income('Interest Income')]
};
const event = (title,debit,credit,extra={})=>({title,debit,credit,...extra});
const full = {clears:1,settlementBasis:'FULL_REMAINING'};
const allocation = {basis:'STRAIGHT_LINE',totalPeriods:12,elapsedPeriods:1,periodUnit:'MONTH'};
const sequences = {
  prepaid:[event('Insurance expense',insurance,prepaid,{allocation})],
  'credit-cycle':[event('Invoice',ar,sales),event('Receipt',bank,ar,{clears:1})],
  'supplier-cycle':[event('Service',expense('Cleaning Expense'),ap),event('Payment',ap,bank,full)],
  'director-cycle':[event('Policy',prepaid,director),event('Insurance expense',insurance,prepaid,
    {allocation:{...allocation,basisEvent:1}}),event('Reimbursement',director,bank,full)],
  'inventory-sale':[event('Sale',cash,income('Sales Revenue')),event('Cost of sales',expense('Cost of Goods Sold'),stock)],
  equipment:[event('Equipment',asset('Equipment'),ap,{paidVia:bank}),event('Settlement',ap,bank,full)]
};
function proposal(name,query) {
  const decision={transactionNature:name,treatment:'Record completed events in order.'};
  if(single[name])return {...decision,requiredAccounts:single[name].map(({name,category},i)=>({
    accountName:name,category,debitCredit:i?'CREDIT':'DEBIT'
  }))};
  const clauses=eventClauseSources(query);
  // Source IDs are appropriate only when the engine's spans coincide
  // with the proposed events. A part payment can cross a sentence boundary.
  const boundariesMatch = clauses?.length === sequences[name].length &&
    sequences[name].every((entry,i)=>!entry.paidVia || clauses[i].match(/[$]/g)?.length===2);
  if(boundariesMatch){
    return {...decision,journalEvents:sequences[name].map((entry,i)=>({...entry,sourceId:i+1}))};
  }
  const boundaries={
    'director-cycle':/ (?=Record purchase|After one month|and full bank reimbursement|then repaid)/,
    equipment:/ (?=Settled by|and the remainder)/,
    'credit-cycle':/ (?=Received|A week later)/,
    'supplier-cycle':/ (?=Paid by|We wired)/,
    'inventory-sale':/ (?=Perpetual inventory|They cost)/
  };
  const sources=boundaries[name]?query.split(boundaries[name]):[query];
  assert.equal(sources.length,sequences[name].length);
  return {...decision,journalEvents:sequences[name].map((entry,i)=>({...entry,source:sources[i]}))};
}
const original=globalThis.fetch;
const failures=[];
let checked = 0;
try {
  for(const {id,query,lines} of cases){
    const name=id.slice(8,-2);
    const useProvider = Boolean(single[name] || sequences[name]);
    if(['invoice','deposit','loan','capital','stock','prepaid','director','inventory-sale'].includes(name)){
      // An outage must not remove these entries or change account direction.
      globalThis.fetch=async()=>new Response('',{status:404});
      const offline=await processAccountingQuery(query,null,'SFRS_I');
      const offlineGroups=offline.scenarioState.directGroups??[];
      assert.ok(validateJournalGroups(offlineGroups,{rawQuery:query}).isValid,id);
      assert.deepEqual(offlineGroups.flatMap(g=>g.lines.map(l=>[l.category,l.debit,l.credit])),lines,id);
    }
    const issue={subject:name,population:'COMPANY',domain:'ACCOUNTING',governingAuthorities:['ACCOUNTING_STANDARDS'],
      contextualAuthorities:[],operation:'PREPARE_JOURNAL',mappedTopicIds:[],evidenceRequirement:'CASE_FACTS',confidence:0.99};
    const interpretation={schemaVersion:2,jurisdiction:['Singapore'],authorityCandidates:issue.governingAuthorities,
      contextualAuthorities:[],domain:issue.domain,population:issue.population,primarySubject:name,
      concepts:[{concept:name,role:'PRIMARY'}],requestedOperation:issue.operation,
      factsExplicitlyProvided:[query],confidence:0.99,issues:[issue]};
    const decision=useProvider && proposal(name,planAccountingRequest(query,[],false).query);
    const calls=[];
    globalThis.fetch=async(url,init)=>{
      const prompt=String(init?.body);
      const interpret=prompt.includes('Interpret this question:');
      calls.push(interpret?'interpret':prompt.includes('requiredAccounts')?'proposal':'other');
      if(calls.at(-1)==='other')return new Response('',{status:503});
      const payload={candidates:[{content:{parts:[{text:JSON.stringify(interpret?interpretation:decision)}]}}]};
      return String(url).includes('streamGenerateContent')?new Response('data: '+JSON.stringify(payload)+'\n'):Response.json(payload);
    };
    const r=await processAccountingQuery(query,null,'SFRS_I',useProvider?'synthetic-test-gemini':undefined);
    const groups=r.scenarioState.directGroups??[];
    const actual=groups.flatMap(g=>g.lines.map(l=>[l.category,l.debit,l.credit]));
    try{
      if (id==='journal-repairs-2') {
        assert.deepEqual(groups,[]);
        assert.equal(r.clarifications[0].fieldKey,'paymentMethod');
        assert.equal(calls.includes('proposal'),false);
        checked++;
        continue;
      }
      assert.ok(validateJournalGroups(groups,{rawQuery:query}).isValid);
      if(groups.some(g=>g.authorityStatus!=='DETERMINISTIC')){
        assert.equal(updateCommittedJournalScenario(null,r.scenarioState,'SFRS_I'),null);
        assert.equal(getDisplayableUncommittedJournalGroups(r.scenarioState,'SFRS_I').length,groups.length);
      }
      assert.equal(groups.length,sequences[name]?.length??1);
      // Compare lines per event so a correct overall total cannot hide
      // a swapped settlement, missing purchase or reversed payment.
      const canonical = list => list.map(line=>JSON.stringify(line)).sort();
      let offset=0;
      for(const group of groups){
        const eventLines = group.lines.map(line=>[line.category,line.debit,line.credit]);
        assert.deepEqual(canonical(eventLines),canonical(lines.slice(offset,offset+eventLines.length)));
        offset+=eventLines.length;
      }
      assert.equal(offset,lines.length);
      if(name==='deposit'){
        assert.equal(groups[0].authorityStatus,'DETERMINISTIC');
        assert.deepEqual(groups[0].lines.map(l=>l.accountName),['Refundable Deposits','Cash at Bank']);
      }
      if (['journal-payable-2','journal-collection-1','journal-collection-2'].includes(id)) {
        assert.equal(r.scenarioState.scenarioType,'PAYMENT_DRAFT');
        assert.equal(calls.includes('proposal'),false);
      }
      checked++;
    }catch(error){
      failures.push([id,calls,r.scenarioState.missingFacts,r.scenarioState.missingFields,r.scenarioState.isHypothetical,error.message,r.messageText.slice(0,126),actual]);
    }
  }
}finally{globalThis.fetch=original}
for(const f of failures)console.error('FAIL',JSON.stringify(f));
assert.equal(failures.length,0);
assert.equal(checked,50);
console.log('Journal checks passed for 49 postings and one missing payment method.');

const transfer = matchBasicTransaction('We wired SGD 847.35 as a refundable security deposit to the landlord.');
assert.equal(transfer.directGroups[0].lines[1].credit,847.35);
for(const query of [
  'Our tenant wired SGD 700 to us as a refundable security deposit.',
  'If we wired SGD 700 as a refundable security deposit to our landlord.',
  'We wired SGD 700 as a non-refundable deposit to our landlord.',
  'We wired SGD 700 as security to our landlord, repayable in full. The payment failed.',
  'Transferred USD 250 as a refundable security deposit to our landlord.',
  'Billed our client SGD 400 for services not yet completed on credit.',
  'Supplier delivered SGD 280 of goods for resale on consignment. We will be paid later.'
]){
  assert.ok(!matchBasicTransaction(query)?.directGroups?.length,query);
}

const bill = event('Bill',expense('Maintenance Expense'),ap,{source:'Received a bill of SGD 613.77 for maintenance.'});
function settle(source,credit=bank,earlier=[]) {
  const events=[...earlier,bill,event('Payment',ap,credit,{source,...full,clears:earlier.length+1})];
  return compileJournalPlan(events,events.map(e=>e.source).join(' '));
}
assert.equal(settle('We paid by bank a day later.')[1].totalCredit,613.77);
for(const source of ['Paid partly by bank.', 'Not paid by bank.', 'Payment pending.',
  'Settled by bank. The transfer failed.', 'Paid by bank. Half still outstanding.',
  'We paid a deposit of the balance.', 'We will pay by bank.', 'Paid SGD 20 in full by bank.']){
  assert.equal(settle(source),undefined,source);
}
assert.equal(settle('Paid by bank.',cash),undefined);
assert.equal(settle('Paid by bank.',bank,[{...bill,source:'Earlier bill of SGD 10 for maintenance.'}]),undefined);

// The offline pathway has no response fixture and must preserve source
// bindings through calculation, review and attempted conversation commit.
const {buildLocalJournalDraft} = await import('../../src/engine/localJournalDraft.ts');
const {journalEventSource} = await import('../../src/engine/journalPlan.ts');
const {classifyQuestion} = await import('../../src/classification/questionClassifier.ts');
const {extractAccountingContext} = await import('../../src/services/conversationAccountingState.ts');
assert.equal(classifyQuestion('An annual policy with uniform coverage.').taxAnalysisRequired,false);
assert.equal(classifyQuestion('Do we need to file Form C-S?').taxAnalysisRequired,true);
const localCases = cases.filter(({id})=>/-(?:credit-cycle|supplier-cycle|director-cycle|equipment|refund|cash-sale)-[12]$|-(?:utilities|advance|earned|interest)-2$/.test(id));
assert.equal(localCases.length,16);
for (const {id,query,lines} of localCases) {
  const result = await processAccountingQuery(query,null,'SFRS_I');
  const state = result.scenarioState;
  assert.equal(state.authorityStatus,'CONDITIONAL',id);
  assert.equal(updateCommittedJournalScenario(null,state,'SFRS_I'),null,id);
  assert.deepEqual(extractAccountingContext(state).actualEvents,[],id);
  const groups = getDisplayableUncommittedJournalGroups(state,'SFRS_I');
  assert.equal(groups.length, sequences[id.slice(8,-2)]?.length??1,id);
  let offset=0;
  for (const group of groups) {
    assert.equal(group.authorityStatus,'CONDITIONAL',id);
    assert.ok(journalEventSource(state.directGroups.find(g=>g.id===group.id)),id);
    const actual = group.lines.map(l=>[l.category,l.debit,l.credit]);
    assert.deepEqual(actual.sort(),lines.slice(offset,offset+actual.length).sort(),id);
    offset+=actual.length;
  }
  assert.equal(offset,lines.length,id);
}
const invoice = 'Billed SGD 912.45 for completed services.';
const payment = 'Received SGD 230.20 by bank.';
const collection = buildLocalJournalDraft(invoice+' '+payment);
assert.match(collection.messageText,/Remaining on entry 1 after this payment: SGD 682\.25/);
const premium = 'Director paid SGD 550.25 personally for 6 months of company insurance starting next month.';
const recognition = 'Record the first month of even coverage and full bank reimbursement.';
const policy = buildLocalJournalDraft(premium+' '+recognition);
assert.deepEqual(policy.scenarioState.directGroups.map(g=>g.totalDebit),[550.25,91.71,550.25]);
assert.equal(policy.scenarioState.directGroups[2].lines[0].accountName,'Reimbursement Payable');
for (const q of [
  invoice+' Received SGD 999 by bank.',invoice+' Received SGD 912.45 by bank for another invoice.',
  invoice+' We paid SGD 120 by bank.',invoice+' Received SGD 100 by bank. The transfer failed.',
  invoice+' Received USD 200 by bank.',invoice+' Received SGD 500 in cash and SGD 100 by bank.',
  invoice+' Received SGD 512 by bank. Refunded it later.',
  premium+' Record the first month of even coverage and partial bank reimbursement.',
  premium+' Record the first month of even coverage and full reimbursement in cash.',
  'Director used a corporate card for our SGD 550 annual insurance policy before cover began. '+recognition,
  'The supplier wired us SGD 100 upfront before performance.',
  'Customer wired us SGD 100 upfront before delivery. We delivered the service later.',
  'Refunded SGD 87 by bank as a price concession on booked service revenue. A refund liability was accrued.',
  'Refunded SGD 87 in cash as a price concession on booked service revenue. No prior provision.',
  'Power cost us SGD 66. Invoice outstanding. We paid by bank.',
  'Customer advance of SGD 350. Work has not been completed. Release in full.',
  'Capitalised equipment on delivery for SGD 920, paying SGD 150 by bank with balance on credit. Settlement is pending.'
]) assert.equal(buildLocalJournalDraft(q),undefined,q);

for (const q of [
  'Received SGD 120 cash for a service to be delivered.',
  'Received SGD 120 cash for an invoiced service delivered today.',
  'Client handed over SGD 50 in promissory notes after we finished the job.',
  'Customer handed us SGD 50 in notes after we finished the job. Paid by bank too.',
  'We earned SGD 56 on our savings and it hit the bank today. Already accrued.'
]) assert.equal(buildLocalJournalDraft(q),undefined,q);

// A provider that cannot produce a journal must not erase the review draft.
try {
  globalThis.fetch = async () => new Response('', {status:400});
  const settings = {activeProvider:'groq',freeProviderKeys:{groq:'mock-only-testing-key'}};
  for (const id of ['bank-fee-1','bank-fee-2','credit-cycle-1','director-cycle-1','equipment-1','interest-1','utilities-2','repairs-2']) {
    const {query,lines} = cases.find(c=>c.id==='journal-'+id);
    const result = await processAccountingQuery(query,null,'SFRS_I',settings);
    const state = result.scenarioState;
    assert.equal(updateCommittedJournalScenario(null,state,'SFRS_I'),null,id);
    if (id==='repairs-2') {
      assert.equal(result.clarifications?.[0].fieldKey,'paymentMethod');
      assert.equal(state.directGroups.length,0);
      continue;
    }
    assert.equal(state.authorityStatus,'CONDITIONAL',id);
    assert.ok(validateJournalGroups(state.directGroups).isValid,id);
    assert.deepEqual(state.directGroups.flatMap(g=>g.lines.map(l=>[l.category,l.debit,l.credit])),lines,id);
  }
} finally {
  globalThis.fetch = original;
}
