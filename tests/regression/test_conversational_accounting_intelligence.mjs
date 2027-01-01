import assert from 'node:assert/strict';
import {
  applyFactAmendments,
  buildAmendedQuery,
  resolveFactAmendment
} from '../../src/services/factAmendmentService.ts';
import { stripReferenceIdsAndNegatedAmounts } from '../../src/verification/journalIntegrity.ts';
import {
  calculateAccountingDelta,
  commitAccountingEvent,
  extractAccountingContext
} from '../../src/services/conversationAccountingState.ts';
import {
  assessConversationRelation,
  startsNewAccountingScenario
} from '../../src/services/conversationBoundary.ts';
import { assembleDeterministicResponse } from '../../src/engine/responseAssembler.ts';
import { classifyQuestion } from '../../src/classification/questionClassifier.ts';
import { defaultTransactionUnderstandingService } from '../../src/services/transactionUnderstandingService.ts';
import { executeStructuredLlmCall } from '../../src/services/aiTransport.ts';
import { callStandardOpenAI } from '../../src/services/azureOpenAiService.ts';
import { buildGroundedReasoningContext } from '../../src/services/groundingContextBuilder.ts';
import { processAccountingQuery } from '../../src/services/geminiService.ts';
import { DEFAULT_PROVIDER_SETTINGS, FREE_PROVIDER_OPTIONS } from '../../src/types/provider.ts';

const SYNTHETIC_GEMINI_KEY = 'synthetic-gemini-key-never-expose';
const SYNTHETIC_GROQ_KEY = 'synthetic-groq-key-never-expose';
const SENSITIVE_BODY_TEXT = 'secret-provider-payload-must-not-leak';

const geminiSettings = {
  ...DEFAULT_PROVIDER_SETTINGS,
  activeProvider: 'gemini',
  gemini: { apiKey: SYNTHETIC_GEMINI_KEY, model: 'gemini-3.5-flash-lite' }
};

const groqSettings = {
  ...DEFAULT_PROVIDER_SETTINGS,
  activeProvider: 'groq',
  freeProviderKeys: { groq: SYNTHETIC_GROQ_KEY }
};

async function withMockedFetch(fetchImpl, run) {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try {
    return await run();
  } finally {
    globalThis.fetch = previousFetch;
  }
}

let passedTests = 0;
async function test(label, fn) {
  await fn();
  passedTests += 1;
}

// ============================================================================
// 1. Conversational Turns (Prompt §5)
// ============================================================================

await test('1a. Fact corrections replace prior SGD amount in-place (no dual competing amounts)', () => {
  const baseScenario = {
    scenarioType: 'BASIC_BOOKKEEPING',
    rawQuery: 'Paid SGD 3,000 by bank for office supplies.',
    transactionTitle: 'Office Supplies Expense',
    functionalCurrency: 'SGD',
    transactionCurrency: 'SGD',
    amount: 3000,
    isComplete: true,
    missingFields: []
  };

  // Standalone "$3.5k" mention is parsed as 3500 SGD by the extractor
  const kMentions = defaultTransactionUnderstandingService.extractExplicitMonetaryMentionsSync('$3.5k');
  assert.equal(kMentions.length, 1);
  assert.equal(kMentions[0].amount, 3500);
  assert.equal(kMentions[0].currency, 'SGD');

  const correctionInputs = [
    'Actually it was $3,500, not $3,000.',
    'Actually it was $3.5k',
    'Make that SGD 3500 instead.',
    'Sorry, I meant $3,500.'
  ];

  for (const correction of correctionInputs) {
    const resolution = resolveFactAmendment(correction, baseScenario);
    assert.equal(resolution.intent, 'FACT_AMENDMENT', `Expected FACT_AMENDMENT for: ${correction}`);
    assert.equal(resolution.clarificationNeeded, undefined, `Did not expect clarification for: ${correction}`);
    assert.equal(resolution.amendments?.length, 1);
    assert.equal(resolution.amendments[0].field, 'amount');
    assert.equal(resolution.amendments[0].value, 3500);

    const amendedScenario = applyFactAmendments(baseScenario, resolution.amendments);
    assert.equal(amendedScenario.amount, 3500);
    assert.equal(baseScenario.amount, 3000, 'original scenario must remain immutable');

    const amendedQuery = buildAmendedQuery(amendedScenario, resolution.amendments);
    assert.equal(amendedQuery, 'Paid SGD 3500.00 by bank for office supplies.');
    assert.doesNotMatch(amendedQuery, /3,000|3000/);

    const resultingMentions = defaultTransactionUnderstandingService.extractExplicitMonetaryMentionsSync(amendedQuery);
    assert.equal(resultingMentions.length, 1, 'amended query must contain only a single replacement amount');
    assert.equal(resultingMentions[0].amount, 3500);
  }
});

