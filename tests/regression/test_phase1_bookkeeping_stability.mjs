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
  updateCommittedJournalScenario
} from '../../src/services/committedJournal.ts';
import { calculateDoubleEntries } from '../../src/engine/accountingEngine.ts';
import { formatSingaporeDate } from '../../src/utils/dateUtils.ts';
import { extractAccountingContext } from '../../src/services/conversationAccountingState.ts';
import { startsNewAccountingScenario } from '../../src/services/conversationBoundary.ts';
import { resolveFactAmendment } from '../../src/services/factAmendmentService.ts';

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

console.log('PASS | Phase 1 bookkeeping stability & multi-turn context suite passed.');
