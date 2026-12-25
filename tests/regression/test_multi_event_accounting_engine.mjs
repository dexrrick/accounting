import assert from 'node:assert/strict';
import {
  calculateDoubleEntries,
  formatFinancialStatementImpact
} from '../../src/engine/accountingEngine.ts';
import {
  compileJournalPlan,
  describeJournalPlan,
  eventClauseSources,
  journalEventProvenance,
  pricedEventSources
} from '../../src/engine/journalPlan.ts';

let passedChecks = 0;
function check(label, fn) {
  fn();
  passedChecks += 1;
}

const bank = { name: 'Bank', category: 'ASSET' };
const cashAtBank = { name: 'Cash at Bank', category: 'ASSET' };
const shareCapital = { name: 'Share Capital', category: 'EQUITY' };
const ar = { name: 'Trade Receivables', category: 'ASSET' };
const ap = { name: 'Trade Payables', category: 'LIABILITY' };
const salesRevenue = { name: 'Sales Revenue', category: 'REVENUE' };
const inputGst = { name: 'Input GST Receivable', category: 'ASSET' };
const outputGst = { name: 'Output GST Payable', category: 'LIABILITY' };
const equipment = { name: 'Equipment', category: 'ASSET' };
const accumDepEquip = { name: 'Accumulated Depreciation - Equipment', category: 'ASSET' };
const depExpense = { name: 'Depreciation Expense', category: 'EXPENSE' };

const compile = (events, options) =>
  compileJournalPlan(events, events.map((e) => e.source).join(' '), options);

// ============================================================================
// 1. calculateDoubleEntries direct equity delta + formatFinancialStatementImpact
// ============================================================================
check('1a. Share capital issuance direct equity delta and FS impact', () => {
  const shareIssuanceGroup = {
    id: 'grp-share-issue',
    authorityStatus: 'DETERMINISTIC',
    eventDate: '01/03/2026',
    title: 'Share Capital Issuance',
    summary: 'Issued ordinary shares for cash',
    lines: [
      {
        id: 'l-1',
        accountCode: '1010',
        accountName: 'Cash at Bank',
        category: 'ASSET',
        debit: 50000,
        credit: 0,
        lineExplanation: 'Cash proceeds received'
      },
      {
        id: 'l-2',
        accountCode: '3010',
        accountName: 'Share Capital',
        category: 'EQUITY',
        debit: 0,
        credit: 50000,
        lineExplanation: 'Ordinary share capital issued'
      }
    ],
    totalDebit: 50000,
    totalCredit: 50000,
    isBalanced: true,
    citations: [],
    rationalePoints: []
  };

  const result = calculateDoubleEntries(
    {
      scenarioType: 'UNIVERSAL',
      rawQuery: 'Issued share capital for SGD 50,000 cash.',
      functionalCurrency: 'SGD',
      directGroups: [shareIssuanceGroup],
      isComplete: true,
      missingFields: []
    },
    'SFRS_I'
  );

  assert.equal(result.financialImpact.totalAssetsDelta, 50000);
  assert.equal(result.financialImpact.totalLiabilitiesDelta, 0);
  assert.equal(result.financialImpact.totalEquityDelta, 50000);
  assert.equal(result.financialImpact.pnlImpact, 0);
  assert.equal(result.financialImpact.ociImpact, 0);

  const impactText = formatFinancialStatementImpact(result.groups, 'SGD');
  assert.match(impactText, /\*\*Balance Sheet\*\*: Assets \+SGD 50,000\.00 · Liabilities SGD 0\.00 · Equity \+SGD 50,000\.00 \(Direct equity: \+SGD 50,000\.00\)/);
  assert.match(impactText, /\(Balanced\)/);
  assert.match(impactText, /Cash at Bank \(ASSET\): Dr SGD 50,000\.00/);
  assert.match(impactText, /Share Capital \(EQUITY\): Cr SGD 50,000\.00/);
});

