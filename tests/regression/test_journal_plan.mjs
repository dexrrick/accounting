import assert from 'node:assert/strict';
import { compileJournalPlan } from '../../src/engine/journalPlan.ts';
import { formatAccountingHistory } from '../../src/services/conversationAccountingState.ts';
import { processAccountingQuery } from '../../src/services/geminiService.ts';
import { parseAccountingQuery } from '../../src/engine/scenarioParser.ts';
import { calculateDoubleEntries } from '../../src/engine/accountingEngine.ts';
import { updateCommittedJournalScenario } from '../../src/services/committedJournal.ts';

const ar = { name:'Trade receivables', category:'ASSET' };
const sales = { name:'Service revenue', category:'REVENUE' };
const bank = { name:'Bank', category:'ASSET' };
const payable = { name:'Supplier payable', category:'LIABILITY' };
const plan = [
  { source:'Billed SGD 1,800 for work completed on Monday.', title:'Invoice', debit:ar, credit:sales },
  { source:'Received SGD 700 by bank on Friday. Show the journal entries.', title:'Collection', debit:bank, credit:ar, clears:1 }
];
const query = plan.map(e=>e.source).join(' ');
const groups = compileJournalPlan(plan, query);
assert.deepEqual(groups.map(g => g.totalDebit),[1800,700]);
assert.equal(calculateDoubleEntries({directGroups:groups},'SFRS_I').financialImpact.pnlImpact,1800);
for (const change of [
  {clears:2}, {credit:sales}, {debit:ar}, {credit:payable}, {source:'Received SGD 700 by bank.'}
]) assert.equal(compileJournalPlan([plan[0], {...plan[1],...change}],query),undefined);
assert.equal(compileJournalPlan(plan.slice(0,1),query),undefined);
const split = [{source:'Equipment cost SGD 5,000. Paid SGD 1,200 by bank.',
  title:'Equipment purchased',debit:{name:'Equipment',category:'ASSET'},credit:payable,paidVia:bank}];
assert.deepEqual(compileJournalPlan(split,split[0].source)[0].lines.map(l=>l.credit),[0,1200,3800]);
for(const source of ['Paid USD 1200','Paid SGD 1,200 for equipment','Cost SGD 500 paid SGD 600']){
  assert.equal(compileJournalPlan([{...split[0],source}],source),undefined);
}
const overpaid = plan.concat({...plan[1],source:'Received SGD 1,101.'});
assert.equal(compileJournalPlan(overpaid,overpaid.map(p=>p.source).join(' ')),undefined);
const issue = { subject:'Service invoice and collection',population:'COMPANY',domain:'ACCOUNTING',
  governingAuthorities:['ACCOUNTING_STANDARDS'],contextualAuthorities:[],operation:'PREPARE_JOURNAL',
  mappedTopicIds:[],evidenceRequirement:'CASE_FACTS',confidence:0.99 };
const interpretation = {schemaVersion:2,jurisdiction:['Singapore'],authorityCandidates:issue.governingAuthorities,
  contextualAuthorities:[],domain:issue.domain,population:issue.population,primarySubject:issue.subject,
  concepts:[{concept:'trade receivables',role:'PRIMARY'}],requestedOperation:issue.operation,
  factsExplicitlyProvided:['SGD 1800 invoice','SGD 700 receipt'],confidence:0.99,issues:[issue]};