await test('1b. Ambiguous and cross-currency fact corrections require clarification', () => {
  const baseScenario = {
    scenarioType: 'BASIC_BOOKKEEPING',
    rawQuery: 'Paid SGD 3,000 by bank for office supplies.',
    transactionTitle: 'Office Supplies Expense',
    functionalCurrency: 'SGD',
    transactionCurrency: 'SGD',
    amount: 3000,
    isComplete: true,
    missingFields: []
  };

  for (const ambiguous of ['Actually SGD 150 and SGD 160', 'Actually USD 150']) {
    const resolution = resolveFactAmendment(ambiguous, baseScenario);
    assert.equal(resolution.intent, 'FACT_AMENDMENT');
    assert.ok(resolution.clarificationNeeded, `Expected clarificationNeeded for: ${ambiguous}`);
    assert.equal(resolution.amendments, undefined, `Must never silently pick an amount for: ${ambiguous}`);
  }
});

await test('1c. Inline discard/mistake stripping preserves clean reset and ambiguous dual amounts', () => {
  const strippedIgnore = stripReferenceIdsAndNegatedAmounts('Correction: ignore S$2,180. Actual gross is S$3,270.');
  assert.doesNotMatch(strippedIgnore, /2,180/);
  assert.match(strippedIgnore, /S\$3,270/);

  const strippedMistake = stripReferenceIdsAndNegatedAmounts('I typed $2180 by mistake. Use $3270 instead.');
  assert.doesNotMatch(strippedMistake, /2180/);
  assert.match(strippedMistake, /\$3270/);

  const resetText = 'Forget that transaction, this is a new company.';
  assert.equal(stripReferenceIdsAndNegatedAmounts(resetText), resetText);

  const dualAmounts = 'SGD 150 and SGD 160';
  assert.equal(stripReferenceIdsAndNegatedAmounts(dualAmounts), dualAmounts);
});

await test('1d. Counterfactual isolation ("What if the director paid instead?") leaves committed state untouched', () => {
  const initialGroup = {
    id: 'grp-initial-ap',
    transactionId: 'tx-ap-director-test',
    eventDate: '01/11/2026',
    title: 'Supplier Invoice on Credit',
    summary: 'Purchased office equipment SGD 1,200 on credit',
    lines: [
      { id: 'l1', accountCode: '1500', accountName: 'Office Equipment', category: 'ASSET', debit: 1200, credit: 0, lineExplanation: 'Equipment' },
      { id: 'l2', accountCode: '2010', accountName: 'Trade Payables', category: 'LIABILITY', debit: 0, credit: 1200, lineExplanation: 'Payable' }
    ],
    totalDebit: 1200,
    totalCredit: 1200,
    isBalanced: true,
    citations: [],
    rationalePoints: [],
    authorityStatus: 'DETERMINISTIC'
  };

  const committedEvent = {
    id: 'evt-initial-ap',
    transactionId: 'tx-ap-director-test',
    type: 'initial_transaction',
    description: 'Supplier Invoice on Credit',
    amount: 1200,
    currency: 'SGD',
    affectedAccounts: ['Office Equipment', 'Trade Payables'],
    journalLines: initialGroup.lines,
    eventDate: '01/11/2026',
    isHypothetical: false
  };

  const committedScenario = {
    scenarioType: 'UNIVERSAL',
    queryIntent: 'TRANSACTION',
    primaryDomain: 'ACCOUNTING_SFRS',
    rawQuery: 'Bought office equipment SGD 1,200 on credit.',
    transactionTitle: 'Supplier Invoice on Credit',
    functionalCurrency: 'SGD',
    transactionCurrency: 'SGD',
    amount: 1200,
    isComplete: true,
    missingFields: [],
    directGroups: [initialGroup],
    committedDirectGroups: [initialGroup],
    actualEvents: [committedEvent]
  };

  const hypotheticalQuery = 'What if the director paid instead?';
  const convContext = extractAccountingContext(committedScenario);
  const hypoFollowUp = {
    eventType: 'settlement',
    isFollowUp: true,
    targetTransactionId: 'tx-ap-director-test',
    targetCriteria: { counterpartyRole: 'supplier', nature: 'PAYABLE', transactionId: 'tx-ap-director-test' },
    settlementAmount: 1200,
    isHypothetical: true,
    explanation: hypotheticalQuery
  };

  const delta = calculateAccountingDelta(convContext, hypoFollowUp, 'SGD');
  assert.ok(delta);
  assert.equal(delta.isHypothetical, true);
  assert.equal(delta.resultingAccountingEvent.isHypothetical, true);
  assert.throws(
    () => commitAccountingEvent([committedEvent], delta.resultingAccountingEvent),
    /Cannot commit hypothetical event/
  );

  const groundedContext = {
    classification: classifyQuestion(hypotheticalQuery),
    userFacts: [],
    missingFacts: [],
    assumptions: [],
    primaryEvidence: [],
    officialGuidance: [],
    curatedSummaries: [],
    applicationRules: [],
    currentInformationRequired: false,
    semanticUnderstanding: {
      ...defaultTransactionUnderstandingService.understandTransactionSync(hypotheticalQuery, 'SGD', 'SG', convContext),
      isHypothetical: true,
      followUpAnalysis: hypoFollowUp
    }
  };

  const assembled = assembleDeterministicResponse(
    { transactionNature: 'Hypothetical Settlement', treatment: 'Counterfactual projection' },
    committedScenario,
    hypotheticalQuery,
    groundedContext,
    null,
    'SFRS_I'
  );

  assert.equal(assembled.scenarioState.isHypothetical, true);
  assert.equal(assembled.scenarioState.committedDirectGroups.length, 1);
  assert.equal(assembled.scenarioState.committedDirectGroups[0].id, initialGroup.id);
  assert.equal(assembled.scenarioState.actualEvents.length, 1);
  assert.equal(assembled.scenarioState.actualEvents[0].id, committedEvent.id);
  assert.equal(assembled.scenarioState.projectedGroups?.length, 1);
  assert.equal(assembled.scenarioState.projectedGroups?.[0]?.isHypothetical, true);
  // Prior scenario remains untouched
  assert.equal(committedScenario.committedDirectGroups.length, 1);
  assert.equal(committedScenario.actualEvents.length, 1);
});

