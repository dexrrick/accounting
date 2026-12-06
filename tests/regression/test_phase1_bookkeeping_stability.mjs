import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  extractExplicitTransactionDate,
  hasNamedIndividualPayrollRecipient,
  matchBasicTransaction,
  resolveCashOrBankAccount
} from '../../src/engine/basicTransactions.ts';
import { parseAccountingQuery } from '../../src/engine/scenarioParser.ts';
import {
  createGroundedSynthesisFailureResponse,
  processAccountingQuery
} from '../../src/services/geminiService.ts';
import {
  getDisplayableUncommittedJournalGroups,
  hasSameTransactionPriorMonetaryEvidence,
  selectAccountingScenarioForRequest,
  updateCommittedJournalScenario
} from '../../src/services/committedJournal.ts';
import { calculateDoubleEntries } from '../../src/engine/accountingEngine.ts';
import { formatSingaporeDate } from '../../src/utils/dateUtils.ts';
import { extractAccountingContext } from '../../src/services/conversationAccountingState.ts';
import { assessConversationRelation, startsNewAccountingScenario } from '../../src/services/conversationBoundary.ts';
import { resolveFactAmendment } from '../../src/services/factAmendmentService.ts';
import { defaultTransactionUnderstandingService } from '../../src/services/transactionUnderstandingService.ts';
import { extractObligationReference } from '../../src/services/obligationIdentity.ts';
import { hasMonetaryEvidence } from '../../src/verification/journalIntegrity.ts';
import { defaultSourceCache } from '../../src/retrieval/sourceCache.ts';

console.log('=== RUNNING PHASE 1 BOOKKEEPING STABILITY & MULTI-TURN CONTEXT SUITE ===\n');

const mockedOpenAiProvider = {
  activeProvider: 'openai',
  openai: { apiKey: 'sk-test-phase1-1234567890', model: 'gpt-4o' },
  azure: {},
  gemini: {}
};