const original = globalThis.fetch;
const calls=[];
let proposedPlan=plan;
try {
  globalThis.fetch = async (url,init) => {
    const body = JSON.parse(init.body);
    const prompt = JSON.stringify(body);
    const value = prompt.includes('Interpret this question:') ? interpretation :
      {transactionNature:'Bill and collection',treatment:'Recognise revenue once. The receipt reduces the receivable.',journalEvents:proposedPlan};
    calls.push(value === interpretation ? 'interpret' : prompt.includes('journalEvents') ? 'journal' : 'other');
    const data = {candidates:[{content:{parts:[{text:JSON.stringify(value)}]}}]};
    return String(url).includes('streamGenerateContent') ? new Response('data: '+JSON.stringify(data)+'\n') : Response.json(data);
  };
  const response = await processAccountingQuery(query,null,'SFRS_I','synthetic-test-gemini');
  assert.deepEqual(calls, ['interpret']);
  assert.equal(response.scenarioState.scenarioType,'PAYMENT_DRAFT');
  assert.deepEqual(response.scenarioState.directGroups.map(g=>g.totalDebit),[1800,700]);
  assert.match(response.messageText,/1,800\.00/);
  assert.match(response.messageText,/700\.00/);
  assert.equal(updateCommittedJournalScenario(null,response.scenarioState,'SFRS_I'),null);
  assert.doesNotMatch(formatAccountingHistory(response.scenarioState),/Trade receivables/);
  // An opening outside the local compiler still requires a provider plan.
  calls.length=0;
  const alternate = query.replace('Billed','Issued an invoice for');
  proposedPlan = plan.map(e=>({...e,source:e.source.replace('Billed','Issued an invoice for')}));
  const proposed=await processAccountingQuery(alternate,null,'SFRS_I','synthetic-test-gemini');
  assert.deepEqual(calls,['interpret','journal']);
  assert.deepEqual(proposed.scenarioState.directGroups.map(g=>g.totalDebit),[1800,700]);
  assert.equal(updateCommittedJournalScenario(null,proposed.scenarioState,'SFRS_I'),null);
} finally { globalThis.fetch=original; }
let state = await parseAccountingQuery('Borrowed SGD 5000 from bank and proceeds received in bank.');
for (const n of [7000,7500]) {
  state = await parseAccountingQuery('Actually, SGD '+n+'.',state);
  assert.equal(state.directGroups[0].totalDebit,n);
}
assert.doesNotMatch(formatAccountingHistory(state),/5000|7000/);

const disconnected = [plan[0],{...plan[1],clears:undefined}];
assert.equal(compileJournalPlan(disconnected,query),undefined);
const { resolveFactAmendment,buildAmendedQuery } = await import('../../src/services/factAmendmentService.ts');
const draft = { scenarioType:'UNIVERSAL', rawQuery:'Workshop supplies cost SGD 140.', amount:140, functionalCurrency:'SGD' };
assert.equal(buildAmendedQuery(draft,resolveFactAmendment('Actually, SGD 150.',draft).amendments),'Workshop supplies cost SGD 150.00.');
assert.ok(resolveFactAmendment('Actually, SGD 150 and SGD 160.',draft).clarificationNeeded);
assert.ok(resolveFactAmendment('Actually, USD 150.',draft).clarificationNeeded);

const attempted = [];
try {
  globalThis.fetch = async (_url, init) => {
    attempted.push(init.body);
    return new Response('{}',{status:429});
  };
  const stopped = await processAccountingQuery(query,null,'SFRS_I','synthetic-test-gemini');
  assert.equal(stopped.advisoryFailureStatus,'RATE_LIMIT');
  assert.ok(attempted.length && attempted.every(body=>body.includes('Interpret this question:')));
} finally { globalThis.fetch=original; }

const {withoutExcludedGst} = await import('../../src/engine/basicTransactions.ts');
assert.doesNotMatch(withoutExcludedGst('Show entries, ignoring GST.'), /GST/);
for (const q of ['Do not ignore GST.', 'GST applies. Ignore GST.', 'Can we ignore GST?', 'Do not disregard GST.']) {
  assert.equal(withoutExcludedGst(q), q);
}

// The bank leg and a unique open event suffice for explicit account reuse.
{
  const receipt = { ...plan[1], credit: undefined, reuseClearedAccount: true };
  const replay = compileJournalPlan([plan[0],receipt],query);
  assert.deepEqual(replay[1].lines.map(l=>[l.accountName,l.debit,l.credit]),[['Bank',700,0],['Trade receivables',0,700]]);
  for (const change of [{clears:2},{clears:undefined},{credit:sales},{debit:ar},{clearsPrior:'x'}]) {
    assert.equal(compileJournalPlan([plan[0],{...receipt,...change}],query),undefined);
  }
  const bill = {source:'Received a bill for SGD 540 for repairs.', title:'Bill',
    debit:{category:'EXPENSE',name:'Repairs'}, credit:payable};
  const payment = {source:'Paid SGD 400 by bank.',title:'Payment',credit:bank,clears:1,reuseClearedAccount:true};
  const settle = p=>compileJournalPlan([bill,p],bill.source+' '+p.source);
  assert.equal(settle(payment)[1].lines[0].accountName,payable.name);
  assert.equal(settle({...payment,source:'Paid SGD 600 by bank.'}),undefined);
  assert.equal(settle({...payment,source:'Paid SGD 400 in cash.'}),undefined);
}