await test('1e. Fractional & full remaining balance settlements use exact BigInt half-up cents', () => {
  // 1. Half settlement on open PAYABLE with odd cents (100.01 -> 50.01 settled, 50.00 remaining)
  const payableContext = {
    outstandingBalances: [{
      balanceKey: '2010_supplier_tx-ap-odd',
      accountCode: '2010',
      accountName: 'Trade Payables',
      category: 'LIABILITY',
      nature: 'PAYABLE',
      counterpartyRole: 'supplier',
      transactionId: 'tx-ap-odd',
      originalAmount: 100.01,
      settledAmount: 0,
      remainingAmount: 100.01,
      currency: 'SGD'
    }],
    actualEvents: [],
    events: [],
    priorJournals: [],
    recognizedEquityTotal: 0
  };

  const halfPayableUnderstanding = defaultTransactionUnderstandingService.understandTransactionSync(
    'We settled half last month.',
    'SGD',
    'SG',
    payableContext
  );
  assert.equal(halfPayableUnderstanding.followUpAnalysis?.eventType, 'settlement');
  assert.equal(halfPayableUnderstanding.followUpAnalysis?.targetCriteria?.nature, 'PAYABLE');

  const halfPayableDelta = calculateAccountingDelta(
    payableContext,
    { ...halfPayableUnderstanding.followUpAnalysis, explanation: 'We settled half last month.' },
    'SGD'
  );
  assert.ok(halfPayableDelta);
  assert.equal(halfPayableDelta.amount, 50.01);
  assert.equal(halfPayableDelta.balanceUpdates[0].resultingBalance, 50);
  assert.deepEqual(
    halfPayableDelta.journalLines.map(l => [l.accountName, l.category, l.debit, l.credit]),
    [
      ['Trade Payables', 'LIABILITY', 50.01, 0],
      ['Cash at Bank (Current Account)', 'ASSET', 0, 50.01]
    ]
  );

  // 2. Half settlement on open RECEIVABLE with odd cents (300.01 -> 150.01 settled, 150.00 remaining)
  const receivableContext = {
    outstandingBalances: [{
      balanceKey: '1120_customer_tx-ar-odd',
      accountCode: '1120',
      accountName: 'Trade Receivables',
      category: 'ASSET',
      nature: 'RECEIVABLE',
      counterpartyRole: 'customer',
      transactionId: 'tx-ar-odd',
      originalAmount: 300.01,
      settledAmount: 0,
      remainingAmount: 300.01,
      currency: 'SGD'
    }],
    actualEvents: [],
    events: [],
    priorJournals: [],
    recognizedEquityTotal: 0
  };

  const halfRecUnderstanding = defaultTransactionUnderstandingService.understandTransactionSync(
    'We settled half last month.',
    'SGD',
    'SG',
    receivableContext
  );
  assert.equal(halfRecUnderstanding.followUpAnalysis?.targetCriteria?.nature, 'RECEIVABLE');

  const halfRecDelta = calculateAccountingDelta(
    receivableContext,
    { ...halfRecUnderstanding.followUpAnalysis, explanation: 'We settled half last month.' },
    'SGD'
  );
  assert.ok(halfRecDelta);
  assert.equal(halfRecDelta.amount, 150.01);
  assert.equal(halfRecDelta.balanceUpdates[0].resultingBalance, 150);
  assert.deepEqual(
    halfRecDelta.journalLines.map(l => [l.accountName, l.category, l.debit, l.credit]),
    [
      ['Cash at Bank (Current Account)', 'ASSET', 150.01, 0],
      ['Trade Receivables', 'ASSET', 0, 150.01]
    ]
  );

  // 3. Full remaining settlement ("The customer has paid the remaining balance.")
  const fullRecUnderstanding = defaultTransactionUnderstandingService.understandTransactionSync(
    'The customer has paid the remaining balance.',
    'SGD',
    'SG',
    receivableContext
  );
  assert.equal(fullRecUnderstanding.followUpAnalysis?.eventType, 'settlement');
  assert.equal(fullRecUnderstanding.followUpAnalysis?.settlementAmount, undefined);

  const fullRecDelta = calculateAccountingDelta(receivableContext, fullRecUnderstanding.followUpAnalysis, 'SGD');
  assert.ok(fullRecDelta);
  assert.equal(fullRecDelta.eventType, 'settlement');
  assert.equal(fullRecDelta.amount, 300.01);
  assert.equal(fullRecDelta.balanceUpdates[0].resultingBalance, 0);

  // 4. Mixed open balances (PAYABLE + RECEIVABLE) with omitted nature -> null (never guess)
  const mixedContext = {
    outstandingBalances: [...payableContext.outstandingBalances, ...receivableContext.outstandingBalances],
    actualEvents: [],
    events: [],
    priorJournals: [],
    recognizedEquityTotal: 0
  };
  assert.equal(
    calculateAccountingDelta(
      mixedContext,
      { eventType: 'settlement', isFollowUp: true, explanation: 'We settled half last month.' },
      'SGD'
    ),
    null
  );

  // 5. Overpayment (> remaining) -> null
  assert.equal(
    calculateAccountingDelta(
      payableContext,
      {
        eventType: 'settlement',
        isFollowUp: true,
        settlementAmount: 100.02,
        targetTransactionId: 'tx-ap-odd',
        targetCriteria: { counterpartyRole: 'supplier', nature: 'PAYABLE', transactionId: 'tx-ap-odd' }
      },
      'SGD'
    ),
    null
  );
});

