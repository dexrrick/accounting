import assert from 'node:assert/strict';
import {
  extractExplicitTransactionDate,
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
  updateCommittedJournalScenario
} from '../../src/services/committedJournal.ts';
import { calculateDoubleEntries } from '../../src/engine/accountingEngine.ts';
import { formatSingaporeDate } from '../../src/utils/dateUtils.ts';
import { extractAccountingContext } from '../../src/services/conversationAccountingState.ts';
import { assessConversationRelation, startsNewAccountingScenario } from '../../src/services/conversationBoundary.ts';
import { resolveFactAmendment } from '../../src/services/factAmendmentService.ts';
import { defaultTransactionUnderstandingService } from '../../src/services/transactionUnderstandingService.ts';
import { hasMonetaryEvidence } from '../../src/verification/journalIntegrity.ts';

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
}

console.log('PASS | Phase 1 bookkeeping stability & multi-turn context suite passed.');