const tax = await processAccountingQuery('Does 100% business use let a Singapore consulting firm deduct running costs for its own S-plate private car for income tax?',null,'SFRS_I');
assert.doesNotMatch(tax.messageText,/control of an investee|Consolidated Financial Statements/i);
assert.match(tax.messageText,/non.deductible|not deductible|disallow|add.back|cannot deduct/i);

const { pricedEventSources } = await import('../../src/engine/journalPlan.ts');
const indexed = plan.map(({source, ...event}, i) => ({...event, sourceId:i+1}));
assert.deepEqual(pricedEventSources(query), plan.map(e=>e.source));
assert.deepEqual(compileJournalPlan(indexed, query), groups);
for (const change of [{sourceId:1},{sourceId:3},{sourceId:'2'},{source:plan[1].source},{clears:2}]) {
  assert.equal(compileJournalPlan([indexed[0], {...indexed[1], ...change}],query),undefined);
}
assert.equal(compileJournalPlan(indexed.slice(0,1),query),undefined);
const { planAccountingRequest } = await import('../../src/services/accountingRequestPlan.ts');
const { default: journalCases } = await import('../evaluation/journalCases.mjs');
for (const c of journalCases) {
  const history = [{sender:'user',text:c.query}];
  const request = planAccountingRequest(c.query,history,false);
  assert.equal(request.original, c.query);
  assert.equal(history[0].text,c.query);
  assert.equal(request.history[0].text,request.query);
  assert.ok(request.journal);
  if (!request.classification.regulatoryAnalysisRequired && !request.classification.taxAnalysisRequired)
    assert.doesNotMatch(request.query,/ignoring GST/);
}
const scoped = query + ' Ignore GST.';
assert.doesNotMatch(planAccountingRequest(scoped,[],false).query,/GST/);
assert.equal(planAccountingRequest(scoped,[],true).query,scoped);
assert.equal(planAccountingRequest(scoped,[],false,{journal:true,statutory:true}).query,scoped);
for (const q of [scoped+' Is the expense deductible?',scoped+' Can we claim input GST?',query+' Do not ignore GST.']) {
  assert.equal(planAccountingRequest(q,[],false).query,q);
}
const {default: adviceCases} = await import('../evaluation/adviceCases.mjs');
for (const c of adviceCases.filter(c => /^advice-(gst-gross|pte)-/.test(c.id))) {
  const answer = await processAccountingQuery(c.query,null,'SFRS_I');
  for (const marker of c.expect) assert.match(answer.messageText,marker);
}
const receipt = {...indexed[1], clears:undefined, credit:{...ar,clears:1}};
assert.deepEqual(compileJournalPlan([indexed[0],receipt],query),groups);
assert.equal(compileJournalPlan([indexed[0],{...receipt,clears:1}],query),undefined);
assert.equal(compileJournalPlan([indexed[0],{...receipt,credit:ar,debit:{...bank,clears:1}}],query),undefined);

const { describeJournalPlan } = await import('../../src/engine/journalPlan.ts');
const compile = events => compileJournalPlan(events,events.map(e=>e.source).join(' '));
const finalPayment = {...plan[1], source:'Received SGD 1,100 by bank.'};
const paidOff = compile([...plan,finalPayment]);
assert.match(describeJournalPlan(paidOff), /Remaining on entry 1 after this payment: SGD 1,100\.00[\s\S]*Remaining on entry 1 after this payment: SGD 0\.00/);
assert.equal(compile([...plan,finalPayment,finalPayment]),undefined);
assert.match(describeJournalPlan(compile(split)),/SGD 3,800\.00$/);
const cashSale = {...plan[0],source:'Sold services for SGD 250 paid into bank.',debit:bank};
const fee = {title:'Fee',source:'Bank charged SGD 8.',debit:{name:'Bank fees',category:'EXPENSE'},credit:bank};
assert.equal(compile([cashSale,fee]).length,2);
assert.equal(compile([cashSale,{...fee,clears:1}]),undefined);