await test('1f. Financial statement impact follow-up runs with zero LLM calls and separates committed vs proposed', async () => {
  const fsQuery = 'Can you show me the impact on the financial statements?';
  let fetchCount = 0;

  await withMockedFetch(async () => {
    fetchCount += 1;
    throw new Error('FS impact follow-up must not call fetch');
  }, async () => {
    // 1. Empty state responds cleanly without fabricating numbers
    const emptyRes = await processAccountingQuery(fsQuery, null, 'SFRS_I', geminiSettings);
    assert.equal(fetchCount, 0);
    assert.equal(emptyRes.displayFullAnswer, true);
    assert.match(emptyRes.messageText, /no posted or proposed journal entries/i);
    assert.deepEqual(emptyRes.scenarioState.directGroups, []);

    // 2. Committed + Proposed state separates sections and does not mutate committed history
    const committedGroup = {
      id: 'grp-committed-1',
      transactionId: 'tx-committed-1',
      eventDate: '01/11/2026',
      title: 'Equipment Purchase',
      summary: 'Bought equipment SGD 1,000 by bank',
      lines: [
        { id: 'c1', accountCode: '1500', accountName: 'Equipment', category: 'ASSET', debit: 1000, credit: 0, lineExplanation: 'Equipment' },
        { id: 'c2', accountCode: '1010', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 1000, lineExplanation: 'Bank' }
      ],
      totalDebit: 1000,
      totalCredit: 1000,
      isBalanced: true,
      citations: [],
      rationalePoints: [],
      authorityStatus: 'DETERMINISTIC'
    };

    const proposedGroup = {
      id: 'grp-proposed-1',
      eventDate: '02/11/2026',
      title: 'Proposed Stationery Expense',
      summary: 'Draft expense SGD 250',
      lines: [
        { id: 'p1', accountCode: '5010', accountName: 'Stationery Expense', category: 'EXPENSE', debit: 250, credit: 0, lineExplanation: 'Expense' },
        { id: 'p2', accountCode: '1010', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 250, lineExplanation: 'Bank' }
      ],
      totalDebit: 250,
      totalCredit: 250,
      isBalanced: true,
      isHypothetical: true,
      citations: [],
      rationalePoints: [],
      authorityStatus: 'AI_PROPOSED'
    };

    const committedEvent = {
      id: 'evt-committed-1',
      transactionId: 'tx-committed-1',
      type: 'initial_transaction',
      description: 'Equipment Purchase',
      amount: 1000,
      currency: 'SGD',
      affectedAccounts: ['Equipment', 'Cash at Bank'],
      journalLines: committedGroup.lines,
      eventDate: '01/11/2026',
      isHypothetical: false
    };

    const activeState = {
      scenarioType: 'UNIVERSAL',
      rawQuery: 'Bought equipment SGD 1,000 by bank.',
      transactionTitle: 'Equipment Purchase',
      functionalCurrency: 'SGD',
      transactionCurrency: 'SGD',
      isComplete: true,
      missingFields: [],
      directGroups: [committedGroup],
      committedDirectGroups: [committedGroup],
      projectedGroups: [proposedGroup],
      actualEvents: [committedEvent]
    };

    const snapshotCommitted = JSON.stringify(activeState.committedDirectGroups);
    const snapshotEvents = JSON.stringify(activeState.actualEvents);

    const fsRes = await processAccountingQuery(fsQuery, activeState, 'SFRS_I', geminiSettings);
    assert.equal(fetchCount, 0);
    assert.equal(fsRes.displayFullAnswer, true);
    assert.match(fsRes.messageText, /### Committed Balance Impact/);
    assert.match(fsRes.messageText, /Equipment \(ASSET\): Dr SGD 1,000\.00/);
    assert.match(fsRes.messageText, /### Proposed \/ Uncommitted Entries/);
    assert.match(fsRes.messageText, /Stationery Expense \(EXPENSE\): Dr SGD 250\.00/);
    assert.equal(JSON.stringify(fsRes.scenarioState.committedDirectGroups), snapshotCommitted);
    assert.equal(JSON.stringify(fsRes.scenarioState.actualEvents), snapshotEvents);
    assert.equal(JSON.stringify(activeState.committedDirectGroups), snapshotCommitted);
    assert.equal(JSON.stringify(activeState.actualEvents), snapshotEvents);
  });
});

await test('1g. Clean reset directive triggers NEW relation and startsNewAccountingScenario', () => {
  const prior = {
    scenarioType: 'BASIC_BOOKKEEPING',
    rawQuery: 'Paid SGD 500 by bank for stationery.',
    transactionTitle: 'Stationery Expense',
    functionalCurrency: 'SGD',
    transactionCurrency: 'SGD',
    amount: 500,
    isComplete: true,
    missingFields: []
  };

  const resetQuery = 'Forget that transaction, this is a new company.';
  assert.equal(assessConversationRelation(resetQuery, prior, prior), 'NEW');
  assert.equal(startsNewAccountingScenario(resetQuery, prior), true);
});

// ============================================================================
// 2. Provider Resilience & API Call-Count Controls (Mocked fetch ONLY)
// ============================================================================

await test('Groq honours Retry-After once, shares long cooldowns and cancels pending waits', async () => {
  const {fetchGroq} = await import('../../src/services/groqQuota.ts');
  const request = (budget, signal = new AbortController().signal) =>
    fetchGroq('https://api.groq.com/openai/v1/chat/completions', {signal}, budget, true);
  const limit = seconds => new Response(null, {status:429, headers:{'Retry-After':seconds}});
  const starts = [];
  await withMockedFetch(async () => {
    starts.push(performance.now());
    return starts.length === 1 ? limit('0.025') : Response.json({ok:true});
  }, async () => {
    assert.equal((await request(5000)).status,200);
    assert.equal(starts.length,2);
    assert.ok(starts[1]-starts[0] >= 24);
  });
  let calls = 0;
  await withMockedFetch(async () => { calls++; return limit('30'); }, async () => {
    assert.equal((await request(4000)).status,429);
    assert.equal((await request(4000)).status,429);
    const controller = new AbortController();
    const waiting = request(45000,controller.signal);
    controller.abort();
    await assert.rejects(waiting,{name:'AbortError'});
    assert.equal(calls,1);
  });
  for (const status of [200,429]) {
    let count=0;
    await withMockedFetch(async () => {
      count++;
      return new Response(null,{status,headers:{'x-ratelimit-remaining-tokens':'0',
        'x-ratelimit-reset-tokens':'1m2.5s','retry-after':'0.01'}});
    },async()=>{
      assert.equal((await request(3000)).status,status);
      assert.equal((await request(3000)).status,429);
      assert.equal(count,1);
    });
  }
  let repeated = 0;
  await withMockedFetch(async () => { repeated++; return limit('0.01'); }, async () => {
    assert.equal((await request(5000)).status,429);
    assert.equal(repeated,2);
  });
});

await test('2a. Groq 429 fast-stop makes exactly 1 HTTP call and throws redacted error', async () => {
  let groqCalls = 0;
  const prebuiltContext = {
    classification: classifyQuestion('Paid SGD 250 by bank for stationery.'),
    userFacts: [],
    missingFacts: [],
    assumptions: [],
    primaryEvidence: [],
    officialGuidance: [],
    curatedSummaries: [],
    applicationRules: [],
    currentInformationRequired: false
  };

  await withMockedFetch(async (url) => {
    groqCalls += 1;
    assert.equal(String(url), `${FREE_PROVIDER_OPTIONS.groq.baseUrl}/chat/completions`);
    return new Response(`rate-limit ${SENSITIVE_BODY_TEXT} ${SYNTHETIC_GROQ_KEY}`, { status: 429 });
  }, async () => {
    await assert.rejects(
      () => callStandardOpenAI(
        'Paid SGD 250 by bank for stationery.',
        null,
        'SFRS_I',
        groqSettings.openai,
        [],
        prebuiltContext,
        undefined,
        undefined,
        undefined,
        groqSettings
      ),
      error => {
        assert.match(error.message, /^Groq request failed with HTTP 429\. The provider response was withheld for security\.$/);
        assert.equal(error.message.includes(SENSITIVE_BODY_TEXT), false);
        assert.equal(error.message.includes(SYNTHETIC_GROQ_KEY), false);
        return true;
      }
    );
  });

  assert.equal(groqCalls, 1);
});

await test('2b. executeStructuredLlmCall transient 503 recovery vs 401/403/404 fast-stop', async () => {
  // Groq 503 -> 200 with retryTransientFailures: true makes 2 calls and recovers cleanly
  let groqTransientCalls = 0;
  await withMockedFetch(async () => {
    groqTransientCalls += 1;
    if (groqTransientCalls === 1) {
      return new Response(`temporary overload ${SENSITIVE_BODY_TEXT}`, { status: 503 });
    }
    return Response.json({ choices: [{ message: { content: '{"ok":true}' } }] });
  }, async () => {
    const out = await executeStructuredLlmCall('hello', 'system', groqSettings, {
      retryTransientFailures: true
    });
    assert.equal(out, '{"ok":true}');
  });
  assert.equal(groqTransientCalls, 2);

  // Permanent 401 / 403 / 404 errors make exactly 1 call and throw safe redacted error
  for (const status of [401, 403, 404]) {
    let groqAuthCalls = 0;
    await withMockedFetch(async () => {
      groqAuthCalls += 1;
      return new Response(`${SENSITIVE_BODY_TEXT} ${SYNTHETIC_GROQ_KEY}`, { status });
    }, async () => {
      await assert.rejects(
        () => executeStructuredLlmCall('hello', 'system', groqSettings, { retryTransientFailures: true }),
        error => {
          assert.equal(error.message, `Groq request failed with HTTP ${status}. The provider response was withheld for security.`);
          assert.equal(error.message.includes(SENSITIVE_BODY_TEXT), false);
          assert.equal(error.message.includes(SYNTHETIC_GROQ_KEY), false);
          return true;
        }
      );
    });
    assert.equal(groqAuthCalls, 1);

    let geminiAuthCalls = 0;
    await withMockedFetch(async () => {
      geminiAuthCalls += 1;
      return new Response(`${SENSITIVE_BODY_TEXT} ${SYNTHETIC_GEMINI_KEY}`, { status });
    }, async () => {
      await assert.rejects(
        () => executeStructuredLlmCall('hello', 'system', geminiSettings, { retryGeminiTransientFailures: true }),
        error => {
          assert.equal(error.message, `Gemini API request failed with HTTP ${status}. The provider response was withheld for security.`);
          assert.equal(error.message.includes(SENSITIVE_BODY_TEXT), false);
          assert.equal(error.message.includes(SYNTHETIC_GEMINI_KEY), false);
          return true;
        }
      );
    });
    assert.equal(geminiAuthCalls, 1);
  }

  // Gemini 429 -> 200 with retryGeminiTransientFailures: true makes 2 calls and recovers
  let gemini429Calls = 0;
  await withMockedFetch(async () => {
    gemini429Calls += 1;
    if (gemini429Calls === 1) return new Response('rate limited', { status: 429 });
    return Response.json({ candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }] });
  }, async () => {
    const out = await executeStructuredLlmCall('hello', 'system', geminiSettings, {
      retryGeminiTransientFailures: true
    });
    assert.equal(out, '{"ok":true}');
  });
  assert.equal(gemini429Calls, 2);
});

