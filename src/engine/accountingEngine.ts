import { expenseCreditAccount } from './accountRoles';
import type {
  AccountingStandard,
  AccountingScenarioState,
  JournalEntryGroup,
  JournalLine,
  FinancialImpactSummary,
  JournalAuthorityStatus
} from '../types/accounting';
import { getCitation } from '../standards/standardsKnowledge';
import { formatSingaporeDate } from '../utils/dateUtils';
import { extractStatedPaymentInstrument, isPhysicalCashAccount } from './basicTransactions';
import { formatFxRateEquation } from '../utils/fxRatePresentation';

function accumulateFinancialImpactCents(groups: JournalEntryGroup[]) {
  let assetsCents = 0;
  let liabCents = 0;
  let directEquityCents = 0;
  let pnlCents = 0;
  let ociCents = 0;

  for (const grp of groups) {
    for (const line of grp.lines) {
      const debitCents = Math.round((line.debit || 0) * 100);
      const creditCents = Math.round((line.credit || 0) * 100);
      if (line.category === 'ASSET') {
        assetsCents += debitCents - creditCents;
      } else if (line.category === 'LIABILITY') {
        liabCents += creditCents - debitCents;
      } else if (line.category === 'EQUITY') {
        directEquityCents += creditCents - debitCents;
      } else if (line.category === 'REVENUE' || line.category === 'EXPENSE') {
        pnlCents += creditCents - debitCents;
      } else if (line.category === 'OTHER_COMPREHENSIVE_INCOME') {
        ociCents += creditCents - debitCents;
      }
    }
  }

  return { assetsCents, liabCents, directEquityCents, pnlCents, ociCents };
}

function computeFinancialImpact(groups: JournalEntryGroup[], functionalCurrency: string): FinancialImpactSummary {
  const { assetsCents, liabCents, directEquityCents, pnlCents, ociCents } = accumulateFinancialImpactCents(groups);
  const toMoney = (cents: number) => (cents === 0 ? 0 : cents / 100);
  return {
    totalAssetsDelta: toMoney(assetsCents),
    totalLiabilitiesDelta: toMoney(liabCents),
    totalEquityDelta: toMoney(directEquityCents + pnlCents + ociCents),
    pnlImpact: toMoney(pnlCents),
    ociImpact: toMoney(ociCents),
    functionalCurrency
  };
}