check('1b. Mixed revenue/expense/liability/asset/equity float-prone cents equality', () => {
  const mixedGroups = [
    {
      id: 'grp-mix-1',
      authorityStatus: 'DETERMINISTIC',
      eventDate: '02/03/2026',
      title: 'Small Cash Sales',
      summary: 'Two float-prone cash sales',
      lines: [
        { id: 'm1', accountCode: '', accountName: 'Cash at Bank', category: 'ASSET', debit: 0.1, credit: 0, lineExplanation: 'Sale 1' },
        { id: 'm2', accountCode: '', accountName: 'Sales Revenue', category: 'REVENUE', debit: 0, credit: 0.1, lineExplanation: 'Sale 1' },
        { id: 'm3', accountCode: '', accountName: 'Cash at Bank', category: 'ASSET', debit: 0.2, credit: 0, lineExplanation: 'Sale 2' },
        { id: 'm4', accountCode: '', accountName: 'Sales Revenue', category: 'REVENUE', debit: 0, credit: 0.2, lineExplanation: 'Sale 2' }
      ],
      totalDebit: 0.3,
      totalCredit: 0.3,
      isBalanced: true,
      citations: [],
      rationalePoints: []
    },
    {
      id: 'grp-mix-2',
      authorityStatus: 'DETERMINISTIC',
      eventDate: '02/03/2026',
      title: 'Mixed Expense, Liability and Equity',
      summary: 'Mixed float-prone movements',
      lines: [
        { id: 'm5', accountCode: '', accountName: 'Bank Fees', category: 'EXPENSE', debit: 0.07, credit: 0, lineExplanation: 'Cash fee' },
        { id: 'm6', accountCode: '', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 0.07, lineExplanation: 'Cash fee paid' },
        { id: 'm7', accountCode: '', accountName: 'Cash at Bank', category: 'ASSET', debit: 0.15, credit: 0, lineExplanation: 'Equity top-up' },
        { id: 'm8', accountCode: '', accountName: 'Share Capital', category: 'EQUITY', debit: 0, credit: 0.15, lineExplanation: 'Equity issued' },
        { id: 'm9', accountCode: '', accountName: 'Utilities Expense', category: 'EXPENSE', debit: 0.03, credit: 0, lineExplanation: 'Accrued utility' },
        { id: 'm10', accountCode: '', accountName: 'Trade Payables', category: 'LIABILITY', debit: 0, credit: 0.03, lineExplanation: 'Payable accrued' }
      ],
      totalDebit: 0.25,
      totalCredit: 0.25,
      isBalanced: true,
      citations: [],
      rationalePoints: []
    }
  ];

  const result = calculateDoubleEntries(
    {
      scenarioType: 'UNIVERSAL',
      rawQuery: 'Mixed small-cent transactions.',
      functionalCurrency: 'SGD',
      directGroups: mixedGroups,
      isComplete: true,
      missingFields: []
    },
    'SFRS_I'
  );

  // Integer-cent arithmetic avoids 0.10 + 0.20 = 0.30000000000000004 drift
  assert.equal(result.financialImpact.totalAssetsDelta, 0.38);
  assert.equal(result.financialImpact.totalLiabilitiesDelta, 0.03);
  assert.equal(result.financialImpact.totalEquityDelta, 0.35);
  assert.equal(result.financialImpact.pnlImpact, 0.2);
  assert.equal(
    Math.round(result.financialImpact.totalAssetsDelta * 100),
    Math.round(result.financialImpact.totalLiabilitiesDelta * 100) +
      Math.round(result.financialImpact.totalEquityDelta * 100)
  );

  const impactText = formatFinancialStatementImpact(result.groups, 'SGD');
  assert.match(impactText, /Assets \+SGD 0\.38 · Liabilities \+SGD 0\.03 · Equity \+SGD 0\.35 \(Direct equity: \+SGD 0\.15\)/);
  assert.match(impactText, /Profit or Loss \+SGD 0\.20 · OCI SGD 0\.00/);
  assert.match(impactText, /\(Balanced\)/);
});

check('1c. Imbalanced fixture displays (Unbalanced) in formatFinancialStatementImpact', () => {
  const imbalancedGroup = {
    id: 'grp-imbalanced',
    authorityStatus: 'AI_PROPOSED',
    eventDate: '03/03/2026',
    title: 'Broken Entry',
    summary: 'Deliberately imbalanced fixture',
    lines: [
      { id: 'ib1', accountCode: '', accountName: 'Cash at Bank', category: 'ASSET', debit: 100, credit: 0, lineExplanation: 'Dr 100' },
      { id: 'ib2', accountCode: '', accountName: 'Sales Revenue', category: 'REVENUE', debit: 0, credit: 90, lineExplanation: 'Cr 90' }
    ],
    totalDebit: 100,
    totalCredit: 90,
    isBalanced: false,
    citations: [],
    rationalePoints: []
  };

  const impactText = formatFinancialStatementImpact([imbalancedGroup], 'SGD');
  assert.match(impactText, /\+SGD 100\.00 = SGD 0\.00 \+ \+SGD 90\.00 \(Unbalanced\)/);
});

// ============================================================================
// 2. pricedEventSources unchanged vs eventClauseSources
// ============================================================================
check('2a. pricedEventSources returns undefined when second clause has no monetary figure', () => {
  const q = 'Bought goods SGD 1,000 on credit. Settled in full a week later.';
  assert.equal(pricedEventSources(q), undefined);
});

check('2b. eventClauseSources attaches exclusion clause to clause 2', () => {
  const q = 'Bought goods SGD 1,000 on credit. Settled in full a week later. Ignore GST.';
  const clauses = eventClauseSources(q);
  assert.deepEqual(clauses, [
    'Bought goods SGD 1,000 on credit.',
    'Settled in full a week later. Ignore GST.'
  ]);
});