await test('2c. 502/503/504 bounded retry (2 calls) & malformed JSON INVALID_RESPONSE redaction', async () => {
  const prebuiltContext = {
    classification: classifyQuestion('Paid SGD 250 by bank for stationery.'),
    userFacts: [],
    missingFacts: [],
    assumptions: [],
    primaryEvidence: [],
    officialGuidance: [],
    curatedSummaries: [],
    applicationRules: [],
    currentInformationRequired: false
  };

  // callStandardOpenAI single bounded retry on 502 / 503 / 504 (2 total calls when exhausted)
  for (const status of [502, 503, 504]) {
    let calls = 0;
    await withMockedFetch(async () => {
      calls += 1;
      return new Response(SENSITIVE_BODY_TEXT, { status });
    }, async () => {
      await assert.rejects(
        () => callStandardOpenAI(
          'Paid SGD 250 by bank for stationery.',
          null,
          'SFRS_I',
          groqSettings.openai,
          [],
          prebuiltContext,
          undefined,
          undefined,
          undefined,
          groqSettings
        ),
        error => {
          assert.equal(error.message, `Groq request failed with HTTP ${status}. The provider response was withheld for security.`);
          assert.equal(error.message.includes(SENSITIVE_BODY_TEXT), false);
          return true;
        }
      );
    });
    assert.equal(calls, 2, `callStandardOpenAI must perform single bounded retry (2 calls) for HTTP ${status}`);
  }

  // executeStructuredLlmCall single bounded retry on 502/504
  for (const status of [502, 504]) {
    let calls = 0;
    await withMockedFetch(async () => {
      calls += 1;
      return new Response(SENSITIVE_BODY_TEXT, { status });
    }, async () => {
      await assert.rejects(
        () => executeStructuredLlmCall('hello', 'system', groqSettings, { retryTransientFailures: true }),
        error => {
          assert.equal(error.message, `Groq request failed with HTTP ${status}. The provider response was withheld for security.`);
          return true;
        }
      );
    });
    assert.equal(calls, 2, `executeStructuredLlmCall must perform 2 total calls for HTTP ${status}`);
  }

  // Malformed JSON returns INVALID_RESPONSE without leaking raw body
  await withMockedFetch(async () => new Response(`{not-valid-json ${SENSITIVE_BODY_TEXT}`, { status: 200 }), async () => {
    await assert.rejects(
      () => executeStructuredLlmCall('hello', 'system', groqSettings),
      error => {
        assert.match(error.message, /INVALID_RESPONSE/);
        assert.equal(error.message.includes(SENSITIVE_BODY_TEXT), false);
        return true;
      }
    );

    await assert.rejects(
      () => callStandardOpenAI(
        'Paid SGD 250 by bank for stationery.',
        null,
        'SFRS_I',
        groqSettings.openai,
        [],
        prebuiltContext,
        undefined,
        undefined,
        undefined,
        groqSettings
      ),
      error => {
        assert.match(error.message, /INVALID_RESPONSE/);
        assert.equal(error.message.includes(SENSITIVE_BODY_TEXT), false);
        return true;
      }
    );
  });
});