export function formatFinancialStatementImpact(groups: JournalEntryGroup[], functionalCurrency = 'SGD'): string {
  if (!groups.length) return '';
  const func = functionalCurrency.toUpperCase();
  const { assetsCents, liabCents, directEquityCents, pnlCents, ociCents } = accumulateFinancialImpactCents(groups);
  const totalEquityCents = directEquityCents + pnlCents + ociCents;
  const equationBalanced = assetsCents === liabCents + totalEquityCents;

  const fmtAbs = (cents: number) =>
    `${func} ${(Math.abs(cents) / 100).toLocaleString('en-SG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const fmtSigned = (cents: number) =>
    cents === 0 ? `${func} 0.00` : `${cents > 0 ? '+' : '-'}${fmtAbs(cents)}`;

  const movements = new Map<string, { accountName: string; category: JournalLine['category']; netDebitCents: number }>();
  for (const grp of groups) {
    for (const line of grp.lines) {
      const accountName = line.accountName.trim();
      const mapKey = `${line.category}::${accountName.toLowerCase()}`;
      const netDelta = Math.round((line.debit || 0) * 100) - Math.round((line.credit || 0) * 100);
      const existing = movements.get(mapKey);
      if (existing) {
        existing.netDebitCents += netDelta;
      } else {
        movements.set(mapKey, { accountName, category: line.category, netDebitCents: netDelta });
      }
    }
  }

  const lines = [
    '### Financial statement impact',
    `* **Balance Sheet**: Assets ${fmtSigned(assetsCents)} · Liabilities ${fmtSigned(liabCents)} · Equity ${fmtSigned(totalEquityCents)}${directEquityCents !== 0 ? ` (Direct equity: ${fmtSigned(directEquityCents)})` : ''}`,
    `* **Income Statement & OCI**: Profit or Loss ${fmtSigned(pnlCents)} · OCI ${fmtSigned(ociCents)}`,
    `* **Accounting Equation (ΔAssets = ΔLiabilities + ΔEquity)**: ${fmtSigned(assetsCents)} = ${fmtSigned(liabCents)} + ${fmtSigned(totalEquityCents)} (${equationBalanced ? 'Balanced' : 'Unbalanced'})`,
    '* **Net Account Movements**:'
  ];

  for (const item of movements.values()) {
    const netLabel = item.netDebitCents > 0
      ? `Dr ${fmtAbs(item.netDebitCents)}`
      : item.netDebitCents < 0
        ? `Cr ${fmtAbs(item.netDebitCents)}`
        : `${func} 0.00`;
    lines.push(`  * ${item.accountName} (${item.category}): ${netLabel}`);
  }

  return lines.join('\n');
}

export function calculateDoubleEntries(
  scenario: AccountingScenarioState,
  standard: AccountingStandard
): {
  groups: JournalEntryGroup[];
  financialImpact: FinancialImpactSummary;
} {
  const groups: JournalEntryGroup[] = [];
  const stdPrefix = standard === 'SFRS_I' ? 'SFRS(I)' : 'IFRS';
  const stdPrefix1 = standard === 'SFRS_I' ? 'SFRS(I) 1-1' : 'IAS 1';
  const stdPrefix21 = standard === 'SFRS_I' ? 'SFRS(I) 1-21' : 'IAS 21';
  const stdPrefix16 = standard === 'SFRS_I' ? 'SFRS(I) 16' : 'IFRS 16';

  const func = (scenario.functionalCurrency || 'SGD').toUpperCase();
  const foreign = (scenario.transactionCurrency || 'USD').toUpperCase();
  const isForeign = func !== foreign;

  const defaultStatus: JournalAuthorityStatus = scenario.authorityStatus ||
    (scenario.scenarioType === 'UNRECOGNIZED'
      ? 'AI_PROPOSED'
      : (scenario.missingFacts && scenario.missingFacts.length > 0 ? 'CONDITIONAL' : 'DETERMINISTIC'));

  const saleRequested = scenario.saleAmountForeign !== undefined ||
    /\b(?:sold|sell|selling|disposed|disposal|derecognised|derecognition|sale)\b/i.test(scenario.rawQuery);
  const isValidSingaporeDate = (value?: string): boolean => {
    const match = value?.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (!match) return false;
    const day = Number(match[1]);
    const month = Number(match[2]);
    const year = Number(match[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  };
  const hasCompleteFxFacts = Boolean(
    isValidSingaporeDate(scenario.purchaseDate) &&
    Number.isFinite(scenario.purchaseAmountForeign) && (scenario.purchaseAmountForeign ?? 0) > 0 &&
    Number.isFinite(scenario.purchaseFxRate) && (scenario.purchaseFxRate ?? 0) > 0 &&
    (!saleRequested || (isValidSingaporeDate(scenario.saleDate) &&
      Number.isFinite(scenario.saleAmountForeign) && (scenario.saleAmountForeign ?? 0) > 0 &&
      Number.isFinite(scenario.saleFxRate) && (scenario.saleFxRate ?? 0) > 0))
  );
  if ((scenario.scenarioType === 'EQUITY_INVESTMENT_FX' || (scenario.purchaseAmountForeign ?? 0) > 0) &&
      (!scenario.isComplete || scenario.missingFields.length > 0 || !hasCompleteFxFacts)) {
    return {
      groups: [],
      financialImpact: {
        totalAssetsDelta: 0,
        totalLiabilitiesDelta: 0,
        totalEquityDelta: 0,
        pnlImpact: 0,
        ociImpact: 0,
        functionalCurrency: func
      }
    };
  }

  // =========================================================================
  // SCENARIO 0: UNIVERSAL DIRECT GROUPS (From Gemini API or Smart Engine)
  // =========================================================================
  if (scenario.directGroups && scenario.directGroups.length > 0) {
    const normalizedGroups = scenario.directGroups.map((grp) => ({
      ...grp,
      authorityStatus: grp.authorityStatus || defaultStatus
    }));

    return {
      groups: normalizedGroups,
      financialImpact: computeFinancialImpact(normalizedGroups, func)
    };
  }

  // =========================================================================
  // SCENARIO 1: GENERAL OPERATING EXPENSES (Entertainment, Travel, Utilities, etc.)
  // =========================================================================
  if (scenario.scenarioType === 'GENERAL_EXPENSE' && scenario.isComplete && scenario.amount !== undefined && scenario.amount > 0 && scenario.expenseAccountName && scenario.paymentMethodAccountName) {
    const amt = scenario.amount;
    const expenseTitle = scenario.expenseAccountName;
    const credit = expenseCreditAccount(scenario.paymentMethodAccountName);
    const paymentAccount = credit.name;
    const payable = credit.category === 'LIABILITY';

    const lines: JournalLine[] = [
      {
        id: 'line-exp-dr',
        accountCode: '5310',
        accountName: `${expenseTitle} (P&L)`,
        category: 'EXPENSE',
        debit: amt,
        credit: 0,
        lineExplanation: `Recognition of business operating expense in the income statement under the accrual basis.`
      },
      {
        id: 'line-exp-cr',
        accountCode: credit.code,
        accountName: paymentAccount,
        category: credit.category,
        debit: 0,
        credit: amt,
        lineExplanation: payable ? `Recognise the amount owed in ${paymentAccount}. No cash leaves the business.` : (() => {
          const stated = !isPhysicalCashAccount(paymentAccount) ? extractStatedPaymentInstrument(scenario.rawQuery || '') : undefined;
          return stated
            ? `Settlement of expense ${stated === 'cheque' ? 'by cheque' : `via ${stated}`}.`
            : `Settlement of expense via cash/bank fund transfer.`;
        })()
      }
    ];

    groups.push({
      id: 'grp-general-expense',
      eventDate: formatSingaporeDate(new Date()),
      title: scenario.transactionTitle || `Payment of ${expenseTitle}`,
      summary: payable ? `${func} ${amt.toLocaleString()} credited to ${paymentAccount}` : `Payment of ${func} ${amt.toLocaleString()} via ${paymentAccount}`,
      lines,
      totalDebit: amt,
      totalCredit: amt,
      isBalanced: true,
      citations: [
        getCitation('IAS1_EXPENSE_RECOGNITION', standard)
      ],
      rationalePoints: [
        `Under ${stdPrefix1} §27-§28: Recognise the expense when incurred.`,
        `Debit Rule: Expenses increase on the debit side as they reduce equity / profit.`,
        payable ? 'The credit increases current liabilities.' : 'The credit reduces cash or bank assets.'
      ]
    });
  }

  // =========================================================================
  // SCENARIO 2: LEASE ACCOUNTING (IFRS 16 / SFRS(I) 16)
  // =========================================================================
  else if (scenario.scenarioType === 'LEASE_IFRS16') {
    if (
      !scenario.isComplete ||
      !scenario.leaseTermMonths ||
      scenario.leaseTermMonths <= 0 ||
      !scenario.leasePaymentMonthly ||
      scenario.leasePaymentMonthly <= 0 ||
      scenario.leaseDiscountRateAnnual === undefined ||
      scenario.leaseDiscountRateAnnual < 0
    ) {
      return { groups: [], financialImpact: { totalAssetsDelta: 0, totalLiabilitiesDelta: 0, totalEquityDelta: 0, pnlImpact: 0, ociImpact: 0, functionalCurrency: func } };
    }
    const termMonths = scenario.leaseTermMonths;
    const termYears = scenario.leaseTermYears && scenario.leaseTermYears > 0
      ? scenario.leaseTermYears
      : Math.round((termMonths / 12) * 10) / 10;
    const monthlyRent = scenario.leasePaymentMonthly;
    const annualRate = scenario.leaseDiscountRateAnnual / 100;
    const monthlyRate = annualRate / 12;

    const computeMonth1EndIso = (isoDate: string): string | undefined => {
      const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (!m) return undefined;
      const y = parseInt(m[1], 10);
      const mo = parseInt(m[2], 10);
      const d = parseInt(m[3], 10);
      const start = new Date(Date.UTC(y, mo - 1, d));
      if (start.getUTCFullYear() !== y || start.getUTCMonth() + 1 !== mo || start.getUTCDate() !== d) {
        return undefined;
      }
      let endUtc: Date;
      if (d === 1) {
        // 1st of month -> last day of the same month (e.g. 2026-07-01 -> 2026-07-31)
        endUtc = new Date(Date.UTC(y, mo, 0));
      } else {
        // Mid-month commencement -> same day next month (clamped to target month length) minus 1 day
        const nextMonthLastDay = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
        const clampedDay = Math.min(d, nextMonthLastDay);
        endUtc = new Date(Date.UTC(y, mo, clampedDay - 1));
      }
      return endUtc.toISOString().slice(0, 10);
    };

    const commDateIso = scenario.leaseCommencementDate?.trim() || undefined;
    const month1EndIso = commDateIso ? computeMonth1EndIso(commDateIso) : undefined;
    const inceptionEventDate = commDateIso ? formatSingaporeDate(commDateIso) : 'Commencement Date';
    const month1EventDate = month1EndIso ? formatSingaporeDate(month1EndIso) : 'End of Month 1';

    let pvLiability = 0;
    if (monthlyRate > 0) {
      pvLiability = monthlyRent * ((1 - Math.pow(1 + monthlyRate, -termMonths)) / monthlyRate);
    } else {
      pvLiability = monthlyRent * termMonths;
    }
    const pvLiabilityCents = Math.round(pvLiability * 100);
    pvLiability = pvLiabilityCents / 100;

    const monthlyRentCents = Math.round(monthlyRent * 100);
    const interestM1Cents = Math.round(pvLiabilityCents * monthlyRate);
    const principalM1Cents = monthlyRentCents - interestM1Cents;
    if (pvLiabilityCents <= 0 || principalM1Cents < 0) {
      return { groups: [], financialImpact: { totalAssetsDelta: 0, totalLiabilitiesDelta: 0, totalEquityDelta: 0, pnlImpact: 0, ociImpact: 0, functionalCurrency: func } };
    }
    const interestM1 = interestM1Cents / 100;
    const principalM1 = principalM1Cents / 100;

    // Inception
    const inceptionLines: JournalLine[] = [
      {
        id: 'line-lease-rou',
        accountCode: '1700',
        accountName: 'Right-of-Use (ROU) Asset - Leased Premises',
        category: 'ASSET',
        debit: pvLiability,
        credit: 0,
        lineExplanation: `Capitalization of right-of-use asset measured at initial present value of ${termMonths} monthly lease payments of ${func} ${monthlyRent.toLocaleString()} discounted at ${(annualRate * 100).toFixed(1)}% p.a.`
      },
      {
        id: 'line-lease-liab',
        accountCode: '2600',
        accountName: 'Lease Liability',
        category: 'LIABILITY',
        debit: 0,
        credit: pvLiability,
        lineExplanation: `Initial recognition of lease liability measured at present value of future lease payments.`
      }
    ];

    groups.push({
      id: 'grp-lease-inception',
      eventDate: inceptionEventDate,
      title: 'Initial Recognition of Lease (Commencement Date)',
      summary: `Inception of ${termYears}-year lease (${termMonths} months @ ${func} ${monthlyRent.toLocaleString()}/mo), PV: ${func} ${pvLiability.toLocaleString()}`,
      lines: inceptionLines,
      totalDebit: pvLiability,
      totalCredit: pvLiability,
      isBalanced: true,
      citations: [
        getCitation('IFRS16_LEASE_INCEPTION', standard),
        getCitation('IFRS16_SUBSEQUENT_MEASUREMENT', standard)
      ],
      rationalePoints: [
        `Under ${stdPrefix16} §22: At commencement date, lessee recognizes a right-of-use asset and a lease liability on balance sheet.`,
        `Under ${stdPrefix16} §26: The lease liability is measured at present value of future payments discounted using the lessee's IBR (${(annualRate * 100).toFixed(1)}% p.a.).`
      ]
    });

    // Month 1 Payment (omit zero-value interest/principal lines, e.g. 0% IBR)
    const paymentLines: JournalLine[] = [];
    if (principalM1Cents > 0) {
      paymentLines.push({
        id: 'line-lease-pay-liab',
        accountCode: '2600',
        accountName: 'Lease Liability (Principal Portion)',
        category: 'LIABILITY',
        debit: principalM1,
        credit: 0,
        lineExplanation: `Reduction in lease liability principal balance.`
      });
    }
    if (interestM1Cents > 0) {
      paymentLines.push({
        id: 'line-lease-pay-interest',
        accountCode: '6200',
        accountName: 'Finance Costs / Lease Interest Expense (P&L)',
        category: 'EXPENSE',
        debit: interestM1,
        credit: 0,
        lineExplanation: `Interest expense accrued on opening lease liability at monthly rate of ${(monthlyRate * 100).toFixed(3)}%.`
      });
    }
    paymentLines.push({
      id: 'line-lease-pay-bank',
      accountCode: '1010',
      accountName: 'Cash / Bank',
      category: 'ASSET',
      debit: 0,
      credit: monthlyRentCents / 100,
      lineExplanation: `Monthly contractual rental payment.`
    });

    const payDrCents = paymentLines.reduce((sum, l) => sum + Math.round(l.debit * 100), 0);
    const payCrCents = paymentLines.reduce((sum, l) => sum + Math.round(l.credit * 100), 0);
    groups.push({
      id: 'grp-lease-payment-m1',
      eventDate: month1EventDate,
      title: 'First Month Lease Payment & Interest Expense',
      summary: interestM1Cents > 0
        ? `Payment of ${func} ${monthlyRent.toLocaleString()} (Principal: ${func} ${principalM1.toLocaleString()}, Interest: ${func} ${interestM1.toLocaleString()})`
        : `Payment of ${func} ${monthlyRent.toLocaleString()} (Principal: ${func} ${principalM1.toLocaleString()}, Interest: ${func} 0.00 at 0% IBR)`,
      lines: paymentLines,
      totalDebit: payDrCents / 100,
      totalCredit: payCrCents / 100,
      isBalanced: payDrCents > 0 && payDrCents === payCrCents,
      citations: [
        getCitation('IFRS16_SUBSEQUENT_MEASUREMENT', standard)
      ],
      rationalePoints: [
        `Under ${stdPrefix16} §36: Each lease payment is apportioned between finance charge (interest) and liability reduction.`
      ]
    });

    // Depreciation
    const monthlyDeprCents = Math.round(pvLiabilityCents / termMonths);
    const monthlyDepr = monthlyDeprCents / 100;
    const deprLines: JournalLine[] = [
      {
        id: 'line-lease-depr-exp',
        accountCode: '5200',
        accountName: 'Depreciation Expense - Right-of-Use Asset (P&L)',
        category: 'EXPENSE',
        debit: monthlyDepr,
        credit: 0,
        lineExplanation: `Monthly straight-line depreciation of ROU Asset over ${termMonths} months.`
      },
      {
        id: 'line-lease-acc-depr',
        accountCode: '1790',
        accountName: 'Accumulated Depreciation - Right-of-Use Asset',
        category: 'ASSET',
        debit: 0,
        credit: monthlyDepr,
        lineExplanation: `Contra-asset account accumulated depreciation on ROU asset.`
      }
    ];

    groups.push({
      id: 'grp-lease-depr-m1',
      eventDate: month1EventDate,
      title: 'First Month ROU Asset Depreciation',
      summary: `Straight-line depreciation of ${func} ${monthlyDepr.toLocaleString()} per month`,
      lines: deprLines,
      totalDebit: monthlyDepr,
      totalCredit: monthlyDepr,
      isBalanced: monthlyDeprCents > 0,
      citations: [
        getCitation('IFRS16_SUBSEQUENT_MEASUREMENT', standard)
      ],
      rationalePoints: [
        `Under ${stdPrefix16} §31: ROU Asset is depreciated over the lease term on a straight-line basis.`
      ]
    });
  }

  // =========================================================================
  // SCENARIO 3: EQUITY INVESTMENTS IN FOREIGN CURRENCY (IFRS 9 / IAS 21)
  // =========================================================================
  else if (scenario.scenarioType === 'EQUITY_INVESTMENT_FX' || ((scenario.purchaseAmountForeign ?? 0) > 0)) {
    const purchaseAmountForeign = scenario.purchaseAmountForeign!;
    const buyRate = scenario.purchaseFxRate!;
    const buyRateEquation = formatFxRateEquation(buyRate, foreign, func);
    const purchaseFunctional = Math.round((purchaseAmountForeign * buyRate) * 100) / 100;
    const classification = scenario.classification || 'FVTPL';

    // Entry 1: Initial Acquisition
    const buyLines: JournalLine[] = [
      {
        id: 'line-buy-dr',
        accountCode: classification === 'FVTPL' ? '1210' : '1220',
        accountName: `Financial Asset at ${classification} (${scenario.assetName || 'Equity Shares'})`,
        category: 'ASSET',
        debit: purchaseFunctional,
        credit: 0,
        foreignCurrency: isForeign ? foreign : undefined,
        foreignDebit: isForeign ? purchaseAmountForeign : undefined,
        exchangeRate: isForeign ? buyRate : undefined,
        lineExplanation: `Initial fair value recognition of ${scenario.quantity ? `${scenario.quantity.toLocaleString()} shares of ` : ''}${scenario.assetName} (${foreign} ${purchaseAmountForeign.toLocaleString()}) translated at the spot rate (${buyRateEquation}).`
      },
      {
        id: 'line-buy-cr',
        accountCode: '1010',
        accountName: `Cash / Bank (${isForeign ? `${foreign} Account` : func})`,
        category: 'ASSET',
        debit: 0,
        credit: purchaseFunctional,
        foreignCurrency: isForeign ? foreign : undefined,
        foreignCredit: isForeign ? purchaseAmountForeign : undefined,
        exchangeRate: isForeign ? buyRate : undefined,
        lineExplanation: `Payment of ${foreign} ${purchaseAmountForeign.toLocaleString()} translated at transaction spot rate.`
      }
    ];

    groups.push({
      id: 'grp-purchase',
      eventDate: formatSingaporeDate(scenario.purchaseDate!),
      title: `Initial Recognition of ${scenario.assetName || 'Investment'}`,
      summary: `Acquisition of ${foreign} ${purchaseAmountForeign.toLocaleString()} shares at spot rate (${buyRateEquation})`,
      lines: buyLines,
      totalDebit: purchaseFunctional,
      totalCredit: purchaseFunctional,
      isBalanced: true,
      citations: [
        getCitation('IFRS9_INITIAL_MEASUREMENT', standard),
        getCitation('IAS21_INITIAL_FOREIGN_CURRENCY', standard),
        getCitation('IFRS9_EQUITY_CLASSIFICATION', standard)
      ],
      rationalePoints: [
        `Under ${stdPrefix} 9 §5.1.1: Financial assets are initially recorded at fair value. FVTPL applies by default for equities unless irrevocable FVTOCI is elected.`,
        `Under ${stdPrefix21} §21: Foreign currency transactions are recorded using the spot rate on transaction date (${buyRateEquation}). Source: ${scenario.fxSource || 'Frankfurter API / ECB Reference'}.`
      ]
    });

    // Entry 2: Sale / Derecognition
    if (scenario.saleAmountForeign && scenario.saleAmountForeign > 0) {
      const sellRate = scenario.saleFxRate!;
      const sellRateEquation = formatFxRateEquation(sellRate, foreign, func);
      const saleFunctional = Math.round((scenario.saleAmountForeign * sellRate) * 100) / 100;
      const totalNetGainLoss = Math.round((saleFunctional - purchaseFunctional) * 100) / 100;

      const stockGainForeign = scenario.saleAmountForeign - purchaseAmountForeign;
      const stockGainFunctional = Math.round((stockGainForeign * sellRate) * 100) / 100;
      // Allocate the rounding residual to FX so the components match the booked cash and cost.
      const fxGainFunctional = Math.round((totalNetGainLoss - stockGainFunctional) * 100) / 100;

      const sellLines: JournalLine[] = [];

      sellLines.push({
        id: 'line-sell-dr-bank',
        accountCode: '1010',
        accountName: `Cash / Bank (${isForeign ? `${foreign} Account` : func})`,
        category: 'ASSET',
        debit: saleFunctional,
        credit: 0,
        foreignCurrency: isForeign ? foreign : undefined,
        foreignDebit: isForeign ? scenario.saleAmountForeign : undefined,
        exchangeRate: isForeign ? sellRate : undefined,
        lineExplanation: `Gross disposal proceeds of ${foreign} ${scenario.saleAmountForeign.toLocaleString()} received, translated at the disposal spot rate (${sellRateEquation}).`
      });

      sellLines.push({
        id: 'line-sell-cr-asset',
        accountCode: classification === 'FVTPL' ? '1210' : '1220',
        accountName: `Financial Asset at ${classification} (${scenario.assetName || 'Equity Shares'})`,
        category: 'ASSET',
        debit: 0,
        credit: purchaseFunctional,
        foreignCurrency: isForeign ? foreign : undefined,
        foreignCredit: isForeign ? purchaseAmountForeign : undefined,
        exchangeRate: isForeign ? buyRate : undefined,
        lineExplanation: `Derecognition of investment carrying amount of ${func} ${purchaseFunctional.toLocaleString()}.`
      });

      // Always bifurcate FX gain/loss unless explicitly disabled
      if (scenario.bifurcateFxGain !== false) {
        if (stockGainFunctional > 0) {
          sellLines.push({
            id: 'line-sell-stock-gain',
            accountCode: '4510',
            accountName: `Fair Value Gain on Shares (${scenario.assetName}) [P&L]`,
            category: 'REVENUE',
            debit: 0,
            credit: stockGainFunctional,
            lineExplanation: `Stock appreciation gain of ${foreign} ${stockGainForeign.toLocaleString()} translated at the disposal spot rate (${sellRateEquation}).`
          });
        } else if (stockGainFunctional < 0) {
          sellLines.push({
            id: 'line-sell-stock-loss',
            accountCode: '5500',
            accountName: `Fair Value Loss on Shares (${scenario.assetName || 'Equity Shares'}) [P&L]`,
            category: 'EXPENSE',
            debit: -stockGainFunctional,
            credit: 0,
            lineExplanation: `Share price loss of ${foreign} ${Math.abs(stockGainForeign).toLocaleString()} translated at the disposal spot rate (${sellRateEquation}).`
          });
        }

        if (fxGainFunctional > 0) {
          sellLines.push({
            id: 'line-sell-fx-gain',
            accountCode: '4600',
            accountName: `Realized Foreign Exchange Gain (${foreign}/${func}) [P&L / ${stdPrefix21}]`,
            category: 'REVENUE',
            debit: 0,
            credit: fxGainFunctional,
            lineExplanation: `Realized foreign currency appreciation on initial capital of ${foreign} ${purchaseAmountForeign.toLocaleString()} as the spot rate moved from ${buyRateEquation} to ${sellRateEquation} (${func} ${(sellRate - buyRate).toFixed(4)} increase per ${foreign}).`
          });
        } else if (fxGainFunctional < 0) {
          sellLines.push({
            id: 'line-sell-fx-loss',
            accountCode: '5600',
            accountName: `Realized Foreign Exchange Loss (${foreign}/${func}) [P&L / ${stdPrefix21}]`,
            category: 'EXPENSE',
            debit: Math.abs(fxGainFunctional),
            credit: 0,
            lineExplanation: `Realized foreign currency depreciation on initial capital.`
          });
        }
      } else {
        if (totalNetGainLoss > 0) {
          sellLines.push({
            id: 'line-sell-gain',
            accountCode: '4500',
            accountName: `Net Gain on Financial Assets at ${classification} (P&L)`,
            category: 'REVENUE',
            debit: 0,
            credit: totalNetGainLoss,
            lineExplanation: `Combined net gain comprising stock price gain (${func} ${stockGainFunctional.toLocaleString()}) and currency gain (${func} ${fxGainFunctional.toLocaleString()}).`
          });
        } else if (totalNetGainLoss < 0) {
          sellLines.push({
            id: 'line-sell-loss',
            accountCode: '5500',
            accountName: `Net Loss on Financial Assets at ${classification} (P&L)`,
            category: 'EXPENSE',
            debit: Math.abs(totalNetGainLoss),
            credit: 0,
            lineExplanation: `Combined net loss on disposal.`
          });
        }
      }

      // Equity FVTOCI changes stay in OCI on disposal, including the currency component.
      if (classification === 'FVTOCI') {
        for (const line of sellLines) {
          if (line.category !== 'REVENUE' && line.category !== 'EXPENSE') continue;
          line.category = 'OTHER_COMPREHENSIVE_INCOME';
          line.accountCode = '3410';
          line.accountName = `Equity FVTOCI ${line.id.includes('-fx-') ? 'currency' : 'fair value'} ${line.debit ? 'loss' : 'gain'} [OCI]`;
        }
      }

      const totalDr = Math.round(sellLines.reduce((s, l) => s + l.debit, 0) * 100) / 100;
      const totalCr = Math.round(sellLines.reduce((s, l) => s + l.credit, 0) * 100) / 100;

      groups.push({
        id: 'grp-sale',
        eventDate: formatSingaporeDate(scenario.saleDate!),
        title: `Derecognition / Disposal of ${scenario.assetName || 'Investment'}`,
        summary: `Sale of ${foreign} ${scenario.saleAmountForeign.toLocaleString()} shares at spot rate (${sellRateEquation})`,
        lines: sellLines,
        totalDebit: totalDr,
        totalCredit: totalCr,
        isBalanced: Math.abs(totalDr - totalCr) < 0.01,
        citations: [
          getCitation('IAS21_NON_MONETARY_FVTPL_FX', standard),
          getCitation('IAS21_MONETARY_ITEMS', standard),
          getCitation('IFRS9_EQUITY_CLASSIFICATION', standard)
        ],
        rationalePoints: [
          `Currency movement: Initial capital of ${foreign} ${purchaseAmountForeign.toLocaleString()} translated at spot rate change from ${buyRateEquation} to ${sellRateEquation} (FX movement: ${func} ${fxGainFunctional.toLocaleString()}).`,
          `Share price movement: ${func} ${stockGainFunctional.toLocaleString()}.`,
          `Both components are recognised in ${classification === 'FVTOCI' ? 'OCI without recycling' : 'profit or loss'} for this ${classification} equity investment.`
        ]
      });
    }
  }

  // =========================================================================
  // FINANCIAL IMPACT SUMMARY
  // =========================================================================
  const financialImpact = computeFinancialImpact(groups, func);

  const normalizedGroups = groups.map((grp) => ({
    ...grp,
    authorityStatus: grp.authorityStatus || defaultStatus
  }));

  return { groups: normalizedGroups, financialImpact };
}