check('2c. Numbered sourceId mode works cleanly via eventClauseSources', () => {
  const q = 'Bought goods SGD 1,000 on credit. Settled in full a week later. Ignore GST.';
  const groups = compileJournalPlan(
    [
      { sourceId: 1, title: 'Inventory Purchase', debit: { name: 'Inventory', category: 'ASSET' }, credit: ap },
      { sourceId: 2, title: 'Full Settlement', debit: ap, credit: bank, clears: 1, settlementBasis: 'FULL_REMAINING' }
    ],
    q
  );
  assert.ok(groups);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map((g) => g.totalDebit), [1000, 1000]);
  assert.equal(journalEventProvenance(groups[1])?.kind, 'DERIVED_SETTLEMENT');
  assert.match(describeJournalPlan(groups), /Remaining on entry 1 after this payment: SGD 0\.00/);
});

// ============================================================================
// 3. Multi-event V2 primitives (compileJournalPlan)
// ============================================================================
check('3a. Supplier invoice + fractional derived settlement (half, odd cent BigInt half-up) + FULL_REMAINING', () => {
  const groups = compile([
    {
      source: 'Received supplier invoice for SGD 100.01 for office supplies on credit.',
      title: 'Supplier Invoice',
      debit: { name: 'Office Supplies Expense', category: 'EXPENSE' },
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

  assert.ok(groups);
  assert.equal(groups.length, 3);
  // 10001 cents * 1 / 2 rounded half-up = 5001 cents (50.01), leaving 5000 cents (50.00)
  assert.deepEqual(groups.map((g) => g.totalDebit), [100.01, 50.01, 50]);
  assert.equal(groups[1].lines[0].accountName, 'Trade Payables');
  assert.equal(groups[1].lines[0].debit, 50.01);
  assert.equal(groups[1].lines[1].credit, 50.01);
  assert.equal(groups[2].lines[0].debit, 50);
  assert.equal(groups[2].lines[1].credit, 50);
  assert.equal(journalEventProvenance(groups[1])?.kind, 'DERIVED_SETTLEMENT');
  assert.equal(journalEventProvenance(groups[2])?.kind, 'DERIVED_SETTLEMENT');

  const desc = describeJournalPlan(groups);
  assert.match(desc, /Remaining on entry 1 after this payment: SGD 50\.00/);
  assert.match(desc, /Remaining on entry 1 after this payment: SGD 0\.00/);
});

check('3b. Percentage 50% fractional settlement also compiles cleanly', () => {
  const groups = compile([
    {
      source: 'Bought inventory for SGD 800 on credit.',
      title: 'Inventory Purchase',
      debit: { name: 'Inventory', category: 'ASSET' },
      credit: ap
    },
    {
      source: 'Paid 50% of the balance by bank.',
      title: '50% Settlement',
      debit: ap,
      credit: bank,
      clears: 1,
      settlementBasis: 'FRACTION',
      fraction: { numerator: 1, denominator: 2 }
    }
  ]);
  assert.ok(groups);
  assert.deepEqual(groups.map((g) => g.totalDebit), [800, 400]);
  assert.match(describeJournalPlan(groups), /Remaining on entry 1 after this payment: SGD 400\.00/);
});

check('3c. Customer invoice + clearsPrior FULL_REMAINING against priorContext receivable', () => {
  const priorContext = {
    events: [],
    actualEvents: [],
    recognizedEquityTotal: 0,
    priorJournals: [],
    outstandingBalances: [
      {
        balanceKey: 'bal-ar-inv101',
        accountName: 'Trade Receivables',
        category: 'ASSET',
        nature: 'RECEIVABLE',
        transactionId: 'tx-inv-101',
        documentReference: 'INV-101',
        originalAmount: 2500,
        settledAmount: 0,
        remainingAmount: 2500,
        currency: 'SGD'
      }
    ]
  };

  const groups = compileJournalPlan(
    [
      {
        source: 'Billed customer SGD 1,500 for consulting services.',
        title: 'New Customer Invoice',
        debit: ar,
        credit: salesRevenue
      },
      {
        source: 'Customer settled prior invoice INV-101 in full by bank.',
        title: 'Prior Receivable Collection',
        debit: bank,
        credit: ar,
        clearsPrior: 'INV-101',
        settlementBasis: 'FULL_REMAINING'
      }
    ],
    'Billed customer SGD 1,500 for consulting services. Customer settled prior invoice INV-101 in full by bank.',
    { priorContext }
  );

  assert.ok(groups);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map((g) => g.totalDebit), [1500, 2500]);
  assert.deepEqual(groups[1].relatedEventIds, ['tx-inv-101']);
  assert.equal(groups[1].lines[0].accountName, 'Bank');
  assert.equal(groups[1].lines[0].debit, 2500);
  assert.equal(groups[1].lines[1].accountName, 'Trade Receivables');
  assert.equal(groups[1].lines[1].credit, 2500);
  assert.match(describeJournalPlan(groups), /Remaining on Trade Receivables after this payment: SGD 0\.00/);
});

check('3d. Director-paid annual prepaid insurance -> 1-month allocation -> full reimbursement (dual assetBases + balances)', () => {
  const prepaidInsurance = { name: 'Prepaid Insurance', category: 'ASSET' };
  const insuranceExpense = { name: 'Insurance Expense', category: 'EXPENSE' };
  const dueToDirector = { name: 'Amount Due to Director', category: 'LIABILITY' };

  const groups = compile([
    {
      source: 'Director paid SGD 12,000 personally for a 12-month annual insurance policy.',
      title: 'Annual Insurance Paid by Director',
      debit: prepaidInsurance,
      credit: dueToDirector
    },
    {
      source: 'Recognised 1 month of insurance expense.',
      title: 'Monthly Insurance Amortisation',
      debit: insuranceExpense,
      credit: prepaidInsurance,
      allocation: {
        basis: 'STRAIGHT_LINE',
        totalPeriods: 12,
        elapsedPeriods: 1,
        periodUnit: 'MONTH',
        basisEvent: 1
      }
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

  assert.ok(groups);
  assert.equal(groups.length, 3);
  assert.deepEqual(groups.map((g) => g.totalDebit), [12000, 1000, 12000]);
  assert.equal(journalEventProvenance(groups[1])?.kind, 'ALLOCATION');
  assert.equal(journalEventProvenance(groups[2])?.kind, 'DERIVED_SETTLEMENT');

  const desc = describeJournalPlan(groups);
  assert.match(desc, /Remaining on entry 1 after this payment: SGD 11,000\.00/);
  assert.match(desc, /Remaining on entry 1 after this payment: SGD 0\.00/);
});

check('3e. GST-exclusive equipment purchase on credit + 9% Input GST + 1-month depreciation on net cost + full settlement', () => {
  const groups = compile([
    {
      source: 'Bought equipment for SGD 10,000 excluding 9% GST on credit with useful life of 10 months.',
      title: 'Equipment Purchase with 9% GST',
      debit: equipment,
      credit: ap,
      gst: {
        ratePercent: 9,
        basis: 'EXCLUSIVE',
        taxAccount: inputGst
      }
    },
    {
      source: 'Recorded 1 month depreciation.',
      title: 'Monthly Equipment Depreciation',
      debit: depExpense,
      credit: accumDepEquip,
      allocation: {
        basis: 'STRAIGHT_LINE',
        totalPeriods: 10,
        elapsedPeriods: 1,
        periodUnit: 'MONTH',
        basisEvent: 1
      }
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

  assert.ok(groups);
  assert.equal(groups.length, 3);
  assert.deepEqual(
    groups[0].lines.map((l) => [l.accountName, l.category, l.debit, l.credit]),
    [
      ['Equipment', 'ASSET', 10000, 0],
      ['Input GST Receivable', 'ASSET', 900, 0],
      ['Trade Payables', 'LIABILITY', 0, 10900]
    ]
  );
  // Depreciation must be 1,000.00 (1/10 of net 10,000), NOT 1,090.00 (gross)!
  assert.equal(groups[1].totalDebit, 1000);
  assert.deepEqual(
    groups[1].lines.map((l) => [l.accountName, l.category, l.debit, l.credit]),
    [
      ['Depreciation Expense', 'EXPENSE', 1000, 0],
      ['Accumulated Depreciation - Equipment', 'ASSET', 0, 1000]
    ]
  );
  // Payable settlement clears full gross 10,900.00
  assert.equal(groups[2].totalDebit, 10900);
  assert.equal(journalEventProvenance(groups[0])?.kind, 'GST');

  const desc = describeJournalPlan(groups);
  assert.match(desc, /Remaining on entry 1 after this payment: SGD 9,000\.00/);
  assert.match(desc, /Remaining on entry 1 after this payment: SGD 0\.00/);
});

check('3f. GST-exclusive equipment with immediate bank deposit between net and gross', () => {
  const groups = compile([
    {
      source: 'Bought equipment for SGD 10,000 plus 9% GST and immediately paid SGD 10,500 by bank.',
      title: 'Equipment Purchase with Partial Gross Payment',
      debit: equipment,
      credit: ap,
      paidVia: bank,
      gst: {
        ratePercent: 9,
        basis: 'EXCLUSIVE',
        taxAccount: inputGst
      }
    }
  ]);

  assert.ok(groups);
  assert.equal(groups.length, 1);
  assert.deepEqual(
    groups[0].lines.map((l) => [l.accountName, l.category, l.debit, l.credit]),
    [
      ['Equipment', 'ASSET', 10000, 0],
      ['Input GST Receivable', 'ASSET', 900, 0],
      ['Bank', 'ASSET', 0, 10500],
      ['Trade Payables', 'LIABILITY', 0, 400]
    ]
  );
  assert.equal(groups[0].totalDebit, 10900);
  assert.match(describeJournalPlan(groups), /Remaining on entry 1 after this payment: SGD 400\.00/);
});

check('3g. GST-inclusive local sale (SGD 2,180 including 9% GST)', () => {
  const groups = compile([
    {
      source: 'Sold goods locally for SGD 2,180 including 9% GST received into bank.',
      title: 'GST-Inclusive Local Sale',
      debit: bank,
      credit: salesRevenue,
      gst: {
        ratePercent: 9,
        basis: 'INCLUSIVE',
        taxAccount: outputGst
      }
    }
  ]);

  assert.ok(groups);
  assert.equal(groups.length, 1);
  assert.deepEqual(
    groups[0].lines.map((l) => [l.accountName, l.category, l.debit, l.credit]),
    [
      ['Bank', 'ASSET', 2180, 0],
      ['Sales Revenue', 'REVENUE', 0, 2000],
      ['Output GST Payable', 'LIABILITY', 0, 180]
    ]
  );
  assert.equal(journalEventProvenance(groups[0])?.kind, 'GST');
});

check('3h. Equipment acquisition with paidVia + depreciation on FULL cost + settlement', () => {
  const machine = { name: 'Machinery', category: 'ASSET' };
  const accumDepMachine = { name: 'Accumulated Depreciation - Machinery', category: 'ASSET' };
  const groups = compile([
    {
      source: 'Bought machinery for SGD 5,000 with 50 months useful life and paid SGD 1,200 by bank.',
      title: 'Machinery Acquisition',
      debit: machine,
      credit: ap,
      paidVia: bank
    },
    {
      source: 'Recorded 1 month depreciation.',
      title: 'Monthly Machinery Depreciation',
      debit: depExpense,
      credit: accumDepMachine,
      allocation: {
        basis: 'STRAIGHT_LINE',
        totalPeriods: 50,
        elapsedPeriods: 1,
        periodUnit: 'MONTH',
        basisEvent: 1
      }
    },
    {
      source: 'Settled remaining balance in full by bank.',
      title: 'Machinery Payable Settlement',
      debit: ap,
      credit: bank,
      clears: 1,
      settlementBasis: 'FULL_REMAINING'
    }
  ]);

  assert.ok(groups);
  assert.equal(groups.length, 3);
  assert.deepEqual(
    groups[0].lines.map((l) => [l.accountName, l.debit, l.credit]),
    [
      ['Machinery', 5000, 0],
      ['Bank', 0, 1200],
      ['Trade Payables', 0, 3800]
    ]
  );
  // 5,000 / 50 = 100.00 (NOT 3,800 / 50 = 76.00)
  assert.equal(groups[1].totalDebit, 100);
  // Remaining payable settled = 3,800.00
  assert.equal(groups[2].totalDebit, 3800);
});

check('3i. Loan compound instalment with debits/credits and derivedRemainder', () => {
  const groups = compile([
    {
      source: 'Paid SGD 1,000 by bank for monthly loan instalment including SGD 100 interest.',
      title: 'Loan Instalment Payment',
      debits: [
        { name: 'Bank Loan', category: 'LIABILITY', derivedRemainder: true },
        { name: 'Interest Expense', category: 'EXPENSE', amountIndex: 1 }
      ],
      credits: [
        { name: 'Bank', category: 'ASSET', amountIndex: 0 }
      ]
    }
  ]);

  assert.ok(groups);
  assert.equal(groups.length, 1);
  assert.deepEqual(
    groups[0].lines.map((l) => [l.accountName, l.category, l.debit, l.credit]),
    [
      ['Bank Loan', 'LIABILITY', 900, 0],
      ['Interest Expense', 'EXPENSE', 100, 0],
      ['Bank', 'ASSET', 0, 1000]
    ]
  );
  assert.equal(journalEventProvenance(groups[0])?.kind, 'COMPOUND');
});

check('3j. FX booking + settlement with realized FX loss AND realized FX gain + no double spaces in FX note', () => {
  // Payable: USD 1,000 @ 1.30 (SGD 1,300), settled at 1.35 (SGD 1,350) -> FX Loss SGD 50.00
  const payableGroups = compile([
    {
      source: 'Bought inventory for USD 1,000 on credit at spot rate 1.30.',
      title: 'USD Inventory Purchase',
      debit: { name: 'Inventory', category: 'ASSET' },
      credit: ap,
      fx: { currency: 'USD', spotRate: 1.3 }
    },
    {
      source: 'Settled supplier in full by bank at spot rate 1.35.',
      title: 'USD Payable Settlement',
      debit: ap,
      credit: bank,
      clears: 1,
      settlementBasis: 'FULL_REMAINING',
      fx: { currency: 'USD', spotRate: 1.35 }
    }
  ]);

  assert.ok(payableGroups);
  assert.equal(payableGroups.length, 2);
  assert.equal(payableGroups[0].totalDebit, 1300);
  assert.deepEqual(
    payableGroups[1].lines.map((l) => [l.accountName, l.category, l.debit, l.credit]),
    [
      ['Trade Payables', 'LIABILITY', 1300, 0],
      ['Foreign Exchange Loss', 'EXPENSE', 50, 0],
      ['Bank', 'ASSET', 0, 1350]
    ]
  );
  assert.equal(journalEventProvenance(payableGroups[0])?.kind, 'FX');
  assert.equal(journalEventProvenance(payableGroups[1])?.kind, 'FX');

  const payableDesc = describeJournalPlan(payableGroups);
  assert.match(payableDesc, /USD 1,000\.00 @ 1\.3/);
  assert.match(payableDesc, /USD 1,000\.00 @ 1\.35/);
  assert.doesNotMatch(payableDesc, /USD\s{2,}/);

  // Receivable: USD 1,000 @ 1.30 (SGD 1,300), settled at 1.34 (SGD 1,340) -> FX Gain SGD 40.00
  const receivableGroups = compile([
    {
      source: 'Sold services on credit for USD 1,000 at spot rate 1.30.',
      title: 'USD Service Sale',
      debit: ar,
      credit: salesRevenue,
      fx: { currency: 'USD', spotRate: 1.3 }
    },
    {
      source: 'Received full payment from customer by bank at spot rate 1.34.',
      title: 'USD Receivable Collection',
      debit: bank,
      credit: ar,
      clears: 1,
      settlementBasis: 'FULL_REMAINING',
      fx: { currency: 'USD', spotRate: 1.34 }
    }
  ]);

  assert.ok(receivableGroups);
  assert.equal(receivableGroups.length, 2);
  assert.equal(receivableGroups[0].totalDebit, 1300);
  assert.deepEqual(
    receivableGroups[1].lines.map((l) => [l.accountName, l.category, l.debit, l.credit]),
    [
      ['Bank', 'ASSET', 1340, 0],
      ['Foreign Exchange Gain', 'REVENUE', 0, 40],
      ['Trade Receivables', 'ASSET', 0, 1300]
    ]
  );
  const receivableDesc = describeJournalPlan(receivableGroups);
  assert.match(receivableDesc, /USD 1,000\.00 @ 1\.34/);
  assert.doesNotMatch(receivableDesc, /USD\s{2,}/);
});

check('3k. Explicit reverses zeros both balances and assetBases; subsequent allocation or settlement rejected', () => {
  const base = [
    {
      source: 'Bought equipment for SGD 6,000 on credit for 12 months.',
      title: 'Equipment Purchase',
      debit: equipment,
      credit: ap
    },
    {
      source: 'Reversed entry 1 in full.',
      title: 'Reversal of Equipment Purchase',
      reverses: 1
    }
  ];

  const reversed = compile(base);
  assert.ok(reversed);
  assert.equal(reversed.length, 2);
  assert.deepEqual(
    reversed[1].lines.map((l) => [l.accountName, l.category, l.debit, l.credit]),
    [
      ['Equipment', 'ASSET', 0, 6000],
      ['Trade Payables', 'LIABILITY', 6000, 0]
    ]
  );
  assert.equal(journalEventProvenance(reversed[1])?.kind, 'REVERSAL');
  assert.deepEqual(reversed[1].relatedEventIds, ['proposal-1']);

  // Subsequent allocation against reversed event 1 must be rejected
  assert.equal(
    compile([
      ...base,
      {
        source: 'Recorded 1 month depreciation.',
        title: 'Depreciation After Reversal',
        debit: depExpense,
        credit: accumDepEquip,
        allocation: {
          basis: 'STRAIGHT_LINE',
          totalPeriods: 12,
          elapsedPeriods: 1,
          periodUnit: 'MONTH',
          basisEvent: 1
        }
      }
    ]),
    undefined
  );

  // Subsequent settlement against reversed event 1 must be rejected
  assert.equal(
    compile([
      ...base,
      {
        source: 'Settled entry 1 in full by bank.',
        title: 'Settlement After Reversal',
        debit: ap,
        credit: bank,
        clears: 1,
        settlementBasis: 'FULL_REMAINING'
      }
    ]),
    undefined
  );
});

check('3l. Inventory purchase + subsequent compound sale & COGS sequence', () => {
  const inventory = { name: 'Inventory', category: 'ASSET' };
  const cogs = { name: 'Cost of Goods Sold', category: 'EXPENSE' };

  const groups = compile([
    {
      source: 'Purchased inventory for SGD 1,200 by bank.',
      title: 'Inventory Purchase',
      debit: inventory,
      credit: bank
    },
    {
      source: 'Sold inventory for SGD 2,000 into bank with cost of goods sold SGD 1,200.',
      title: 'Inventory Sale and COGS',
      debits: [
        { name: 'Bank', category: 'ASSET', amountIndex: 0 },
        { name: 'Cost of Goods Sold', category: 'EXPENSE', amountIndex: 1 }
      ],
      credits: [
        { name: 'Sales Revenue', category: 'REVENUE', amountIndex: 0 },
        { name: 'Inventory', category: 'ASSET', amountIndex: 1 }
      ]
    }
  ]);

  assert.ok(groups);
  assert.equal(groups.length, 2);
  assert.deepEqual(
    groups[1].lines.map((l) => [l.accountName, l.category, l.debit, l.credit]),
    [
      ['Bank', 'ASSET', 2000, 0],
      ['Cost of Goods Sold', 'EXPENSE', 1200, 0],
      ['Sales Revenue', 'REVENUE', 0, 2000],
      ['Inventory', 'ASSET', 0, 1200]
    ]
  );

  const impact = calculateDoubleEntries(
    {
      scenarioType: 'UNIVERSAL',
      rawQuery: 'Inventory purchase and sale.',
      functionalCurrency: 'SGD',
      directGroups: groups,
      isComplete: true,
      missingFields: []
    },
    'SFRS_I'
  );
  assert.equal(impact.financialImpact.pnlImpact, 800);
  assert.equal(impact.financialImpact.totalAssetsDelta, 800);
  assert.equal(impact.financialImpact.totalEquityDelta, 800);
});

// ============================================================================
// 4. Adversarial / Hallucination Rejections (ALL must return undefined)
// ============================================================================
check('4a. Rejects unstated amount without an open balance', () => {
  assert.equal(
    compile([
      {
        source: 'Bought office supplies by bank.',
        title: 'Unstated Supplies Purchase',
        debit: { name: 'Office Supplies Expense', category: 'EXPENSE' },
        credit: bank
      }
    ]),
    undefined
  );
});

check('4b. Rejects FULL_REMAINING contradicted by partial wording ("paid a deposit of the balance")', () => {
  assert.equal(
    compile([
      {
        source: 'Bought goods for SGD 1,000 on credit.',
        title: 'Credit Purchase',
        debit: { name: 'Inventory', category: 'ASSET' },
        credit: ap
      },
      {
        source: 'Paid a deposit of the balance by bank.',
        title: 'Contradictory Deposit Settlement',
        debit: ap,
        credit: bank,
        clears: 1,
        settlementBasis: 'FULL_REMAINING'
      }
    ]),
    undefined
  );
});

check('4c. Rejects overpayment (> remaining)', () => {
  assert.equal(
    compile([
      {
        source: 'Billed customer SGD 1,000 on credit.',
        title: 'Invoice',
        debit: ar,
        credit: salesRevenue
      },
      {
        source: 'Received SGD 1,001 by bank.',
        title: 'Overpayment',
        debit: bank,
        credit: ar,
        clears: 1
      }
    ]),
    undefined
  );
});

check('4d. Rejects over-amortisation (elapsedPeriods > totalPeriods and exceeding remaining asset base)', () => {
  const prepaid = { name: 'Prepaid Rent', category: 'ASSET' };
  const rentExp = { name: 'Rent Expense', category: 'EXPENSE' };

  assert.equal(
    compile([
      {
        source: 'Paid SGD 1,200 for 12 months prepaid rent by bank.',
        title: 'Prepaid Rent',
        debit: prepaid,
        credit: bank
      },
      {
        source: 'Recognised 13 months rent expense.',
        title: 'Excess Elapsed Periods',
        debit: rentExp,
        credit: prepaid,
        allocation: {
          basis: 'STRAIGHT_LINE',
          totalPeriods: 12,
          elapsedPeriods: 13,
          periodUnit: 'MONTH',
          basisEvent: 1
        }
      }
    ]),
    undefined
  );

  assert.equal(
    compile([
      {
        source: 'Paid SGD 1,200 for 12 months prepaid rent by bank.',
        title: 'Prepaid Rent',
        debit: prepaid,
        credit: bank
      },
      {
        source: 'Recognised 7 months rent expense.',
        title: 'First Allocation',
        debit: rentExp,
        credit: prepaid,
        allocation: {
          basis: 'STRAIGHT_LINE',
          totalPeriods: 12,
          elapsedPeriods: 7,
          periodUnit: 'MONTH',
          basisEvent: 1
        }
      },
      {
        source: 'Recognised 6 months rent expense.',
        title: 'Over-Allocation',
        debit: rentExp,
        credit: prepaid,
        allocation: {
          basis: 'STRAIGHT_LINE',
          totalPeriods: 12,
          elapsedPeriods: 6,
          periodUnit: 'MONTH',
          basisEvent: 1
        }
      }
    ]),
    undefined
  );
});

check('4e. Rejects uncorroborated FX rate (mismatched rate or omitted rate with USD text)', () => {
  assert.equal(
    compile([
      {
        source: 'Bought inventory for USD 1,000 at spot rate 1.35 by bank.',
        title: 'Mismatched FX Rate',
        debit: { name: 'Inventory', category: 'ASSET' },
        credit: bank,
        fx: { currency: 'USD', spotRate: 1.4 }
      }
    ]),
    undefined
  );

  assert.equal(
    compile([
      {
        source: 'Bought inventory for USD 1,000 by bank.',
        title: 'Omitted FX Rate',
        debit: { name: 'Inventory', category: 'ASSET' },
        credit: bank
      }
    ]),
    undefined
  );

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
});

check('4f. Rejects uncorroborated GST rate when text has no percentage', () => {
  assert.equal(
    compile([
      {
        source: 'Bought equipment for SGD 1,000 on credit.',
        title: 'Fabricated GST',
        debit: equipment,
        credit: ap,
        gst: {
          ratePercent: 9,
          basis: 'EXCLUSIVE',
          taxAccount: inputGst
        }
      }
    ]),
    undefined
  );
});

check('4g. Rejects fabricated allocation period when text gives no duration', () => {
  const prepaid = { name: 'Prepaid Insurance', category: 'ASSET' };
  const insExp = { name: 'Insurance Expense', category: 'EXPENSE' };
  assert.equal(
    compile([
      {
        source: 'Paid SGD 1,200 for prepaid insurance by bank.',
        title: 'Prepaid Insurance',
        debit: prepaid,
        credit: bank
      },
      {
        source: 'Recognised 1 month insurance expense.',
        title: 'Fabricated 12-Month Period',
        debit: insExp,
        credit: prepaid,
        allocation: {
          basis: 'STRAIGHT_LINE',
          totalPeriods: 12,
          elapsedPeriods: 1,
          periodUnit: 'MONTH',
          basisEvent: 1
        }
      }
    ]),
    undefined
  );
});

check('4h. Rejects ambiguous clearsPrior when two open balances share the same name/tx', () => {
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
        transactionId: 'tx-shared',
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
        transactionId: 'tx-shared',
        originalAmount: 800,
        settledAmount: 0,
        remainingAmount: 800,
        currency: 'SGD'
      }
    ]
  };

  assert.equal(
    compile(
      [
        {
          source: 'Customer settled SGD 500 by bank.',
          title: 'Ambiguous Prior Settlement',
          debit: bank,
          credit: ar,
          clearsPrior: 'Trade Receivables'
        }
      ],
      { priorContext: ambiguousContext }
    ),
    undefined
  );
  assert.equal(
    compile(
      [
        {
          source: 'Customer settled SGD 500 by bank.',
          title: 'Ambiguous Shared Tx Prior Settlement',
          debit: bank,
          credit: ar,
          clearsPrior: 'tx-shared'
        }
      ],
      { priorContext: ambiguousContext }
    ),
    undefined
  );
});

check('4i. Rejects double reversal (reverses: 1 twice)', () => {
  assert.equal(
    compile([
      {
        source: 'Bought supplies for SGD 500 on credit.',
        title: 'Supplies Purchase',
        debit: { name: 'Office Supplies Expense', category: 'EXPENSE' },
        credit: ap
      },
      {
        source: 'Reversed entry 1.',
        title: 'First Reversal',
        reverses: 1
      },
      {
        source: 'Reversed entry 1 again.',
        title: 'Second Reversal',
        reverses: 1
      }
    ]),
    undefined
  );
});

check('4j. Rejects reversing a partially settled or partially allocated event', () => {
  // Partially settled
  assert.equal(
    compile([
      {
        source: 'Bought inventory for SGD 1,000 on credit.',
        title: 'Inventory Purchase',
        debit: { name: 'Inventory', category: 'ASSET' },
        credit: ap
      },
      {
        source: 'Paid SGD 400 by bank.',
        title: 'Partial Settlement',
        debit: ap,
        credit: bank,
        clears: 1
      },
      {
        source: 'Reversed entry 1.',
        title: 'Reversal After Partial Settlement',
        reverses: 1
      }
    ]),
    undefined
  );

  // Partially allocated
  const prepaid = { name: 'Prepaid Insurance', category: 'ASSET' };
  const insExp = { name: 'Insurance Expense', category: 'EXPENSE' };
  assert.equal(
    compile([
      {
        source: 'Paid SGD 1,200 for 12 months prepaid insurance by bank.',
        title: 'Prepaid Insurance',
        debit: prepaid,
        credit: bank
      },
      {
        source: 'Recognised 1 month insurance expense.',
        title: 'Partial Allocation',
        debit: insExp,
        credit: prepaid,
        allocation: {
          basis: 'STRAIGHT_LINE',
          totalPeriods: 12,
          elapsedPeriods: 1,
          periodUnit: 'MONTH',
          basisEvent: 1
        }
      },
      {
        source: 'Reversed entry 1.',
        title: 'Reversal After Partial Allocation',
        reverses: 1
      }
    ]),
    undefined
  );
});

check('4k. Rejects account category flip across events (ASSET then EXPENSE)', () => {
  assert.equal(
    compile([
      {
        source: 'Bought office equipment for SGD 1,000 by bank.',
        title: 'Equipment Purchase',
        debit: { name: 'Office Equipment', category: 'ASSET' },
        credit: bank
      },
      {
        source: 'Paid SGD 200 for office equipment by bank.',
        title: 'Category Flip',
        debit: { name: 'Office Equipment', category: 'EXPENSE' },
        credit: bank
      }
    ]),
    undefined
  );
});

check('4l. journalEventProvenance returns undefined for forged plain object (WeakMap unforgeability)', () => {
  const realGroups = compile([
    {
      source: 'Paid SGD 300 for office supplies by bank.',
      title: 'Office Supplies',
      debit: { name: 'Office Supplies Expense', category: 'EXPENSE' },
      credit: bank
    }
  ]);
  assert.ok(realGroups && realGroups.length === 1);
  assert.equal(journalEventProvenance(realGroups[0])?.kind, 'EXPLICIT');

  const forgedGroup = {
    ...realGroups[0],
    lines: realGroups[0].lines.map((l) => ({ ...l }))
  };
  assert.equal(journalEventProvenance(forgedGroup), undefined);
});

console.log(`PASS: ${passedChecks} test scenarios passed in test_multi_event_accounting_engine.mjs`);