await test('2d. Offline PAYMENT_DRAFT vs live Gemini/Groq AI answer distinction', async () => {
  const query = 'Paid SGD 250 by bank for routine repairs. Prepare the journal entry in SGD.';

  // Offline: PAYMENT_DRAFT + CONDITIONAL, zero fetch
  await withMockedFetch(async () => {
    throw new Error('Offline path must not fetch');
  }, async () => {
    const offlineRes = await processAccountingQuery(query, null, 'SFRS_I', undefined);
    assert.equal(offlineRes.answerPath, 'PAYMENT_DRAFT');
    assert.equal(offlineRes.scenarioState.authorityStatus, 'CONDITIONAL');
  });

  const interpretation = {
    schemaVersion: 2,
    jurisdiction: ['Singapore'],
    authorityCandidates: ['ACCOUNTING_STANDARDS'],
    contextualAuthorities: [],
    domain: 'ACCOUNTING',
    population: 'COMPANY',
    primarySubject: 'Routine repairs expense',
    concepts: [{ concept: 'Routine repairs expense', role: 'PRIMARY' }],
    requestedOperation: 'PREPARE_JOURNAL',
    factsExplicitlyProvided: ['Paid SGD 250 by bank for routine repairs'],
    confidence: 0.98,
    issues: [{
      subject: 'Routine repairs expense',
      population: 'COMPANY',
      domain: 'ACCOUNTING',
      governingAuthorities: ['ACCOUNTING_STANDARDS'],
      contextualAuthorities: [],
      operation: 'PREPARE_JOURNAL',
      mappedTopicIds: [],
      evidenceRequirement: 'CASE_FACTS',
      confidence: 0.98
    }]
  };

  const journalDecision = {
    transactionNature: 'Repairs and Maintenance Payment',
    treatment: 'Recognise routine repairs expense upon payment from bank under SFRS(I) 1-1.',
    requiredAccounts: [
      { accountName: 'Repairs and Maintenance', category: 'EXPENSE', debitCredit: 'DEBIT', rationale: 'Routine repairs expense' },
      { accountName: 'Cash at Bank', category: 'ASSET', debitCredit: 'CREDIT', rationale: 'Bank outflow' }
    ]
  };

  // Mocked Live Gemini
  await withMockedFetch(async (url, init) => {
    const bodyText = String(init?.body || '');
    const isInterpret = bodyText.includes('Interpret this question:');
    const payload = isInterpret ? interpretation : journalDecision;
    const geminiData = { candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }] };
    return String(url).includes('streamGenerateContent')
      ? new Response(`data: ${JSON.stringify(geminiData)}\n\n`)
      : Response.json(geminiData);
  }, async () => {
    const liveGemini = await processAccountingQuery(query, null, 'SFRS_I', geminiSettings);
    assert.notEqual(liveGemini.answerPath, 'PAYMENT_DRAFT');
    assert.notEqual(liveGemini.scenarioState.scenarioType, 'PAYMENT_DRAFT');
    assert.equal(liveGemini.providerStatus, 'SUCCEEDED');
    assert.equal(liveGemini.scenarioState.directGroups.length, 1);
    assert.equal(liveGemini.scenarioState.directGroups[0].isBalanced, true);
    assert.equal(liveGemini.scenarioState.directGroups[0].totalDebit, 250);
  });

  // Mocked Live Groq
  await withMockedFetch(async (_url, init) => {
    const bodyText = String(init?.body || '');
    const isInterpret = bodyText.includes('Interpret this question:');
    const payload = isInterpret ? interpretation : journalDecision;
    return Response.json({ choices: [{ message: { content: JSON.stringify(payload) } }] });
  }, async () => {
    const liveGroq = await processAccountingQuery(query, null, 'SFRS_I', groqSettings);
    assert.notEqual(liveGroq.answerPath, 'PAYMENT_DRAFT');
    assert.notEqual(liveGroq.scenarioState.scenarioType, 'PAYMENT_DRAFT');
    assert.equal(liveGroq.providerStatus, 'SUCCEEDED');
    assert.equal(liveGroq.scenarioState.directGroups.length, 1);
    assert.equal(liveGroq.scenarioState.directGroups[0].isBalanced, true);
    assert.equal(liveGroq.scenarioState.directGroups[0].totalDebit, 250);
  });
});

