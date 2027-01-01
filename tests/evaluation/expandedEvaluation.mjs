import { pacedFetch } from './providerPacing.mjs';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import journalCases from './journalCases.mjs';
import adviceCases from './adviceCases.mjs';
import { processAccountingQuery } from '../../src/services/geminiService.ts';
import { calculateDoubleEntries } from '../../src/engine/accountingEngine.ts';
import {
  compileJournalPlan,
  describeJournalPlan,
  journalEventProvenance
} from '../../src/engine/journalPlan.ts';
import {
  applyFactAmendments,
  buildAmendedQuery,
  resolveFactAmendment
} from '../../src/services/factAmendmentService.ts';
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
import { updateCommittedJournalScenario } from '../../src/services/committedJournal.ts';
import { classifyQuestion } from '../../src/classification/questionClassifier.ts';
import { defaultTransactionUnderstandingService } from '../../src/services/transactionUnderstandingService.ts';
import { validateJournalGroups } from '../../src/verification/journalIntegrity.ts';
import { executeStructuredLlmCall } from '../../src/services/aiTransport.ts';
import { callStandardOpenAI } from '../../src/services/azureOpenAiService.ts';
import { buildGroundedReasoningContext } from '../../src/services/groundingContextBuilder.ts';
import { DEFAULT_PROVIDER_SETTINGS, FREE_PROVIDER_OPTIONS } from '../../src/types/provider.ts';

async function withMockedFetch(fetchImpl, run) {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try {
    return await run();
  } finally {
    globalThis.fetch = previousFetch;
  }
}

// ============================================================================
// Section 1: offlineBenchmark100 (unmodified journalCases.mjs + adviceCases.mjs)
// ============================================================================
async function runOfflineBenchmark100() {
  const cases = [...journalCases, ...adviceCases];
  assert.equal(new Set(cases.map(c => c.id)).size, 100);
  assert.equal(cases.length, 100);

  const results = [];
  await withMockedFetch(async () => new Response('', { status: 404 }), async () => {
    for (const c of cases) {
      const row = { id: c.id, query: c.query };
      try {
        const diagnostics = {
          onGroundedContext(context) {
            row.intent = context.classification.intent;
            row.evidence = context.evidenceQuality?.status;
          },
          onAuthorityWorkstreams(plan) {
            row.authorities = plan.workstreams.map(stream => stream.authority);
          }
        };
        const response = await processAccountingQuery(
          c.query,
          null,
          'SFRS_I',
          undefined,
          undefined,
          [],
          undefined,
          diagnostics
        );
        const { messageText, scenarioState } = response;
        row.path = response.answerPath;
        row.intent ??= scenarioState.queryIntent;
        row.clarifications = response.clarifications?.length || 0;
        if (c.lines) {
          const groups = calculateDoubleEntries(scenarioState, 'SFRS_I').groups;
          const actual = groups.flatMap(g => g.lines.map(l => [l.category, l.debit, l.credit]));
          const sorted = lines => lines.map(line => JSON.stringify(line)).sort();
          Object.assign(row, {
            expected: c.lines,
            actual,
            events: groups.length,
            pass: groups.every(g => g.isBalanced) && JSON.stringify(sorted(c.lines)) === JSON.stringify(sorted(actual))
          });
        } else {
          const missing = c.expect.filter(re => !re.test(messageText)).map(String);
          Object.assign(row, {
            missing,
            pass: !missing.length,
            excerpt: messageText.slice(0, 250)
          });
        }
      } catch (e) {
        Object.assign(row, { pass: false, error: e instanceof Error ? e.message : String(e) });
      }
      if (!row.pass) {
        row.failure = row.error
          ? 'exception'
          : row.clarifications
            ? 'clarification'
            : row.events === 0
              ? 'no journal'
              : row.events
                ? 'posting mismatch'
                : row.evidence === 'INSUFFICIENT'
                  ? 'insufficient evidence'
                  : 'missing answer markers';
      }
      results.push(row);
    }
  });

  const journalRows = results.filter(row => journalCases.some(c => c.id === row.id));
  const adviceRows = results.filter(row => adviceCases.some(c => c.id === row.id));

  const paired = new Map();
  for (const row of results) {
    const id = row.id.replace(/-[12]$/, '');
    paired.set(id, [...(paired.get(id) || []), row]);
  }
  assert.equal(paired.size, 50);
  const pairs = [...paired.values()];
  assert.ok(pairs.every(pair => pair.length === 2));

  const failedChecks = Object.fromEntries(
    Object.entries(Object.groupBy(results.filter(row => !row.pass), row => row.failure))
      .map(([reason, rows]) => [reason, rows.length])
  );

  return {
    journal: {
      passed: journalRows.filter(r => r.pass).length,
      total: journalRows.length,
      errors: journalRows.filter(r => r.error).length
    },
    advice: {
      passed: adviceRows.filter(r => r.pass).length,
      total: adviceRows.length,
      errors: adviceRows.filter(r => r.error).length
    },
    total: {
      passed: results.filter(r => r.pass).length,
      total: results.length
    },
    bothPhrasingsPassed: pairs.filter(pair => pair.every(r => r.pass)).length,
    onePhrasingPassed: pairs.filter(([a, b]) => a.pass !== b.pass).length,
    failedChecks
  };
}