async function withMockedFetch(handler, fn) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = handler;
  try {
    return await fn();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// ---------------------------------------------------------------------------
// 1. BK-01 & CREDIT_SALE parity
// ---------------------------------------------------------------------------
{
  const invBankQuery = 'A business buys SGD 3,500 of inventory from a supplier on 30-day credit terms, but pays immediately by bank transfer. Prepare the journal.';
  const invBank = matchBasicTransaction(invBankQuery);
  assert.ok(invBank);
  assert.equal(invBank.isComplete, true);
  assert.equal(invBank.authorityStatus, 'DETERMINISTIC');
  assert.deepEqual(invBank.directGroups[0].lines.map(l => [l.accountName, l.debit, l.credit]), [
    ['Inventory', 3500, 0],
    ['Cash at Bank', 0, 3500]
  ]);
  assert.equal(invBank.directGroups[0].lines.some(l => l.accountName === 'Trade Payables'), false);
  assert.equal(invBank.directGroups[0].isBalanced, true);

  const invTillQuery = 'A business buys SGD 1,200 of inventory from a supplier on credit terms, paid immediately from the cash till.';
  const invTill = matchBasicTransaction(invTillQuery);
  assert.ok(invTill?.isComplete);
  assert.deepEqual(invTill.directGroups[0].lines.map(l => [l.accountName, l.accountCode, l.debit, l.credit]), [
    ['Inventory', '1200', 1200, 0],
    ['Cash', '1000', 0, 1200]
  ]);

  const salePayNowQuery = 'We sold goods for SGD 900 on 30-day credit terms, but the customer paid immediately via PayNow.';
  const salePayNow = matchBasicTransaction(salePayNowQuery);
  assert.ok(salePayNow?.isComplete);
  assert.deepEqual(salePayNow.directGroups[0].lines.map(l => [l.accountName, l.debit, l.credit]), [
    ['Cash at Bank', 900, 0],
    ['Revenue', 0, 900]
  ]);

  const partialCreditSale = matchBasicTransaction('We sold goods for SGD 2,000 on 30-day credit terms with a partial payment upfront.');
  assert.ok(partialCreditSale);
  assert.equal(partialCreditSale.isComplete, false);
  assert.deepEqual(partialCreditSale.directGroups, []);
  assert.ok(partialCreditSale.missingFields.some(f => f.fieldKey === 'paymentTerms'));

  // Pure unpaid credit controls still book Trade Payables / Trade Receivables
  const pureCreditPurchase = matchBasicTransaction('A business buys SGD 3,500 of inventory from a supplier on 30-day credit terms.');
  assert.deepEqual(pureCreditPurchase?.directGroups?.[0]?.lines.map(l => l.accountName), ['Inventory', 'Trade Payables']);
  const negatedImmediatePurchase = matchBasicTransaction('A business buys SGD 3,500 of inventory from a supplier on 30-day credit terms, and did not pay immediately by bank transfer.');
  assert.deepEqual(negatedImmediatePurchase?.directGroups?.[0]?.lines.map(l => l.accountName), ['Inventory', 'Trade Payables']);
  const futureSettlementPurchase = matchBasicTransaction('A business buys SGD 3,500 of inventory from a supplier on 30-day credit terms; it will be settled by bank transfer next month.');
  assert.deepEqual(futureSettlementPurchase?.directGroups?.[0]?.lines.map(l => l.accountName), ['Inventory', 'Trade Payables']);
  const pureCreditSale = matchBasicTransaction('We sold goods for SGD 1,500 with invoice payable in 30 days on credit terms.');
  assert.deepEqual(pureCreditSale?.directGroups?.[0]?.lines.map(l => l.accountName), ['Trade Receivables', 'Revenue']);
}

// ---------------------------------------------------------------------------
// 2. BK-02 (Explicit Transaction Dates & Strict Calendar Validation)
// ---------------------------------------------------------------------------
{
  const invDated = matchBasicTransaction('On 15/11/2026, a business buys SGD 3,500 of inventory from a supplier on 30-day credit terms.');
  assert.equal(invDated?.directGroups?.[0]?.eventDate, '15/11/2026');

  const saleIsoDated = matchBasicTransaction('On 2026-11-15, we sold goods for SGD 850 via PayNow.');
  assert.equal(saleIsoDated?.directGroups?.[0]?.eventDate, '15/11/2026');

  const rentWrittenDated = matchBasicTransaction('On 15 November 2026, the business pays rent of SGD 1,800 by bank transfer.');
  assert.equal(rentWrittenDated?.directGroups?.[0]?.eventDate, '15/11/2026');

  const loanWrittenShortDated = matchBasicTransaction('On 5 Nov 2026, record a loan of SGD 10,000 from the bank.');
  assert.equal(loanWrittenShortDated?.directGroups?.[0]?.eventDate, '05/11/2026');

  const dueDateSale = matchBasicTransaction('On 15/11/2026, we sold goods for SGD 2,400 on credit payable on 15/12/2026.');
  assert.equal(dueDateSale?.directGroups?.[0]?.eventDate, '15/11/2026');

  assert.deepEqual(extractExplicitTransactionDate('Payable on 15/12/2026'), {});

  for (const invalidQuery of [
    'On 31/02/2026, a business buys SGD 3,500 of inventory from a supplier on 30-day credit terms.',
    'On 29/02/2026, the business pays rent of SGD 1,800 by bank transfer.',
    'On 31 April 2026, we sold goods for SGD 850 via PayNow.'
  ]) {
    assert.equal(matchBasicTransaction(invalidQuery), undefined, `Invalid date must fail closed: ${invalidQuery}`);
    const parsedInvalid = await parseAccountingQuery(invalidQuery, null);
    assert.equal(updateCommittedJournalScenario(null, parsedInvalid, 'SFRS_I'), null);
  }

  // Ensure today's date was not silently substituted on valid dated inputs
  const todayStr = formatSingaporeDate(new Date());
  if (todayStr !== '15/11/2026') {
    assert.notEqual(invDated?.directGroups?.[0]?.eventDate, todayStr);
  }
}

// ---------------------------------------------------------------------------
// 3. BK-03 (Cash Till vs. Bank)
// ---------------------------------------------------------------------------
{
  const tillSale = matchBasicTransaction('We sold goods for SGD 850 for cash, and keep the money in the cash till. Prepare the journal.');
  assert.deepEqual(tillSale?.directGroups?.[0]?.lines.map(l => [l.accountName, l.accountCode, l.debit, l.credit]), [
    ['Cash', '1000', 850, 0],
    ['Revenue', '4000', 0, 850]
  ]);

  for (const cashVariant of [
    'We sold goods for SGD 300 and put it in the cash register.',
    'We sold goods for SGD 300 for cash and kept it in the cash drawer.',
    'We sold goods for SGD 300 for cash and keep proceeds as cash on hand.',
    'Received SGD 500 from a customer settling an invoice in the till.',
    'Paid SGD 400 to a supplier settling an invoice from the till.'
  ]) {
    const res = matchBasicTransaction(cashVariant);
    assert.ok(res?.isComplete, cashVariant);
    assert.ok(res.directGroups[0].lines.some(l => l.accountName === 'Cash' && l.accountCode === '1000'), cashVariant);
  }

  for (const bankVariant of [
    'We sold goods for SGD 850 via PayNow.',
    'Received SGD 500 from a customer settling an invoice via GIRO.',
    'Paid SGD 400 to a supplier settling an invoice by bank transfer.'
  ]) {
    const res = matchBasicTransaction(bankVariant);
    assert.ok(res?.isComplete, bankVariant);
    assert.ok(res.directGroups[0].lines.some(l => l.accountName === 'Cash at Bank' && l.accountCode === '1010'), bankVariant);
  }
  assert.equal(resolveCashOrBankAccount('cash sale via PayNow').account?.name, 'Cash at Bank');
  // Temporal preposition "till" (meaning "until") must never be mistaken for a cash till
  assert.equal(resolveCashOrBankAccount('Paid rent till 30/11/2026 by bank transfer', 'missing').account?.name, 'Cash at Bank');
  assert.equal(resolveCashOrBankAccount('Payment deferred till next month', 'missing').account, undefined);
  assert.equal(matchBasicTransaction('We sold goods for SGD 850; payment deferred till next month.'), undefined);
}

// ---------------------------------------------------------------------------
// 4. NEW-01 (Payroll Gate & COA Codes)
// ---------------------------------------------------------------------------
{
  const indivQuery = 'We paid monthly salary of SGD 5,000 to our employee by bank transfer. Prepare the journal entry.';
  const indivParsed = await parseAccountingQuery(indivQuery, null);
  assert.equal(indivParsed.scenarioType, 'PAYROLL_CPF_SALARY');
  assert.equal(indivParsed.isComplete, false);
  assert.deepEqual(indivParsed.directGroups, []);
  assert.equal(updateCommittedJournalScenario(null, indivParsed, 'SFRS_I'), null);

  const accruedAgg = matchBasicTransaction('Accrued monthly salaries of SGD 4,000 at month-end.');
  assert.equal(accruedAgg?.scenarioType, 'BASIC_BOOKKEEPING');
  assert.equal(accruedAgg?.isComplete, true);
  assert.deepEqual(accruedAgg.directGroups[0].lines.map(l => [l.accountCode, l.accountName, l.debit, l.credit]), [
    ['5010', 'Salaries and Wages Expense', 4000, 0],
    ['2060', 'Salaries Payable', 0, 4000]
  ]);

  const casualWages = matchBasicTransaction('Paid casual wages of SGD 1,200 in cash.');
  assert.equal(casualWages?.scenarioType, 'BASIC_BOOKKEEPING');
  assert.equal(casualWages?.isComplete, true);
  assert.deepEqual(casualWages.directGroups[0].lines.map(l => [l.accountCode, l.accountName, l.debit, l.credit]), [
    ['5010', 'Salaries and Wages Expense', 1200, 0],
    ['1000', 'Cash', 0, 1200]
  ]);

  const fullPayroll = matchBasicTransaction('Monthly payroll: gross salaries SGD 5,000, employee CPF SGD 1,000, employer CPF SGD 850.');
  assert.equal(fullPayroll?.isComplete, true);
  assert.deepEqual(fullPayroll.directGroups[0].lines.map(l => [l.accountCode, l.accountName]), [
    ['5010', 'Salaries and Wages Expense'],
    ['5020', 'Employer CPF Contribution Expense'],
    ['2060', 'Salaries Payable'],
    ['2050', 'CPF Payable']
  ]);
}

// ---------------------------------------------------------------------------
// 5. BK-04, NEW-02, NEW-03 (Recovery, Multi-Turn Free-Form & Uncommitted Display)
// ---------------------------------------------------------------------------
{
  // BK-04: Preserve same-transaction context in synthesis-failure recovery
  const creditPurchase = await parseAccountingQuery('On 15/11/2026, a business buys SGD 3,500 of inventory from a supplier on 30-day credit terms.', null);
  const committedPurchase = updateCommittedJournalScenario(null, creditPurchase, 'SFRS_I');
  assert.ok(committedPurchase);

  const mixedQuery = 'Settle the remaining supplier payable balance by bank transfer, and explain when GST F5 is due';
  const settlementScenario = await parseAccountingQuery(mixedQuery, committedPurchase);
  assert.equal(settlementScenario.isComplete, true);
  assert.equal(settlementScenario.directGroups.length, 2);

  const syntheticFailure = createGroundedSynthesisFailureResponse(
    {
      messageText: 'Unverified draft',
      scenarioState: settlementScenario,
      displayFullAnswer: true
    },
    mixedQuery,
    'SFRS_I',
    undefined,
    undefined,
    'OTHER',
    settlementScenario,
    committedPurchase,
    ['On 15/11/2026, a business buys SGD 3,500 of inventory from a supplier on 30-day credit terms.', mixedQuery]
  );
  assert.ok(syntheticFailure.deterministicJournalScenario, 'BK-04 must preserve deterministicJournalScenario when settlement amount comes from prior scenario');
  assert.equal(syntheticFailure.deterministicJournalScenario.directGroups.length, 2);

  // NEW-02 & NEW-03: Multi-turn free-form UNRECOGNIZED proposal & 3-line split
  const priorRentScenario = {
    scenarioType: 'UNRECOGNIZED',
    rawQuery: 'We incurred monthly workspace membership of SGD 1,800.',
    transactionTitle: 'Workspace membership',
    functionalCurrency: 'SGD',
    transactionCurrency: 'SGD',
    amount: 1800,
    directGroups: [],
    missingFields: [],
    isComplete: false
  };

  const multiTurnProposalRes = await withMockedFetch(async (_input, init) => {
    const req = JSON.parse(init.body);
    const prompt = req.messages?.at(-1)?.content || '';
    let payload;
    if (prompt.includes('Interpret this question:')) {
      payload = {
        schemaVersion: 2,
        jurisdiction: ['Singapore'],
        authorityCandidates: ['ACCOUNTING_STANDARDS'],
        contextualAuthorities: [],
        domain: 'ACCOUNTING',
        population: 'COMPANY',
        primarySubject: 'workspace membership journal',
        concepts: [{ concept: 'journal entry', role: 'PRIMARY' }],
        requestedOperation: 'PREPARE_JOURNAL',
        factsExplicitlyProvided: [],
        confidence: 0.95,
        issues: [{
          subject: 'workspace membership journal',
          population: 'COMPANY',
          domain: 'ACCOUNTING',
          governingAuthorities: ['ACCOUNTING_STANDARDS'],
          contextualAuthorities: [],
          operation: 'PREPARE_JOURNAL',
          mappedTopicIds: [],
          evidenceRequirement: 'CASE_FACTS',
          confidence: 0.95
        }]
      };
    } else if (prompt.includes('Analyze the following commercial query and extract structured economic facts:')) {
      payload = {
        reportingEntity: { type: 'company' },
        currency: { value: 'SGD', source: 'context_inference', confidence: 0.9 },
        amount: 1800,
        ownershipContext: 'not_applicable',
        paymentStatus: 'paid',
        factsMissing: [],
        assumptions: [],
        confidence: 0.95
      };
    } else {
      payload = {
        transactionNature: 'Workspace membership split payment',
        treatment: 'Recognise workspace membership fee split across bank and petty cash.',
        directGroups: [{
          id: 'ai-split-1',
          eventDate: '28/11/2026',
          title: 'Workspace membership split',
          summary: 'Workspace membership split — SGD 1,800.00',
          lines: [
            { id: 'l1', accountName: 'Operating Expense', category: 'EXPENSE', debit: 1800, credit: 0 },
            { id: 'l2', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 1200 },
            { id: 'l3', accountName: 'Cash', category: 'ASSET', debit: 0, credit: 600 }
          ],
          rationalePoints: []
        }]
      };
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  }, () => processAccountingQuery(
    'Prepare the journal entry for that expense split between bank and cash.',
    priorRentScenario,
    'SFRS_I',
    mockedOpenAiProvider,
    undefined,
    [
      { id: 'u1', sender: 'user', timestamp: '', text: 'We incurred monthly workspace membership of SGD 1,800.' },
      { id: 'u2', sender: 'user', timestamp: '', text: 'Prepare the journal entry for that expense split between bank and cash.' }
    ],
    { journal: true, statutory: false }
  ));

  assert.equal(multiTurnProposalRes.scenarioState.directGroups?.length, 1, 'Multi-turn 3-line free-form proposal should pass validation');
  assert.equal(multiTurnProposalRes.scenarioState.directGroups[0].authorityStatus, 'AI_PROPOSED');
  assert.equal(multiTurnProposalRes.scenarioState.directGroups[0].lines.length, 3);
  const displayableFromBoundary = getDisplayableUncommittedJournalGroups(
    multiTurnProposalRes.scenarioState,
    'SFRS_I',
    { evidenceTexts: ['We incurred monthly workspace membership of SGD 1,800.', 'Prepare the journal entry for that expense split between bank and cash.'] },
    null
  );
  assert.equal(displayableFromBoundary.length, 1, 'NEW-03 must display validated multi-turn AI_PROPOSED journal when committedJournalScenario is null');
  const displayableWithIncompletePrior = getDisplayableUncommittedJournalGroups(
    multiTurnProposalRes.scenarioState,
    'SFRS_I',
    { evidenceTexts: ['We incurred monthly workspace membership of SGD 1,800.', 'Prepare the journal entry for that expense split between bank and cash.'] },
    { ...priorRentScenario, missingFields: [{ fieldKey: 'accounts', fieldName: 'Accounts', prompt: 'Which accounts?', whyNeeded: 'Need accounts' }] }
  );
  assert.equal(displayableWithIncompletePrior.length, 1, 'NEW-03 must display validated multi-turn AI_PROPOSED journal when priorScenario has pending clarification');

  // Unrelated / unstated date-only query still rejected
  const dateOnlyProposalRes = await withMockedFetch(async (_input, init) => {
    const req = JSON.parse(init.body);
    const prompt = req.messages?.at(-1)?.content || '';
    let payload;
    if (prompt.includes('Interpret this question:')) {
      payload = {
        schemaVersion: 2,
        jurisdiction: ['Singapore'],
        authorityCandidates: ['ACCOUNTING_STANDARDS'],
        contextualAuthorities: [],
        domain: 'ACCOUNTING',
        population: 'COMPANY',
        primarySubject: 'membership journal',
        concepts: [{ concept: 'journal entry', role: 'PRIMARY' }],
        requestedOperation: 'PREPARE_JOURNAL',
        factsExplicitlyProvided: [],
        confidence: 0.95,
        issues: [{
          subject: 'membership journal',
          population: 'COMPANY',
          domain: 'ACCOUNTING',
          governingAuthorities: ['ACCOUNTING_STANDARDS'],
          contextualAuthorities: [],
          operation: 'PREPARE_JOURNAL',
          mappedTopicIds: [],
          evidenceRequirement: 'CASE_FACTS',
          confidence: 0.95
        }]
      };
    } else if (prompt.includes('Analyze the following commercial query and extract structured economic facts:')) {
      payload = {
        reportingEntity: { type: 'company' },
        currency: { value: null, source: 'unknown', confidence: 0 },
        ownershipContext: 'not_applicable',
        paymentStatus: 'paid',
        factsMissing: ['Transaction amount is unspecified'],
        assumptions: [],
        confidence: 0.95
      };
    } else {
      payload = {
        transactionNature: 'Membership',
        directGroups: [{
          id: 'ai-date-only',
          eventDate: '28/11/2026',
          title: 'Membership',
          summary: 'Membership — SGD 28.00',
          lines: [
            { id: 'l1', accountName: 'Operating Expense', category: 'EXPENSE', debit: 28, credit: 0 },
            { id: 'l2', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 28 }
          ],
          rationalePoints: []
        }]
      };
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  }, () => processAccountingQuery(
    'We remitted the membership fee on 28/11/2026 by bank transfer.',
    null,
    'SFRS_I',
    mockedOpenAiProvider,
    undefined,
    [],
    { journal: true, statutory: false }
  ));
  assert.deepEqual(dateOnlyProposalRes.scenarioState.directGroups, [], 'Date-only single-turn free-form proposal must stay rejected');
}

// ---------------------------------------------------------------------------
// 6. Complete End-to-End Lifecycle Workflow
// ---------------------------------------------------------------------------
{
  // Turn 1: Dated credit inventory purchase
  const turn1Query = 'On 15/11/2026, a business buys SGD 3,500 of inventory from a supplier on 30-day credit terms.';
  const turn1Parsed = await parseAccountingQuery(turn1Query, null);
  let committed = updateCommittedJournalScenario(null, turn1Parsed, 'SFRS_I');
  assert.ok(committed);
  assert.equal(committed.directGroups.length, 1);
  assert.equal(committed.directGroups[0].eventDate, '15/11/2026');
  assert.deepEqual(committed.directGroups[0].lines.map(l => [l.accountName, l.debit, l.credit]), [
    ['Inventory', 3500, 0],
    ['Trade Payables', 0, 3500]
  ]);

  // Turn 2: Partial settlement
  const turn2Query = 'On 20/11/2026, pay SGD 1,500 of the supplier payable by bank transfer.';
  const turn2Parsed = await parseAccountingQuery(turn2Query, committed);
  committed = updateCommittedJournalScenario(committed, turn2Parsed, 'SFRS_I');
  assert.ok(committed);
  assert.equal(committed.directGroups.length, 2);
  assert.equal(committed.directGroups[0].eventDate, '15/11/2026');
  assert.equal(committed.directGroups[1].eventDate, '20/11/2026');
  assert.deepEqual(committed.directGroups[1].lines.map(l => [l.accountName, l.debit, l.credit]), [
    ['Trade Payables', 1500, 0],
    ['Cash at Bank (Current Account)', 0, 1500]
  ]);
  const ctxAfterTurn2 = extractAccountingContext(committed);
  assert.equal(ctxAfterTurn2.outstandingBalances[0]?.remainingAmount, 2000);

  // Turn 3: Full remaining settlement from cash till
  const turn3Query = 'On 25/11/2026, settle the remaining balance from the cash till.';
  const turn3Parsed = await parseAccountingQuery(turn3Query, committed);
  committed = updateCommittedJournalScenario(committed, turn3Parsed, 'SFRS_I');
  assert.ok(committed);
  assert.equal(committed.directGroups.length, 3);
  assert.equal(committed.directGroups[2].eventDate, '25/11/2026');
  assert.deepEqual(committed.directGroups[2].lines.map(l => [l.accountName, l.accountCode, l.debit, l.credit]), [
    ['Trade Payables', '2000', 2000, 0],
    ['Cash', '1000', 0, 2000]
  ]);
  const ctxAfterTurn3 = extractAccountingContext(committed);
  assert.equal(ctxAfterTurn3.outstandingBalances[0]?.remainingAmount, 0);

  // Turn 4: Standalone cash sale + date correction + cash till correction
  const turn4Query = 'On 26/11/2026, we sold goods to a customer for SGD 850 via PayNow.';
  assert.equal(startsNewAccountingScenario(turn4Query, committed), true);
  const turn4Parsed = await parseAccountingQuery(turn4Query, committed);
  assert.equal(turn4Parsed.directGroups.length, 1);
  assert.equal(turn4Parsed.directGroups[0].eventDate, '26/11/2026');
  assert.deepEqual(turn4Parsed.directGroups[0].lines.map(l => [l.accountName, l.debit, l.credit]), [
    ['Cash at Bank', 850, 0],
    ['Revenue', 0, 850]
  ]);
  committed = updateCommittedJournalScenario(null, turn4Parsed, 'SFRS_I');
  assert.ok(committed);

  // Date amendment (also verify factAmendmentService.resolveFactAmendment does not parse 27/11/2026 as amount)
  const dateAmendQuery = 'Actually, the sale date was 27/11/2026.';
  assert.equal(resolveFactAmendment(dateAmendQuery, committed).amendments, undefined);
  const turn4DateAmended = await parseAccountingQuery(dateAmendQuery, committed);
  assert.equal(turn4DateAmended.directGroups[0].eventDate, '27/11/2026');
  assert.equal(turn4DateAmended.directGroups[0].totalDebit, 850);
  committed = updateCommittedJournalScenario(committed, turn4DateAmended, 'SFRS_I');
  assert.ok(committed);

  // Cash till amendment
  const tillAmendQuery = 'Actually, the money was kept in the cash till instead of PayNow.';
  const turn4TillAmended = await parseAccountingQuery(tillAmendQuery, committed);
  assert.equal(turn4TillAmended.directGroups[0].eventDate, '27/11/2026');
  assert.deepEqual(turn4TillAmended.directGroups[0].lines.map(l => [l.accountName, l.accountCode, l.debit, l.credit]), [
    ['Cash', '1000', 850, 0],
    ['Revenue', '4000', 0, 850]
  ]);
  committed = updateCommittedJournalScenario(committed, turn4TillAmended, 'SFRS_I');
  assert.ok(committed);

  // Turn 5: Journal recall
  const recallRes = await processAccountingQuery('Show the journal entry', committed, 'SFRS_I');
  assert.equal(recallRes.scenarioState.directGroups[0].eventDate, '27/11/2026');
  assert.deepEqual(recallRes.scenarioState.directGroups[0].lines.map(l => [l.accountName, l.debit, l.credit]), [
    ['Cash', 850, 0],
    ['Revenue', 0, 850]
  ]);
  assert.equal(calculateDoubleEntries(recallRes.scenarioState, 'SFRS_I').groups[0].totalDebit, 850);

  // Turn 6: Unrelated new transaction + simulated cancelled / failed provider request preserves committed journal
  const unrelatedQuery = 'We bought a new laptop for SGD 2,500.';
  assert.equal(startsNewAccountingScenario(unrelatedQuery, committed), true);
  const abortController = new AbortController();
  abortController.abort();
  await assert.rejects(
    () => processAccountingQuery(
      unrelatedQuery,
      null,
      'SFRS_I',
      mockedOpenAiProvider,
      undefined,
      [{ id: 'u-abort', sender: 'user', timestamp: '', text: unrelatedQuery }],
      { journal: true, statutory: false },
      undefined,
      undefined,
      abortController.signal
    ),
    err => err?.name === 'AbortError'
  );
  // Last committed journal remains intact and uncontaminated
  assert.equal(committed.directGroups[0].eventDate, '27/11/2026');
  assert.deepEqual(committed.directGroups[0].lines.map(l => [l.accountName, l.debit, l.credit]), [
    ['Cash', 850, 0],
    ['Revenue', 0, 850]
  ]);
}

// ---------------------------------------------------------------------------
// 7. Independent-Review Remediation Regressions (Findings 1–5)
// ---------------------------------------------------------------------------
{
  const buildProposalMockFetch = (proposalDirectGroups, expectedAmount = 1800) => async (_input, init) => {
    const req = JSON.parse(init.body);
    const prompt = req.messages?.at(-1)?.content || '';
    let payload;
    if (prompt.includes('Interpret this question:')) {
      payload = {
        schemaVersion: 2,
        jurisdiction: ['Singapore'],
        authorityCandidates: ['ACCOUNTING_STANDARDS'],
        contextualAuthorities: [],
        domain: 'ACCOUNTING',
        population: 'COMPANY',
        primarySubject: 'workspace membership journal',
        concepts: [{ concept: 'journal entry', role: 'PRIMARY' }],
        requestedOperation: 'PREPARE_JOURNAL',
        factsExplicitlyProvided: [],
        confidence: 0.95,
        issues: [{
          subject: 'workspace membership journal',
          population: 'COMPANY',
          domain: 'ACCOUNTING',
          governingAuthorities: ['ACCOUNTING_STANDARDS'],
          contextualAuthorities: [],
          operation: 'PREPARE_JOURNAL',
          mappedTopicIds: [],
          evidenceRequirement: 'CASE_FACTS',
          confidence: 0.95
        }]
      };
    } else if (prompt.includes('Analyze the following commercial query and extract structured economic facts:')) {
      payload = {
        reportingEntity: { type: 'company' },
        currency: { value: 'SGD', source: 'explicit', confidence: 0.95 },
        amount: expectedAmount,
        ownershipContext: 'not_applicable',
        paymentStatus: 'paid',
        factsMissing: [],
        assumptions: [],
        confidence: 0.95
      };
    } else {
      payload = {
        transactionNature: 'Workspace membership split payment',
        treatment: 'Recognise workspace membership fee split across bank and cash.',
        directGroups: proposalDirectGroups
      };
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  };

  // Finding 1a: Single-turn split payment (SGD 1,200 + SGD 600 -> 1,800)
  const singleTurnSplitRes = await withMockedFetch(
    buildProposalMockFetch([{
      id: 'ai-single-split-1',
      eventDate: '28/11/2026',
      title: 'Workspace membership split',
      summary: 'Workspace membership split — SGD 1,800.00',
      lines: [
        { id: 'l1', accountName: 'Operating Expense', category: 'EXPENSE', debit: 1800, credit: 0 },
        { id: 'l2', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 1200 },
        { id: 'l3', accountName: 'Cash', category: 'ASSET', debit: 0, credit: 600 }
      ],
      rationalePoints: []
    }], 1800),
    () => processAccountingQuery(
      'Paid SGD 1,200 by bank and SGD 600 in cash for workspace membership. Prepare the journal entry.',
      null,
      'SFRS_I',
      mockedOpenAiProvider,
      undefined,
      [{ id: 'f1a', sender: 'user', timestamp: '', text: 'Paid SGD 1,200 by bank and SGD 600 in cash for workspace membership. Prepare the journal entry.' }],
      { journal: true, statutory: false }
    )
  );
  assert.equal(singleTurnSplitRes.scenarioState.directGroups?.length, 1, 'Finding 1a: single-turn split proposal should pass validation');
  assert.equal(singleTurnSplitRes.scenarioState.directGroups[0].authorityStatus, 'AI_PROPOSED');
  assert.equal(singleTurnSplitRes.scenarioState.directGroups[0].lines.length, 3);
  assert.equal(singleTurnSplitRes.scenarioState.directGroups[0].totalDebit, 1800);

  // Finding 1b: Multi-turn partial split (Turn 1 SGD 1,800 -> Turn 2 SGD 1,200 by bank and rest in cash)
  const priorWorkspaceScenario = {
    scenarioType: 'UNRECOGNIZED',
    rawQuery: 'We incurred monthly workspace membership of SGD 1,800.',
    transactionTitle: 'Workspace membership',
    functionalCurrency: 'SGD',
    transactionCurrency: 'SGD',
    amount: 1800,
    directGroups: [],
    missingFields: [],
    isComplete: false
  };
  const multiTurnPartialSplitRes = await withMockedFetch(
    buildProposalMockFetch([{
      id: 'ai-multi-partial-split-1',
      eventDate: '28/11/2026',
      title: 'Workspace membership partial split',
      summary: 'Workspace membership partial split — SGD 1,800.00',
      lines: [
        { id: 'l1', accountName: 'Operating Expense', category: 'EXPENSE', debit: 1800, credit: 0 },
        { id: 'l2', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 1200 },
        { id: 'l3', accountName: 'Cash', category: 'ASSET', debit: 0, credit: 600 }
      ],
      rationalePoints: []
    }], 1800),
    () => processAccountingQuery(
      'Prepare the journal entry for that expense with SGD 1,200 paid by bank and the rest in cash.',
      priorWorkspaceScenario,
      'SFRS_I',
      mockedOpenAiProvider,
      undefined,
      [
        { id: 'f1b-1', sender: 'user', timestamp: '', text: 'We incurred monthly workspace membership of SGD 1,800.' },
        { id: 'f1b-2', sender: 'user', timestamp: '', text: 'Prepare the journal entry for that expense with SGD 1,200 paid by bank and the rest in cash.' }
      ],
      { journal: true, statutory: false }
    )
  );
  assert.equal(multiTurnPartialSplitRes.scenarioState.directGroups?.length, 1, 'Finding 1b: multi-turn partial split proposal should pass validation');
  assert.equal(multiTurnPartialSplitRes.scenarioState.directGroups[0].authorityStatus, 'AI_PROPOSED');
  assert.equal(multiTurnPartialSplitRes.scenarioState.directGroups[0].lines.length, 3);
  assert.equal(multiTurnPartialSplitRes.scenarioState.directGroups[0].totalDebit, 1800);

  // Finding 1c: Multi-turn hallucinated amount (9,999 instead of 1,800) must be rejected
  const multiTurnHallucinatedRes = await withMockedFetch(
    buildProposalMockFetch([{
      id: 'ai-multi-hallucinated-1',
      eventDate: '28/11/2026',
      title: 'Workspace membership split',
      summary: 'Workspace membership split — SGD 9,999.00',
      lines: [
        { id: 'l1', accountName: 'Operating Expense', category: 'EXPENSE', debit: 9999, credit: 0 },
        { id: 'l2', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 5000 },
        { id: 'l3', accountName: 'Cash', category: 'ASSET', debit: 0, credit: 4999 }
      ],
      rationalePoints: []
    }], 9999),
    () => processAccountingQuery(
      'Prepare the journal entry for that expense split between bank and cash.',
      priorWorkspaceScenario,
      'SFRS_I',
      mockedOpenAiProvider,
      undefined,
      [
        { id: 'f1c-1', sender: 'user', timestamp: '', text: 'We incurred monthly workspace membership of SGD 1,800.' },
        { id: 'f1c-2', sender: 'user', timestamp: '', text: 'Prepare the journal entry for that expense split between bank and cash.' }
      ],
      { journal: true, statutory: false }
    )
  );
  assert.deepEqual(multiTurnHallucinatedRes.scenarioState.directGroups, [], 'Finding 1c: hallucinated multi-turn amount must be rejected');

  // Finding 1d: Cross-turn amounts (Turn 1 SGD 1,800 + Turn 2 SGD 1,200) must not sum to authorize SGD 3,000
  const multiTurnCrossSumRes = await withMockedFetch(
    buildProposalMockFetch([{
      id: 'ai-multi-cross-sum-1',
      eventDate: '28/11/2026',
      title: 'Workspace membership split',
      summary: 'Workspace membership split — SGD 3,000.00',
      lines: [
        { id: 'l1', accountName: 'Operating Expense', category: 'EXPENSE', debit: 3000, credit: 0 },
        { id: 'l2', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 1200 },
        { id: 'l3', accountName: 'Cash', category: 'ASSET', debit: 0, credit: 1800 }
      ],
      rationalePoints: []
    }], 3000),
    () => processAccountingQuery(
      'Prepare the journal entry for that expense with SGD 1,200 paid by bank and the rest in cash.',
      priorWorkspaceScenario,
      'SFRS_I',
      mockedOpenAiProvider,
      undefined,
      [
        { id: 'f1d-1', sender: 'user', timestamp: '', text: 'We incurred monthly workspace membership of SGD 1,800.' },
        { id: 'f1d-2', sender: 'user', timestamp: '', text: 'Prepare the journal entry for that expense with SGD 1,200 paid by bank and the rest in cash.' }
      ],
      { journal: true, statutory: false }
    )
  );
  assert.deepEqual(multiTurnCrossSumRes.scenarioState.directGroups, [], 'Finding 1d: cross-turn summed amount (1,800 + 1,200 = 3,000) must be rejected');

  // Finding 2a: No false prior-amount leak
  const incompletePpePrior = {
    scenarioType: 'PPE_IAS16',
    rawQuery: 'We bought machinery for SGD 80,000.',
    transactionTitle: 'Machinery purchase',
    functionalCurrency: 'SGD',
    transactionCurrency: 'SGD',
    amount: 80000,
    directGroups: [],
    missingFields: [{ fieldKey: 'usefulLife', fieldName: 'Useful life', prompt: 'What is the useful life?', whyNeeded: 'Needed for depreciation' }],
    isComplete: false
  };
  const unrelatedUtilitiesCandidate = {
    scenarioType: 'UNRECOGNIZED',
    rawQuery: 'Prepare the journal entry for office utilities on 28/11/2026.',
    functionalCurrency: 'SGD',
    directGroups: [],
    missingFields: [],
    isComplete: false
  };
  assert.equal(
    hasSameTransactionPriorMonetaryEvidence(incompletePpePrior, unrelatedUtilitiesCandidate, unrelatedUtilitiesCandidate.rawQuery),
    false,
    'Finding 2a: unrelated standalone journal request must not inherit incomplete prior PPE amount'
  );

  const settledRentPrior = await parseAccountingQuery('Paid rent of SGD 1,800 by bank transfer.', null);
  const committedSettledRent = updateCommittedJournalScenario(null, settledRentPrior, 'SFRS_I');
  assert.ok(committedSettledRent);
  assert.equal(extractAccountingContext(committedSettledRent).outstandingBalances.length, 0);
  const membershipFeeCandidate = {
    scenarioType: 'UNRECOGNIZED',
    rawQuery: 'We remitted the membership fee on 28/11/2026.',
    functionalCurrency: 'SGD',
    directGroups: [],
    missingFields: [],
    isComplete: false
  };
  assert.equal(
    hasSameTransactionPriorMonetaryEvidence(committedSettledRent, membershipFeeCandidate, membershipFeeCandidate.rawQuery),
    false,
    'Finding 2a: remitted membership fee after fully settled rent must not inherit prior rent amount'
  );

  // Finding 2b: Uncommitted proposal display with bounded evidenceTexts and null priorScenario
  const displayableProposal = getDisplayableUncommittedJournalGroups(
    multiTurnPartialSplitRes.scenarioState,
    'SFRS_I',
    {
      evidenceTexts: [
        'We incurred monthly workspace membership of SGD 1,800.',
        'Prepare the journal entry for that expense split between bank and cash.'
      ]
    },
    null
  );
  assert.equal(displayableProposal.length, 1, 'Finding 2b: valid multi-turn AI_PROPOSED journal must display when priorScenario is null');
  assert.equal(displayableProposal[0].lines.length, 3);

  // Finding 3: FVOCI projection preserves top-level FX fields for calculateDoubleEntries
  assert.equal(hasMonetaryEvidence('USD300k'), true);
  assert.equal(hasMonetaryEvidence('form10'), false);
  const fxQ1 = 'A company primary currency is SGD, it invested USD300k into 300 apple shares on 13/11/2026 at USD/SGD spot rate of 1.34, subsequently the company sold 300 shares for USD400k on 15/12/2026 at USD/SGD spot rate of 1.36. What are the double entries and FX gain?';
  const fxR1 = await processAccountingQuery(fxQ1, null, 'SFRS_I');
  assert.equal(fxR1.scenarioState.directGroups?.length, 2, 'Finding 3: Turn 1 USD300k/USD400k FX equity query must preserve 2 directGroups');
  const fxR2 = await processAccountingQuery('what if the investment is FVOCI show me the double entry', fxR1.scenarioState, 'SFRS_I');
  const calculatedFvoci = calculateDoubleEntries(fxR2.scenarioState, 'SFRS_I');
  assert.equal(calculatedFvoci.groups.length, 2, 'Finding 3: calculateDoubleEntries on FVOCI projection must return 2 groups');
  assert.equal(calculatedFvoci.groups.every(g => g.isBalanced), true);
  assert.equal(
    calculatedFvoci.groups.flatMap(g => g.lines).some(l => l.accountName.toLowerCase().includes('fair value reserve') || l.accountName.toLowerCase().includes('fvoci')),
    true,
    'Finding 3: calculated groups must retain FVOCI accounts'
  );

  // Finding 4: Comma-separated "instead of <old>, <new>" amendment & cleared actualEvents
  const payNowSale = await parseAccountingQuery('On 26/11/2026, we sold goods to a customer for SGD 850 via PayNow.', null);
  const committedPayNowSale = updateCommittedJournalScenario(null, payNowSale, 'SFRS_I');
  assert.ok(committedPayNowSale);

  const commaAmended = await parseAccountingQuery('Actually, instead of PayNow, the money was kept in the cash till.', committedPayNowSale);
  assert.equal(commaAmended.directGroups[0].eventDate, '26/11/2026');
  assert.deepEqual(commaAmended.directGroups[0].lines.map(l => [l.accountName, l.accountCode, l.debit, l.credit]), [
    ['Cash', '1000', 850, 0],
    ['Revenue', '4000', 0, 850]
  ]);
  assert.equal(commaAmended.actualEvents, undefined, 'Finding 4: stale actualEvents must be cleared after amendment');
  assert.equal(commaAmended.accountingEvents, undefined, 'Finding 4: stale accountingEvents must be cleared after amendment');
  const amendedCtx = extractAccountingContext(commaAmended);
  assert.equal(
    amendedCtx.actualEvents.some(ev =>
      ev.affectedAccounts.includes('Cash') &&
      !ev.affectedAccounts.includes('Cash at Bank') &&
      ev.journalLines.some(l => l.accountCode === '1000' && l.accountName === 'Cash')
    ),
    true,
    'Finding 4: extractAccountingContext must reflect amended Cash (1000), not Cash at Bank'
  );

  const notButAmended = await parseAccountingQuery('Actually, not in cash but by bank transfer.', commaAmended);
  assert.deepEqual(notButAmended.directGroups[0].lines.map(l => [l.accountName, l.accountCode, l.debit, l.credit]), [
    ['Cash at Bank', '1010', 850, 0],
    ['Revenue', '4000', 0, 850]
  ]);

  // Finding 5: Offline UNRECOGNIZED message uses real newlines, not literal '\\n'
  const offlineUnrecognizedRes = await processAccountingQuery(
    'We remitted the membership fee on 28/11/2026 by bank transfer.',
    null,
    'SFRS_I'
  );
  assert.equal(offlineUnrecognizedRes.messageText.includes('\\n'), false, 'Finding 5: offline UNRECOGNIZED message must not contain literal \\\\n');

  // -------------------------------------------------------------------------
  // 8. External Review Round-2 Regressions (Findings 1–9)
  // -------------------------------------------------------------------------

  // R2-F1a: Separately dated credit purchase + later bank settlement preserves Trade Payables & both dates
  const sepDatedPurchase = matchBasicTransaction(
    'On 01/10/2026 we bought inventory for SGD 1,800 from a supplier on 30-day credit terms and paid by bank transfer a month later on 01/11/2026.'
  );
  assert.equal(sepDatedPurchase?.isComplete, true, 'R2-F1a: separately dated credit purchase + settlement must complete');
  assert.equal(sepDatedPurchase?.directGroups?.length, 2, 'R2-F1a: must emit 2 separately dated groups');
  assert.equal(sepDatedPurchase.directGroups[0].eventDate, '01/10/2026');
  assert.deepEqual(sepDatedPurchase.directGroups[0].lines.map(l => [l.accountName, l.debit, l.credit]), [
    ['Inventory', 1800, 0],
    ['Trade Payables', 0, 1800]
  ]);
  assert.equal(sepDatedPurchase.directGroups[1].eventDate, '01/11/2026');
  assert.deepEqual(sepDatedPurchase.directGroups[1].lines.map(l => [l.accountName, l.debit, l.credit]), [
    ['Trade Payables', 1800, 0],
    ['Cash at Bank', 0, 1800]
  ]);

  // R2-F1b: Separately dated credit sale + later bank receipt preserves Trade Receivables & both dates
  const sepDatedSale = matchBasicTransaction(
    'On 01/10/2026 we sold goods for SGD 1,800 to a customer on 30-day credit terms and received payment by bank transfer a month later on 01/11/2026.'
  );
  assert.equal(sepDatedSale?.isComplete, true, 'R2-F1b: separately dated credit sale + receipt must complete');
  assert.equal(sepDatedSale?.directGroups?.length, 2, 'R2-F1b: must emit 2 separately dated groups');
  assert.equal(sepDatedSale.directGroups[0].eventDate, '01/10/2026');
  assert.deepEqual(sepDatedSale.directGroups[0].lines.map(l => [l.accountName, l.debit, l.credit]), [
    ['Trade Receivables', 1800, 0],
    ['Revenue', 0, 1800]
  ]);
  assert.equal(sepDatedSale.directGroups[1].eventDate, '01/11/2026');
  assert.deepEqual(sepDatedSale.directGroups[1].lines.map(l => [l.accountName, l.debit, l.credit]), [
    ['Cash at Bank', 1800, 0],
    ['Trade Receivables', 0, 1800]
  ]);

  // R2-F1c: Partial payment wording ("paid half ... balance due next month") asks for clarification
  const halfPaidPurchase = matchBasicTransaction(
    'On 01/10/2026 we bought inventory for SGD 1,800 from a supplier on 30-day credit terms and we paid half by bank transfer, with the balance due next month.'
  );
  assert.equal(halfPaidPurchase?.isComplete, false, 'R2-F1c: partial split credit purchase must not credit bank for 100%');
  assert.equal(halfPaidPurchase?.directGroups?.length, 0);
  assert.equal(halfPaidPurchase?.missingFields?.some(f => f.fieldKey === 'paymentTerms'), true);

  // R2-F1d: Credit sale received immediately into cash till bypasses Trade Receivables to Cash (1000)
  const immTillCreditSale = matchBasicTransaction(
    'We sold goods for SGD 850 on 30-day credit terms, but we received the payment immediately and kept the money in the cash till.'
  );
  assert.equal(immTillCreditSale?.isComplete, true, 'R2-F1d: immediate receipt into cash till on credit sale must complete');
  assert.deepEqual(immTillCreditSale.directGroups[0].lines.map(l => [l.accountCode, l.accountName, l.debit, l.credit]), [
    ['1000', 'Cash', 850, 0],
    ['4000', 'Revenue', 0, 850]
  ]);

  // R2-F2: Future and negated follow-up settlements must NOT commit or recover cash payments
  const creditPurchaseR2 = await parseAccountingQuery('On 15/11/2026, a business buys SGD 3,500 of inventory from a supplier on 30-day credit terms.', null);
  const committedPurchaseR2 = updateCommittedJournalScenario(null, creditPurchaseR2, 'SFRS_I');
  assert.ok(committedPurchaseR2);

  const futurePartialQ = 'We will settle SGD 600 of the remaining balance next month by bank transfer';
  const futurePartialParsed = await parseAccountingQuery(futurePartialQ, committedPurchaseR2);
  assert.equal(
    futurePartialParsed.directGroups?.some(g => g.id.startsWith('grp-settle-') || g.lines.some(l => l.accountCode === '1010' && l.credit === 600)),
    false,
    'R2-F2a: future "will settle next month" must not produce a settlement journal today'
  );

  const futureMixedQ = 'We will settle the remaining supplier payable balance by bank transfer next month; when is GST F5 due?';
  const futureMixedParsed = await parseAccountingQuery(futureMixedQ, committedPurchaseR2);
  const futureRecovery = createGroundedSynthesisFailureResponse(
    { messageText: 'Failed', scenarioState: futureMixedParsed },
    { deterministicScenario: futureMixedParsed, userInput: futureMixedQ, standard: 'SFRS_I', priorScenario: committedPurchaseR2 }
  );
  assert.equal(futureRecovery.deterministicJournalScenario, undefined, 'R2-F2b: future settlement must not recover a committable settlement');

  const negatedMixedQ = 'We did not settle the remaining supplier payable balance by bank transfer; when is GST F5 due?';
  const negatedMixedParsed = await parseAccountingQuery(negatedMixedQ, committedPurchaseR2);
  const negatedRecovery = createGroundedSynthesisFailureResponse(
    { messageText: 'Failed', scenarioState: negatedMixedParsed },
    { deterministicScenario: negatedMixedParsed, userInput: negatedMixedQ, standard: 'SFRS_I', priorScenario: committedPurchaseR2 }
  );
  assert.equal(negatedRecovery.deterministicJournalScenario, undefined, 'R2-F2c: negated settlement must not recover a committable settlement');

  // R2-F3: Free-form amount gate rejects invented split allocations, understated totals, and 3-turn pooled sums
  const inventedSplitRes = await withMockedFetch(
    buildProposalMockFetch([{
      id: 'ai-invented-split',
      eventDate: '28/11/2026',
      title: 'Workspace membership split',
      summary: 'Workspace membership split — SGD 1,800.00',
      lines: [
        { id: 'l1', accountName: 'Operating Expense', category: 'EXPENSE', debit: 1800, credit: 0 },
        { id: 'l2', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 1700 },
        { id: 'l3', accountName: 'Cash', category: 'ASSET', debit: 0, credit: 100 }
      ],
      rationalePoints: []
    }], 1800),
    () => processAccountingQuery(
      'Paid SGD 1,200 by bank and SGD 600 in cash for workspace membership. Prepare the journal entry.',
      null,
      'SFRS_I',
      mockedOpenAiProvider,
      undefined,
      [{ id: 'r2-f3a', sender: 'user', timestamp: '', text: 'Paid SGD 1,200 by bank and SGD 600 in cash for workspace membership. Prepare the journal entry.' }],
      { journal: true, statutory: false }
    )
  );
  assert.deepEqual(inventedSplitRes.scenarioState.directGroups, [], 'R2-F3a: invented 1,700/100 split must be rejected for 1,200/600 prompt');

  const understatedTotalRes = await withMockedFetch(
    buildProposalMockFetch([{
      id: 'ai-understated-total',
      eventDate: '28/11/2026',
      title: 'Workspace membership',
      summary: 'Workspace membership — SGD 1,200.00',
      lines: [
        { id: 'l1', accountName: 'Operating Expense', category: 'EXPENSE', debit: 1200, credit: 0 },
        { id: 'l2', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 1200 }
      ],
      rationalePoints: []
    }], 1200),
    () => processAccountingQuery(
      'Paid SGD 1,200 by bank and SGD 600 in cash for workspace membership. Prepare the journal entry.',
      null,
      'SFRS_I',
      mockedOpenAiProvider,
      undefined,
      [{ id: 'r2-f3b', sender: 'user', timestamp: '', text: 'Paid SGD 1,200 by bank and SGD 600 in cash for workspace membership. Prepare the journal entry.' }],
      { journal: true, statutory: false }
    )
  );
  assert.deepEqual(understatedTotalRes.scenarioState.directGroups, [], 'R2-F3b: understated SGD 1,200 total must be rejected for 1,200 + 600 prompt');

  const threeTurnPooledPrior = {
    scenarioType: 'UNRECOGNIZED',
    rawQuery: 'Of that expense, SGD 1,200 was paid by bank.',
    transactionTitle: 'Workspace membership',
    functionalCurrency: 'SGD',
    transactionCurrency: 'SGD',
    amount: 1200,
    directGroups: [],
    missingFields: [],
    isComplete: false
  };
  const threeTurnHistory = [
    { id: 't3-1', sender: 'user', timestamp: '', text: 'Our workspace membership expense totals SGD 1,800.' },
    { id: 't3-2', sender: 'user', timestamp: '', text: 'Of that expense, SGD 1,200 was paid by bank.' },
    { id: 't3-3', sender: 'user', timestamp: '', text: 'Prepare the journal entry for that expense.' }
  ];
  const threeTurnPooledBadRes = await withMockedFetch(
    buildProposalMockFetch([{
      id: 'ai-3turn-3000',
      eventDate: '28/11/2026',
      title: 'Workspace membership',
      summary: 'Workspace membership — SGD 3,000.00',
      lines: [
        { id: 'l1', accountName: 'Operating Expense', category: 'EXPENSE', debit: 3000, credit: 0 },
        { id: 'l2', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 3000 }
      ],
      rationalePoints: []
    }], 3000),
    () => processAccountingQuery(
      'Prepare the journal entry for that expense.',
      threeTurnPooledPrior,
      'SFRS_I',
      mockedOpenAiProvider,
      undefined,
      threeTurnHistory,
      { journal: true, statutory: false }
    )
  );
  assert.deepEqual(threeTurnPooledBadRes.scenarioState.directGroups, [], 'R2-F3c: 3-turn pooled sum (1,800 + 1,200 = 3,000) must be rejected');

  const threeTurnValidRes = await withMockedFetch(
    buildProposalMockFetch([{
      id: 'ai-3turn-1800',
      eventDate: '28/11/2026',
      title: 'Workspace membership',
      summary: 'Workspace membership — SGD 1,800.00',
      lines: [
        { id: 'l1', accountName: 'Operating Expense', category: 'EXPENSE', debit: 1800, credit: 0 },
        { id: 'l2', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 1200 },
        { id: 'l3', accountName: 'Accounts Payable', category: 'LIABILITY', debit: 0, credit: 600 }
      ],
      rationalePoints: []
    }], 1800),
    () => processAccountingQuery(
      'Prepare the journal entry for that expense.',
      threeTurnPooledPrior,
      'SFRS_I',
      mockedOpenAiProvider,
      undefined,
      threeTurnHistory,
      { journal: true, statutory: false }
    )
  );
  assert.equal(threeTurnValidRes.scenarioState.directGroups?.length, 1, 'R2-F3d: valid 3-turn 1,800 (1,200 bank + 600 payable) proposal must pass');

  // R2-F4: Compact SGD1k preserves 1,000; reference IDs & negated values rejected as monetary evidence
  const compact1k = matchBasicTransaction('We bought inventory for SGD1k from a supplier and paid immediately by cash.');
  assert.equal(compact1k?.isComplete, true, 'R2-F4a: compact SGD1k must parse cleanly');
  assert.equal(compact1k?.amount, 1000, 'R2-F4a: SGD1k must equal 1000, not 1');
  assert.deepEqual(compact1k.directGroups[0].lines.map(l => [l.accountName, l.debit, l.credit]), [
    ['Inventory', 1000, 0],
    ['Cash', 0, 1000]
  ]);

  assert.equal(hasMonetaryEvidence('Paid for workspace membership under invoice SGD2026-11-27 by bank transfer.'), false, 'R2-F4b: invoice SGD2026-11-27 is not monetary evidence');
  assert.equal(hasMonetaryEvidence('Paid for workspace membership under invoice SGD12345 by bank transfer.'), false, 'R2-F4c: invoice SGD12345 is not monetary evidence');
  assert.equal(hasMonetaryEvidence('Actually, the amount was not SGD 250.'), false, 'R2-F4d: negated "not SGD 250" is not monetary evidence');
  assert.deepEqual(defaultTransactionUnderstandingService.extractAllExplicitMonetaryAmountsSync('Paid under invoice SGD2026-11-27 by bank transfer.'), []);
  assert.deepEqual(defaultTransactionUnderstandingService.extractAllExplicitMonetaryAmountsSync('Paid under invoice SGD12345 by bank transfer.'), []);
  assert.deepEqual(defaultTransactionUnderstandingService.extractAllExplicitMonetaryAmountsSync('The amount was not SGD 250.'), []);

  const invoiceIdProposalRes = await withMockedFetch(
    buildProposalMockFetch([{
      id: 'ai-inv-2026',
      eventDate: '28/11/2026',
      title: 'Workspace membership',
      summary: 'Workspace membership — SGD 2,026.00',
      lines: [
        { id: 'l1', accountName: 'Operating Expense', category: 'EXPENSE', debit: 2026, credit: 0 },
        { id: 'l2', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 2026 }
      ],
      rationalePoints: []
    }], 2026),
    () => processAccountingQuery(
      'Paid for workspace membership under invoice SGD2026-11-27 by bank transfer. Prepare the journal entry.',
      null,
      'SFRS_I',
      mockedOpenAiProvider,
      undefined,
      [{ id: 'r2-f4', sender: 'user', timestamp: '', text: 'Paid for workspace membership under invoice SGD2026-11-27 by bank transfer. Prepare the journal entry.' }],
      { journal: true, statutory: false }
    )
  );
  assert.deepEqual(invoiceIdProposalRes.scenarioState.directGroups, [], 'R2-F4e: invoice SGD2026-11-27 must not authorize SGD 2,026 proposal');

  // R2-F5: Negated/hypothetical amendments do not overwrite committed facts; bare contrast & ordinal dates work
  const negAmtAmend = await parseAccountingQuery('Actually, the sale amount was not SGD 250.', committedPayNowSale);
  assert.equal(negAmtAmend.isComplete, false, 'R2-F5a: negated-only amount correction must not overwrite committed SGD 850');
  assert.equal(negAmtAmend.directGroups.length, 0);
  const committedAfterNegAmt = updateCommittedJournalScenario(committedPayNowSale, negAmtAmend, 'SFRS_I');
  assert.equal(committedAfterNegAmt?.directGroups[0].totalDebit, 850, 'R2-F5a: committed SGD 850 must remain unchanged');

  const negDateAmend = await parseAccountingQuery('Actually, the sale date was not 25 November 2026, it was 26 November 2026.', committedPayNowSale);
  assert.equal(negDateAmend.isComplete, true);
  assert.equal(negDateAmend.directGroups[0].eventDate, '26/11/2026', 'R2-F5b: negated date must be skipped in favour of affirmative 26/11/2026');

  const hypoRailAmend = await parseAccountingQuery('What if instead the customer paid by bank transfer?', commaAmended);
  assert.equal(hypoRailAmend.isHypothetical, true, 'R2-F5c: "What if instead..." must remain hypothetical');
  assert.equal(hypoRailAmend.committedDirectGroups?.[0]?.lines[0]?.accountName, 'Cash', 'R2-F5c: committed Cash account must remain untouched');
  const committedAfterHypo = updateCommittedJournalScenario(commaAmended, hypoRailAmend, 'SFRS_I');
  assert.equal(committedAfterHypo?.directGroups[0].lines[0].accountName, 'Cash', 'R2-F5c: updateCommittedJournalScenario must keep Cash');

  assert.equal(assessConversationRelation('not in cash but by bank transfer', commaAmended, commaAmended), 'RELATED', 'R2-F5d: bare contrast must route as RELATED');
  const bareNotBut = await parseAccountingQuery('not in cash but by bank transfer', commaAmended);
  assert.equal(bareNotBut.isComplete, true, 'R2-F5d: bare "not in cash but by bank transfer" must amend Cash to Cash at Bank');
  assert.deepEqual(bareNotBut.directGroups[0].lines.map(l => [l.accountName, l.accountCode, l.debit, l.credit]), [
    ['Cash at Bank', '1010', 850, 0],
    ['Revenue', '4000', 0, 850]
  ]);

  const payrollOrdinalProbe = resolveFactAmendment('Actually, the pay date was 27th November 2026.', {
    scenarioType: 'PAYROLL_CPF_SALARY',
    rawQuery: 'Monthly salary of SGD 5,000',
    transactionTitle: 'Payroll',
    functionalCurrency: 'SGD',
    transactionCurrency: 'SGD',
    amount: 5000,
    isComplete: true,
    missingFields: []
  });
  assert.equal(payrollOrdinalProbe.amendments, undefined, 'R2-F5e: ordinal date "27th November 2026" must not parse as SGD 27 salary');

  // R2-F6: Conflicting payment rails fail closed; cash till works on loan/salary; "deferred to till after" is NOT cash sale
  const conflictSupplier = matchBasicTransaction('We paid SGD 500 to settle a supplier invoice in cash and by bank transfer.');
  assert.equal(conflictSupplier?.isComplete, false, 'R2-F6a: conflicting cash+bank supplier payment must not commit');
  assert.equal(conflictSupplier?.missingFields?.some(f => f.fieldKey === 'paymentMethod'), true);

  const conflictCustomer = matchBasicTransaction('Customer paid SGD 500 to settle an outstanding invoice in cash and by bank transfer.');
  assert.equal(conflictCustomer?.isComplete, false, 'R2-F6b: conflicting cash+bank customer receipt must not commit');

  const conflictOpenBalance = await parseAccountingQuery('We paid SGD 600 towards the remaining balance in cash and by bank transfer.', committedPurchaseR2);
  assert.equal(conflictOpenBalance.isComplete, false, 'R2-F6c: conflicting cash+bank open-balance settlement must not commit');
  assert.equal(conflictOpenBalance.missingFields.some(f => f.fieldKey === 'paymentMethod'), true);

  const tillLoan = matchBasicTransaction('We repaid SGD 1,000 of the bank loan principal from the cash till.');
  assert.equal(tillLoan?.isComplete, true, 'R2-F6d: cash-till loan repayment must complete');
  assert.deepEqual(tillLoan.directGroups[0].lines.map(l => [l.accountCode, l.accountName, l.debit, l.credit]), [
    ['2100', 'Bank Loan', 1000, 0],
    ['1000', 'Cash', 0, 1000]
  ]);

  const tillSalaryPayable = matchBasicTransaction('We paid net salaries payable of SGD 4,000 from the cash till.');
  assert.equal(tillSalaryPayable?.isComplete, true, 'R2-F6e: cash-till salary payable settlement must complete');
  assert.deepEqual(tillSalaryPayable.directGroups[0].lines.map(l => [l.accountCode, l.accountName, l.debit, l.credit]), [
    ['2060', 'Salaries Payable', 4000, 0],
    ['1000', 'Cash', 0, 4000]
  ]);

  const deferredTillSale = matchBasicTransaction('We sold goods for SGD 850; customer payment is deferred to till after delivery.');
  assert.notEqual(deferredTillSale?.isComplete, true, 'R2-F6f: "deferred to till after delivery" must not commit a CASH_SALE');
  assert.equal(resolveCashOrBankAccount('customer payment is deferred to till after delivery', 'missing').account, undefined);

  // R2-F7: Individually addressed monthly salary ("to Alice") routes to PAYROLL_CPF_SALARY, not SALARY_PAYMENT
  const aliceQuery = 'We paid monthly salary of SGD 5,000 to Alice by bank transfer.';
  assert.equal(matchBasicTransaction(aliceQuery), undefined, 'R2-F7: named individual monthly salary must not bypass CPF/SDL via SALARY_PAYMENT');
  const aliceParsed = await parseAccountingQuery(aliceQuery, null);
  assert.equal(aliceParsed.scenarioType, 'PAYROLL_CPF_SALARY', 'R2-F7: named individual monthly salary must route to PAYROLL_CPF_SALARY');
  assert.equal(aliceParsed.isComplete, false, 'R2-F7: must require employee residency/age facts before committing');

  // R2-F8: Date role ("30/11/2026 is the due date, recorded on 15/11/2026") & invalid date (31/02/2026) no fallthrough
  const dueSuffixRent = matchBasicTransaction('We paid rent of SGD 75 by bank transfer, 30/11/2026 is the due date, recorded on 15/11/2026.');
  assert.equal(dueSuffixRent?.isComplete, true);
  assert.equal(dueSuffixRent?.directGroups[0]?.eventDate, '15/11/2026', 'R2-F8a: must ignore "30/11/2026 is the due date" and book 15/11/2026');

  const invalidEquipParsed = await parseAccountingQuery(
    'We bought office equipment for SGD 1,800 on 31/02/2026 and paid immediately by bank transfer, no GST applies.',
    null
  );
  assert.equal(invalidEquipParsed.isComplete, false, 'R2-F8b: invalid date 31/02/2026 must not fall through to complete conditional equipment journal');
  assert.deepEqual(invalidEquipParsed.directGroups, []);
  assert.equal(invalidEquipParsed.missingFields.some(f => f.fieldKey === 'eventDate'), true);

  // R2-F9: Prior-evidence narrowing & multi-turn AI_PROPOSED recall via "Show the journal entry"
  const interrogativeUtilitiesCandidate = {
    scenarioType: 'UNRECOGNIZED',
    rawQuery: 'What are the journal entries for office utilities on 28/11/2026?',
    transactionTitle: 'Office utilities',
    functionalCurrency: 'SGD',
    transactionCurrency: 'SGD',
    directGroups: [],
    missingFields: [],
    isComplete: false
  };
  assert.equal(
    hasSameTransactionPriorMonetaryEvidence(incompletePpePrior, interrogativeUtilitiesCandidate, interrogativeUtilitiesCandidate.rawQuery),
    false,
    'R2-F9a: interrogative utilities query must not inherit incomplete PPE SGD 80,000'
  );

  const settlePaidRentCandidate = {
    scenarioType: 'UNRECOGNIZED',
    rawQuery: 'How should I settle the above rent expense?',
    transactionTitle: 'Rent settlement question',
    functionalCurrency: 'SGD',
    transactionCurrency: 'SGD',
    directGroups: [],
    missingFields: [],
    isComplete: false
  };
  assert.equal(
    hasSameTransactionPriorMonetaryEvidence(committedSettledRent, settlePaidRentCandidate, settlePaidRentCandidate.rawQuery),
    false,
    'R2-F9b: fully paid rent (0 open balance) must not validate a settlement query via prior evidence'
  );

  const recallRes = await processAccountingQuery(
    'Show the journal entry',
    null,
    'SFRS_I',
    undefined,
    undefined,
    threeTurnHistory,
    undefined,
    undefined,
    threeTurnValidRes.scenarioState
  );
  assert.equal(recallRes.scenarioState.directGroups?.length, 1, 'R2-F9c: "Show the journal entry" must recall valid multi-turn AI_PROPOSED journal');
  assert.equal(recallRes.scenarioState.directGroups[0].authorityStatus, 'AI_PROPOSED');

  // -------------------------------------------------------------------------
  // 9. External Review Round-3 Regressions (Findings 1–10)
  // -------------------------------------------------------------------------

  // R3-F1a: Completed two-date inventory credit purchase leaves zero open balance and blocks duplicate settlement
  const twoDatePurchaseParsed = await parseAccountingQuery(
    'On 01/10/2026 we bought inventory for SGD 1,800 from a supplier on 30-day credit terms and paid by bank transfer a month later on 01/11/2026.',
    null
  );
  const committedTwoDatePurchase = updateCommittedJournalScenario(null, twoDatePurchaseParsed, 'SFRS_I');
  assert.ok(committedTwoDatePurchase);
  assert.equal(committedTwoDatePurchase.directGroups.length, 2);
  assert.ok(committedTwoDatePurchase.directGroups[0].transactionId, 'R3-F1a: recognition group must carry transactionId');
  assert.equal(
    committedTwoDatePurchase.directGroups[1].targetTransactionId,
    committedTwoDatePurchase.directGroups[0].transactionId,
    'R3-F1a: settlement group must link targetTransactionId to recognition group'
  );
  const ctxTwoDatePurchase = extractAccountingContext(committedTwoDatePurchase);
  assert.equal(
    ctxTwoDatePurchase.outstandingBalances.every(b => b.remainingAmount === 0),
    true,
    'R3-F1a: replayed two-date purchase must leave zero outstanding payable'
  );
  const dupPayParsed = await parseAccountingQuery(
    'We paid SGD 1,800 of the remaining supplier payable balance by bank transfer.',
    committedTwoDatePurchase
  );
  assert.equal(dupPayParsed.isComplete, false, 'R3-F1a: duplicate settlement on already-settled two-date purchase must be blocked');
  assert.equal(dupPayParsed.missingFields.some(f => f.fieldKey === 'openBalance'), true, 'R3-F1a: must ask for openBalance clarification');
  assert.equal(dupPayParsed.directGroups?.length ?? 0, 0, 'R3-F1a: must not emit duplicate bank credit');
  assert.equal(
    updateCommittedJournalScenario(committedTwoDatePurchase, dupPayParsed, 'SFRS_I'),
    committedTwoDatePurchase,
    'R3-F1a: committed journal state must remain untouched on duplicate settlement attempt'
  );

  // R3-F1b: Completed two-date credit sale leaves zero open balance and blocks duplicate receipt
  const twoDateSaleParsed = await parseAccountingQuery(
    'On 01/10/2026 we sold goods for SGD 1,800 to a customer on 30-day credit terms and received payment by bank transfer a month later on 01/11/2026.',
    null
  );
  const committedTwoDateSale = updateCommittedJournalScenario(null, twoDateSaleParsed, 'SFRS_I');
  assert.ok(committedTwoDateSale);
  assert.equal(committedTwoDateSale.directGroups.length, 2);
  const ctxTwoDateSale = extractAccountingContext(committedTwoDateSale);
  assert.equal(
    ctxTwoDateSale.outstandingBalances.every(b => b.remainingAmount === 0),
    true,
    'R3-F1b: replayed two-date credit sale must leave zero outstanding receivable'
  );
  const dupReceiptParsed = await parseAccountingQuery(
    'We received SGD 1,800 of the remaining customer receivable balance by bank transfer.',
    committedTwoDateSale
  );
  assert.equal(dupReceiptParsed.isComplete, false, 'R3-F1b: duplicate receipt on already-settled two-date credit sale must be blocked');
  assert.equal(dupReceiptParsed.missingFields.some(f => f.fieldKey === 'openBalance'), true);
  assert.equal(dupReceiptParsed.directGroups?.length ?? 0, 0);

  // R3-F2a: Immediate bank settlement + later administrative invoice entry date must NOT book a November settlement
  const adminInvoiceDatePurchase = matchBasicTransaction(
    'On 01/10/2026 we bought inventory for SGD 1,800 from a supplier on 30-day credit terms and paid immediately by bank transfer. The supplier invoice was entered on 01/11/2026.'
  );
  assert.equal(adminInvoiceDatePurchase?.isComplete, true, 'R3-F2a: immediate purchase with later invoice-entry admin date must complete');
  assert.equal(adminInvoiceDatePurchase?.directGroups?.length, 1, 'R3-F2a: must emit a single immediate-settlement group, not a November settlement');
  assert.equal(adminInvoiceDatePurchase.directGroups[0].eventDate, '01/10/2026');
  assert.deepEqual(adminInvoiceDatePurchase.directGroups[0].lines.map(l => [l.accountName, l.debit, l.credit]), [
    ['Inventory', 1800, 0],
    ['Cash at Bank', 0, 1800]
  ]);

  // R3-F2b: Settlement-first prose order binds recognition date (01/10) and settlement date (01/11) by event clause
  const receiptFirstSale = matchBasicTransaction(
    'On 01/11/2026 we received bank payment from a customer for goods we sold for SGD 1,800 on 30-day credit terms on 01/10/2026.'
  );
  assert.equal(receiptFirstSale?.isComplete, true, 'R3-F2b: settlement-first credit sale must complete');
  assert.equal(receiptFirstSale?.directGroups?.length, 2, 'R3-F2b: must preserve both recognition and later receipt groups');
  assert.equal(receiptFirstSale.directGroups[0].eventDate, '01/10/2026');
  assert.deepEqual(receiptFirstSale.directGroups[0].lines.map(l => [l.accountName, l.debit, l.credit]), [
    ['Trade Receivables', 1800, 0],
    ['Revenue', 0, 1800]
  ]);
  assert.equal(receiptFirstSale.directGroups[1].eventDate, '01/11/2026');
  assert.deepEqual(receiptFirstSale.directGroups[1].lines.map(l => [l.accountName, l.debit, l.credit]), [
    ['Cash at Bank', 1800, 0],
    ['Trade Receivables', 0, 1800]
  ]);

  // R3-F2c: Two-date credit sale WITH carrying cost preserves revenue, COGS, AND linked later receipt (zero open balance)
  const twoDateSaleWithCogs = await parseAccountingQuery(
    'On 01/10/2026 we sold goods for SGD 1,800 with carrying cost of SGD 1,200 to a customer on 30-day credit terms and received payment by bank transfer a month later on 01/11/2026.',
    null
  );
  assert.equal(twoDateSaleWithCogs.isComplete, true, 'R3-F2c: two-date credit sale with COGS must complete');
  assert.equal(twoDateSaleWithCogs.directGroups?.length, 3, 'R3-F2c: must emit sale (01/10), COGS (01/10), and linked receipt (01/11)');
  assert.equal(twoDateSaleWithCogs.directGroups[0].eventDate, '01/10/2026');
  assert.equal(twoDateSaleWithCogs.directGroups[1].eventDate, '01/10/2026');
  assert.deepEqual(twoDateSaleWithCogs.directGroups[1].lines.map(l => [l.accountName, l.debit, l.credit]), [
    ['Cost of Goods Sold', 1200, 0],
    ['Inventory', 0, 1200]
  ]);
  assert.equal(twoDateSaleWithCogs.directGroups[2].eventDate, '01/11/2026');
  assert.equal(
    twoDateSaleWithCogs.directGroups[2].targetTransactionId,
    twoDateSaleWithCogs.directGroups[0].transactionId,
    'R3-F2c: COGS branch receipt group must link to sale transactionId'
  );
  const committedSaleCogs = updateCommittedJournalScenario(null, twoDateSaleWithCogs, 'SFRS_I');
  const ctxSaleCogs = extractAccountingContext(committedSaleCogs);
  assert.equal(
    ctxSaleCogs.outstandingBalances.every(b => b.remainingAmount === 0),
    true,
    'R3-F2c: two-date credit sale with COGS must replay to zero open receivable'
  );

  // R3-F3a: Interrogative follow-up ("How do we settle the remaining balance by bank transfer?") must NOT commit payment
  const howToSettleParsed = await parseAccountingQuery(
    'How do we settle the remaining balance by bank transfer?',
    committedPurchaseR2
  );
  assert.equal(
    howToSettleParsed.directGroups?.some(g => g.id.startsWith('grp-settle-') || g.lines.some(l => l.accountCode === '1010' && l.credit > 0)),
    false,
    'R3-F3a: interrogative "How do we settle..." must not commit a settlement payment'
  );

  // R3-F3b: Passive negation and scheduled future payment must NOT recover a committable settlement
  const passiveNegQ = 'The remaining supplier payable balance has not been settled by bank transfer. When is GST F5 due?';
  const passiveNegParsed = await parseAccountingQuery(passiveNegQ, committedPurchaseR2);
  const passiveNegRecovery = createGroundedSynthesisFailureResponse(
    { messageText: 'Failed', scenarioState: passiveNegParsed },
    { deterministicScenario: passiveNegParsed, userInput: passiveNegQ, standard: 'SFRS_I', priorScenario: committedPurchaseR2 }
  );
  assert.equal(passiveNegRecovery.deterministicJournalScenario, undefined, 'R3-F3b: passive negation must not recover a committable settlement');

  const scheduledQ = 'The remaining supplier payable balance is scheduled for settlement next month by bank transfer. When is GST F5 due?';
  const scheduledParsed = await parseAccountingQuery(scheduledQ, committedPurchaseR2);
  const scheduledRecovery = createGroundedSynthesisFailureResponse(
    { messageText: 'Failed', scenarioState: scheduledParsed },
    { deterministicScenario: scheduledParsed, userInput: scheduledQ, standard: 'SFRS_I', priorScenario: committedPurchaseR2 }
  );
  assert.equal(scheduledRecovery.deterministicJournalScenario, undefined, 'R3-F3b: scheduled future settlement must not recover a committable settlement');

  // R3-F3c: Initial credit purchase with adverb-inserted future payment ("will promptly pay ... on 31/12/2026") stays Trade Payables
  const futureAdverbPurchase = matchBasicTransaction(
    'On 01/10/2026 we bought inventory for SGD 1,800 from a supplier on 30-day credit terms and will promptly pay by bank transfer on 31/12/2026.'
  );
  assert.equal(futureAdverbPurchase?.isComplete, true, 'R3-F3c: credit purchase with future payment intention must complete as Trade Payables');
  assert.equal(futureAdverbPurchase?.directGroups?.length, 1, 'R3-F3c: must not emit a future December bank payment');
  assert.equal(futureAdverbPurchase.directGroups[0].eventDate, '01/10/2026');
  assert.deepEqual(futureAdverbPurchase.directGroups[0].lines.map(l => [l.accountName, l.debit, l.credit]), [
    ['Inventory', 1800, 0],
    ['Trade Payables', 0, 1800]
  ]);

  // R3-F3d: Completed supplier settlement followed by an unrelated GST question MUST still commit the settlement
  const completedPlusGstQ = await parseAccountingQuery(
    'We settled the supplier payable of SGD 1,800 by bank transfer. Should we pay GST next month?',
    committedPurchaseR2
  );
  assert.equal(
    completedPlusGstQ.directGroups?.some(g => g.lines.some(l => l.accountCode === '2000' && l.debit === 1800) && g.lines.some(l => l.accountCode === '1010' && l.credit === 1800)),
    true,
    'R3-F3d: trailing unrelated GST question must not suppress a genuinely completed supplier settlement'
  );

  // R3-F4a: Free-form AI gate rejects swapped Bank/Cash credit accounts
  const swappedRailRes = await withMockedFetch(
    buildProposalMockFetch([{
      id: 'ai-swapped-rails',
      eventDate: '28/11/2026',
      title: 'Workspace membership',
      summary: 'Workspace membership — SGD 1,800.00',
      lines: [
        { id: 'l1', accountName: 'Operating Expense', category: 'EXPENSE', debit: 1800, credit: 0 },
        { id: 'l2', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 600 },
        { id: 'l3', accountName: 'Cash', category: 'ASSET', debit: 0, credit: 1200 }
      ],
      rationalePoints: []
    }], 1800),
    () => processAccountingQuery(
      'Paid SGD 1,200 by bank and SGD 600 in cash for workspace membership. Prepare the journal entry.',
      null,
      'SFRS_I',
      mockedOpenAiProvider,
      undefined,
      [{ id: 'r3-f4a', sender: 'user', timestamp: '', text: 'Paid SGD 1,200 by bank and SGD 600 in cash for workspace membership. Prepare the journal entry.' }],
      { journal: true, statutory: false }
    )
  );
  assert.equal(
    swappedRailRes.scenarioState.directGroups?.length ?? 0,
    0,
    'R3-F4a: AI proposal swapping Bank (600) and Cash (1,200) must be rejected'
  );

  // R3-F4b: Free-form AI gate rejects mixed foreign currency (SGD 1,200 + EUR 600) summed as SGD 1,800 without FX rate
  const mixedCurrencyRes = await withMockedFetch(
    buildProposalMockFetch([{
      id: 'ai-mixed-currency',
      eventDate: '28/11/2026',
      title: 'Workspace membership',
      summary: 'Workspace membership — SGD 1,800.00',
      lines: [
        { id: 'l1', accountName: 'Operating Expense', category: 'EXPENSE', debit: 1800, credit: 0 },
        { id: 'l2', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 1200 },
        { id: 'l3', accountName: 'Cash', category: 'ASSET', debit: 0, credit: 600 }
      ],
      rationalePoints: []
    }], 1800),
    () => processAccountingQuery(
      'Paid SGD 1,200 by bank and EUR 600 in cash for workspace membership. Prepare the journal entry.',
      null,
      'SFRS_I',
      mockedOpenAiProvider,
      undefined,
      [{ id: 'r3-f4b', sender: 'user', timestamp: '', text: 'Paid SGD 1,200 by bank and EUR 600 in cash for workspace membership. Prepare the journal entry.' }],
      { journal: true, statutory: false }
    )
  );
  assert.equal(
    mixedCurrencyRes.scenarioState.directGroups?.length ?? 0,
    0,
    'R3-F4b: mixed SGD 1,200 + EUR 600 must not validate an unverified SGD 1,800 journal'
  );

  // R3-F4c: Three-turn ("expense totals SGD 1,800" -> "We paid SGD 1,200 by bank" -> "Prepare the journal entry")
  // must REJECT understated SGD 1,200 AND ACCEPT full SGD 1,800 (Cr Bank 1,200 / Cr Payable 600)
  const threeTurnPaidPrior = {
    scenarioType: 'UNRECOGNIZED',
    rawQuery: 'We paid SGD 1,200 by bank transfer.',
    transactionTitle: 'Workspace membership',
    functionalCurrency: 'SGD',
    transactionCurrency: 'SGD',
    amount: 1200,
    directGroups: [],
    missingFields: [],
    isComplete: false
  };
  const threeTurnPaidHistory = [
    { id: 'r3-t1', sender: 'user', timestamp: '', text: 'Our workspace membership expense totals SGD 1,800.' },
    { id: 'r3-t1a', sender: 'assistant', timestamp: '', text: 'Noted. How was it settled?' },
    { id: 'r3-t2', sender: 'user', timestamp: '', text: 'We paid SGD 1,200 by bank transfer.' },
    { id: 'r3-t2a', sender: 'assistant', timestamp: '', text: 'Noted, SGD 1,200 paid by bank.' },
    { id: 'r3-t3', sender: 'user', timestamp: '', text: 'Prepare the journal entry for that expense.' }
  ];
  const threeTurnUnderstatedRes = await withMockedFetch(
    buildProposalMockFetch([{
      id: 'ai-3turn-understated',
      eventDate: '28/11/2026',
      title: 'Workspace membership',
      summary: 'Workspace membership — SGD 1,200.00',
      lines: [
        { id: 'l1', accountName: 'Operating Expense', category: 'EXPENSE', debit: 1200, credit: 0 },
        { id: 'l2', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 1200 }
      ],
      rationalePoints: []
    }], 1200),
    () => processAccountingQuery(
      'Prepare the journal entry for that expense.',
      threeTurnPaidPrior,
      'SFRS_I',
      mockedOpenAiProvider,
      undefined,
      threeTurnPaidHistory,
      { journal: true, statutory: false }
    )
  );
  assert.equal(
    threeTurnUnderstatedRes.scenarioState.directGroups?.length ?? 0,
    0,
    'R3-F4c: understated SGD 1,200 proposal must be rejected when earlier turn stated expense totals SGD 1,800'
  );

  const threeTurnFullValidRes = await withMockedFetch(
    buildProposalMockFetch([{
      id: 'ai-3turn-full',
      eventDate: '28/11/2026',
      title: 'Workspace membership',
      summary: 'Workspace membership — SGD 1,800.00',
      lines: [
        { id: 'l1', accountName: 'Operating Expense', category: 'EXPENSE', debit: 1800, credit: 0 },
        { id: 'l2', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 1200 },
        { id: 'l3', accountName: 'Accrued Expenses', category: 'LIABILITY', debit: 0, credit: 600 }
      ],
      rationalePoints: []
    }], 1800),
    () => processAccountingQuery(
      'Prepare the journal entry for that expense.',
      threeTurnPaidPrior,
      'SFRS_I',
      mockedOpenAiProvider,
      undefined,
      threeTurnPaidHistory,
      { journal: true, statutory: false }
    )
  );
  assert.equal(
    threeTurnFullValidRes.scenarioState.directGroups?.length,
    1,
    'R3-F4c: full SGD 1,800 proposal (Cr Bank 1,200 / Cr Accrued Expenses 600) must be accepted'
  );

  // R3-F5a: Loan repayment compact principal + decimal interest ("SGD1k and interest of SGD 10.50 from the cash till")
  const compactLoan = matchBasicTransaction(
    'We repaid the bank loan principal of SGD1k and interest of SGD 10.50 from the cash till.'
  );
  assert.equal(compactLoan?.isComplete, true, 'R3-F5a: compact principal SGD1k + interest SGD 10.50 must complete');
  assert.deepEqual(compactLoan.directGroups[0].lines.map(l => [l.accountCode, l.accountName, l.debit, l.credit]), [
    ['2100', 'Bank Loan', 1000, 0],
    ['5400', 'Interest Expense', 10.5, 0],
    ['1000', 'Cash', 0, 1010.5]
  ]);

  // R3-F5b: Spaced reference ID, contracted negation, and sub-cent precision rejected as monetary evidence
  for (const [label, q, mockAmt] of [
    ['spaced invoice number SGD 12345', 'Paid workspace membership under invoice number SGD 12345 by bank transfer. Prepare the journal entry.', 12345],
    ['contracted negation wasn\'t SGD 250', 'For workspace membership, the amount wasn\'t SGD 250. Prepare the journal entry.', 250],
    ['sub-cent SGD 10.005', 'Paid SGD 10.005 by bank transfer for workspace membership. Prepare the journal entry.', 10.01]
  ]) {
    const res = await withMockedFetch(
      buildProposalMockFetch([{
        id: 'ai-r3-f5',
        eventDate: '28/11/2026',
        title: 'Workspace membership',
        summary: `Workspace membership — SGD ${mockAmt}`,
        lines: [
          { id: 'l1', accountName: 'Operating Expense', category: 'EXPENSE', debit: mockAmt, credit: 0 },
          { id: 'l2', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: mockAmt }
        ],
        rationalePoints: []
      }], mockAmt),
      () => processAccountingQuery(
        q,
        null,
        'SFRS_I',
        mockedOpenAiProvider,
        undefined,
        [{ id: 'r3-f5', sender: 'user', timestamp: '', text: q }],
        { journal: true, statutory: false }
      )
    );
    assert.equal(res.scenarioState.directGroups?.length ?? 0, 0, `R3-F5b (${label}): must not validate unsupported/sub-cent amount`);
  }

  // R3-F6: Conditional/hypothetical, negated ("never received"), and future ("would be ... next month") amendments preserve committed SGD 850 cash sale
  const baseSaleR3 = await parseAccountingQuery('We sold goods for SGD 850 and received cash in the cash till.', null);
  const committedSaleR3 = updateCommittedJournalScenario(null, baseSaleR3, 'SFRS_I');
  assert.ok(committedSaleR3);

  const condHypo = await parseAccountingQuery('If the customer paid by bank transfer instead, how would it change?', committedSaleR3);
  assert.equal(condHypo.isHypothetical, true, 'R3-F6a: conditional "If ... how would it change?" must stay hypothetical');
  assert.equal(updateCommittedJournalScenario(committedSaleR3, condHypo, 'SFRS_I'), committedSaleR3, 'R3-F6a: must not mutate committed Cash sale');

  const neverRecv = await parseAccountingQuery('Actually, we never received SGD 250.', committedSaleR3);
  assert.equal(neverRecv.isComplete, false, 'R3-F6b: "Actually, we never received SGD 250." must not commit SGD 250');
  assert.equal(neverRecv.committedDirectGroups?.[0]?.lines[0]?.debit, 850, 'R3-F6b: must preserve committed SGD 850 snapshot');
  assert.equal(updateCommittedJournalScenario(committedSaleR3, neverRecv, 'SFRS_I'), committedSaleR3);

  const wouldBeNextMonth = await parseAccountingQuery('Actually, the amount would be SGD 250 next month.', committedSaleR3);
  assert.notEqual(wouldBeNextMonth.isComplete && !wouldBeNextMonth.isHypothetical, true, 'R3-F6c: "would be SGD 250 next month" must not commit as an actual amendment');
  assert.equal(updateCommittedJournalScenario(committedSaleR3, wouldBeNextMonth, 'SFRS_I'), committedSaleR3);

  // R3-F7a: Unrelated incoming receipt ("received SGD 500 from a charity") after credit purchase must NOT debit Trade Payables
  const charityAfterPurchase = await parseAccountingQuery(
    'We received SGD 500 from a charity by bank transfer. Prepare the journal entry.',
    committedPurchaseR2
  );
  assert.equal(
    charityAfterPurchase.directGroups?.some(g => g.lines.some(l => l.accountCode === '2000' && l.debit === 500)),
    false,
    'R3-F7a: incoming receipt from unrelated charity must never settle prior Trade Payables'
  );

  // R3-F7b: Standalone "What is the double entry for platform membership on 28/11/2026?" must NOT inherit incomplete coworking-membership SGD 1,800
  const incompleteCoworkingPrior = {
    scenarioType: 'UNRECOGNIZED',
    rawQuery: 'We paid SGD 1,800 for coworking membership, waiting for confirmation.',
    transactionTitle: 'Coworking membership',
    functionalCurrency: 'SGD',
    transactionCurrency: 'SGD',
    directGroups: [],
    missingFields: [{ fieldKey: 'paymentMethod', label: 'Payment method', question: 'Cash or bank?' }],
    isComplete: false
  };
  const platformMembershipCandidate = {
    scenarioType: 'UNRECOGNIZED',
    rawQuery: 'What is the double entry for platform membership on 28/11/2026?',
    transactionTitle: 'Platform membership',
    functionalCurrency: 'SGD',
    transactionCurrency: 'SGD',
    directGroups: [],
    missingFields: [],
    isComplete: false
  };
  assert.equal(
    hasSameTransactionPriorMonetaryEvidence(incompleteCoworkingPrior, platformMembershipCandidate, platformMembershipCandidate.rawQuery),
    false,
    'R3-F7b: standalone "What is the double entry for platform membership..." must not inherit incomplete coworking SGD 1,800'
  );

  // R3-F8: Case-insensitive named individual salary ("to alice" / "to ALICE") routes to PAYROLL_CPF_SALARY while aggregate staff salaries still pass
  for (const q of [
    'We paid monthly salary of SGD 5,000 to alice by bank transfer.',
    'We paid monthly salary of SGD 5,000 to ALICE by bank transfer.'
  ]) {
    assert.equal(matchBasicTransaction(q), undefined, `R3-F8 (${q}): lowercase/uppercase named individual must not bypass CPF`);
    const parsed = await parseAccountingQuery(q, null);
    assert.equal(parsed.scenarioType, 'PAYROLL_CPF_SALARY');
    assert.equal(parsed.isComplete, false);
  }
  const aggStaffSalary = matchBasicTransaction('We paid monthly staff salaries of SGD 12,000 by bank transfer.');
  assert.equal(aggStaffSalary?.isComplete, true, 'R3-F8: aggregate "staff salaries" must still complete');
  const casualWages = matchBasicTransaction('We paid casual wages of SGD 800 in cash.');
  assert.equal(casualWages?.isComplete, true, 'R3-F8: aggregate "casual wages" must still complete');

  // R3-F9: Office equipment conflicting rails fail closed; "from the till" credits Cash (1000)
  const conflictEquip = await parseAccountingQuery(
    'We bought office equipment for SGD 1,800 and paid the full amount immediately in cash and by bank transfer. No GST applies.',
    null
  );
  assert.equal(conflictEquip.isComplete, false, 'R3-F9a: conflicting "in cash and by bank transfer" on office equipment must fail closed');
  assert.deepEqual(conflictEquip.directGroups, []);
  assert.equal(conflictEquip.missingFields.some(f => f.fieldKey === 'paymentMethod'), true);

  const tillEquip = await parseAccountingQuery(
    'We bought office equipment for SGD 1,800 and paid the full amount immediately from the till. No GST applies.',
    null
  );
  assert.equal(tillEquip.isComplete, true, 'R3-F9b: office equipment paid "from the till" must complete');
  assert.deepEqual(tillEquip.directGroups[0].lines.map(l => [l.accountCode, l.accountName, l.debit, l.credit]), [
    ['1500', 'Office Equipment', 1800, 0],
    ['1000', 'Cash', 0, 1800]
  ]);

  // R3-F10a: Bare "Due 30/11/2026." sentence is treated as due date, not booking date
  const bareDueRent = matchBasicTransaction('We paid rent of SGD 75 by bank transfer. Due 30/11/2026.');
  assert.equal(bareDueRent?.isComplete, true, 'R3-F10a: rent with trailing "Due 30/11/2026." must complete');
  assert.notEqual(bareDueRent?.directGroups[0]?.eventDate, '30/11/2026', 'R3-F10a: must not book due date 30/11/2026 as eventDate');

  // R3-F10b: Negated invalid date ("not 31 April 2026 but 30 April 2026") commits valid 30/04/2026
  const negInvalidDateAmend = await parseAccountingQuery(
    'Actually, the sale date was not 31 April 2026 but 30 April 2026.',
    committedSaleR3
  );
  assert.equal(negInvalidDateAmend.isComplete, true, 'R3-F10b: negated invalid date "not 31 April 2026 but 30 April 2026" must commit 30/04/2026');
  assert.equal(negInvalidDateAmend.directGroups?.[0]?.eventDate, '30/04/2026');

  // -------------------------------------------------------------------------
  // 10. External Review Round-4 Regressions (Findings 1–10)
  // -------------------------------------------------------------------------

  // R4-F1: Duplicate settlement blocked regardless of determiner wording ("settle same supplier invoice")
  const dupSameInvNoThe = await parseAccountingQuery(
    'We paid SGD 1,800 to settle same supplier invoice by bank transfer.',
    committedTwoDatePurchase
  );
  assert.equal(dupSameInvNoThe.isComplete, false, 'R4-F1: "settle same supplier invoice" without "the" must still block duplicate settlement');
  assert.equal(dupSameInvNoThe.missingFields.some(f => f.fieldKey === 'openBalance'), true);
  assert.equal(dupSameInvNoThe.directGroups?.length ?? 0, 0);

  // R4-F2a: Administrative date with adjective "paid" ("The paid invoice was recorded on 01/11/2026") does NOT book November settlement
  const paidInvoiceAdmin = matchBasicTransaction(
    'On 01/10/2026 we bought inventory for SGD 1,800 from a supplier on 30-day credit terms and paid immediately by bank transfer. The paid invoice was recorded on 01/11/2026.'
  );
  assert.equal(paidInvoiceAdmin?.isComplete, true, 'R4-F2a: immediate purchase with "The paid invoice was recorded on 01/11/2026" must complete');
  assert.equal(paidInvoiceAdmin?.directGroups?.length, 1, 'R4-F2a: must emit single immediate-settlement group on 01/10/2026');
  assert.equal(paidInvoiceAdmin.directGroups[0].eventDate, '01/10/2026');
  assert.deepEqual(paidInvoiceAdmin.directGroups[0].lines.map(l => [l.accountName, l.debit, l.credit]), [
    ['Inventory', 1800, 0],
    ['Cash at Bank', 0, 1800]
  ]);

  // R4-F2b: Later settlement dated 01/11/2026 with unstated recognition date asks for missing recognitionDate instead of dating both 01/11 or asking for settlementDate again
  const missingRecDatePurchase = matchBasicTransaction(
    'We bought inventory for SGD 1,800 from a supplier on 30-day credit terms. We later paid the invoice on 01/11/2026 by bank transfer.'
  );
  assert.equal(missingRecDatePurchase?.isComplete, false, 'R4-F2b: unstated recognition date with later 01/11/2026 payment must fail closed');
  assert.equal(missingRecDatePurchase?.directGroups?.length ?? 0, 0);
  assert.equal(missingRecDatePurchase?.missingFields?.some(f => f.fieldKey === 'recognitionDate'), true, 'R5-F2b: must ask specifically for missing recognitionDate');

  // R4-F3a: Decimal point in "SGD 500.00" must NOT break negation in sentence splitter
  const negatedDecimalPay = await parseAccountingQuery(
    'We did not pay SGD 500.00 to settle the supplier payable by bank transfer.',
    committedPurchaseR2
  );
  assert.equal(
    negatedDecimalPay.directGroups?.some(g => g.id.startsWith('grp-settle-') || g.lines.some(l => l.accountCode === '1010' && l.credit > 0)),
    false,
    'R4-F3a: "We did not pay SGD 500.00 to settle..." must not split on decimal and commit SGD 500'
  );

  // R4-F3b: Attempted / failed bank transfer must NOT commit a settlement
  const failedTransferPay = await parseAccountingQuery(
    'We tried to pay SGD 500 to settle the supplier payable by bank transfer, but the transfer failed.',
    committedPurchaseR2
  );
  assert.equal(
    failedTransferPay.directGroups?.some(g => g.id.startsWith('grp-settle-') || g.lines.some(l => l.accountCode === '1010' && l.credit > 0)),
    false,
    'R4-F3b: failed bank transfer attempt must not commit a settlement'
  );

  // R4-F3c: "No payment has been made against that supplier invoice. When is GST F5 due?" must NOT recover a committable settlement
  const noPaymentQ = 'No payment has been made against that supplier invoice. When is GST F5 due?';
  const noPaymentParsed = await parseAccountingQuery(noPaymentQ, committedPurchaseR2);
  const noPaymentRecovery = createGroundedSynthesisFailureResponse(
    { messageText: 'Failed', scenarioState: noPaymentParsed },
    { deterministicScenario: noPaymentParsed, userInput: noPaymentQ, standard: 'SFRS_I', priorScenario: committedPurchaseR2 }
  );
  assert.equal(noPaymentRecovery.deterministicJournalScenario, undefined, 'R4-F3c: "No payment has been made..." must not recover a committable settlement');

  // R4-F4a: Free-form AI gate rejects reversed postings (Dr Cash at Bank / Dr Cash / Cr Expense)
  const reversedPostingRes = await withMockedFetch(
    buildProposalMockFetch([{
      id: 'ai-reversed-rails',
      eventDate: '28/11/2026',
      title: 'Workspace membership',
      summary: 'Workspace membership — SGD 1,800.00',
      lines: [
        { id: 'l1', accountName: 'Cash at Bank', category: 'ASSET', debit: 1200, credit: 0 },
        { id: 'l2', accountName: 'Cash', category: 'ASSET', debit: 600, credit: 0 },
        { id: 'l3', accountName: 'Operating Expense', category: 'EXPENSE', debit: 0, credit: 1800 }
      ],
      rationalePoints: []
    }], 1800),
    () => processAccountingQuery(
      'Paid SGD 1,200 by bank and SGD 600 in cash for workspace membership. Prepare the journal entry.',
      null,
      'SFRS_I',
      mockedOpenAiProvider,
      undefined,
      [{ id: 'r4-f4a', sender: 'user', timestamp: '', text: 'Paid SGD 1,200 by bank and SGD 600 in cash for workspace membership. Prepare the journal entry.' }],
      { journal: true, statutory: false }
    )
  );
  assert.equal(reversedPostingRes.scenarioState.directGroups?.length ?? 0, 0, 'R4-F4a: reversed posting (Dr Bank / Dr Cash / Cr Expense) must be rejected');

  // R4-F4b: Free-form AI gate rejects Cr Bank Loan substituting for Cr Cash at Bank
  const bankLoanSubRes = await withMockedFetch(
    buildProposalMockFetch([{
      id: 'ai-bank-loan-sub',
      eventDate: '28/11/2026',
      title: 'Workspace membership',
      summary: 'Workspace membership — SGD 1,800.00',
      lines: [
        { id: 'l1', accountName: 'Operating Expense', category: 'EXPENSE', debit: 1800, credit: 0 },
        { id: 'l2', accountName: 'Bank Loan', category: 'LIABILITY', debit: 0, credit: 1200 },
        { id: 'l3', accountName: 'Cash', category: 'ASSET', debit: 0, credit: 600 }
      ],
      rationalePoints: []
    }], 1800),
    () => processAccountingQuery(
      'Paid SGD 1,200 by bank and SGD 600 in cash for workspace membership. Prepare the journal entry.',
      null,
      'SFRS_I',
      mockedOpenAiProvider,
      undefined,
      [{ id: 'r4-f4b', sender: 'user', timestamp: '', text: 'Paid SGD 1,200 by bank and SGD 600 in cash for workspace membership. Prepare the journal entry.' }],
      { journal: true, statutory: false }
    )
  );
  assert.equal(bankLoanSubRes.scenarioState.directGroups?.length ?? 0, 0, 'R4-F4b: Cr Bank Loan must not satisfy "by bank" cash rail');

  // R4-F4c: Current-turn partial payment ("We paid SGD 1,200 by bank. Prepare the journal entry for that expense.") after SGD 1,800 total rejects understated 1,200
  const twoTurnTotalPrior = {
    scenarioType: 'UNRECOGNIZED',
    rawQuery: 'Our workspace membership expense totals SGD 1,800.',
    transactionTitle: 'Workspace membership',
    functionalCurrency: 'SGD',
    transactionCurrency: 'SGD',
    amount: 1800,
    directGroups: [],
    missingFields: [],
    isComplete: false
  };
  const twoTurnTotalHistory = [
    { id: 'r4-t1', sender: 'user', timestamp: '', text: 'Our workspace membership expense totals SGD 1,800.' },
    { id: 'r4-t2', sender: 'user', timestamp: '', text: 'We paid SGD 1,200 by bank. Prepare the journal entry for that expense.' }
  ];
  const twoTurnUnderstatedRes = await withMockedFetch(
    buildProposalMockFetch([{
      id: 'ai-2turn-understated',
      eventDate: '28/11/2026',
      title: 'Workspace membership',
      summary: 'Workspace membership — SGD 1,200.00',
      lines: [
        { id: 'l1', accountName: 'Operating Expense', category: 'EXPENSE', debit: 1200, credit: 0 },
        { id: 'l2', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 1200 }
      ],
      rationalePoints: []
    }], 1200),
    () => processAccountingQuery(
      'We paid SGD 1,200 by bank. Prepare the journal entry for that expense.',
      twoTurnTotalPrior,
      'SFRS_I',
      mockedOpenAiProvider,
      undefined,
      twoTurnTotalHistory,
      { journal: true, statutory: false }
    )
  );
  assert.equal(twoTurnUnderstatedRes.scenarioState.directGroups?.length ?? 0, 0, 'R4-F4c: current-turn partial payment must not accept understated SGD 1,200 expense when prior turn established SGD 1,800 total');

  // R4-F5a: Foreign currency US$1k must NOT produce a complete SGD 1,000 basic transaction
  const usDollar1k = matchBasicTransaction('We bought inventory from a supplier for US$1k and paid immediately by cash.');
  assert.equal(usDollar1k, undefined, 'R4-F5a: US$1k must not route to SGD-only basic inventory purchase');

  // R4-F5b: Full-form negated amount ("We did not pay SGD 250") and fractional cents ("10.50 cents in SGD") rejected as monetary evidence
  for (const [label, q, mockAmt] of [
    ['full-form did not pay SGD 250', 'We did not pay SGD 250 by bank for workspace membership. Prepare the journal entry.', 250],
    ['fractional 10.50 cents', 'Paid 10.50 cents in SGD by bank transfer for workspace membership. Prepare the journal entry.', 0.5]
  ]) {
    const res = await withMockedFetch(
      buildProposalMockFetch([{
        id: 'ai-r4-f5',
        eventDate: '28/11/2026',
        title: 'Workspace membership',
        summary: `Workspace membership — SGD ${mockAmt}`,
        lines: [
          { id: 'l1', accountName: 'Operating Expense', category: 'EXPENSE', debit: mockAmt, credit: 0 },
          { id: 'l2', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: mockAmt }
        ],
        rationalePoints: []
      }], mockAmt),
      () => processAccountingQuery(
        q,
        null,
        'SFRS_I',
        mockedOpenAiProvider,
        undefined,
        [{ id: 'r4-f5', sender: 'user', timestamp: '', text: q }],
        { journal: true, statutory: false }
      )
    );
    assert.equal(res.scenarioState.directGroups?.length ?? 0, 0, `R4-F5b (${label}): must not validate negated or fractional-cent amount`);
  }

  // R4-F6: Refund, dispute, and "Could the customer have paid..." must NOT overwrite committed SGD 850 cash sale
  const refundAmend = await parseAccountingQuery('Correction: we refunded SGD 250 to the customer.', committedSaleR3);
  assert.equal(refundAmend.isComplete, false, 'R4-F6a: refund must not overwrite committed SGD 850 sale');
  assert.equal(updateCommittedJournalScenario(committedSaleR3, refundAmend, 'SFRS_I'), committedSaleR3);

  const disputeAmend = await parseAccountingQuery('Actually, the customer disputed the SGD 250 charge.', committedSaleR3);
  assert.equal(disputeAmend.isComplete, false, 'R4-F6b: customer dispute must not overwrite committed SGD 850 sale');
  assert.equal(updateCommittedJournalScenario(committedSaleR3, disputeAmend, 'SFRS_I'), committedSaleR3);

  const couldPaidBank = await parseAccountingQuery('Could the customer have paid by bank transfer instead?', committedSaleR3);
  assert.equal(couldPaidBank.isHypothetical, true, 'R4-F6c: "Could the customer have paid by bank transfer instead?" must stay hypothetical');
  assert.equal(updateCommittedJournalScenario(committedSaleR3, couldPaidBank, 'SFRS_I'), committedSaleR3);

  // R4-F7a: Same-direction unrelated expense ("remitted SGD 500 for the workspace membership fee") must NOT debit prior Trade Payables
  const unrelatedWorkspacePay = await parseAccountingQuery(
    'We remitted SGD 500 for the workspace membership fee by bank transfer. Prepare the journal entry.',
    committedPurchaseR2
  );
  assert.equal(
    unrelatedWorkspacePay.directGroups?.some(g => g.lines.some(l => l.accountCode === '2000' && l.debit === 500)),
    false,
    'R4-F7a: unrelated workspace membership remittance must not settle prior inventory Trade Payables'
  );

  // R4-F7b: Standalone "How do I journalize platform membership on 28/11/2026?" must NOT inherit incomplete coworking SGD 1,800
  const howToJournalizeCandidate = {
    scenarioType: 'UNRECOGNIZED',
    rawQuery: 'How do I journalize platform membership on 28/11/2026?',
    transactionTitle: 'Platform membership',
    functionalCurrency: 'SGD',
    transactionCurrency: 'SGD',
    directGroups: [],
    missingFields: [],
    isComplete: false
  };
  assert.equal(
    hasSameTransactionPriorMonetaryEvidence(incompleteCoworkingPrior, howToJournalizeCandidate, howToJournalizeCandidate.rawQuery),
    false,
    'R4-F7b: "How do I journalize platform membership..." must not inherit incomplete coworking SGD 1,800'
  );

  // R4-F8: "to May", "to Élodie", and "to 李伟" route to PAYROLL_CPF_SALARY while "salary for May" stays aggregate
  for (const name of ['May', 'Élodie', '李伟']) {
    const q = `We paid monthly salary of SGD 5,000 to ${name} by bank transfer.`;
    assert.equal(matchBasicTransaction(q), undefined, `R4-F8 (to ${name}): must not bypass CPF via SALARY_PAYMENT`);
    const parsed = await parseAccountingQuery(q, null);
    assert.equal(parsed.scenarioType, 'PAYROLL_CPF_SALARY', `R4-F8 (to ${name}): must route to PAYROLL_CPF_SALARY`);
    assert.equal(parsed.isComplete, false);
  }
  const forMayAggregate = matchBasicTransaction('We paid monthly salary of SGD 5,000 for May by bank transfer.');
  assert.equal(forMayAggregate?.isComplete, true, 'R4-F8: aggregate "salary for May" (month, not recipient) must still complete');

  // R4-F9: Unpaid/deferred equipment purchase ("will not pay from the till until next month") must credit Trade Payables, NOT Cash today
  const deferredTillEquip = await parseAccountingQuery(
    'We bought office equipment for SGD 1,800 and will not pay from the till until next month. No GST applies.',
    null
  );
  assert.equal(
    deferredTillEquip.directGroups?.some(g => g.lines.some(l => (l.accountCode === '1000' || l.accountCode === '1010') && l.credit > 0)),
    false,
    'R4-F9: deferred "will not pay from the till until next month" must NOT credit Cash or Bank today'
  );

  // R4-F10: Common due-date labels ("Due: 30/11/2026.", "The payment due date was 30/11/2026") must NOT become posting dates
  for (const q of [
    'We paid rent of SGD 75 by bank transfer. Due: 30/11/2026.',
    'We paid rent of SGD 75 by bank transfer. The payment due date was 30/11/2026.'
  ]) {
    const res = matchBasicTransaction(q);
    assert.equal(res?.isComplete, true, `R4-F10 (${q}): must complete`);
    assert.notEqual(res?.directGroups[0]?.eventDate, '30/11/2026', `R4-F10 (${q}): must not post on due date 30/11/2026`);
  }

  // -------------------------------------------------------------------------
  // 11. External Review Round-5 Regressions (Findings 1–10 + Mixed Boundary)
  // -------------------------------------------------------------------------

  // R5-F1a: "same supplier invoice using a new invoice reference" still blocked as duplicate
  const dupNewRef = await parseAccountingQuery(
    'We paid SGD 1,800 to settle the same supplier invoice using a new invoice reference, by bank transfer.',
    committedTwoDatePurchase
  );
  assert.equal(dupNewRef.isComplete, false, 'R5-F1a: "same supplier invoice using a new invoice reference" must be blocked as duplicate');
  assert.equal(dupNewRef.missingFields.some(f => f.fieldKey === 'openBalance'), true);
  assert.equal(dupNewRef.directGroups?.length ?? 0, 0);

  // R5-F1b: "Paid SGD 600 to another supplier settling their invoice by bank transfer" must NOT be blocked as duplicate
  const anotherSupplierPay = await parseAccountingQuery(
    'Paid SGD 600 to another supplier settling their invoice by bank transfer.',
    committedTwoDatePurchase
  );
  assert.equal(anotherSupplierPay.isComplete, true, 'R5-F1b: payment to another supplier settling their invoice must be allowed');
  assert.equal(anotherSupplierPay.missingFields.some(f => f.fieldKey === 'openBalance'), false);

  // R5-F2a: Document activity verbs ("was finally recorded on", "was uploaded on") do NOT displace immediate payment date
  for (const adminPhrase of ['was finally recorded on', 'was uploaded on']) {
    const q = `On 01/10/2026 we bought inventory for SGD 1,800 from a supplier on 30-day credit terms and paid immediately by bank transfer. The paid invoice ${adminPhrase} 01/11/2026.`;
    const res = matchBasicTransaction(q);
    assert.equal(res?.isComplete, true, `R5-F2a (${adminPhrase}): must complete`);
    assert.equal(res?.directGroups?.length, 1, `R5-F2a (${adminPhrase}): must not book November settlement`);
    assert.equal(res.directGroups[0].eventDate, '01/10/2026');
  }

  // R5-F3: Conditional modals ("might settle", "would settle") must NOT commit or recover cash
  for (const q of [
    'We might settle the remaining supplier balance by bank transfer after our cashflow improves.',
    'We would settle the remaining supplier balance by bank transfer after the dispute ends.'
  ]) {
    const parsed = await parseAccountingQuery(q, committedPurchaseR2);
    assert.equal(
      parsed.directGroups?.some(g => g.id.startsWith('grp-settle-') || g.lines.some(l => l.accountCode === '1010' && l.credit > 0)),
      false,
      `R5-F3 (${q}): conditional modal must not commit payment`
    );
    const rec = createGroundedSynthesisFailureResponse(
      { messageText: 'Failed', scenarioState: parsed },
      { deterministicScenario: parsed, userInput: q, standard: 'SFRS_I', priorScenario: committedPurchaseR2 }
    );
    assert.equal(rec.deterministicJournalScenario, undefined, `R5-F3 (${q}): conditional modal must not survive recovery`);
  }

  // R5-F4a: "and received the invoice" must NOT cancel cash outflow direction (rejects reversed Dr Bank / Dr Cash / Cr Expense)
  const receivedInvoiceReversed = await withMockedFetch(
    buildProposalMockFetch([{
      id: 'ai-r5-f4a',
      eventDate: '28/11/2026',
      title: 'Workspace membership',
      summary: 'Workspace membership — SGD 1,800.00',
      lines: [
        { id: 'l1', accountName: 'Cash at Bank', category: 'ASSET', debit: 1200, credit: 0 },
        { id: 'l2', accountName: 'Cash', category: 'ASSET', debit: 600, credit: 0 },
        { id: 'l3', accountName: 'Operating Expense', category: 'EXPENSE', debit: 0, credit: 1800 }
      ],
      rationalePoints: []
    }], 1800),
    () => processAccountingQuery(
      'Paid SGD 1,200 by bank and SGD 600 in cash for workspace membership and received the invoice. Prepare the journal entry.',
      null,
      'SFRS_I',
      mockedOpenAiProvider,
      undefined,
      [{ id: 'r5-f4a', sender: 'user', timestamp: '', text: 'Paid SGD 1,200 by bank and SGD 600 in cash for workspace membership and received the invoice. Prepare the journal entry.' }],
      { journal: true, statutory: false }
    )
  );
  assert.equal(receivedInvoiceReversed.scenarioState.directGroups?.length ?? 0, 0, 'R5-F4a: "received the invoice" must not allow reversed cash posting');

  // R5-F4b: Inconsistent stated total ("totals SGD 1,800, of which we paid SGD 2,400 by bank") rejects fabricated SGD 2,400 proposal
  const inconsistentTotalRes = await withMockedFetch(
    buildProposalMockFetch([{
      id: 'ai-r5-f4b',
      eventDate: '28/11/2026',
      title: 'Workspace membership',
      summary: 'Workspace membership — SGD 2,400.00',
      lines: [
        { id: 'l1', accountName: 'Operating Expense', category: 'EXPENSE', debit: 2400, credit: 0 },
        { id: 'l2', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 1800 },
        { id: 'l3', accountName: 'Cash', category: 'ASSET', debit: 0, credit: 600 }
      ],
      rationalePoints: []
    }], 2400),
    () => processAccountingQuery(
      'The workspace membership expense totals SGD 1,800, of which we paid SGD 2,400 by bank. Prepare the journal entry.',
      null,
      'SFRS_I',
      mockedOpenAiProvider,
      undefined,
      [{ id: 'r5-f4b', sender: 'user', timestamp: '', text: 'The workspace membership expense totals SGD 1,800, of which we paid SGD 2,400 by bank. Prepare the journal entry.' }],
      { journal: true, statutory: false }
    )
  );
  assert.equal(inconsistentTotalRes.scenarioState.directGroups?.length ?? 0, 0, 'R5-F4b: payment exceeding explicitly labeled total must reject fabricated proposal');

  // R5-F5: "$250 in US dollars", "-SGD 250", equipment "US$1,800", and "No bank payment of SGD 250 was made"
  assert.equal(matchBasicTransaction('We paid rent of $250 in US dollars by bank transfer.'), undefined, 'R5-F5a: "$250 in US dollars" must not commit SGD 250');
  const negSgdInv = matchBasicTransaction('We bought inventory for -SGD 250 from a supplier and paid immediately by cash.');
  assert.notEqual(negSgdInv?.isComplete, true, 'R5-F5b: "-SGD 250" must not commit positive SGD 250');
  const usEquip = await parseAccountingQuery('We bought business equipment for US$1,800 and paid immediately by bank transfer.', null);
  assert.equal(
    usEquip.directGroups?.some(g => g.lines.some(l => l.debit === 1800) && usEquip.transactionCurrency === 'SGD'),
    false,
    'R5-F5c: US$1,800 equipment must not emit SGD 1,800 journal'
  );
  const noBankPayRes = await withMockedFetch(
    buildProposalMockFetch([{
      id: 'ai-r5-f5d',
      eventDate: '28/11/2026',
      title: 'Workspace membership',
      summary: 'Workspace membership — SGD 250.00',
      lines: [
        { id: 'l1', accountName: 'Operating Expense', category: 'EXPENSE', debit: 250, credit: 0 },
        { id: 'l2', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 250 }
      ],
      rationalePoints: []
    }], 250),
    () => processAccountingQuery(
      'No bank payment of SGD 250 was made for workspace membership. Prepare the journal entry.',
      null,
      'SFRS_I',
      mockedOpenAiProvider,
      undefined,
      [{ id: 'r5-f5d', sender: 'user', timestamp: '', text: 'No bank payment of SGD 250 was made for workspace membership. Prepare the journal entry.' }],
      { journal: true, statutory: false }
    )
  );
  assert.equal(noBankPayRes.scenarioState.directGroups?.length ?? 0, 0, 'R5-F5d: "No bank payment of SGD 250 was made" must not validate SGD 250 proposal');

  // R5-F6: Reimbursement and prospective expected revision must NOT overwrite committed SGD 850 cash sale
  const reimburseAmend = await parseAccountingQuery('Actually, we reimbursed SGD 250 to the customer.', committedSaleR3);
  assert.equal(reimburseAmend.isComplete, false, 'R5-F6a: reimbursement must not overwrite committed SGD 850 sale');
  assert.equal(updateCommittedJournalScenario(committedSaleR3, reimburseAmend, 'SFRS_I'), committedSaleR3);

  const expectedRevisionAmend = await parseAccountingQuery('Actually, we expect the amount to be revised to SGD 250.', committedSaleR3);
  assert.equal(expectedRevisionAmend.isComplete, false, 'R5-F6b: prospective "expect the amount to be revised" must not overwrite committed SGD 850 sale');
  assert.equal(updateCommittedJournalScenario(committedSaleR3, expectedRevisionAmend, 'SFRS_I'), committedSaleR3);

  // R5-F7a: "paid SGD 500 to the new supplier for graphic design" must NOT debit prior inventory Trade Payables
  const newSupplierGraphicDesign = await parseAccountingQuery(
    'We paid SGD 500 to the new supplier for graphic design by bank transfer. Prepare the journal entry.',
    committedPurchaseR2
  );
  assert.equal(
    newSupplierGraphicDesign.directGroups?.some(g => g.lines.some(l => l.accountCode === '2000' && l.debit === 500)),
    false,
    'R5-F7a: payment to new supplier for graphic design must not reduce prior inventory Trade Payables'
  );

  // R5-F7b: "Could you prepare the journal entry for this separate platform membership on 28/11/2026?" must NOT inherit coworking SGD 1,800
  const separatePlatformCandidate = {
    scenarioType: 'UNRECOGNIZED',
    rawQuery: 'Could you prepare the journal entry for this separate platform membership on 28/11/2026?',
    transactionTitle: 'Platform membership',
    functionalCurrency: 'SGD',
    transactionCurrency: 'SGD',
    directGroups: [],
    missingFields: [],
    isComplete: false
  };
  assert.equal(
    hasSameTransactionPriorMonetaryEvidence(incompleteCoworkingPrior, separatePlatformCandidate, separatePlatformCandidate.rawQuery),
    false,
    'R5-F7b: "this separate platform membership" must not inherit incomplete coworking SGD 1,800'
  );

  // R5-F8: "for May Tan", "to 李", and "to my staff member May" route to PAYROLL_CPF_SALARY
  for (const q of [
    'We paid monthly salary of SGD 5,000 for May Tan by bank transfer.',
    'We paid monthly salary of SGD 5,000 to 李 by bank transfer.',
    'We paid monthly salary of SGD 5,000 to my staff member May by bank transfer.'
  ]) {
    assert.equal(matchBasicTransaction(q), undefined, `R5-F8 (${q}): must not bypass CPF via SALARY_PAYMENT`);
    const parsed = await parseAccountingQuery(q, null);
    assert.equal(parsed.scenarioType, 'PAYROLL_CPF_SALARY', `R5-F8 (${q}): must route to PAYROLL_CPF_SALARY`);
    assert.equal(parsed.isComplete, false);
  }

  // R5-F9: Simple office equipment template rejects failed/rejected bank transfers
  for (const q of [
    'We bought office equipment for SGD 1,800 and paid the full amount immediately by bank transfer, but the transfer failed. No GST applies.',
    'We bought office equipment for SGD 1,800 and paid the full amount immediately by bank transfer. The payment was rejected. No GST applies.'
  ]) {
    const parsed = await parseAccountingQuery(q, null);
    assert.equal(
      parsed.directGroups?.some(g => g.lines.some(l => (l.accountCode === '1010' || l.accountCode === '1000') && l.credit > 0)),
      false,
      `R5-F9 (${q}): failed/rejected payment must NOT credit Cash or Bank`
    );
  }

  // R5-F10: Payment deadlines ("Payment due no later than", "Payment deadline:", "is when the invoice was due") must NOT become posting dates
  for (const q of [
    'We paid rent of SGD 75 by bank transfer. Payment due no later than 30/11/2026.',
    'We paid rent of SGD 75 by bank transfer. Payment deadline: 30/11/2026.',
    'We paid rent of SGD 75 by bank transfer. 30/11/2026 is when the invoice was due.'
  ]) {
    const res = matchBasicTransaction(q);
    assert.equal(res?.isComplete, true, `R5-F10 (${q}): must complete`);
    assert.notEqual(res?.directGroups[0]?.eventDate, '30/11/2026', `R5-F10 (${q}): must not post on deadline 30/11/2026`);
  }

  // R5-Bonus (Charter boundary): Offline mixed completed settlement + GST question retains settlement journal when journal output is enabled
  const offlineMixedSettlementRes = await withMockedFetch(
    async () => new Response('offline', { status: 503 }),
    () => processAccountingQuery(
      'We settled the remaining supplier payable balance by bank transfer. Should we pay GST next month?',
      committedPurchaseR2,
      'SFRS_I',
      undefined,
      undefined,
      [],
      { journal: true, statutory: true }
    )
  );
  assert.equal(
    offlineMixedSettlementRes.scenarioState.directGroups?.some(
      g => g.lines.some(l => l.accountCode === '2000' && l.debit === 3500) && g.lines.some(l => l.accountCode === '1010' && l.credit === 3500)
    ),
    true,
    'R5-Bonus: offline mixed completed settlement + GST question must preserve SGD 3,500 settlement journal when journal output is enabled'
  );
  const offlineMixedSettlementJournalOff = await withMockedFetch(
    async () => new Response('offline', { status: 503 }),
    () => processAccountingQuery(
      'We settled the remaining supplier payable balance by bank transfer. Should we pay GST next month?',
      committedPurchaseR2,
      'SFRS_I',
      undefined,
      undefined,
      [],
      { journal: false, statutory: true }
    )
  );
  assert.equal(
    offlineMixedSettlementJournalOff.scenarioState.directGroups?.length || 0,
    0,
    'R5-Bonus: offline mixed settlement + GST question must omit journal when journal output is disabled'
  );
  assert.equal(
    offlineMixedSettlementJournalOff.deterministicJournalScenario,
    undefined,
    'R6-Bonus: journal-disabled mixed settlement must not emit deterministicJournalScenario'
  );

  // =========================================================================
  // 12. ROUND-6 INDEPENDENT REVIEW REMEDIATION (R6-F1..R6-F10 + R6-Bonus)
  // =========================================================================
  // R6-F1: "same outstanding supplier invoice via the new supplier bank account" stays blocked as duplicate
  const dupNewBankAccount = await parseAccountingQuery(
    'We paid SGD 1,800 against the same outstanding supplier invoice via the new supplier bank account by bank transfer.',
    committedTwoDatePurchase
  );
  assert.equal(dupNewBankAccount.isComplete, false, 'R6-F1: changed supplier bank account must not reopen closed invoice');
  assert.equal(dupNewBankAccount.missingFields.some(f => f.fieldKey === 'openBalance'), true);
  assert.equal(dupNewBankAccount.directGroups?.length ?? 0, 0);

  // R6-F2a: Document receipt by email ("The paid invoice was received by email on 01/11/2026") does NOT shift payment period
  const emailReceiptInv = matchBasicTransaction(
    'On 01/10/2026 we bought inventory for SGD 1,800 from a supplier on 30-day credit terms and paid immediately by bank transfer. The paid invoice was received by email on 01/11/2026.'
  );
  assert.equal(emailReceiptInv?.isComplete, true, 'R6-F2a: must complete');
  assert.equal(emailReceiptInv?.directGroups?.length, 1, 'R6-F2a: email receipt date must not book November settlement');
  assert.equal(emailReceiptInv.directGroups[0].eventDate, '01/10/2026');

  // R6-F2b: Pending recognitionDate clarification consumes the follow-up reply and commits both dated groups
  const missingRecDatePending = await parseAccountingQuery(
    'We bought inventory for SGD 1,800 from a supplier on 30-day credit terms and paid by bank transfer on 01/11/2026.',
    null
  );
  assert.equal(missingRecDatePending.missingFields.some(f => f.fieldKey === 'recognitionDate'), true, 'R6-F2b: asks for recognitionDate');
  const resolvedRecDate = await parseAccountingQuery(
    'The original purchase recognition date was 01/10/2026.',
    missingRecDatePending
  );
  assert.equal(resolvedRecDate.isComplete, true, 'R6-F2b: recognitionDate reply must complete');
  assert.deepEqual(
    resolvedRecDate.directGroups?.map(g => g.eventDate),
    ['01/10/2026', '01/11/2026'],
    'R6-F2b: recognitionDate reply must produce both 01/10/2026 and 01/11/2026 groups'
  );

  // R6-F3: Active-voice bank rejection ("The bank rejected the payment against that supplier invoice.") must NOT commit or recover
  const activeRejectedQ = 'The bank rejected the payment against that supplier invoice.';
  const activeRejectedParsed = await parseAccountingQuery(activeRejectedQ, committedPurchaseR2);
  assert.equal(
    activeRejectedParsed.directGroups?.some(g => g.id.startsWith('grp-settle-') || g.lines.some(l => l.accountCode === '1010' && l.credit > 0)),
    false,
    'R6-F3: active-voice bank rejection must not commit payment'
  );
  const activeRejectedRec = createGroundedSynthesisFailureResponse(
    { messageText: 'Failed', scenarioState: activeRejectedParsed },
    { deterministicScenario: activeRejectedParsed, userInput: activeRejectedQ, standard: 'SFRS_I', priorScenario: committedPurchaseR2 }
  );
  assert.equal(activeRejectedRec.deterministicJournalScenario, undefined, 'R6-F3: active-voice bank rejection must not survive recovery');

  // R6-F4a: "received a copy of the invoice" must NOT allow reversed Dr Bank / Dr Cash / Cr Expense
  const receivedCopyReversed = await withMockedFetch(
    buildProposalMockFetch([{
      id: 'ai-r6-f4a',
      eventDate: '28/11/2026',
      title: 'Workspace membership',
      summary: 'Workspace membership — SGD 1,800.00',
      lines: [
        { id: 'l1', accountName: 'Cash at Bank', category: 'ASSET', debit: 1200, credit: 0 },
        { id: 'l2', accountName: 'Cash', category: 'ASSET', debit: 600, credit: 0 },
        { id: 'l3', accountName: 'Operating Expense', category: 'EXPENSE', debit: 0, credit: 1800 }
      ],
      rationalePoints: []
    }], 1800),
    () => processAccountingQuery(
      'Paid SGD 1,200 by bank and SGD 600 in cash for workspace membership, and received a copy of the invoice. Prepare the journal entry.',
      null,
      'SFRS_I',
      mockedOpenAiProvider,
      undefined,
      [{ id: 'r6-f4a', sender: 'user', timestamp: '', text: 'Paid SGD 1,200 by bank and SGD 600 in cash for workspace membership, and received a copy of the invoice. Prepare the journal entry.' }],
      { journal: true, statutory: false }
    )
  );
  assert.equal(receivedCopyReversed.scenarioState.directGroups?.length ?? 0, 0, 'R6-F4a: "received a copy of the invoice" must reject reversed cash debits');

  // R6-F4b: "bill was SGD 1,800, of which we paid SGD 2,400 by bank" must reject fabricated SGD 2,400 / Cash 600 split
  const billExceedsPayRes = await withMockedFetch(
    buildProposalMockFetch([{
      id: 'ai-r6-f4b',
      eventDate: '28/11/2026',
      title: 'Workspace membership',
      summary: 'Workspace membership — SGD 2,400.00',
      lines: [
        { id: 'l1', accountName: 'Operating Expense', category: 'EXPENSE', debit: 2400, credit: 0 },
        { id: 'l2', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 1800 },
        { id: 'l3', accountName: 'Cash', category: 'ASSET', debit: 0, credit: 600 }
      ],
      rationalePoints: []
    }], 2400),
    () => processAccountingQuery(
      'Our workspace membership bill was SGD 1,800, of which we paid SGD 2,400 by bank. Prepare the journal entry.',
      null,
      'SFRS_I',
      mockedOpenAiProvider,
      undefined,
      [{ id: 'r6-f4b', sender: 'user', timestamp: '', text: 'Our workspace membership bill was SGD 1,800, of which we paid SGD 2,400 by bank. Prepare the journal entry.' }],
      { journal: true, statutory: false }
    )
  );
  assert.equal(billExceedsPayRes.scenarioState.directGroups?.length ?? 0, 0, 'R6-F4b: contradictory bill SGD 1,800 vs paid SGD 2,400 must reject invented split');

  // R6-F5: THB500, spaced minus, Unicode minus, "$500 CAD", and "did not make a payment of SGD 250"
  assert.equal(matchBasicTransaction('We paid rent of SGD250 plus THB500 by bank transfer.'), undefined, 'R6-F5a: glued THB500 must not book SGD 250 alone');
  const spacedMinusInv = matchBasicTransaction('We bought inventory for - SGD 250 from a supplier and paid immediately by cash.');
  assert.notEqual(spacedMinusInv?.isComplete, true, 'R6-F5b: "- SGD 250" must not commit positive SGD 250');
  const unicodeMinusInv = matchBasicTransaction('We bought inventory for \u2212SGD 250 from a supplier and paid immediately by cash.');
  assert.notEqual(unicodeMinusInv?.isComplete, true, 'R6-F5b: Unicode minus "−SGD 250" must not commit positive SGD 250');

  const mixedCadRes = await withMockedFetch(
    buildProposalMockFetch([{
      id: 'ai-r6-f5c',
      eventDate: '28/11/2026',
      title: 'Workspace membership',
      summary: 'Workspace membership — SGD 700.00',
      lines: [
        { id: 'l1', accountName: 'Operating Expense', category: 'EXPENSE', debit: 700, credit: 0 },
        { id: 'l2', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 200 },
        { id: 'l3', accountName: 'Cash', category: 'ASSET', debit: 0, credit: 500 }
      ],
      rationalePoints: []
    }], 700),
    () => processAccountingQuery(
      'Paid SGD 200 by bank and $500 CAD in cash for workspace membership. Prepare the journal entry.',
      null,
      'SFRS_I',
      mockedOpenAiProvider,
      undefined,
      [{ id: 'r6-f5c', sender: 'user', timestamp: '', text: 'Paid SGD 200 by bank and $500 CAD in cash for workspace membership. Prepare the journal entry.' }],
      { journal: true, statutory: false }
    )
  );
  assert.equal(mixedCadRes.scenarioState.directGroups?.length ?? 0, 0, 'R6-F5c: "$500 CAD" must not pass as SGD 700');

  const didNotMakePayRes = await withMockedFetch(
    buildProposalMockFetch([{
      id: 'ai-r6-f5d',
      eventDate: '28/11/2026',
      title: 'Workspace membership',
      summary: 'Workspace membership — SGD 250.00',
      lines: [
        { id: 'l1', accountName: 'Operating Expense', category: 'EXPENSE', debit: 250, credit: 0 },
        { id: 'l2', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 250 }
      ],
      rationalePoints: []
    }], 250),
    () => processAccountingQuery(
      'We did not make a payment of SGD 250 for workspace membership. Prepare the journal entry.',
      null,
      'SFRS_I',
      mockedOpenAiProvider,
      undefined,
      [{ id: 'r6-f5d', sender: 'user', timestamp: '', text: 'We did not make a payment of SGD 250 for workspace membership. Prepare the journal entry.' }],
      { journal: true, statutory: false }
    )
  );
  assert.equal(didNotMakePayRes.scenarioState.directGroups?.length ?? 0, 0, 'R6-F5d: "did not make a payment of SGD 250" must not admit SGD 250 cash outflow');

  // R6-F6: Partial collection so far and prospective "may collect ... tomorrow" must NOT rewrite committed SGD 850 sale
  const partialSoFar = await parseAccountingQuery('Actually, the customer paid only SGD 250 so far.', committedSaleR3);
  assert.equal(partialSoFar.isComplete, false, 'R6-F6a: partial collection so far must not overwrite committed SGD 850 sale');
  assert.equal(updateCommittedJournalScenario(committedSaleR3, partialSoFar, 'SFRS_I'), committedSaleR3);

  const mayCollectTomorrow = await parseAccountingQuery('Actually, we may collect SGD 250 by bank transfer tomorrow.', committedSaleR3);
  assert.equal(mayCollectTomorrow.isComplete, false, 'R6-F6b: prospective "may collect ... tomorrow" must not rewrite committed SGD 850 sale');
  assert.equal(updateCommittedJournalScenario(committedSaleR3, mayCollectTomorrow, 'SFRS_I'), committedSaleR3);

  // R6-F7a: Separate inventory invoice to same supplier must NOT link to or reduce prior SGD 3,500 Trade Payables
  const separateInvSameSupplier = await parseAccountingQuery(
    'We paid SGD 500 to the supplier for a separate inventory invoice by bank transfer. Prepare the journal entry.',
    committedPurchaseR2
  );
  assert.equal(
    separateInvSameSupplier.directGroups?.some(g => g.id.startsWith('grp-settle-') || Boolean(g.targetTransactionId)),
    false,
    'R6-F7a: payment for a separate inventory invoice must not link to or reduce prior SGD 3,500 payable'
  );

  // R6-F7b: "What entry should I book for the platform membership on 28/11/2026?" must NOT inherit incomplete coworking SGD 1,800
  const whatEntryPlatformCandidate = {
    scenarioType: 'UNRECOGNIZED',
    rawQuery: 'What entry should I book for the platform membership on 28/11/2026?',
    transactionTitle: 'Platform membership',
    functionalCurrency: 'SGD',
    transactionCurrency: 'SGD',
    directGroups: [],
    missingFields: [],
    isComplete: false
  };
  assert.equal(
    hasSameTransactionPriorMonetaryEvidence(incompleteCoworkingPrior, whatEntryPlatformCandidate, whatEntryPlatformCandidate.rawQuery),
    false,
    'R6-F7b: "What entry should I book for the platform membership..." must not inherit incomplete coworking SGD 1,800'
  );

  // R6-F8: Decomposed Unicode NFD "E\u0301lodie" routes to PAYROLL_CPF_SALARY; "for May using bank transfer" stays SALARY_PAYMENT
  const nfdElodieQ = 'We paid monthly salary of SGD 5,000 to E\u0301lodie by bank transfer.';
  assert.equal(matchBasicTransaction(nfdElodieQ), undefined, 'R6-F8a: decomposed NFD Élodie must not bypass CPF');
  const nfdElodieParsed = await parseAccountingQuery(nfdElodieQ, null);
  assert.equal(nfdElodieParsed.scenarioType, 'PAYROLL_CPF_SALARY', 'R6-F8a: decomposed NFD Élodie must route to PAYROLL_CPF_SALARY');

  const mayUsingBank = await parseAccountingQuery('We paid monthly salary of SGD 5,000 for May using bank transfer.', null);
  assert.equal(mayUsingBank.scenarioType, 'BASIC_BOOKKEEPING', 'R6-F8b: "for May using bank transfer" must not treat "May using" as a person');
  assert.equal(mayUsingBank.isComplete, true);

  // R6-F9: Second failed retry on equipment purchase must retain Trade Payables (never credit Bank)
  const retryFailedEquip = await parseAccountingQuery(
    'We bought office equipment for SGD 1,800 and paid the full amount immediately by bank transfer. The payment was rejected. We retried, but the second payment was also rejected. No GST applies.',
    null
  );
  assert.equal(
    retryFailedEquip.directGroups?.some(g => g.lines.some(l => (l.accountCode === '1010' || l.accountCode === '1000') && l.credit > 0)),
    false,
    'R6-F9: second failed retry must not credit Bank'
  );

  // R6-Bonus: Mixed GST settlement is committable via BOTH scenarioState and deterministicJournalScenario, leaving zero open payable
  assert.ok(offlineMixedSettlementRes.deterministicJournalScenario?.isComplete, 'R6-Bonus: deterministicJournalScenario must be complete');
  assert.equal(offlineMixedSettlementRes.scenarioState.hasCompleteDeterministicJournal, true, 'R6-Bonus: scenarioState must carry hasCompleteDeterministicJournal');
  const mixedCommittedFromState = updateCommittedJournalScenario(committedPurchaseR2, offlineMixedSettlementRes.scenarioState, 'SFRS_I');
  assert.notEqual(mixedCommittedFromState, committedPurchaseR2, 'R6-Bonus: updateCommittedJournalScenario(scenarioState) must commit the settlement');
  assert.equal(
    extractAccountingContext(mixedCommittedFromState).outstandingBalances.filter(b => b.remainingAmount > 0).length,
    0,
    'R6-Bonus: remaining payable after committing scenarioState must be SGD 0.00'
  );
  const mixedCommittedFromDet = updateCommittedJournalScenario(committedPurchaseR2, offlineMixedSettlementRes.deterministicJournalScenario, 'SFRS_I');
  assert.notEqual(mixedCommittedFromDet, committedPurchaseR2, 'R6-Bonus: updateCommittedJournalScenario(deterministicJournalScenario) must commit the settlement');
  assert.equal(
    extractAccountingContext(mixedCommittedFromDet).outstandingBalances.filter(b => b.remainingAmount > 0).length,
    0,
    'R6-Bonus: remaining payable after committing deterministicJournalScenario must be SGD 0.00'
  );

  // R6-F10: "30/11/2026 is the last day to pay" and "please pay by 30/11/2026" excluded from posting dates
  for (const q of [
    'We paid rent of SGD 75 by bank transfer. 30/11/2026 is the last day to pay.',
    'We paid rent of SGD 75 by bank transfer. The invoice said to please pay by 30/11/2026.'
  ]) {
    const res = matchBasicTransaction(q);
    assert.equal(res?.isComplete, true, `R6-F10 (${q}): must complete`);
    assert.notEqual(res?.directGroups[0]?.eventDate, '30/11/2026', `R6-F10 (${q}): must not post on deadline 30/11/2026`);
  }

  // =========================================================================
  // 13. ROUND-7 INDEPENDENT REVIEW REMEDIATION (R7-F1..R7-F10 + R7-Bonus)
  // =========================================================================
  // R7-F1a: "closed supplier invoice via the new supplier banking details" stays blocked as duplicate
  const dupClosedBankingDetails = await parseAccountingQuery(
    'We paid SGD 1,800 on the closed supplier invoice via the new supplier banking details by bank transfer.',
    committedTwoDatePurchase
  );
  assert.equal(dupClosedBankingDetails.isComplete, false, 'R7-F1a: changed supplier banking details must not reopen closed invoice');
  assert.equal(dupClosedBankingDetails.missingFields.some(f => f.fieldKey === 'openBalance'), true);
  assert.equal(dupClosedBankingDetails.directGroups?.length ?? 0, 0);

  // R7-F1b: "this separate invoice from another supplier" proceeds as standalone payment
  const thisSeparateOtherSupplier = await parseAccountingQuery(
    'We paid SGD 600 to settle this separate invoice from another supplier by bank transfer.',
    committedTwoDatePurchase
  );
  assert.equal(thisSeparateOtherSupplier.isComplete, true, 'R7-F1b: "this separate invoice from another supplier" must not be blocked against closed invoice');
  assert.equal(thisSeparateOtherSupplier.missingFields.some(f => f.fieldKey === 'openBalance'), false);

  // R7-F2a: Document receipt through multi-word portal ("received through the supplier billing portal on 01/11/2026") stays on 01/10/2026
  const portalReceiptInv = matchBasicTransaction(
    'On 01/10/2026 we bought inventory for SGD 1,800 from a supplier on 30-day credit terms and paid immediately by bank transfer. The paid invoice was received through the supplier billing portal on 01/11/2026.'
  );
  assert.equal(portalReceiptInv?.isComplete, true, 'R7-F2a: must complete');
  assert.equal(portalReceiptInv?.directGroups?.length, 1, 'R7-F2a: billing portal receipt date must not shift payment to November');
  assert.equal(portalReceiptInv.directGroups[0].eventDate, '01/10/2026');

  // R7-F2b: Document-admin reply ("The supplier invoice was recorded on 01/10/2026.") must NOT satisfy pending recognitionDate
  const adminDateReply = await parseAccountingQuery(
    'The supplier invoice was recorded on 01/10/2026.',
    missingRecDatePending
  );
  assert.equal(adminDateReply.isComplete, false, 'R7-F2b: invoice recording date must not satisfy purchase recognitionDate');
  assert.equal(adminDateReply.directGroups?.length ?? 0, 0);

  // R7-F3: Queued awaiting approval and "has not gone through" must NOT commit or survive recovery
  for (const q of [
    'The SGD 3,500 bank transfer for the remaining supplier payable is queued awaiting approval. Prepare the journal entry.',
    'We paid SGD 3,500 of the remaining supplier payable by bank transfer, but the transfer has not gone through. Prepare the journal entry.'
  ]) {
    const parsed = await parseAccountingQuery(q, committedPurchaseR2);
    assert.equal(
      parsed.directGroups?.some(g => g.id.startsWith('grp-settle-') || g.lines.some(l => l.accountCode === '1010' && l.credit > 0)),
      false,
      `R7-F3 (${q}): unexecuted/queued transfer must not commit payment`
    );
    const rec = createGroundedSynthesisFailureResponse(
      { messageText: 'Failed', scenarioState: parsed },
      { deterministicScenario: parsed, userInput: q, standard: 'SFRS_I', priorScenario: committedPurchaseR2 }
    );
    assert.equal(rec.deterministicJournalScenario, undefined, `R7-F3 (${q}): unexecuted/queued transfer must not survive recovery`);
  }

  // Bank follow-ups can confirm execution, but cannot alter the stated principal.
  for (const q of [
    'We paid SGD 1,500 towards the supplier payable by bank transfer. The bank confirmed the transfer cleared.',
    'We paid SGD 1,500 against the supplier payable by bank transfer. The bank charged a SGD 10 fee and the payment went through.',
    'We paid SGD 1,500 towards the supplier payable by bank transfer. The payment was received.',
    'We paid SGD 1,500 towards the supplier payable by bank transfer. The bank has confirmed that the payment was settled.',
    'We paid SGD 1,500 towards the supplier payable by bank transfer. The bank declined the payment. We retried and the payment was successful.',
    'We paid the supplier payable — SGD 1,500 by bank transfer.'
  ]) {
    const result = await processAccountingQuery(
      q, committedPurchaseR2, 'SFRS_I', undefined, undefined, [], { journal: true, statutory: false }
    );
    const committed = updateCommittedJournalScenario(
      committedPurchaseR2, result.deterministicJournalScenario ?? result.scenarioState, 'SFRS_I'
    );
    assert.notEqual(committed, committedPurchaseR2, q);
    assert.equal(committed.directGroups.at(-1).totalDebit, 1500, q);
    assert.equal(extractAccountingContext(committed).outstandingBalances[0].remainingAmount, 2000, q);
  }

  for (const q of [
    'We paid SGD 3,500 against the remaining supplier payable by bank transfer. The bank declined the payment. Another transfer succeeded.',
    'We paid SGD 3,500 against the remaining supplier payable by bank transfer. The bank declined the payment. Some other transfer succeeded.',
    'We paid SGD 3,500 against the remaining supplier payable by bank transfer. The bank declined the payment. A new transfer succeeded.',
    'We paid SGD 3,500 against the remaining supplier payable by bank transfer. The bank subsequently reversed the funds.',
    'We paid SGD 1,500 towards the supplier payable by bank transfer. We then paid SGD 500 towards the same payable by bank transfer.',
    'We paid SGD –250 against the remaining supplier payable by bank transfer.'
  ]) {
    const result = await processAccountingQuery(
      q, committedPurchaseR2, 'SFRS_I', undefined, undefined, [], { journal: true, statutory: false }
    );
    assert.equal(updateCommittedJournalScenario(
      committedPurchaseR2, result.deterministicJournalScenario ?? result.scenarioState, 'SFRS_I'
    ), committedPurchaseR2, q);
    const parsed = await parseAccountingQuery(q, committedPurchaseR2);
    const recovery = createGroundedSynthesisFailureResponse(
      { messageText: 'Failed', scenarioState: parsed },
      { deterministicScenario: parsed, userInput: q, standard: 'SFRS_I', priorScenario: committedPurchaseR2 }
    );
    assert.equal(recovery.deterministicJournalScenario, undefined, q);
  }

  // R7-F4a: Client payment actor ("Our client paid SGD 1,200 by bank and SGD 600 in cash...") rejects reversed Cr Bank / Cr Cash
  const clientReversedRes = await withMockedFetch(
    buildProposalMockFetch([{
      id: 'ai-r7-f4a',
      eventDate: '28/11/2026',
      title: 'Workspace membership',
      summary: 'Workspace membership — SGD 1,800.00',
      lines: [
        { id: 'l1', accountName: 'Sales Revenue', category: 'REVENUE', debit: 1800, credit: 0 },
        { id: 'l2', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 1200 },
        { id: 'l3', accountName: 'Cash', category: 'ASSET', debit: 0, credit: 600 }
      ],
      rationalePoints: []
    }], 1800),
    () => processAccountingQuery(
      'Our client paid SGD 1,200 by bank and SGD 600 in cash for a workspace membership. Prepare the journal entry.',
      null,
      'SFRS_I',
      mockedOpenAiProvider,
      undefined,
      [{ id: 'r7-f4a', sender: 'user', timestamp: '', text: 'Our client paid SGD 1,200 by bank and SGD 600 in cash for a workspace membership. Prepare the journal entry.' }],
      { journal: true, statutory: false }
    )
  );
  assert.equal(clientReversedRes.scenarioState.directGroups?.length ?? 0, 0, 'R7-F4a: client payment must enforce cash debit and reject Cr Bank / Cr Cash');

  const outflowSplit = [
    { id: 'l1', accountName: 'Operating Expense', category: 'EXPENSE', debit: 1800, credit: 0 },
    { id: 'l2', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 1200 },
    { id: 'l3', accountName: 'Cash', category: 'ASSET', debit: 0, credit: 600 }
  ];
  const inflowSplit = outflowSplit.map((line, index) => ({
    ...line,
    ...(index === 0 ? { accountName: 'Sales Revenue', category: 'REVENUE' } : {}),
    debit: line.credit,
    credit: line.debit
  }));
  const namedPayer = 'Our client ABC Pte Ltd paid SGD 1,200 by bank and SGD 600 in cash for a workspace membership. Prepare the journal entry.';
  const repeatedPayment = 'We paid SGD 1,200 by bank transfer and paid SGD 600 in cash for a workspace membership. Prepare the journal entry.';
  for (const [query, lines, shouldDisplay] of [
    [namedPayer, outflowSplit.map((line, index) => index === 0
      ? { ...line, accountName: 'Sales Revenue', category: 'REVENUE' } : line), false],
    [namedPayer, inflowSplit, true],
    [repeatedPayment, outflowSplit, true],
    [repeatedPayment, inflowSplit, false]
  ]) {
    const result = await withMockedFetch(
      buildProposalMockFetch([{
        id: 'payment-split', eventDate: '28/11/2026', title: 'Workspace membership',
        summary: 'Workspace membership — SGD 1,800.00', lines, rationalePoints: []
      }], 1800),
      () => processAccountingQuery(query, null, 'SFRS_I', mockedOpenAiProvider, undefined,
        [{ id: 'payment-split', sender: 'user', timestamp: '', text: query }], { journal: true, statutory: false })
    );
    assert.equal(result.scenarioState.directGroups?.length ?? 0, Number(shouldDisplay), query);
    if (shouldDisplay) assert.equal(result.scenarioState.directGroups[0].authorityStatus, 'AI_PROPOSED', query);
    assert.equal(updateCommittedJournalScenario(null, result.scenarioState, 'SFRS_I'), null, query);
  }

  // R7-F4b: "priced at SGD 1,800; we paid SGD 2,400 by bank" rejects invented SGD 4,200 sum
  const pricedExceedsPayRes = await withMockedFetch(
    buildProposalMockFetch([{
      id: 'ai-r7-f4b',
      eventDate: '28/11/2026',
      title: 'Workspace membership',
      summary: 'Workspace membership — SGD 4,200.00',
      lines: [
        { id: 'l1', accountName: 'Operating Expense', category: 'EXPENSE', debit: 4200, credit: 0 },
        { id: 'l2', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 2400 },
        { id: 'l3', accountName: 'Cash', category: 'ASSET', debit: 0, credit: 1800 }
      ],
      rationalePoints: []
    }], 4200),
    () => processAccountingQuery(
      'Our workspace membership was priced at SGD 1,800; we paid SGD 2,400 by bank. Prepare the journal entry.',
      null,
      'SFRS_I',
      mockedOpenAiProvider,
      undefined,
      [{ id: 'r7-f4b', sender: 'user', timestamp: '', text: 'Our workspace membership was priced at SGD 1,800; we paid SGD 2,400 by bank. Prepare the journal entry.' }],
      { journal: true, statutory: false }
    )
  );
  assert.equal(pricedExceedsPayRes.scenarioState.directGroups?.length ?? 0, 0, 'R7-F4b: priced at SGD 1,800 with paid SGD 2,400 must reject invented SGD 4,200 sum');

  // R7-F5: Signed suffix tokens ("-250 SGD", "-1,250 SGD") must NOT expose positive substrings (50, 250); "$500 in CAD" must NOT pass as SGD 700
  for (const [q, badAmt] of [
    ['Paid -250 SGD by bank for workspace membership. Prepare the journal entry.', 50],
    ['Paid -1,250 SGD by bank for workspace membership. Prepare the journal entry.', 250]
  ]) {
    const res = await withMockedFetch(
      buildProposalMockFetch([{
        id: 'ai-r7-f5-neg',
        eventDate: '28/11/2026',
        title: 'Workspace membership',
        summary: `Workspace membership — SGD ${badAmt}.00`,
        lines: [
          { id: 'l1', accountName: 'Operating Expense', category: 'EXPENSE', debit: badAmt, credit: 0 },
          { id: 'l2', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: badAmt }
        ],
        rationalePoints: []
      }], badAmt),
      () => processAccountingQuery(
        q,
        null,
        'SFRS_I',
        mockedOpenAiProvider,
        undefined,
        [{ id: 'r7-f5-neg', sender: 'user', timestamp: '', text: q }],
        { journal: true, statutory: false }
      )
    );
    assert.equal(res.scenarioState.directGroups?.length ?? 0, 0, `R7-F5 (${q}): rejected signed token must not expose positive substring ${badAmt}`);
  }

  const inCadRes = await withMockedFetch(
    buildProposalMockFetch([{
      id: 'ai-r7-f5-cad',
      eventDate: '28/11/2026',
      title: 'Workspace membership',
      summary: 'Workspace membership — SGD 700.00',
      lines: [
        { id: 'l1', accountName: 'Operating Expense', category: 'EXPENSE', debit: 700, credit: 0 },
        { id: 'l2', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 200 },
        { id: 'l3', accountName: 'Cash', category: 'ASSET', debit: 0, credit: 500 }
      ],
      rationalePoints: []
    }], 700),
    () => processAccountingQuery(
      'Paid SGD 200 by bank and $500 in CAD in cash for workspace membership. Prepare the journal entry.',
      null,
      'SFRS_I',
      mockedOpenAiProvider,
      undefined,
      [{ id: 'r7-f5-cad', sender: 'user', timestamp: '', text: 'Paid SGD 200 by bank and $500 in CAD in cash for workspace membership. Prepare the journal entry.' }],
      { journal: true, statutory: false }
    )
  );
  assert.equal(inCadRes.scenarioState.directGroups?.length ?? 0, 0, 'R7-F5: "$500 in CAD" must not pass as SGD 700');

  // R7-F6: "towards the invoice" and contingent "would have paid ... if approved" preserve committed SGD 850 sale
  const paidTowards = await parseAccountingQuery('Actually, the customer paid SGD 250 towards the invoice.', committedSaleR3);
  assert.equal(paidTowards.isComplete, false, 'R7-F6a: partial collection "towards the invoice" must not overwrite committed SGD 850 sale');
  assert.equal(updateCommittedJournalScenario(committedSaleR3, paidTowards, 'SFRS_I'), committedSaleR3);

  const wouldHaveIfApproved = await parseAccountingQuery('Actually, the customer would have paid SGD 250 by bank transfer if approved.', committedSaleR3);
  assert.equal(updateCommittedJournalScenario(committedSaleR3, wouldHaveIfApproved, 'SFRS_I'), committedSaleR3, 'R7-F6b: contingent "would have paid ... if approved" must not overwrite committed SGD 850 sale');

  // A validated date or payment-method clarification carries the amount from
  // the active incomplete transaction, even when an older journal is retained.
  for (const [initial, reply, field, amount, dates, accounts] of [
    [
      'We bought inventory for SGD 1,800 from a supplier on 30-day credit terms and paid by bank transfer on 01/11/2026.',
      'The original purchase recognition date was 01/10/2026.',
      'recognitionDate', 1800, ['01/10/2026', '01/11/2026'], [['1200', '2000'], ['2000', '1010']]
    ],
    [
      'We sold goods for SGD 1,800 to a customer on 30-day credit terms and received payment by bank transfer on 01/11/2026.',
      'The original sale was on 01/10/2026.',
      'recognitionDate', 1800, ['01/10/2026', '01/11/2026'], [['1100', '4000'], ['1010', '1100']]
    ],
    ['We paid rent of SGD 2,000.', 'It was paid by bank transfer.', 'paymentMethod', 2000, null, [['5300', '1010']]],
    ['We paid rent of SGD 2,000.', 'Paid from the business bank account.', 'paymentMethod', 2000, null, [['5300', '1010']]]
  ]) {
    const pending = (await processAccountingQuery(initial, null, 'SFRS_I')).scenarioState;
    assert.ok(pending.missingFields.some(item => item.fieldKey === field), initial);
    const requestScenario = selectAccountingScenarioForRequest(reply, pending, committedSaleR3);
    assert.equal(requestScenario, pending, reply);
    const response = await processAccountingQuery(reply, requestScenario, 'SFRS_I');
    const candidate = response.deterministicJournalScenario ?? response.scenarioState;
    assert.equal(hasSameTransactionPriorMonetaryEvidence(pending, candidate, reply), true, reply);
    assert.equal(updateCommittedJournalScenario(committedSaleR3, candidate, 'SFRS_I', false, { rawQuery: reply }), committedSaleR3, reply);
    const committed = updateCommittedJournalScenario(committedSaleR3, candidate, 'SFRS_I', false, {
      rawQuery: reply, clarificationScenario: requestScenario
    });
    assert.notEqual(committed, committedSaleR3, reply);
    assert.equal(committed.amount, amount, reply);
    assert.deepEqual(committed.directGroups.map(group => group.lines.map(line => line.accountCode)), accounts, reply);
    assert.ok(committed.directGroups.every(group => group.totalDebit === amount && group.totalCredit === amount && group.isBalanced), reply);
    if (dates) assert.deepEqual(committed.directGroups.map(group => group.eventDate), dates, reply);

    const mismatched = {
      ...candidate,
      directGroups: candidate.directGroups.map(group => ({
        ...group,
        totalDebit: amount + 1,
        totalCredit: amount + 1,
        lines: group.lines.map(line => ({
          ...line,
          debit: line.debit > 0 ? amount + 1 : 0,
          credit: line.credit > 0 ? amount + 1 : 0
        }))
      }))
    };
    assert.equal(hasSameTransactionPriorMonetaryEvidence(pending, mismatched, reply), false, reply);
    assert.equal(updateCommittedJournalScenario(committedSaleR3, mismatched, 'SFRS_I', false, {
      rawQuery: reply, clarificationScenario: requestScenario
    }), committedSaleR3, reply);

    const wrongReply = field === 'recognitionDate'
      ? reply.replace(/\b(?:purchase|sale)\b/, word => word === 'purchase' ? 'sale' : 'purchase')
      : reply.replace(/\.$/, '?');
    const unclear = await processAccountingQuery(wrongReply, requestScenario, 'SFRS_I');
    assert.equal(unclear.scenarioState.directGroups?.length ?? 0, 0, wrongReply);
    assert.equal(updateCommittedJournalScenario(committedSaleR3, unclear.scenarioState, 'SFRS_I', false, {
      rawQuery: wrongReply, clarificationScenario: requestScenario
    }), committedSaleR3, wrongReply);
  }

  const priorRent = updateCommittedJournalScenario(null, (
    await processAccountingQuery('We paid rent of SGD 135 by bank transfer.', null, 'SFRS_I')
  ).scenarioState, 'SFRS_I');
  assert.ok(priorRent);
  for (const [initial, reply, field, prior, lines] of [
    [
      'Write off a bad debt of SGD 600 from a customer.',
      'Directly to bad debt expense.',
      'writeOffMethod', null, [['5510', 600, 0], ['1100', 0, 600]]
    ],
    [
      'The owner withdrew SGD 1,000 from the business bank account for personal use.',
      'It is a sole proprietorship.',
      'entityType', priorRent, [['3100', 1000, 0], ['1010', 0, 1000]]
    ]
  ]) {
    const pending = (await processAccountingQuery(initial, null, 'SFRS_I')).scenarioState;
    assert.ok(pending.missingFields.some(item => item.fieldKey === field), initial);
    const response = await processAccountingQuery(reply, pending, 'SFRS_I');
    const candidate = response.deterministicJournalScenario ?? response.scenarioState;
    assert.equal(candidate.isComplete, true, reply);
    const committed = updateCommittedJournalScenario(prior, candidate, 'SFRS_I', false, {
      rawQuery: reply, clarificationScenario: pending, evidenceTexts: [initial]
    });
    assert.notEqual(committed, prior, reply);
    assert.deepEqual(committed?.directGroups[0]?.lines.map(line => [line.accountCode, line.debit, line.credit]), lines, reply);
  }

  const cashSaleCorrection = 'Actually, the sale amount was SGD 900 by bank transfer.';
  const cashSaleResponse = await processAccountingQuery(cashSaleCorrection, committedSaleR3, 'SFRS_I');
  const amendedCashSale = updateCommittedJournalScenario(
    committedSaleR3, cashSaleResponse.deterministicJournalScenario ?? cashSaleResponse.scenarioState,
    'SFRS_I', false, { rawQuery: cashSaleCorrection }
  );
  assert.deepEqual(amendedCashSale.directGroups[0].lines.map(line => [line.accountCode, line.debit, line.credit]), [
    ['1010', 900, 0], ['4000', 0, 900]
  ]);
  assert.equal(committedSaleR3.amount, 850);
  const nonRailSuffix = 'Actually, the sale amount was SGD 900 by bank transfer or through an intermediary.';
  const ambiguousCashSale = await processAccountingQuery(nonRailSuffix, committedSaleR3, 'SFRS_I');
  assert.equal(updateCommittedJournalScenario(committedSaleR3, ambiguousCashSale.scenarioState, 'SFRS_I', false, {
    rawQuery: nonRailSuffix
  }), committedSaleR3);

  const creditSaleForCorrections = updateCommittedJournalScenario(null, (
    await processAccountingQuery('On 01/11/2026 we sold goods to a customer for SGD 850 on 30-day credit terms.', null, 'SFRS_I')
  ).scenarioState, 'SFRS_I');
  assert.ok(creditSaleForCorrections);
  for (const [query, date] of [
    ['Actually, the sale amount was SGD 900, not SGD 850.', '01/11/2026'],
    ['Actually, it was SGD 900, instead of SGD 850.', '01/11/2026'],
    ['Actually, the sale was SGD 900.', '01/11/2026'],
    ['Actually, the amount was SGD 900 on 05/11/2026.', '05/11/2026']
  ]) {
    const response = await processAccountingQuery(query, creditSaleForCorrections, 'SFRS_I');
    const committed = updateCommittedJournalScenario(
      creditSaleForCorrections, response.deterministicJournalScenario ?? response.scenarioState,
      'SFRS_I', false, { rawQuery: query }
    );
    assert.equal(committed.amount, 900, query);
    assert.equal(committed.directGroups.length, 1, query);
    assert.equal(committed.directGroups[0].eventDate, date, query);
    assert.deepEqual(committed.directGroups[0].lines.map(line => [line.accountCode, line.debit, line.credit]), [
      ['1100', 900, 0], ['4000', 0, 900]
    ], query);
    assert.equal(creditSaleForCorrections.amount, 850, query);
  }

  // R7-F7a: "for this separate inventory invoice" must NOT link to or reduce prior SGD 3,500 payable
  const thisSeparateInvSameSupplier = await parseAccountingQuery(
    'We paid SGD 500 to the supplier for this separate inventory invoice by bank transfer. Prepare the journal entry.',
    committedPurchaseR2
  );
  assert.equal(
    thisSeparateInvSameSupplier.directGroups?.some(g => g.id.startsWith('grp-settle-') || Boolean(g.targetTransactionId)),
    false,
    'R7-F7a: "this separate inventory invoice" must not link to prior SGD 3,500 payable'
  );

  const merchandiseSale = updateCommittedJournalScenario(null, await parseAccountingQuery(
    'On 01/11/2026, we sold goods to a customer for SGD 850 on 30-day credit terms.', null
  ), 'SFRS_I');
  const merchandiseReceipt = await processAccountingQuery(
    'We received the remaining customer receivable of SGD 850 by bank transfer.',
    merchandiseSale, 'SFRS_I'
  );
  const closedMerchandiseSale = updateCommittedJournalScenario(merchandiseSale, merchandiseReceipt.scenarioState, 'SFRS_I');
  assert.equal(extractAccountingContext(closedMerchandiseSale).outstandingBalances[0].remainingAmount, 0);
  for (const goods of ['the merchandise', 'our goods', 'their goods']) {
    const merchandiseReplay = 'We received SGD 850 again to settle the same customer invoice for ' + goods + ' sold in November by bank transfer.';
    assert.equal(startsNewAccountingScenario(merchandiseReplay, closedMerchandiseSale), false, merchandiseReplay);
    const merchandiseDuplicate = await processAccountingQuery(
      merchandiseReplay, closedMerchandiseSale, 'SFRS_I', undefined, undefined, [], { journal: true, statutory: false }
    );
    assert.ok(merchandiseDuplicate.scenarioState.missingFields.some(field => field.fieldKey === 'openBalance'), merchandiseReplay);
    assert.equal(updateCommittedJournalScenario(closedMerchandiseSale, merchandiseDuplicate.scenarioState, 'SFRS_I'), closedMerchandiseSale, merchandiseReplay);
  }

  const closedNumberedInvoice = updateCommittedJournalScenario(null, await parseAccountingQuery(
    'On 01/10/2026, we purchased SGD 1,800 of inventory from a supplier on credit, invoice INV-100. On 01/11/2026, we paid the supplier by bank transfer.',
    null
  ), 'SFRS_I');
  const openNumberedInvoice = updateCommittedJournalScenario(null, await parseAccountingQuery(
    'On 20/11/2026, a business buys SGD 500 of inventory from a supplier on 30-day credit terms, invoice INV-200.',
    null
  ), 'SFRS_I');
  const combinedNumberedInvoices = {
    ...openNumberedInvoice,
    directGroups: [...closedNumberedInvoice.directGroups, ...openNumberedInvoice.directGroups],
    committedDirectGroups: [...closedNumberedInvoice.committedDirectGroups, ...openNumberedInvoice.committedDirectGroups]
  };
  assert.deepEqual(
    extractAccountingContext(combinedNumberedInvoices).outstandingBalances.map(balance => [balance.documentReference, balance.remainingAmount]),
    [['INV-100', 0], ['INV-200', 500]]
  );
  const numberedReplay = await processAccountingQuery(
    'We paid SGD 1,800 to the supplier for invoice INV-100 by bank transfer.',
    combinedNumberedInvoices, 'SFRS_I', undefined, undefined, [], { journal: true, statutory: false }
  );
  assert.ok(numberedReplay.scenarioState.missingFields.some(field => field.fieldKey === 'openBalance'));
  assert.equal(updateCommittedJournalScenario(
    combinedNumberedInvoices, numberedReplay.scenarioState, 'SFRS_I'
  ), combinedNumberedInvoices);
  assert.equal(extractObligationReference('We paid supplier bill 500 by bank transfer'), undefined);
  assert.equal(extractObligationReference('We paid supplier bill no. 500 by bank transfer.'), '500');

  // R7-F7b: Passive "How should this platform membership be journalized?" must NOT inherit incomplete coworking SGD 1,800
  const passivePlatformCandidate = {
    scenarioType: 'UNRECOGNIZED',
    rawQuery: 'How should this platform membership be journalized?',
    transactionTitle: 'Platform membership',
    functionalCurrency: 'SGD',
    transactionCurrency: 'SGD',
    directGroups: [],
    missingFields: [],
    isComplete: false
  };
  assert.equal(
    hasSameTransactionPriorMonetaryEvidence(incompleteCoworkingPrior, passivePlatformCandidate, passivePlatformCandidate.rawQuery),
    false,
    'R7-F7b: passive "How should this platform membership be journalized?" must not inherit incomplete coworking SGD 1,800'
  );

  // R7-F8: All-lowercase "for may tan" and "monthly salary ... after weekly timesheets were approved" route to PAYROLL_CPF_SALARY
  for (const q of [
    'we paid monthly salary of sgd 5,000 for may tan by bank transfer.',
    'We paid monthly salary of SGD 5,000 to Élodie after weekly timesheets were approved, by bank transfer.'
  ]) {
    assert.equal(matchBasicTransaction(q), undefined, `R7-F8 (${q}): must not bypass CPF via SALARY_PAYMENT`);
    const parsed = await parseAccountingQuery(q, null);
    assert.equal(parsed.scenarioType, 'PAYROLL_CPF_SALARY', `R7-F8 (${q}): must route to PAYROLL_CPF_SALARY`);
  }

  for (const qualifier of ['covering overtime', 'including bonus', 'already', 'early', 'directly', 'totaling 5 employees']) {
    const query = `We paid monthly salary of SGD 5,000 for May ${qualifier} by bank transfer.`;
    assert.equal(hasNamedIndividualPayrollRecipient(query), false, query);
    const result = (await processAccountingQuery(query, null, 'SFRS_I')).scenarioState;
    assert.notEqual(result.scenarioType, 'PAYROLL_CPF_SALARY', query);
    if (qualifier !== 'covering overtime') {
      assert.equal(result.scenarioType, 'BASIC_BOOKKEEPING', query);
      assert.deepEqual(result.directGroups[0].lines.map(line => [line.accountCode, line.debit, line.credit]), [
        ['5010', 5000, 0], ['1010', 0, 5000]
      ], query);
    }
  }
  for (const recipient of ['for May Tan', 'for may tan', 'for May 李', 'to E\u0301lodie', 'to 李伟']) {
    const query = `We paid monthly salary of SGD 5,000 ${recipient} by bank transfer.`;
    assert.equal(hasNamedIndividualPayrollRecipient(query), true, query);
    assert.equal((await processAccountingQuery(query, null, 'SFRS_I')).scenarioState.scenarioType, 'PAYROLL_CPF_SALARY', query);
  }

  // R7-F9: "did not clear" and "Our bank declined it." retain Trade Payables; "We retried and the payment was successful." credits Bank
  for (const q of [
    'We bought office equipment for SGD 1,800 and paid the full amount immediately by bank transfer. The payment did not clear. No GST applies.',
    'We bought office equipment for SGD 1,800 and paid the full amount immediately by bank transfer. Our bank declined it. No GST applies.'
  ]) {
    const parsed = await parseAccountingQuery(q, null);
    assert.equal(
      parsed.directGroups?.some(g => g.lines.some(l => (l.accountCode === '1010' || l.accountCode === '1000') && l.credit > 0)),
      false,
      `R7-F9 (${q}): failed payment outcome must not credit Bank`
    );
  }
  const retrySucceededEquip = await parseAccountingQuery(
    'We bought office equipment for SGD 1,800 and paid the full amount immediately by bank transfer. The payment was rejected. We retried and the payment was successful. No GST applies.',
    null
  );
  assert.equal(
    retrySucceededEquip.directGroups?.some(g => g.lines.some(l => l.accountCode === '1010' && l.credit === 1800)),
    true,
    'R7-F9: explicit successful retry must credit Bank SGD 1,800'
  );

  // R7-F10: "last business day to pay" and "pay by bank transfer no later than 30/11/2026" excluded from posting dates
  for (const q of [
    'We paid rent of SGD 75 by bank transfer. 30/11/2026 is the last business day to pay.',
    'We paid rent of SGD 75 by bank transfer. The invoice said to pay by bank transfer no later than 30/11/2026.'
  ]) {
    const res = matchBasicTransaction(q);
    assert.equal(res?.isComplete, true, `R7-F10 (${q}): must complete`);
    assert.notEqual(res?.directGroups[0]?.eventDate, '30/11/2026', `R7-F10 (${q}): must not post on deadline 30/11/2026`);
  }

  // R7-Bonus: Explicit "Please prepare the journal entry." on mixed settlement + GST preserves parity with omitted outputOptions AND journal:true, and honors journal:false opt-out
  const explicitMixedQ = 'We settled the remaining supplier payable balance by bank transfer. Should we pay GST next month? Please prepare the journal entry.';
  const explicitMixedOmitted = await withMockedFetch(
    async () => new Response('offline', { status: 503 }),
    () => processAccountingQuery(explicitMixedQ, committedPurchaseR2, 'SFRS_I')
  );
  const explicitMixedTrue = await withMockedFetch(
    async () => new Response('offline', { status: 503 }),
    () => processAccountingQuery(explicitMixedQ, committedPurchaseR2, 'SFRS_I', undefined, undefined, [], { journal: true, statutory: true })
  );
  const explicitMixedFalse = await withMockedFetch(
    async () => new Response('offline', { status: 503 }),
    () => processAccountingQuery(explicitMixedQ, committedPurchaseR2, 'SFRS_I', undefined, undefined, [], { journal: false, statutory: true })
  );
  for (const [label, res] of [['omitted outputOptions', explicitMixedOmitted], ['journal:true', explicitMixedTrue]]) {
    assert.equal(res.scenarioState.hasCompleteDeterministicJournal, true, `R7-Bonus (${label}): scenarioState must carry hasCompleteDeterministicJournal`);
    assert.ok(res.deterministicJournalScenario?.isComplete, `R7-Bonus (${label}): deterministicJournalScenario must be complete`);
    const committedState = updateCommittedJournalScenario(committedPurchaseR2, res.scenarioState, 'SFRS_I');
    const committedDet = updateCommittedJournalScenario(committedPurchaseR2, res.deterministicJournalScenario, 'SFRS_I');
    assert.notEqual(committedState, committedPurchaseR2, `R7-Bonus (${label}): scenarioState must commit`);
    assert.notEqual(committedDet, committedPurchaseR2, `R7-Bonus (${label}): deterministicJournalScenario must commit`);
    assert.equal(extractAccountingContext(committedState).outstandingBalances.filter(b => b.remainingAmount > 0).length, 0, `R7-Bonus (${label}): state commit leaves SGD 0.00 payable`);
    assert.equal(extractAccountingContext(committedDet).outstandingBalances.filter(b => b.remainingAmount > 0).length, 0, `R7-Bonus (${label}): det commit leaves SGD 0.00 payable`);
  }
  assert.equal(explicitMixedFalse.scenarioState.directGroups?.length || 0, 0, 'R7-Bonus (journal:false): explicit opt-out omits directGroups even when query asks for journal');
  assert.equal(explicitMixedFalse.deterministicJournalScenario, undefined, 'R7-Bonus (journal:false): explicit opt-out omits deterministicJournalScenario');

  const statutoryOnlySettlement = 'We settled the remaining supplier payable balance by bank transfer. Is input GST claimable?';
  const inputTaxUrl = 'https://www.iras.gov.sg/taxes/goods-services-tax-(gst)/claiming-gst-(input-tax)/conditions-for-claiming-input-tax';
  const inputTaxPage = readFileSync(new URL('../fixtures/statutoryKnowledge20261027b/iras-mas-input-tax-native.html', import.meta.url), 'utf8');
  const inputTaxSubject = 'conditions for claiming input GST on a supplier purchase';
  let governedProviderCalls = 0;
  let synthesisCalls = 0;
  let officialPageCalls = 0;
  let statutorySynthesisPacket;
  defaultSourceCache.clear();
  const statutoryOnlyResult = await withMockedFetch(async (url, init) => {
    if (String(url) === inputTaxUrl) {
      officialPageCalls++;
      return new Response(inputTaxPage, { headers: { 'content-type': 'text/html' } });
    }
    if (/^https:\/\/www\.iras\.gov\.sg\/.*sitemap/i.test(String(url))) {
      return new Response(`<urlset><url><loc>${inputTaxUrl}</loc></url></urlset>`, { headers: { 'content-type': 'application/xml' } });
    }
    if (!String(url).startsWith('https://api.openai.com/')) return new Response('offline', { status: 503 });
    const request = JSON.parse(init.body);
    const system = request.messages[0].content;
    let payload = {};
    if (request.messages.at(-1).content.includes('Interpret this question:')) {
      payload = {
        schemaVersion: 2, jurisdiction: ['Singapore'], authorityCandidates: ['IRAS'], contextualAuthorities: [],
        domain: 'IRAS_GST', population: 'COMPANY', primarySubject: inputTaxSubject,
        concepts: [{ concept: inputTaxSubject, role: 'PRIMARY' }], requestedOperation: 'CHECK_ELIGIBILITY',
        factsExplicitlyProvided: [], requiresUserSpecificFacts: true, confidence: 0.99,
        issues: [{ subject: inputTaxSubject, domain: 'IRAS_GST', population: 'COMPANY', operation: 'CHECK_ELIGIBILITY',
          governingAuthorities: ['IRAS'], contextualAuthorities: [], mappedTopicIds: ['iras-gst-input-tax'],
          evidenceRequirement: 'AUTHORITATIVE_SOURCE_AND_CASE_FACTS', confidence: 0.99 }]
      };
    } else if (system.includes('[IRAS_EVIDENCE_BOUND_ANSWER]')) {
      governedProviderCalls++;
      payload = {
        taxClaims: [],
        directGroups: committedPurchaseR2.directGroups
      };
    } else if (system.includes('EVIDENCE_GROUNDED_SYNTHESIS')) {
      synthesisCalls++;
      statutorySynthesisPacket = JSON.parse(request.messages.at(-1).content);
      // Exercise evidence-only recovery by returning an incomplete synthesis.
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }), { status: 200 });
  }, () => processAccountingQuery(statutoryOnlySettlement, committedPurchaseR2, 'SFRS_I', mockedOpenAiProvider,
    undefined, [], { journal: false, statutory: true }));
  defaultSourceCache.clear();
  assert.ok(officialPageCalls > 0, 'the settlement test retrieves the official input-tax fixture');
  assert.ok(statutoryOnlyResult.evidenceQuality?.eligibleRecords.some(record => record.provenance === 'LIVE_EXTERNAL' &&
    record.officialSourceUrl === inputTaxUrl && record.sourceText.includes('\n\n')),
  JSON.stringify(statutoryOnlyResult.evidenceQuality?.eligibleRecords.map(record => [record.id, record.sourceText.slice(0, 500)])));
  assert.equal(governedProviderCalls, 1, 'incomplete quote coverage exercises the provider journal-stripping boundary');
  assert.equal(synthesisCalls, 1);
  assert.ok(statutorySynthesisPacket.evidencePassages.length > 0);
  assert.ok(!statutorySynthesisPacket.trustedDeterministicOutputs.some(output => output.kind === 'VALIDATED_JOURNAL'));
  assert.equal(statutoryOnlyResult.providerStatus, 'SUCCEEDED');
  assert.ok(statutoryOnlyResult.scenarioState.irasEvidencePresentation?.sourceGroups.length);
  assert.equal(statutoryOnlyResult.scenarioState.directGroups?.length ?? 0, 0);
  assert.equal(statutoryOnlyResult.scenarioState.committedDirectGroups?.length ?? 0, 0);
  assert.equal(statutoryOnlyResult.scenarioState.actualEvents?.length ?? 0, 0);
  assert.equal(statutoryOnlyResult.deterministicJournalScenario, undefined);
  const afterStatutoryOnly = updateCommittedJournalScenario(committedPurchaseR2, statutoryOnlyResult.scenarioState, 'SFRS_I');
  assert.equal(afterStatutoryOnly, committedPurchaseR2);
  assert.ok(extractAccountingContext(afterStatutoryOnly).outstandingBalances.some(balance => balance.remainingAmount === 3500));

  const openCreditSale = updateCommittedJournalScenario(null, await parseAccountingQuery(
    'On 01/11/2026 we sold goods to a customer for SGD 850 on 30-day credit terms.', null
  ), 'SFRS_I');
  const closedCreditSale = updateCommittedJournalScenario(openCreditSale, await parseAccountingQuery(
    'We received the remaining customer receivable of SGD 850 by bank transfer.', openCreditSale
  ), 'SFRS_I');
  assert.ok(extractAccountingContext(closedCreditSale).outstandingBalances.some(balance => balance.settledAmount === 850 && balance.remainingAmount === 0));
  for (const [prior, query] of [
    [committedTwoDatePurchase, 'We paid SGD 1,800 on the closed-out supplier invoice via the new supplier settlement instructions by bank transfer.'],
    [closedCreditSale, 'We received SGD 850 again to settle the same customer invoice for the goods sold in November by bank transfer.']
  ]) {
    const duplicate = await parseAccountingQuery(query, prior);
    assert.equal(duplicate.isComplete, false, query);
    assert.equal(duplicate.directGroups?.length ?? 0, 0, query);
    assert.equal(updateCommittedJournalScenario(prior, duplicate, 'SFRS_I'), prior, query);
  }

  const scannedInvoice = matchBasicTransaction('On 01/10/2026 we bought inventory for SGD 1,800 from a supplier on 30-day credit terms and paid immediately by bank transfer. We received a scanned duplicate of the paid invoice on 01/11/2026.');
  assert.equal(scannedInvoice?.isComplete, true);
  assert.deepEqual(scannedInvoice.directGroups.map(group => group.eventDate), ['01/10/2026']);

  const coordinatedInvoice = matchBasicTransaction('On 01/10/2026 we bought inventory for SGD 1,800 from a supplier on 30-day credit terms. The supplier invoice was received on 03/10/2026 and we paid it by bank transfer on 01/11/2026.');
  assert.equal(coordinatedInvoice?.isComplete, true);
  assert.deepEqual(coordinatedInvoice.directGroups.map(group => group.eventDate), ['01/10/2026', '01/11/2026']);

  const wrongDateRole = await parseAccountingQuery('We actually paid the invoice by bank transfer on 15/10/2026.', missingRecDatePending);
  assert.equal(wrongDateRole.isComplete, false);
  assert.ok(wrongDateRole.missingFields.some(field => field.fieldKey === 'recognitionDate'));
  const recognitionDateReply = await parseAccountingQuery('The original purchase recognition date was 01/10/2026.', wrongDateRole);
  assert.deepEqual(recognitionDateReply.directGroups.map(group => group.eventDate), ['01/10/2026', '01/11/2026']);

  for (const query of [
    'Our bookkeeper prepared an SGD 3,500 payment instruction to settle the remaining supplier payable via bank transfer. Prepare the journal entry.',
    'The SGD 3,500 bank transfer for the remaining supplier payable is awaiting sign-off. Prepare the journal entry.',
    'We paid SGD 3,500 against the remaining supplier payable by bank transfer. The bank declined the payment. A separate transfer succeeded. Prepare the journal entry.'
  ]) {
    const parsed = await parseAccountingQuery(query, committedPurchaseR2);
    assert.equal(updateCommittedJournalScenario(committedPurchaseR2, parsed, 'SFRS_I'), committedPurchaseR2, query);
    const recovered = createGroundedSynthesisFailureResponse(
      { messageText: 'Offline', scenarioState: parsed },
      { deterministicScenario: parsed, userInput: query, standard: 'SFRS_I', priorScenario: committedPurchaseR2 }
    );
    assert.equal(recovered.deterministicJournalScenario, undefined, query);
  }

  for (const [query, amount, lines] of [
    ['Our client has just paid SGD 1,200 by bank and SGD 600 in cash for a workspace membership. Prepare the journal entry.', 1800, [
      { accountName: 'Sales Revenue', category: 'REVENUE', debit: 1800, credit: 0 },
      { accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 1200 },
      { accountName: 'Cash', category: 'ASSET', debit: 0, credit: 600 }
    ]],
    ['There is an SGD 1,800 workspace membership bill; we paid SGD 2,400. Prepare the journal entry.', 4200, [
      { accountName: 'Operating Expense', category: 'EXPENSE', debit: 4200, credit: 0 },
      { accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 2400 },
      { accountName: 'Cash', category: 'ASSET', debit: 0, credit: 1800 }
    ]],
    ['Paid SGD 200 by bank and $500 (CAD) in cash for workspace membership. Prepare the journal entry.', 700, [
      { accountName: 'Operating Expense', category: 'EXPENSE', debit: 700, credit: 0 },
      { accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 200 },
      { accountName: 'Cash', category: 'ASSET', debit: 0, credit: 500 }
    ]],
    ['Paid SGD 200 by bank and RM500 in cash for workspace membership. Prepare the journal entry.', 200, [
      { accountName: 'Operating Expense', category: 'EXPENSE', debit: 200, credit: 0 },
      { accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 200 }
    ]],
    ['Paid SGD 250–500 by bank for workspace membership. Prepare the journal entry.', 250, [
      { accountName: 'Operating Expense', category: 'EXPENSE', debit: 250, credit: 0 },
      { accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 250 }
    ]]
  ]) {
    const result = await withMockedFetch(
      buildProposalMockFetch([{
        id: 'adversarial-proposal', eventDate: '28/11/2026', title: 'Workspace membership', summary: 'Workspace membership',
        lines: lines.map((line, index) => ({ id: 'l' + index, ...line })), rationalePoints: []
      }], amount),
      () => processAccountingQuery(query, null, 'SFRS_I', mockedOpenAiProvider, undefined,
        [{ id: 'adversarial-proposal', sender: 'user', timestamp: '', text: query }], { journal: true, statutory: false })
    );
    assert.equal(result.scenarioState.directGroups?.length ?? 0, 0, query);
  }

  for (const query of [
    'Actually, the customer paid SGD 250 of the sale total.',
    'Actually, the amount of SGD 250 is tentative pending approval.',
    'Actually, the bank declined the SGD 250 transaction.',
    'Actually, the sale amount was $500 (CAD).'
  ]) {
    const amendment = await parseAccountingQuery(query, committedSaleR3);
    assert.equal(updateCommittedJournalScenario(committedSaleR3, amendment, 'SFRS_I'), committedSaleR3, query);
  }
  const acceptedCorrection = await parseAccountingQuery('Actually, the sale amount was SGD 900.', committedSaleR3);
  assert.ok(acceptedCorrection.directGroups?.some(group => group.lines.some(line => line.credit === 900)));

  const newInvoice = await parseAccountingQuery('We paid SGD 500 to the supplier for a new invoice number INV-999 by bank transfer. Prepare the journal entry.', committedPurchaseR2);
  assert.ok(newInvoice.isComplete);
  assert.ok(newInvoice.directGroups.every(group => !group.targetTransactionId && !group.id.startsWith('grp-settle-')));
  assert.ok(extractAccountingContext(committedPurchaseR2).outstandingBalances.some(balance => balance.remainingAmount === 3500));
  const standaloneAccounts = 'Which ledger accounts would you use for a platform membership on 28/11/2026?';
  assert.equal(hasSameTransactionPriorMonetaryEvidence(incompleteCoworkingPrior, { ...passivePlatformCandidate, rawQuery: standaloneAccounts }, standaloneAccounts), false);

  for (const query of [
    'We paid monthly salary of SGD 5,000 for may tan by bank transfer.',
    'We paid monthly salary of SGD 5,000 to Élodie and reconcile her hours on a weekly basis, by bank transfer.'
  ]) {
    assert.equal((await parseAccountingQuery(query, null)).scenarioType, 'PAYROLL_CPF_SALARY', query);
  }

  for (const [outcome, bankCredit, payableCredit] of [
    ['The bank declined the payment. A separate transfer succeeded.', 0, 1800],
    ['The equipment warranty registration is pending.', 1800, 0]
  ]) {
    const equipment = await parseAccountingQuery('We bought office equipment for SGD 1,800 and paid the full amount immediately by bank transfer. ' + outcome + ' No GST applies.', null);
    const journalLines = equipment.directGroups?.flatMap(group => group.lines) ?? [];
    assert.equal(journalLines.filter(line => line.accountCode === '1010').reduce((sum, line) => sum + line.credit, 0), bankCredit, outcome);
    assert.equal(journalLines.filter(line => /trade payables/i.test(line.accountName)).reduce((sum, line) => sum + line.credit, 0), payableCredit, outcome);
  }

  for (const deadline of ['Payment must reach the landlord by 30/11/2026.', '30/11/2026 is the last Singapore business day to pay.']) {
    assert.deepEqual(extractExplicitTransactionDate('We paid rent of SGD 75 by bank transfer. ' + deadline), {}, deadline);
  }

  const mixedGstClaim = 'We settled the remaining supplier payable balance by bank transfer. Is input GST claimable? Please prepare the journal entry.';
  for (const options of [undefined, { journal: true, statutory: true }, { journal: false, statutory: true }]) {
    const result = await withMockedFetch(
      async () => new Response('offline', { status: 503 }),
      () => processAccountingQuery(mixedGstClaim, committedPurchaseR2, 'SFRS_I', undefined, undefined, [], options)
    );
    if (options?.journal === false) {
      assert.equal(result.scenarioState.directGroups?.length ?? 0, 0);
      assert.equal(result.deterministicJournalScenario, undefined);
    } else {
      assert.ok(result.scenarioState.hasCompleteDeterministicJournal);
      assert.ok(result.deterministicJournalScenario?.isComplete);
      for (const candidate of [result.scenarioState, result.deterministicJournalScenario]) {
        const committed = updateCommittedJournalScenario(committedPurchaseR2, candidate, 'SFRS_I');
        assert.ok(extractAccountingContext(committed).outstandingBalances.every(balance => balance.remainingAmount === 0));
      }
    }
  }

  const mixedWithTaxAmount = 'We settled the remaining supplier payable balance by bank transfer, and can you explain if the SGD 250 input GST is claimable? Please prepare the journal entry.';
  const mixedWithTaxAmountResult = await withMockedFetch(
    async () => new Response('offline', { status: 503 }),
    () => processAccountingQuery(mixedWithTaxAmount, committedPurchaseR2, 'SFRS_I')
  );
  for (const candidate of [mixedWithTaxAmountResult.scenarioState, mixedWithTaxAmountResult.deterministicJournalScenario]) {
    assert.ok(candidate?.directGroups?.some(group => group.targetTransactionId && group.totalDebit === 3500));
    const committed = updateCommittedJournalScenario(committedPurchaseR2, candidate, 'SFRS_I');
    assert.ok(extractAccountingContext(committed).outstandingBalances.every(balance => balance.remainingAmount === 0));
  }

  for (const [query, amount] of [
    ['We paid rent — SGD 2,000 by bank transfer.', 2000],
    ['We paid SG$500 for office supplies by bank transfer.', 500],
    ['We paid SGD$500 for office supplies by bank transfer.', 500],
    ['We paid five hundred dollars (SGD 500) for office supplies by bank transfer.', 500]
  ]) {
    assert.deepEqual(defaultTransactionUnderstandingService.extractExplicitMonetaryMentionsSync(query)
      .map(mention => [mention.currency, mention.valueCents]), [['SGD', amount * 100]], query);
    const result = await processAccountingQuery(query, null, 'SFRS_I');
    const committed = updateCommittedJournalScenario(null, result.scenarioState, 'SFRS_I');
    assert.equal(committed?.directGroups?.[0]?.totalDebit, amount, query);
    assert.equal(committed?.directGroups?.[0]?.totalCredit, amount, query);
  }

  const negativeCashLeg = 'We paid SGD 500 by bank and SGD –250 in cash for workspace membership. Prepare the journal entry.';
  assert.deepEqual(defaultTransactionUnderstandingService.extractExplicitMonetaryMentionsSync(negativeCashLeg), []);
  const rejectedCashLeg = await withMockedFetch(
    buildProposalMockFetch([{
      id: 'signed-cash-leg', eventDate: '28/11/2026', title: 'Workspace membership', summary: 'Workspace membership',
      lines: [
        { id: 'dr', accountName: 'Operating Expense', category: 'EXPENSE', debit: 500, credit: 0 },
        { id: 'cr', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 500 }
      ],
      rationalePoints: []
    }], 500),
    () => processAccountingQuery(negativeCashLeg, null, 'SFRS_I', mockedOpenAiProvider, undefined,
      [{ id: 'signed-cash-leg', sender: 'user', timestamp: '', text: negativeCashLeg }], { journal: true, statutory: false })
  );
  assert.equal(rejectedCashLeg.scenarioState.directGroups?.length ?? 0, 0);
  assert.equal(updateCommittedJournalScenario(null, rejectedCashLeg.scenarioState, 'SFRS_I'), null);
  for (const query of [
    'We paid rent (SGD 500) by bank transfer.',
    'We paid 400 dollars (SGD 500) for office supplies by bank transfer.',
    'We paid minus five hundred dollars (SGD 500) for office supplies by bank transfer.'
  ]) {
    assert.deepEqual(defaultTransactionUnderstandingService.extractExplicitMonetaryMentionsSync(query), [], query);
  }
}

console.log('PASS | Phase 1 bookkeeping stability & multi-turn context suite passed.');
