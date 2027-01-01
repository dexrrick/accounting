import { defaultTransactionUnderstandingService as transactions, hasUnresolvedMonetaryAmount } from './transactionUnderstandingService';
import type { AccountingScenarioState } from '../types/accounting';
import { stripReferenceIdsAndNegatedAmounts } from '../verification/journalIntegrity';

export type FollowUpIntent = 'NEW_TRANSACTION' | 'SETTLEMENT' | 'HYPOTHETICAL_PROJECTION' | 'FACT_AMENDMENT' | 'QUESTION';

export interface FactAmendment {
  field: string;
  value: string | number | boolean | null;
  priorValue?: string | number | boolean | null;
  confidence: number;
  evidence: string;
  source: 'deterministic' | 'ai';
  timestamp: string;
}

export interface FollowUpResolution {
  intent: FollowUpIntent;
  amendments?: FactAmendment[];
  clarificationNeeded?: string;
}

const CORRECTION_MARKER = /\b(i meant?|actually|correction|correct(?:ion|ed)?|rather|instead|not\s+(?:\S+\s+){1,5}but)\b/i;
const SINGLE_MONTHLY_SALARY_DECLARATION = /^\s*(?:(?:actually|i mean|correction|correct(?:ion|ed)?|rather|instead)\s*,?\s*)?(?:(?:the|my|our|his|her|their|employee['’]s|worker['’]s|staff['’]s)\s+)?(?:(?:monthly|basic|gross)\s+)?(?:salary|wages?|pay)(?:\s+for\s+cpf)?\s+(?:is|was|should\s+be)\s+(?:(?:sgd|s\$|usd|eur|gbp|\$)\s*)?\d[\d,]*(?:\.\d+)?(?:\s*(?:k|m|thousand|million))?(?:\s*(?:per\s+month|a\s+month|\/month|monthly))?[.!?]?\s*$/i;
const MONTHLY_RATE_CORRECTION_DECLARATION = /^\s*(?:actually|i mean|correction|correct(?:ion|ed)?|rather|instead)\s*,?\s*(?:(?:it|that|the\s+amount)\s+(?:is|was|should\s+be)\s+)?(?:(?:sgd|s\$|usd|eur|gbp|\$)\s*)?\d[\d,]*(?:\.\d+)?(?:\s*(?:k|m|million|thousand))?\s*(?:per\s+month|a\s+month|\/month|monthly)[.!?]?\s*$/i;

/** Recognizes a standalone salary value that can safely amend a payroll scenario. */
export function isSingleMonthlySalaryAmendment(query: string): boolean {
  return SINGLE_MONTHLY_SALARY_DECLARATION.test(query) || MONTHLY_RATE_CORRECTION_DECLARATION.test(query);
}

function parseAmount(query: string): number | undefined {
  const sanitized = stripReferenceIdsAndNegatedAmounts(query)
    .replace(/\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/g, ' ')
    .replace(/\b\d{4}[-/]\d{1,2}[-/]\d{1,2}\b/g, ' ')
    .replace(/\b\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:\s+\d{4})?\b/gi, ' ')
    .replace(/\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2}(?:st|nd|rd|th)?,?(?:\s+\d{4})?\b/gi, ' ')
    .replace(/\b\d{1,2}(?:st|nd|rd|th)\b/gi, ' ');
  // Do not treat bare numbers in a date-only correction (e.g. "the pay date was ...") as monetary amounts.
  if (/\b(?:pay\s+date|transaction\s+date|sale\s+date|invoice\s+date|event\s+date|date\s+(?:was|is))\b/i.test(sanitized) &&
      !/(?:\b(?:sgd|usd|eur|gbp)|s\$|\$)/i.test(sanitized)) {
    return undefined;
  }
  const match = sanitized.match(/(?:sgd|usd|eur|gbp|s\$|\$)?\s*(\d[\d,]*(?:\.\d+)?)(?:\s*(k|m|million|thousand)\b)?\s*(?:a\s*month|\/month|monthly|per\s*month)?/i);
  if (!match?.[1]) return undefined;
  let amount = Number(match[1].replace(/,/g, ''));
  const magnitude = match[2]?.toLowerCase();
  if (magnitude === 'k' || magnitude === 'thousand') amount *= 1000;
  if (magnitude === 'm' || magnitude === 'million') amount *= 1000000;
  return Number.isFinite(amount) && amount > 0 ? amount : undefined;
}

function primaryAmountField(scenario: AccountingScenarioState, query: string): string | undefined {
  const q = query.toLowerCase();
  switch (scenario.scenarioType) {
    case 'PAYROLL_CPF_SALARY': return 'monthlySalary';
    case 'LEASE_IFRS16':
    case 'COMMERCIAL_LEASE': return 'leasePaymentMonthly';
    case 'EQUITY_INVESTMENT_FX':
      if (q.includes('rate') || q.includes('fx')) return q.includes('sale') || q.includes('disposal') ? 'disposalFxRate' : 'acquisitionFxRate';
      return q.includes('sale') || q.includes('proceed') ? 'disposalAmount' : 'purchaseAmountForeign';
    case 'CUSTOMER_INVOICE': return q.includes('paid') || q.includes('settle') ? 'settlementAmount' : 'invoiceAmount';
    case 'SUPPLIER_INVOICE': return q.includes('paid') || q.includes('settle') ? 'settlementAmount' : 'invoiceAmount';
    case 'DEBT':
    case 'DEBT_SETTLEMENT': return q.includes('repay') || q.includes('paid') ? 'repaymentAmount' : 'principalAmount';
    default:
      // A scenario with one established amount can accept an explicit correction;
      // otherwise it must be clarified rather than guessed.
      return scenario.amount && scenario.amount > 0 ? 'amount' : undefined;
  }
}

export function resolveFactAmendment(query: string, scenario?: AccountingScenarioState | null): FollowUpResolution {
  if (!scenario || !CORRECTION_MARKER.test(query)) return { intent: 'QUESTION' };

  const field = primaryAmountField(scenario, query);
  const isFxRateField = field === 'acquisitionFxRate' || field === 'disposalFxRate';
  const expectedCurrency = scenario.scenarioType === 'EQUITY_INVESTMENT_FX'
    ? (scenario.transactionCurrency || scenario.functionalCurrency)
    : scenario.functionalCurrency;
  const corrections = isFxRateField ? [] : transactions.extractExplicitMonetaryMentionsSync(query);
  if (!isFxRateField && (corrections.length > 1 || hasUnresolvedMonetaryAmount(query) ||
      (expectedCurrency && corrections.some(m => m.currency !== expectedCurrency)))) {
    return { intent: 'FACT_AMENDMENT', clarificationNeeded: 'Which single amount and currency should replace the previous value?' };
  }
  const amount = corrections[0]?.amount ?? parseAmount(query);
  if (amount === undefined) {
    return {
      intent: 'FACT_AMENDMENT',
      clarificationNeeded: 'I recognised a correction, but could not identify the corrected value.'
    };
  }

  if (!field) {
    return {
      intent: 'FACT_AMENDMENT',
      clarificationNeeded: 'Which existing amount should be replaced by this corrected value?'
    };
  }

  return {
    intent: 'FACT_AMENDMENT',
    amendments: [{
      field,
      value: amount,
      priorValue: scenario.amount,
      confidence: 0.92,
      evidence: query,
      source: 'deterministic',
      timestamp: new Date().toISOString()
    }]
  };
}

/** Applies a validated patch immutably; journal lines are never edited directly. */
export function applyFactAmendments(
  scenario: AccountingScenarioState,
  amendments: FactAmendment[]
): AccountingScenarioState {
  const next: AccountingScenarioState = { ...scenario, factAmendments: [...(scenario.factAmendments || []), ...amendments] };
  for (const amendment of amendments) {
    if (typeof amendment.value !== 'number') continue;
    switch (amendment.field) {
      case 'monthlySalary': next.amount = amendment.value; break;
      case 'leasePaymentMonthly': next.leasePaymentMonthly = amendment.value; break;
      case 'purchaseAmountForeign': next.purchaseAmountForeign = amendment.value; break;
      case 'disposalAmount': next.saleAmountForeign = amendment.value; break;
      case 'acquisitionFxRate': next.purchaseFxRate = amendment.value; break;
      case 'disposalFxRate': next.saleFxRate = amendment.value; break;
      case 'amount': next.amount = amendment.value; break;
    }
  }
  return next;
}

/** Supplies canonical wording plus prior facts to existing deterministic calculators. */
export function buildAmendedQuery(
  scenario: AccountingScenarioState,
  amendments: FactAmendment[]
): string {
  // Replace the one identified source fact before re-running recognition.
  // Appending two competing prices can turn a correction into a split payment.
  const [change] = amendments;
  const evidence = change?.evidence?.trim() || '';
  const evidenceMentions = evidence ? transactions.extractExplicitMonetaryMentionsSync(evidence) : [];
  const hasHypotheticalOrFutureCue = /\b(?:would|could|might|if|suppose|what\s+if|assuming|hypothetic\w*|next\s+(?:month|year|week|quarter)|will\s+be|going\s+to\s+be)\b/i.test(evidence);
  const hasSingleValidEvidenceAmount = Boolean(
    evidence &&
    CORRECTION_MARKER.test(evidence) &&
    !hasHypotheticalOrFutureCue &&
    !hasUnresolvedMonetaryAmount(evidence) &&
    (
      (evidenceMentions.length === 1 && evidenceMentions[0].currency === 'SGD' && evidenceMentions[0].amount === change?.value) ||
      (evidenceMentions.length === 0 && parseAmount(evidence) === change?.value)
    )
  );
  if (amendments.length === 1 && change.field === 'amount' && typeof change.value === 'number' &&
      Number.isFinite(change.value) && change.value > 0 && scenario.functionalCurrency === 'SGD' &&
      hasSingleValidEvidenceAmount &&
      stripReferenceIdsAndNegatedAmounts(scenario.rawQuery) === scenario.rawQuery) {
    const prior = transactions.extractExplicitMonetaryMentionsSync(scenario.rawQuery);
    if (prior.length === 1 && prior[0].start >= 0 && prior[0].currency === 'SGD' &&
        prior[0].amount === change.priorValue) {
      return scenario.rawQuery.slice(0, prior[0].start) + 'SGD ' + change.value.toFixed(2) +
        scenario.rawQuery.slice(prior[0].end);
    }
  }
  const phrases = amendments.map(({ field, value }) => {
    const amount = typeof value === 'number' ? `SGD ${value.toLocaleString()}` : String(value);
    switch (field) {
      case 'monthlySalary': return `Corrected monthly salary is ${amount}.`;
      case 'leasePaymentMonthly': return `Corrected monthly lease payment is ${amount}.`;
      case 'purchaseAmountForeign': return `Corrected investment purchase amount is ${amount}.`;
      case 'disposalAmount': return `Corrected investment disposal proceeds are ${amount}.`;
      case 'acquisitionFxRate': return `Corrected acquisition FX rate is ${value}.`;
      case 'disposalFxRate': return `Corrected disposal FX rate is ${value}.`;
      default: return `Corrected transaction amount is ${amount}.`;
    }
  });
  return `${phrases.join(' ')} Original transaction context: ${scenario.rawQuery}`;
}