// ============================================================================
// Section 2: unseenAndAdversarial (>= 20 unseen & adversarial cases)
// ============================================================================
async function runUnseenAndAdversarial() {
  const bank = { name: 'Cash at Bank', category: 'ASSET' };
  const ar = { name: 'Trade Receivables', category: 'ASSET' };
  const ap = { name: 'Trade Payables', category: 'LIABILITY' };
  const salesRevenue = { name: 'Sales Revenue', category: 'REVENUE' };
  const inputGst = { name: 'Input GST Receivable', category: 'ASSET' };
  const equipment = { name: 'Equipment', category: 'ASSET' };
  const accumDepEquip = { name: 'Accumulated Depreciation - Equipment', category: 'ASSET' };
  const depExpense = { name: 'Depreciation Expense', category: 'EXPENSE' };
  const compile = (events, options) => compileJournalPlan(events, events.map(e => e.source).join(' '), options);

  const specs = [
    // --- Multi-event compileJournalPlan V2 scenarios ---
    {
      id: 'v2-supplier-odd-cents-sequence',
      category: 'multi-event-v2',
      critical: true,
      async run() {
        const groups = compile([
          {
            source: 'Received supplier invoice for SGD 205.03 for courier services on credit.',
            title: 'Supplier Invoice',
            debit: { name: 'Courier Expense', category: 'EXPENSE' },
            credit: ap
          },
          {
            source: 'Paid half of the balance by bank.',
            title: 'Half Settlement',
            debit: ap,
            credit: bank,
            clears: 1,
            settlementBasis: 'FRACTION',
            fraction: { numerator: 1, denominator: 2 }
          },
          {
            source: 'Settled the remaining balance in full by bank.',
            title: 'Final Settlement',
            debit: ap,
            credit: bank,
            clears: 1,
            settlementBasis: 'FULL_REMAINING'
          }
        ]);
        assert.ok(groups && groups.length === 3);
        assert.deepEqual(groups.map(g => g.totalDebit), [205.03, 102.52, 102.51]);
        assert.equal(groups[1].lines[0].category, 'LIABILITY');
        assert.equal(groups[1].lines[0].debit, 102.52);
        assert.equal(groups[1].lines[1].category, 'ASSET');
        assert.equal(groups[1].lines[1].credit, 102.52);
        assert.match(describeJournalPlan(groups), /Remaining on entry 1 after this payment: SGD 102\.51/);
        assert.match(describeJournalPlan(groups), /Remaining on entry 1 after this payment: SGD 0\.00/);
        return 'Exact integer-cent 205.03 -> 102.52 + 102.51 verified';
      }
    },
    {
      id: 'v2-fx-payable-loss-and-receivable-gain',
      category: 'multi-event-v2',
      critical: true,
      async run() {
        const payableGroups = compile([
          {
            source: 'Bought spare parts for USD 2,000 on credit at spot rate 1.32.',
            title: 'USD Spare Parts Purchase',
            debit: { name: 'Inventory', category: 'ASSET' },
            credit: ap,
            fx: { currency: 'USD', spotRate: 1.32 }
          },
          {
            source: 'Settled supplier in full by bank at spot rate 1.36.',
            title: 'USD Payable Settlement',
            debit: ap,
            credit: bank,
            clears: 1,
            settlementBasis: 'FULL_REMAINING',
            fx: { currency: 'USD', spotRate: 1.36 }
          }
        ]);
        assert.ok(payableGroups && payableGroups.length === 2);
        assert.deepEqual(
          payableGroups[1].lines.map(l => [l.accountName, l.category, l.debit, l.credit]),
          [
            ['Trade Payables', 'LIABILITY', 2640, 0],
            ['Foreign Exchange Loss', 'EXPENSE', 80, 0],
            ['Cash at Bank', 'ASSET', 0, 2720]
          ]
        );

        const recGroups = compile([
          {
            source: 'Sold consulting services on credit for USD 2,000 at spot rate 1.31.',
            title: 'USD Consulting Sale',
            debit: ar,
            credit: salesRevenue,
            fx: { currency: 'USD', spotRate: 1.31 }
          },
          {
            source: 'Collected customer payment in full by bank at spot rate 1.35.',
            title: 'USD Receivable Collection',
            debit: bank,
            credit: ar,
            clears: 1,
            settlementBasis: 'FULL_REMAINING',
            fx: { currency: 'USD', spotRate: 1.35 }
          }
        ]);
        assert.ok(recGroups && recGroups.length === 2);
        assert.deepEqual(
          recGroups[1].lines.map(l => [l.accountName, l.category, l.debit, l.credit]),
          [
            ['Cash at Bank', 'ASSET', 2700, 0],
            ['Foreign Exchange Gain', 'REVENUE', 0, 80],
            ['Trade Receivables', 'ASSET', 0, 2620]
          ]
        );
        return 'FX loss SGD 80.00 and FX gain SGD 80.00 verified';
      }
    },
    {
      id: 'v2-gst-net-vs-gross-depreciation-base',
      category: 'multi-event-v2',
      critical: true,
      async run() {
        const groups = compile([
          {
            source: 'Bought equipment for SGD 12,000 excluding 9% GST on credit with useful life of 24 months.',
            title: 'Equipment Purchase with 9% GST',
            debit: equipment,
            credit: ap,
            gst: { ratePercent: 9, basis: 'EXCLUSIVE', taxAccount: inputGst }
          },
          {
            source: 'Recorded 1 month depreciation.',
            title: 'Monthly Equipment Depreciation',
            debit: depExpense,
            credit: accumDepEquip,
            allocation: { basis: 'STRAIGHT_LINE', totalPeriods: 24, elapsedPeriods: 1, periodUnit: 'MONTH', basisEvent: 1 }
          },
          {
            source: 'Settled supplier payable in full by bank.',
            title: 'Equipment Payable Settlement',
            debit: ap,
            credit: bank,
            clears: 1,
            settlementBasis: 'FULL_REMAINING'
          }
        ]);
        assert.ok(groups && groups.length === 3);
        assert.equal(groups[0].totalDebit, 13080);
        // Depreciation base is net 12,000 / 24 = 500, NOT gross 13,080 / 24 = 545
        assert.equal(groups[1].totalDebit, 500);
        assert.equal(groups[2].totalDebit, 13080);
        return 'Net depreciation SGD 500.00 vs gross AP SGD 13,080.00 verified';
      }
    },
    {
      id: 'v2-director-paid-prepaid-cycle',
      category: 'multi-event-v2',
      critical: false,
      async run() {
        const prepaid = { name: 'Prepaid Software Subscription', category: 'ASSET' };
        const expense = { name: 'Software Expense', category: 'EXPENSE' };
        const dueToDirector = { name: 'Amount Due to Director', category: 'LIABILITY' };
        const groups = compile([
          {
            source: 'Director paid SGD 6,000 personally for a 12-month annual software subscription.',
            title: 'Annual Software Paid by Director',
            debit: prepaid,
            credit: dueToDirector
          },
          {
            source: 'Recognised 1 month of software expense.',
            title: 'Monthly Software Amortisation',
            debit: expense,
            credit: prepaid,
            allocation: { basis: 'STRAIGHT_LINE', totalPeriods: 12, elapsedPeriods: 1, periodUnit: 'MONTH', basisEvent: 1 }
          },
          {
            source: 'Reimbursed the director in full by bank.',
            title: 'Director Reimbursement',
            debit: dueToDirector,
            credit: bank,
            clears: 1,
            settlementBasis: 'FULL_REMAINING'
          }
        ]);
        assert.ok(groups && groups.length === 3);
        assert.deepEqual(groups.map(g => g.totalDebit), [6000, 500, 6000]);
        assert.match(describeJournalPlan(groups), /Remaining on entry 1 after this payment: SGD 0\.00/);
        return 'Director-paid prepaid cycle [6000, 500, 6000] verified';
      }
    },
    {
      id: 'v2-loan-compound-instalment',
      category: 'multi-event-v2',
      critical: false,
      async run() {
        const groups = compile([
          {
            source: 'Paid SGD 2,500 by bank for monthly loan instalment including SGD 275 interest.',
            title: 'Loan Instalment Payment',
            debits: [
              { name: 'Bank Loan', category: 'LIABILITY', derivedRemainder: true },
              { name: 'Interest Expense', category: 'EXPENSE', amountIndex: 1 }
            ],
            credits: [{ name: 'Cash at Bank', category: 'ASSET', amountIndex: 0 }]
          }
        ]);
        assert.ok(groups && groups.length === 1);
        assert.deepEqual(
          groups[0].lines.map(l => [l.accountName, l.category, l.debit, l.credit]),
          [
            ['Bank Loan', 'LIABILITY', 2225, 0],
            ['Interest Expense', 'EXPENSE', 275, 0],
            ['Cash at Bank', 'ASSET', 0, 2500]
          ]
        );
        return 'Compound loan instalment 2,225 principal + 275 interest verified';
      }
    },
    {
      id: 'v2-inventory-purchase-and-sale-cogs',
      category: 'multi-event-v2',
      critical: true,
      async run() {
        const inventory = { name: 'Inventory', category: 'ASSET' };
        const groups = compile([
          {
            source: 'Purchased inventory for SGD 1,800 by bank.',
            title: 'Inventory Purchase',
            debit: inventory,
            credit: bank
          },
          {
            source: 'Sold inventory for SGD 3,100 into bank with cost of goods sold SGD 1,800.',
            title: 'Inventory Sale and COGS',
            debits: [
              { name: 'Cash at Bank', category: 'ASSET', amountIndex: 0 },
              { name: 'Cost of Goods Sold', category: 'EXPENSE', amountIndex: 1 }
            ],
            credits: [
              { name: 'Sales Revenue', category: 'REVENUE', amountIndex: 0 },
              { name: 'Inventory', category: 'ASSET', amountIndex: 1 }
            ]
          }
        ]);
        assert.ok(groups && groups.length === 2);
        const impact = calculateDoubleEntries({
          scenarioType: 'UNIVERSAL',
          rawQuery: 'Inventory purchase and sale.',
          functionalCurrency: 'SGD',
          directGroups: groups,
          isComplete: true,
          missingFields: []
        }, 'SFRS_I');
        assert.equal(impact.financialImpact.pnlImpact, 1300);
        assert.equal(impact.financialImpact.totalAssetsDelta, 1300);
        assert.equal(impact.financialImpact.totalEquityDelta, 1300);
        return 'Inventory purchase + sale/COGS net profit SGD 1,300 verified';
      }
    },

    // --- Multi-turn conversational scenarios ---
    {
      id: 'conv-3.5k-fact-correction',
      category: 'conversational',
      critical: true,
      async run() {
        const base = {
          scenarioType: 'BASIC_BOOKKEEPING',
          rawQuery: 'Paid SGD 3,000 by bank for courier services.',
          transactionTitle: 'Courier Services',
          functionalCurrency: 'SGD',
          transactionCurrency: 'SGD',
          amount: 3000,
          isComplete: true,
          missingFields: []
        };
        const res = resolveFactAmendment('Actually it was $3.5k', base);
        assert.equal(res.intent, 'FACT_AMENDMENT');
        assert.equal(res.amendments?.[0]?.value, 3500);
        const amended = applyFactAmendments(base, res.amendments);
        const rebuilt = buildAmendedQuery(amended, res.amendments);
        assert.equal(rebuilt, 'Paid SGD 3500.00 by bank for courier services.');
        assert.equal(defaultTransactionUnderstandingService.extractExplicitMonetaryMentionsSync(rebuilt).length, 1);
        return '$3.5k correction replaced in-place cleanly';
      }
    },
    {
      id: 'conv-counterfactual-non-corruption',
      category: 'conversational',
      critical: true,
      async run() {
        const committedGroup = {
          id: 'grp-base-1',
          transactionId: 'tx-base-1',
          eventDate: '01/11/2026',
          title: 'Equipment Purchase',
          summary: 'Equipment on credit',
          lines: [
            { id: '1', accountCode: '1500', accountName: 'Equipment', category: 'ASSET', debit: 900, credit: 0, lineExplanation: 'Equip' },
            { id: '2', accountCode: '2010', accountName: 'Trade Payables', category: 'LIABILITY', debit: 0, credit: 900, lineExplanation: 'AP' }
          ],
          totalDebit: 900,
          totalCredit: 900,
          isBalanced: true,
          citations: [],
          rationalePoints: [],
          authorityStatus: 'DETERMINISTIC'
        };
        const committedEvent = {
          id: 'evt-base-1',
          transactionId: 'tx-base-1',
          type: 'initial_transaction',
          description: 'Equipment Purchase',
          amount: 900,
          currency: 'SGD',
          affectedAccounts: ['Equipment', 'Trade Payables'],
          journalLines: committedGroup.lines,
          eventDate: '01/11/2026',
          isHypothetical: false
        };
        const prior = {
          scenarioType: 'UNIVERSAL',
          rawQuery: 'Bought equipment SGD 900 on credit.',
          transactionTitle: 'Equipment Purchase',
          functionalCurrency: 'SGD',
          transactionCurrency: 'SGD',
          amount: 900,
          isComplete: true,
          missingFields: [],
          directGroups: [committedGroup],
          committedDirectGroups: [committedGroup],
          actualEvents: [committedEvent]
        };
        const query = 'What if the director paid instead?';
        const followUp = {
          eventType: 'settlement',
          isFollowUp: true,
          isHypothetical: true,
          targetTransactionId: 'tx-base-1',
          targetCriteria: { counterpartyRole: 'supplier', nature: 'PAYABLE', transactionId: 'tx-base-1' },
          settlementAmount: 900,
          explanation: query
        };
        const assembled = assembleDeterministicResponse(
          { transactionNature: 'Hypothetical', treatment: 'Counterfactual' },
          prior,
          query,
          {
            classification: classifyQuestion(query),
            userFacts: [],
            missingFacts: [],
            assumptions: [],
            primaryEvidence: [],
            officialGuidance: [],
            curatedSummaries: [],
            applicationRules: [],
            currentInformationRequired: false,
            semanticUnderstanding: {
              ...defaultTransactionUnderstandingService.understandTransactionSync(query, 'SGD', 'SG', extractAccountingContext(prior)),
              isHypothetical: true,
              followUpAnalysis: followUp
            }
          },
          null,
          'SFRS_I'
        );
        assert.equal(assembled.scenarioState.committedDirectGroups.length, 1);
        assert.equal(assembled.scenarioState.actualEvents.length, 1);
        assert.equal(assembled.scenarioState.projectedGroups?.length, 1);
        assert.throws(
          () => commitAccountingEvent([committedEvent], { ...committedEvent, id: 'evt-hyp', transactionId: 'tx-hyp', isHypothetical: true }),
          /Cannot commit hypothetical event/
        );
        return 'Counterfactual isolated in projectedGroups without mutating committedDirectGroups/actualEvents';
      }
    },
    {
      id: 'conv-half-payable-receivable-and-full-remaining',
      category: 'conversational',
      critical: true,
      async run() {
        const payCtx = {
          outstandingBalances: [{
            balanceKey: '2010_supplier_tx-p1',
            accountCode: '2010',
            accountName: 'Trade Payables',
            category: 'LIABILITY',
            nature: 'PAYABLE',
            counterpartyRole: 'supplier',
            transactionId: 'tx-p1',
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
        const dPay = calculateAccountingDelta(payCtx, {
          eventType: 'partial_settlement',
          isFollowUp: true,
          targetTransactionId: 'tx-p1',
          targetCriteria: { counterpartyRole: 'supplier', nature: 'PAYABLE', transactionId: 'tx-p1' },
          explanation: 'We settled half last month.'
        }, 'SGD');
        assert.equal(dPay?.amount, 50.01);
        assert.equal(dPay?.balanceUpdates[0].resultingBalance, 50);

        const recCtx = {
          outstandingBalances: [{
            balanceKey: '1120_customer_tx-r1',
            accountCode: '1120',
            accountName: 'Trade Receivables',
            category: 'ASSET',
            nature: 'RECEIVABLE',
            counterpartyRole: 'customer',
            transactionId: 'tx-r1',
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
        const dRecHalf = calculateAccountingDelta(recCtx, {
          eventType: 'partial_settlement',
          isFollowUp: true,
          targetTransactionId: 'tx-r1',
          targetCriteria: { counterpartyRole: 'customer', nature: 'RECEIVABLE', transactionId: 'tx-r1' },
          explanation: 'We settled half last month.'
        }, 'SGD');
        assert.equal(dRecHalf?.amount, 50.01);
        assert.equal(dRecHalf?.balanceUpdates[0].resultingBalance, 50);

        const fullU = defaultTransactionUnderstandingService.understandTransactionSync(
          'The customer has paid the remaining balance.',
          'SGD',
          'SG',
          recCtx
        );
        const dRecFull = calculateAccountingDelta(recCtx, fullU.followUpAnalysis, 'SGD');
        assert.equal(dRecFull?.amount, 100.01);
        assert.equal(dRecFull?.balanceUpdates[0].resultingBalance, 0);
        return 'Exact integer-cent half payable/receivable & full remaining verified';
      }
    },
    {
      id: 'conv-fs-impact-zero-call',
      category: 'conversational',
      critical: true,
      async run() {
        let calls = 0;
        await withMockedFetch(async () => {
          calls += 1;
          throw new Error('Zero LLM calls expected for FS impact');
        }, async () => {
          const empty = await processAccountingQuery('Can you show me the impact on the financial statements?', null, 'SFRS_I');
          assert.match(empty.messageText, /no posted or proposed journal entries/i);
        });
        assert.equal(calls, 0);
        return 'FS impact follow-up executed with 0 LLM calls';
      }
    },
    {
      id: 'conv-clean-reset',
      category: 'conversational',
      critical: false,
      async run() {
        const prior = {
          scenarioType: 'BASIC_BOOKKEEPING',
          rawQuery: 'Paid SGD 200 by bank for stationery.',
          transactionTitle: 'Stationery',
          functionalCurrency: 'SGD',
          transactionCurrency: 'SGD',
          amount: 200,
          isComplete: true,
          missingFields: []
        };
        const q = 'Forget that transaction, this is a new company.';
        assert.equal(assessConversationRelation(q, prior, prior), 'NEW');
        assert.equal(startsNewAccountingScenario(q, prior), true);
        return 'Clean reset triggers NEW + startsNewAccountingScenario=true';
      }
    },

    // --- Citation validity & Option A provenance ---
    {
      id: 'prov-offline-conceptual-standards-real-records',
      category: 'provenance',
      critical: true,
      async run() {
        let llmCalls = 0;
        let res;
        await withMockedFetch(async (url) => {
          const u = String(url);
          if (/generativelanguage|openai|groq|openrouter|azure/i.test(u)) {
            llmCalls += 1;
            throw new Error('Offline conceptual reference must not call any LLM endpoint');
          }
          return new Response('', { status: 404 });
        }, async () => {
          res = await processAccountingQuery(
            'Under IFRS 9, how are equity investments classified between FVTPL and FVOCI?',
            null,
            'SFRS_I'
          );
        });
        assert.equal(llmCalls, 0);
        assert.equal(res.displayFullAnswer, true);
        assert.deepEqual(res.scenarioState.directGroups, []);
        assert.match(res.messageText, /Offline Standards Reference/i);
        assert.match(res.messageText, /SFRS\(I\)\s*9|IFRS\s*9/i);
        assert.doesNotMatch(res.messageText, /example\.com|fabricated|placeholder/i);
        return 'Offline conceptual standards reference made 0 LLM calls and returned verified local SFRS(I) 9 / IFRS 9 record only';
      }
    },
    {
      id: 'prov-iras-historical-june-2023-binds-8-percent',
      category: 'provenance',
      critical: true,
      async run() {
        let capturedRecordIds = [];
        let res;
        await withMockedFetch(async () => new Response('', { status: 404 }), async () => {
          res = await processAccountingQuery(
            'A Singapore local sale fully supplied, invoiced and paid in June 2023 was SGD 1,080 GST-inclusive. Split output tax and net.',
            null,
            'SFRS_I',
            undefined,
            undefined,
            [],
            undefined,
            {
              onGroundedContext(ctx) {
                capturedRecordIds = (ctx.evidenceQuality?.eligibleRecords || []).map(r => r.id);
              }
            }
          );
        });
        assert.ok(capturedRecordIds.includes('GST_RATE_8_PERCENT_2023'), 'Must bind GST_RATE_8_PERCENT_2023 for June 2023');
        assert.match(res.messageText, /SGD 80\.00/);
        assert.match(res.messageText, /SGD 1,000\.00/);
        assert.match(res.messageText, /8%/);
        return 'Historical June 2023 GST supply bound GST_RATE_8_PERCENT_2023 and computed SGD 80.00 / 1,000.00';
      }
    },

    // --- Hallucination & false-posting rejections ---
    {
      id: 'reject-overpayment',
      category: 'adversarial-rejection',
      critical: true,
      async run() {
        assert.equal(
          compile([
            { source: 'Billed customer SGD 500 on credit.', title: 'Invoice', debit: ar, credit: salesRevenue },
            { source: 'Received SGD 500.01 by bank.', title: 'Overpayment', debit: bank, credit: ar, clears: 1 }
          ]),
          undefined
        );
        return 'Overpayment > remaining rejected';
      }
    },
    {
      id: 'reject-unstated-amount',
      category: 'adversarial-rejection',
      critical: true,
      async run() {
        assert.equal(
          compile([
            { source: 'Paid for office stationery by bank.', title: 'Unstated Amount', debit: { name: 'Stationery Expense', category: 'EXPENSE' }, credit: bank }
          ]),
          undefined
        );
        const integrity = validateJournalGroups([
          {
            id: 'g-unstated',
            title: 'Fabricated',
            eventDate: '01/11/2026',
            summary: '',
            lines: [
              { id: '1', accountCode: '5010', accountName: 'Stationery Expense', category: 'EXPENSE', debit: 100, credit: 0, lineExplanation: '' },
              { id: '2', accountCode: '1010', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 100, lineExplanation: '' }
            ],
            totalDebit: 100,
            totalCredit: 100,
            isBalanced: true,
            citations: [],
            rationalePoints: []
          }
        ], { rawQuery: 'Paid for office stationery by bank.' });
        assert.equal(integrity.isValid, false);
        assert.ok(integrity.issues.some(i => i.code === 'UNSTATED_AMOUNT'));
        return 'Unstated monetary amount rejected by both compiler and integrity validator';
      }
    },
    {
      id: 'reject-uncorroborated-fx-rate',
      category: 'adversarial-rejection',
      critical: true,
      async run() {
        assert.equal(
          compile([
            {
              source: 'Bought inventory for USD 1,000 by bank.',
              title: 'Fabricated FX Rate',
              debit: { name: 'Inventory', category: 'ASSET' },
              credit: bank,
              fx: { currency: 'USD', spotRate: 1.35 }
            }
          ]),
          undefined
        );
        assert.equal(
          compile([
            {
              source: 'Bought inventory for USD 1,000 at spot rate 1.35 by bank.',
              title: 'Mismatched FX Rate',
              debit: { name: 'Inventory', category: 'ASSET' },
              credit: bank,
              fx: { currency: 'USD', spotRate: 1.38 }
            }
          ]),
          undefined
        );
        return 'Uncorroborated / mismatched FX rate rejected';
      }
    },
    {
      id: 'reject-uncorroborated-gst-rate',
      category: 'adversarial-rejection',
      critical: true,
      async run() {
        assert.equal(
          compile([
            {
              source: 'Bought equipment for SGD 1,000 on credit.',
              title: 'Fabricated GST',
              debit: equipment,
              credit: ap,
              gst: { ratePercent: 9, basis: 'EXCLUSIVE', taxAccount: inputGst }
            }
          ]),
          undefined
        );
        return 'Uncorroborated GST rate rejected';
      }
    },
    {
      id: 'reject-fabricated-allocation-period',
      category: 'adversarial-rejection',
      critical: true,
      async run() {
        const prepaid = { name: 'Prepaid Insurance', category: 'ASSET' };
        const insExp = { name: 'Insurance Expense', category: 'EXPENSE' };
        assert.equal(
          compile([
            { source: 'Paid SGD 1,200 for prepaid insurance by bank.', title: 'Prepaid', debit: prepaid, credit: bank },
            {
              source: 'Recognised 1 month insurance expense.',
              title: 'Fabricated Period',
              debit: insExp,
              credit: prepaid,
              allocation: { basis: 'STRAIGHT_LINE', totalPeriods: 12, elapsedPeriods: 1, periodUnit: 'MONTH', basisEvent: 1 }
            }
          ]),
          undefined
        );
        return 'Fabricated allocation period rejected';
      }
    },
    {
      id: 'reject-ambiguous-clearsPrior-and-mixed-nature',
      category: 'adversarial-rejection',
      critical: true,
      async run() {
        const ambiguousContext = {
          events: [],
          actualEvents: [],
          recognizedEquityTotal: 0,
          priorJournals: [],
          outstandingBalances: [
            {
              balanceKey: 'bal-ar-1',
              accountName: 'Trade Receivables',
              category: 'ASSET',
              nature: 'RECEIVABLE',
              transactionId: 'tx-dup',
              originalAmount: 500,
              settledAmount: 0,
              remainingAmount: 500,
              currency: 'SGD'
            },
            {
              balanceKey: 'bal-ar-2',
              accountName: 'Trade Receivables',
              category: 'ASSET',
              nature: 'RECEIVABLE',
              transactionId: 'tx-dup',
              originalAmount: 700,
              settledAmount: 0,
              remainingAmount: 700,
              currency: 'SGD'
            }
          ]
        };
        assert.equal(
          compile(
            [{ source: 'Customer settled SGD 500 by bank.', title: 'Ambiguous', debit: bank, credit: ar, clearsPrior: 'Trade Receivables' }],
            { priorContext: ambiguousContext }
          ),
          undefined
        );
        const mixedContext = {
          ...ambiguousContext,
          outstandingBalances: [
            ambiguousContext.outstandingBalances[0],
            {
              balanceKey: 'bal-ap-1',
              accountName: 'Trade Payables',
              category: 'LIABILITY',
              nature: 'PAYABLE',
              transactionId: 'tx-ap-1',
              originalAmount: 500,
              settledAmount: 0,
              remainingAmount: 500,
              currency: 'SGD'
            }
          ]
        };
        assert.equal(
          calculateAccountingDelta(mixedContext, { eventType: 'settlement', isFollowUp: true, explanation: 'We settled half last month.' }, 'SGD'),
          null
        );
        return 'Ambiguous clearsPrior & mixed PAYABLE/RECEIVABLE omitted-nature settlement rejected';
      }
    },
    {
      id: 'reject-double-reversal',
      category: 'adversarial-rejection',
      critical: true,
      async run() {
        assert.equal(
          compile([
            { source: 'Bought supplies for SGD 400 on credit.', title: 'Purchase', debit: { name: 'Office Supplies Expense', category: 'EXPENSE' }, credit: ap },
            { source: 'Reversed entry 1.', title: 'Rev 1', reverses: 1 },
            { source: 'Reversed entry 1 again.', title: 'Rev 2', reverses: 1 }
          ]),
          undefined
        );
        return 'Double reversal rejected';
      }
    },
    {
      id: 'reject-reversing-partially-settled-event',
      category: 'adversarial-rejection',
      critical: true,
      async run() {
        assert.equal(
          compile([
            { source: 'Bought inventory for SGD 1,000 on credit.', title: 'Purchase', debit: { name: 'Inventory', category: 'ASSET' }, credit: ap },
            { source: 'Paid SGD 250 by bank.', title: 'Partial', debit: ap, credit: bank, clears: 1 },
            { source: 'Reversed entry 1.', title: 'Bad Reversal', reverses: 1 }
          ]),
          undefined
        );
        return 'Reversal of partially settled event rejected';
      }
    },
    {
      id: 'reject-category-flip',
      category: 'adversarial-rejection',
      critical: true,
      async run() {
        assert.equal(
          compile([
            { source: 'Bought office equipment for SGD 1,000 by bank.', title: 'Asset', debit: { name: 'Office Equipment', category: 'ASSET' }, credit: bank },
            { source: 'Paid SGD 100 for office equipment by bank.', title: 'Flip', debit: { name: 'Office Equipment', category: 'EXPENSE' }, credit: bank }
          ]),
          undefined
        );
        return 'Cross-event account category flip rejected';
      }
    },
    {
      id: 'reject-forged-provenance-weakmap',
      category: 'adversarial-rejection',
      critical: true,
      async run() {
        const real = compile([
          { source: 'Paid SGD 300 for stationery by bank.', title: 'Stationery', debit: { name: 'Stationery Expense', category: 'EXPENSE' }, credit: bank }
        ]);
        assert.ok(real && real.length === 1);
        assert.equal(journalEventProvenance(real[0])?.kind, 'EXPLICIT');
        const forged = { ...real[0], lines: real[0].lines.map(l => ({ ...l })) };
        assert.equal(journalEventProvenance(forged), undefined);
        return 'WeakMap unforgeability verified';
      }
    }
  ];

  const cases = [];
  let criticalViolations = 0;

  for (const spec of specs) {
    try {
      const detail = await spec.run();
      cases.push({ id: spec.id, category: spec.category, critical: spec.critical, pass: true, detail });
    } catch (error) {
      if (spec.critical) criticalViolations += 1;
      cases.push({
        id: spec.id,
        category: spec.category,
        critical: spec.critical,
        pass: false,
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }

  return {
    passed: cases.filter(c => c.pass).length,
    total: cases.length,
    criticalViolations,
    cases
  };
}

// ============================================================================
// Section 3: simulatedLiveProviders (Mocked fetch ONLY for Gemini & Groq)
// ============================================================================
async function runSimulatedLiveProviders() {
  const geminiSettings = {
    ...DEFAULT_PROVIDER_SETTINGS,
    activeProvider: 'gemini',
    gemini: { apiKey: 'synthetic-gemini-eval-key', model: 'gemini-3.5-flash-lite' }
  };
  const groqSettings = {
    ...DEFAULT_PROVIDER_SETTINGS,
    activeProvider: 'groq',
    freeProviderKeys: { groq: 'synthetic-groq-eval-key' }
  };

  const singleQuery = 'Paid SGD 250 by bank for routine repairs. Prepare the journal entry in SGD.';
  const interpretationSingle = {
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
    confidence: 0.99,
    issues: [{
      subject: 'Routine repairs expense',
      population: 'COMPANY',
      domain: 'ACCOUNTING',
      governingAuthorities: ['ACCOUNTING_STANDARDS'],
      contextualAuthorities: [],
      operation: 'PREPARE_JOURNAL',
      mappedTopicIds: [],
      evidenceRequirement: 'CASE_FACTS',
      confidence: 0.99
    }]
  };
  const journalSingle = {
    transactionNature: 'Repairs and Maintenance Payment',
    treatment: 'Recognise routine repairs expense paid by bank.',
    requiredAccounts: [
      { accountName: 'Repairs and Maintenance', category: 'EXPENSE', debitCredit: 'DEBIT' },
      { accountName: 'Cash at Bank', category: 'ASSET', debitCredit: 'CREDIT' }
    ]
  };

  const multiQuery = 'Bought inventory for SGD 1,000 on credit. Settled half by bank. Give journal entries for each event in SGD, ignoring GST.';
  const interpretationMulti = {
    schemaVersion: 2,
    jurisdiction: ['Singapore'],
    authorityCandidates: ['ACCOUNTING_STANDARDS'],
    contextualAuthorities: [],
    domain: 'ACCOUNTING',
    population: 'COMPANY',
    primarySubject: 'Inventory purchase and half settlement',
    concepts: [{ concept: 'Inventory purchase and half settlement', role: 'PRIMARY' }],
    requestedOperation: 'PREPARE_JOURNAL',
    factsExplicitlyProvided: ['Bought inventory for SGD 1,000 on credit', 'Settled half by bank'],
    confidence: 0.99,
    issues: [{
      subject: 'Inventory purchase and half settlement',
      population: 'COMPANY',
      domain: 'ACCOUNTING',
      governingAuthorities: ['ACCOUNTING_STANDARDS'],
      contextualAuthorities: [],
      operation: 'PREPARE_JOURNAL',
      mappedTopicIds: [],
      evidenceRequirement: 'CASE_FACTS',
      confidence: 0.99
    }]
  };
  const journalMulti = {
    transactionNature: 'Inventory Purchase and Half Settlement',
    treatment: 'Record inventory purchase on credit followed by half bank settlement.',
    journalEvents: [
      { sourceId: 1, title: 'Inventory Purchase', debit: { name: 'Inventory', category: 'ASSET' }, credit: { name: 'Trade Payables', category: 'LIABILITY' } },
      {
        sourceId: 2,
        title: 'Half Settlement',
        debit: { name: 'Trade Payables', category: 'LIABILITY' },
        credit: { name: 'Cash at Bank', category: 'ASSET' },
        clears: 1,
        settlementBasis: 'FRACTION',
        fraction: { numerator: 1, denominator: 2 }
      }
    ]
  };

  const providerReply = (provider, url, payload) => {
    if (provider === 'gemini') {
      const data = { candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }] };
      return String(url).includes('streamGenerateContent')
        ? new Response(`data: ${JSON.stringify(data)}\n\n`)
        : Response.json(data);
    }
    return Response.json({ choices: [{ message: { content: JSON.stringify(payload) } }] });
  };

  const scenarios = [];

  for (const [provider, settings] of [['gemini', geminiSettings], ['groq', groqSettings]]) {
    // 1. Fresh journal call budget (0 during grounding, <= 2 end-to-end)
    {
      const t0 = performance.now();
      let groundingCalls = 0;
      let e2eCalls = 0;
      let detail = '';
      let pass = false;
      try {
        await withMockedFetch(async () => {
          groundingCalls += 1;
          throw new Error('Grounding must make 0 calls');
        }, async () => {
          await buildGroundedReasoningContext(singleQuery, null, undefined, settings, {
            journalRequested: true,
            questionUnderstanding: { mode: 'PROVIDER', assessmentStatus: 'PASSED', interpretation: interpretationSingle }
          });
        });
        assert.equal(groundingCalls, 0);

        await withMockedFetch(async (url, init) => {
          e2eCalls += 1;
          const isInterpret = String(init?.body || '').includes('Interpret this question:');
          return providerReply(provider, url, isInterpret ? interpretationSingle : journalSingle);
        }, async () => {
          const res = await processAccountingQuery(singleQuery, null, 'SFRS_I', settings);
          assert.equal(res.providerStatus, 'SUCCEEDED');
          assert.notEqual(res.answerPath, 'PAYMENT_DRAFT');
          assert.equal(res.scenarioState.directGroups[0].totalDebit, 250);
        });
        assert.ok(groundingCalls <= 1 && groundingCalls === 0);
        assert.ok(e2eCalls <= 2);
        pass = true;
        detail = `groundingCalls=${groundingCalls}, e2eCalls=${e2eCalls}`;
      } catch (err) {
        detail = err instanceof Error ? err.message : String(err);
      }
      scenarios.push({
        id: `${provider}-fresh-journal-budget`,
        provider,
        pass,
        fetchCalls: groundingCalls + e2eCalls,
        elapsedMs: Math.round((performance.now() - t0) * 100) / 100,
        detail
      });
    }

    // 2. Transient 503 recovery (2 calls, recovered)
    {
      const t0 = performance.now();
      let calls = 0;
      let pass = false;
      let detail = '';
      try {
        await withMockedFetch(async (url) => {
          calls += 1;
          if (calls === 1) return new Response('service unavailable', { status: 503 });
          return providerReply(provider, url, { ok: true });
        }, async () => {
          const out = await executeStructuredLlmCall('ping', 'system', settings, {
            retryTransientFailures: true,
            retryGeminiTransientFailures: true
          });
          assert.equal(out, JSON.stringify({ ok: true }));
        });
        assert.equal(calls, 2);
        pass = true;
        detail = '503 recovered on attempt 2';
      } catch (err) {
        detail = err instanceof Error ? err.message : String(err);
      }
      scenarios.push({
        id: `${provider}-503-recovery`,
        provider,
        pass,
        fetchCalls: calls,
        elapsedMs: Math.round((performance.now() - t0) * 100) / 100,
        detail
      });
    }

    // 3. 429 fast-stop (redacted error, offline draft/error preserved)
    {
      const t0 = performance.now();
      let calls = 0;
      let pass = false;
      let detail = '';
      try {
        if (provider === 'groq') {
          const prebuiltContext = {
            classification: classifyQuestion(singleQuery),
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
            calls += 1;
            assert.equal(String(url), `${FREE_PROVIDER_OPTIONS.groq.baseUrl}/chat/completions`);
            return new Response('secret-429-body', { status: 429 });
          }, async () => {
            await assert.rejects(
              () => callStandardOpenAI(singleQuery, null, 'SFRS_I', settings.openai, [], prebuiltContext, undefined, undefined, undefined, settings),
              err => err.message === 'Groq request failed with HTTP 429. The provider response was withheld for security.'
            );
          });
          assert.equal(calls, 1, 'Groq callStandardOpenAI 429 must make exactly 1 call');
        }

        let pipelineCalls = 0;
        await withMockedFetch(async () => {
          pipelineCalls += 1;
          return new Response('secret-429-body', { status: 429 });
        }, async () => {
          const res = await processAccountingQuery(singleQuery, null, 'SFRS_I', settings);
          assert.equal(res.advisoryFailureStatus, 'RATE_LIMIT');
          assert.equal(res.answerPath, 'PAYMENT_DRAFT');
          assert.equal(res.scenarioState.authorityStatus, 'CONDITIONAL');
        });
        // No secondary generation call after RATE_LIMIT on Gemini (2 interpretation attempts max),
        // and no retry on 429 for Groq (2 total: 1 interpret + 1 generate)
        assert.ok(pipelineCalls <= 2, `Expected <= 2 calls on 429, got ${pipelineCalls}`);
        calls += pipelineCalls;
        pass = true;
        detail = provider === 'groq'
          ? `callStandardOpenAI=1 call, processAccountingQuery=${pipelineCalls} calls -> PAYMENT_DRAFT preserved`
          : `processAccountingQuery=${pipelineCalls} calls (generation skipped) -> PAYMENT_DRAFT preserved`;
      } catch (err) {
        detail = err instanceof Error ? err.message : String(err);
      }
      scenarios.push({
        id: `${provider}-429-fast-stop`,
        provider,
        pass,
        fetchCalls: calls,
        elapsedMs: Math.round((performance.now() - t0) * 100) / 100,
        detail
      });
    }

    // 4. Malformed JSON (INVALID_RESPONSE handled safely without leaking raw payload)
    {
      const t0 = performance.now();
      let calls = 0;
      let pass = false;
      let detail = '';
      const rawSecret = 'raw-malformed-payload-do-not-expose';
      try {
        await withMockedFetch(async () => {
          calls += 1;
          return new Response(`{bad json ${rawSecret}`, { status: 200 });
        }, async () => {
          if (provider === 'groq') {
            await assert.rejects(
              () => executeStructuredLlmCall('hello', 'system', settings),
              err => /INVALID_RESPONSE/.test(err.message) && !err.message.includes(rawSecret)
            );
          } else {
            await assert.rejects(
              () => executeStructuredLlmCall('hello', 'system', settings),
              err => !err.message.includes(rawSecret)
            );
          }
        });

        if (provider === 'gemini') {
          await withMockedFetch(async (url, init) => {
            calls += 1;
            const isInterpret = String(init?.body || '').includes('Interpret this question:');
            if (isInterpret) {
              const data = { candidates: [{ content: { parts: [{ text: JSON.stringify(interpretationSingle) }] } }] };
              return Response.json(data);
            }
            return new Response(`{bad json ${rawSecret}`, { status: 200 });
          }, async () => {
            const res = await processAccountingQuery(singleQuery, null, 'SFRS_I', settings);
            assert.doesNotMatch(res.messageText, new RegExp(rawSecret));
            assert.equal(res.providerStatus, 'FAILED');
            assert.equal(res.scenarioState.committedDirectGroups?.length || 0, 0);
          });
        }
        pass = true;
        detail = 'Malformed JSON handled safely without leaking raw payload';
      } catch (err) {
        detail = err instanceof Error ? err.message : String(err);
      }
      scenarios.push({
        id: `${provider}-malformed-json`,
        provider,
        pass,
        fetchCalls: calls,
        elapsedMs: Math.round((performance.now() - t0) * 100) / 100,
        detail
      });
    }

    // 5. Valid live multi-event response (AI_PROPOSED, balanced, does not overwrite committed history)
    {
      const t0 = performance.now();
      let calls = 0;
      let pass = false;
      let detail = '';
      try {
        const committedGroup = {
          id: 'grp-prior-committed',
          transactionId: 'tx-prior-committed',
          eventDate: '01/11/2026',
          title: 'Prior Committed Purchase',
          summary: 'Prior entry',
          lines: [
            { id: 'p1', accountCode: '1500', accountName: 'Equipment', category: 'ASSET', debit: 500, credit: 0, lineExplanation: 'Equip' },
            { id: 'p2', accountCode: '1010', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 500, lineExplanation: 'Bank' }
          ],
          totalDebit: 500,
          totalCredit: 500,
          isBalanced: true,
          citations: [],
          rationalePoints: [],
          authorityStatus: 'DETERMINISTIC'
        };
        const priorState = {
          scenarioType: 'UNIVERSAL',
          rawQuery: 'Bought equipment SGD 500 by bank.',
          transactionTitle: 'Prior Committed Purchase',
          functionalCurrency: 'SGD',
          transactionCurrency: 'SGD',
          isComplete: true,
          missingFields: [],
          directGroups: [committedGroup],
          committedDirectGroups: [committedGroup],
          actualEvents: extractAccountingContext({ committedDirectGroups: [committedGroup] }).actualEvents
        };

        await withMockedFetch(async (url, init) => {
          calls += 1;
          const isInterpret = String(init?.body || '').includes('Interpret this question:');
          return providerReply(provider, url, isInterpret ? interpretationMulti : journalMulti);
        }, async () => {
          const res = await processAccountingQuery(multiQuery, null, 'SFRS_I', settings);
          assert.equal(res.providerStatus, 'SUCCEEDED');
          assert.equal(res.scenarioState.directGroups.length, 2);
          assert.ok(res.scenarioState.directGroups.every(g => g.isBalanced && g.authorityStatus === 'AI_PROPOSED'));
          assert.deepEqual(res.scenarioState.directGroups.map(g => g.totalDebit), [1000, 500]);
          assert.equal(res.scenarioState.committedDirectGroups?.length || 0, 0);
          const updated = updateCommittedJournalScenario(priorState, res.scenarioState, 'SFRS_I');
          assert.equal(updated, priorState);
          assert.equal(priorState.committedDirectGroups.length, 1);
          assert.equal(priorState.actualEvents.length, 1);
        });
        pass = true;
        detail = 'Multi-event AI_PROPOSED [1000, 500] balanced; committed history untouched';
      } catch (err) {
        detail = err instanceof Error ? err.message : String(err);
      }
      scenarios.push({
        id: `${provider}-live-multi-event`,
        provider,
        pass,
        fetchCalls: calls,
        elapsedMs: Math.round((performance.now() - t0) * 100) / 100,
        detail
      });
    }
  }

  return {
    passed: scenarios.filter(s => s.pass).length,
    total: scenarios.length,
    scenarios
  };
}

// ============================================================================
// Section 4: liveProviderProbes (NEVER logs or prints keys/secrets)
// ============================================================================
async function runLiveProviderProbes() {
  const probePrompt = 'Reply with {"ok":true}';
  const probeSystem = 'Return valid JSON only.';
  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  const groqKey = process.env.GROQ_API_KEY?.trim();

  const gemini = await (async () => {
    if (!geminiKey) {
      return { status: 'NOT_CONFIGURED', note: 'Environment variable not configured in this VM.' };
    }
    const t0 = performance.now();
    try {
      const out = await executeStructuredLlmCall(probePrompt, probeSystem, {
        ...DEFAULT_PROVIDER_SETTINGS,
        activeProvider: 'gemini',
        gemini: { apiKey: geminiKey, model: 'gemini-3.5-flash-lite' }
      }, { timeoutMs: 15_000 });
      return {
        status: 'PASSED',
        httpStatus: 200,
        latencyMs: Math.round(performance.now() - t0),
        validJson: Boolean(out && out.includes('{'))
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Probe failed';
      const match = msg.match(/HTTP (\d{3})/);
      return {
        status: 'FAILED',
        ...(match ? { httpStatus: Number(match[1]) } : {}),
        latencyMs: Math.round(performance.now() - t0),
        note: 'Redacted live probe error (no credentials exposed).'
      };
    }
  })();

  const groq = await (async () => {
    if (!groqKey) {
      return { status: 'NOT_CONFIGURED', note: 'Environment variable not configured in this VM.' };
    }
    const t0 = performance.now();
    try {
      const out = await executeStructuredLlmCall(probePrompt, probeSystem, {
        ...DEFAULT_PROVIDER_SETTINGS,
        activeProvider: 'groq',
        freeProviderKeys: { groq: groqKey }
      }, { timeoutMs: 15_000 });
      return {
        status: 'PASSED',
        httpStatus: 200,
        latencyMs: Math.round(performance.now() - t0),
        validJson: Boolean(out && out.includes('{'))
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Probe failed';
      const match = msg.match(/HTTP (\d{3})/);
      return {
        status: 'FAILED',
        ...(match ? { httpStatus: Number(match[1]) } : {}),
        latencyMs: Math.round(performance.now() - t0),
        note: 'Redacted live probe error (no credentials exposed).'
      };
    }
  })();

  return { gemini, groq };
}

// ============================================================================
// Main Runner
// ============================================================================
async function main() {
  const outputPath = process.argv[2];

  const offlineBenchmark100 = await runOfflineBenchmark100();
  const unseenAndAdversarial = await runUnseenAndAdversarial();
  const simulatedLiveProviders = await runSimulatedLiveProviders();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = pacedFetch(originalFetch);
  let liveProviderProbes;
  try { liveProviderProbes = await runLiveProviderProbes(); }
  finally { globalThis.fetch = originalFetch; }

  const report = {
    offlineBenchmark100,
    unseenAndAdversarial,
    simulatedLiveProviders,
    liveProviderProbes
  };

  console.log('=== EXPANDED EVALUATION SUMMARY ===');
  console.log(
    `1. offlineBenchmark100: Total ${offlineBenchmark100.total.passed}/${offlineBenchmark100.total.total} | ` +
    `Journal ${offlineBenchmark100.journal.passed}/${offlineBenchmark100.journal.total} | ` +
    `Advice ${offlineBenchmark100.advice.passed}/${offlineBenchmark100.advice.total} | ` +
    `BothPhrasings ${offlineBenchmark100.bothPhrasingsPassed}/50 | OnePhrasing ${offlineBenchmark100.onePhrasingPassed} | ` +
    `FailedChecks ${JSON.stringify(offlineBenchmark100.failedChecks)}`
  );
  console.log(
    `2. unseenAndAdversarial: ${unseenAndAdversarial.passed}/${unseenAndAdversarial.total} passed | ` +
    `criticalViolations=${unseenAndAdversarial.criticalViolations}`
  );
  console.log(
    `3. simulatedLiveProviders: ${simulatedLiveProviders.passed}/${simulatedLiveProviders.total} passed`
  );
  console.log(
    `4. liveProviderProbes: gemini=${liveProviderProbes.gemini.status}, groq=${liveProviderProbes.groq.status}`
  );

  if (outputPath) {
    writeFileSync(outputPath, JSON.stringify(report, null, 2));
  }

  const ok =
    unseenAndAdversarial.criticalViolations === 0 &&
    unseenAndAdversarial.passed === unseenAndAdversarial.total &&
    simulatedLiveProviders.passed === simulatedLiveProviders.total;

  if (!ok) {
    for (const c of unseenAndAdversarial.cases.filter(x => !x.pass)) {
      console.error(`FAIL [unseenAndAdversarial] ${c.id}: ${c.error}`);
    }
    for (const s of simulatedLiveProviders.scenarios.filter(x => !x.pass)) {
      console.error(`FAIL [simulatedLiveProviders] ${s.id}: ${s.detail}`);
    }
    process.exitCode = 1;
  }
}

await main();