await test('2e. Eliminated redundant LLM call during buildGroundedReasoningContext on fresh accounting journal', async () => {
  const query = 'Paid SGD 250 by bank for stationery.';
  let groundingFetchCalls = 0;

  const questionUnderstanding = {
    mode: 'PROVIDER',
    assessmentStatus: 'PASSED',
    interpretation: {
      schemaVersion: 2,
      jurisdiction: ['Singapore'],
      authorityCandidates: ['ACCOUNTING_STANDARDS'],
      contextualAuthorities: [],
      domain: 'ACCOUNTING',
      population: 'COMPANY',
      primarySubject: 'Stationery expense',
      concepts: [{ concept: 'Stationery expense', role: 'PRIMARY' }],
      requestedOperation: 'PREPARE_JOURNAL',
      factsExplicitlyProvided: ['Paid SGD 250 by bank for stationery'],
      confidence: 0.99,
      issues: [{
        subject: 'Stationery expense',
        population: 'COMPANY',
        domain: 'ACCOUNTING',
        governingAuthorities: ['ACCOUNTING_STANDARDS'],
        contextualAuthorities: [],
        operation: 'PREPARE_JOURNAL',
        mappedTopicIds: [],
        evidenceRequirement: 'CASE_FACTS',
        confidence: 0.99
      }]
    }
  };

  await withMockedFetch(async () => {
    groundingFetchCalls += 1;
    throw new Error('Redundant LLM call during buildGroundedReasoningContext');
  }, async () => {
    const ctx = await buildGroundedReasoningContext(query, null, undefined, geminiSettings, {
      journalRequested: true,
      questionUnderstanding
    });
    assert.ok(ctx);
    assert.equal(ctx.semanticUnderstanding?.amount, 250);
    assert.equal(ctx.semanticUnderstanding?.currency?.value, 'SGD');
  });

  assert.equal(groundingFetchCalls, 0, 'buildGroundedReasoningContext must make 0 fetch requests on fresh journal');
});

console.log(`PASS: ${passedTests} conversational accounting intelligence & provider resilience tests passed.`);
