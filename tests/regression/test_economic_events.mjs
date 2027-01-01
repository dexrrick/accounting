import assert from 'node:assert/strict';
import {postProcessAIResponse} from '../../src/services/groundingContextBuilder.ts';
import {economicSources, interpretEconomicEvents} from '../../src/engine/economicEvents.ts';
import {updateCommittedJournalScenario} from '../../src/services/committedJournal.ts';
import {processAccountingQuery} from '../../src/services/geminiService.ts';

const query='Bought equipment for SGD 800 on supplier credit. Later paid SGD 315 by bank.';
const purchase={sourceId:1,kind:'equipment_on_credit'};
const payment={sourceId:2,kind:'settle_payable',clears:1};
const interpret=(events,text=query)=>interpretEconomicEvents({economicEvents:events},text).scenarioState;
const proposal=interpret([purchase,payment]);
const context={economicSources:economicSources(query),classification:{intent:"TRANSACTION"},missingFacts:[]};
assert.equal(postProcessAIResponse({directGroups:proposal.directGroups},null,query,context).scenarioState.isComplete,false);
assert.equal(postProcessAIResponse({economicEvents:[purchase,payment]},null,query.replace("315","316"),context).scenarioState.isComplete,false);
assert.equal(proposal.authorityStatus,'AI_PROPOSED');
assert.equal(updateCommittedJournalScenario(null,proposal,'SFRS_I'),null);
assert.deepEqual(proposal.directGroups[1].relatedEventIds,['proposal-1']);
assert.deepEqual(proposal.directGroups.map(g=>g.lines[0].debit),[800,315]);
for(const bad of [
  [purchase], [payment,purchase], [purchase,{...payment,sourceId:1}],
  [purchase,{...payment,clears:2}], [purchase,{...payment,clears:undefined}],
  [purchase,{...payment,kind:'collect_receivable'}],
  [{...purchase,amount:42},payment], [{...purchase,kind:'equipment_paid'},payment],
  [{...purchase,kind:'constructor'},payment]
]) assert.equal(interpret(bad).isComplete,false);
for(const q of [query.replace('315','815'),query+' Later paid SGD 510 by bank.']){
  const events=[purchase,payment];
  if(q.includes('510'))events.push({...payment,sourceId:3});
  assert.equal(interpret(events,q).isComplete,false);
}
assert.equal(economicSources(query.replace('SGD','USD')),undefined);
assert.equal(interpretEconomicEvents({economicEvents:[purchase,payment],directGroups:[]},query).scenarioState.isComplete,false);
assert.match(interpretEconomicEvents({missingFact:'funding'},query).messageText,/payment/);

let q='Bought cleaning supplies for immediate consumption from petty cash, $74.15. Give the journal entries in SGD. Ignore GST.';
const prompts=[];
const payload={economicEvents:[{sourceId:1,kind:'expense_paid'}]};
const original=globalThis.fetch;
try {
 const issue={subject:'bookkeeping',population:'COMPANY',domain:'ACCOUNTING',governingAuthorities:['ACCOUNTING_STANDARDS'],contextualAuthorities:[],operation:'PREPARE_JOURNAL',mappedTopicIds:[],evidenceRequirement:'CASE_FACTS',confidence:0.99}
 const sem={schemaVersion:2,jurisdiction:['Singapore'],authorityCandidates:issue.governingAuthorities,contextualAuthorities:[],domain:issue.domain,population:issue.population,primarySubject:'bookkeeping',concepts:[{concept:'bookkeeping',role:'PRIMARY'}],requestedOperation:issue.operation,factsExplicitlyProvided:[q],confidence:0.99,issues:[issue]}
 globalThis.fetch=async(url,init)=>{
 const body=String(init.body)
 const mode=body.includes('Interpret this question:')?'semantic':body.includes('economicEvents')?'economic':body.includes('requiredAccounts')?'legacy':'other'
 prompts.push(mode)
 const p={candidates:[{content:{parts:[{text:JSON.stringify(mode==='semantic'?sem:payload)}]}}]}
 return String(url).includes('streamGenerateContent')?new Response('data: '+JSON.stringify(p)+'\n'):Response.json(p)
 }
 const o=await processAccountingQuery(q,null,'SFRS_I','mock-transport-abcdef')
 assert.deepEqual(prompts,['semantic','economic']);
 assert.equal(o.scenarioState.authorityStatus,'AI_PROPOSED');
 assert.equal(o.scenarioState.directGroups[0].lines[0].debit,74.15);
 for(const [source,events] of [
   ['Purchased machinery for SGD 980 on supplier credit. Later paid SGD 245 of that balance via bank.', [purchase,payment]],
   ['Issued ordinary shares for $3,210 deposited into our bank.', [{sourceId:1,kind:'issue_shares'}]],
   ['Issued equity for SGD 7240 deposited to the company bank account.', [{sourceId:1,kind:'issue_shares'}]],
   ['A director lent us SGD 884, received by bank yesterday.', [{sourceId:1,kind:'borrowing_received'}]],
   ['Received a refundable access deposit of SGD 375 from a tenant into our bank.', [{sourceId:1,kind:'deposit_received'}]],
   ['Received a refundable deposit of $460 from our tenant into the bank.', [{sourceId:1,kind:'deposit_received'}]]
 ]) {
   q=source+' Give the journal entries in SGD. Ignore GST.';
   sem.factsExplicitlyProvided=[q];
   payload.economicEvents=events;
   const result=await processAccountingQuery(q,null,'SFRS_I','mock-transport-abcdef');
   assert.equal(result.scenarioState.directGroups?.length,events.length,source);
   assert.equal(updateCommittedJournalScenario(null,result.scenarioState,'SFRS_I'),null);
 }
} finally {
 globalThis.fetch=original;
}


// An amount can separate the receipt verb from its instrument. Corrections
// must retain that instrument, remain proposals and never duplicate revenue.
const {reviseProposedAmount}=await import('../../src/services/committedJournal.ts');
const sale=[{sourceId:1,kind:'service_paid_on_completion'}];
for (const [source,account] of [
  ['Our bank account received SGD 456.20 for services completed today.', 'Cash at Bank'],
  ['We collected SGD 456.20 cash for the completed session.', 'Cash']
]) {
  const draft=interpret(sale,source);
  assert.equal(draft.directGroups[0].lines[0].accountName,account);
  const revised=reviseProposedAmount('Actually, the amount was SGD 502.40.',draft,'SFRS_I');
  assert.equal(revised.directGroups.length,1);
  assert.equal(revised.directGroups[0].lines[0].accountName,account);
  assert.equal(revised.directGroups[0].lines[1].credit,502.40);
  assert.equal(updateCommittedJournalScenario(null,revised,'SFRS_I'),null);
  assert.equal(interpret([{sourceId:1,kind:'expense_paid'}],source).isComplete,false);
}
for(const source of [
  'We received SGD 500 cash for services by bank transfer.',
  'Their bank received SGD 500 for services.',
  'We collected SGD 500 cash equivalents for services.',
  'We received SGD 500 for services.'
]) assert.equal(interpret(sale,source).isComplete,false,source);

console.log('Economic events passed');
