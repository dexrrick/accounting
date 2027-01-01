import { bankStatementSide } from '../engine/paymentDirection';
/**
 * Semantic Transaction Understanding Service
 *
 * Side Quest 2: AI Semantic Transaction Understanding & Intelligent Query Routing
 *
 * Responsibilities:
 * 1. Converts natural-language accounting queries into structured economic transaction facts.
 * 2. Explicitly distinguishes reporting entity perspective from counterparty.
 * 3. Identifies ownership context: 'own_equity' vs. 'external_investment' vs. 'not_applicable'.
 * 4. Extracts payment status ('paid', 'unpaid', 'partially_paid').
 * 5. Provides an auditable SemanticCurrency model (distinguishing explicit, context_inference, and unknown).
 * 6. Performs runtime schema validation, fact normalization, and ambiguity assessment.
 * 7. Strictly separates transaction understanding from journal generation.
 */

import { getOpenAICompatibleConfig, type ProviderSettings } from '../types/provider';
import type {
  ConversationAccountingContext,
  FollowUpEventAnalysis,
  TargetResolutionCriteria,
  OwnershipContext,
  CounterpartyRole,
  TransactionNatureType,
  InstrumentType,
  EquityMeasurementBasis,
  UnderlyingTransactionState
} from '../types/conversationState';
import { startsNewAccountingScenario } from './conversationBoundary';
import { detectObligationIdentity, extractObligationReference } from './obligationIdentity';
import { executeStructuredLlmCall } from './aiTransport';
import type { LlmUsageCallback } from './aiUsage';
import { getRequestTimeoutMs, throwIfRequestAborted } from './requestDeadline';
import { repairAndParseAIJson } from '../utils/jsonRepair';
import { removeNegatedJournalDirectives } from '../utils/journalRequestIntent';
import { SPELLED_NUMBER_SOURCE, stripReferenceIdsAndNegatedAmounts } from '../verification/journalIntegrity';

export type SemanticExtractionTier = 'AI_REASONING' | 'DETERMINISTIC_HEURISTIC_FALLBACK';

export interface ExplicitMonetaryMention {
  valueCents: number;
  amount: number;
  currency: string;
  rail?: 'BANK' | 'CASH';
  isTotalLabel: boolean;
  start: number;
  end: number;
}

/**
 * Exact integer-cent parser for a monetary token with optional magnitude suffix.
 * Rejects fractional sub-cent digits (e.g. SGD 10.005) while preserving exact
 * scaled decimals (e.g. SGD 1.23456k = 123456 cents).
 */
export function parseExactAmountToCents(wholeRaw: string, fracRaw?: string, unitRaw?: string): number | undefined {
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(wholeRaw)) return undefined;
  const whole = wholeRaw.replace(/,/g, '');
  const rawFrac = fracRaw || '';
  if (rawFrac && !/^\d+$/.test(rawFrac)) return undefined;
  const unit = unitRaw?.toLowerCase();
  const scaleDigits = unit === 'k' || unit === 'thousand' ? 3 : unit === 'm' || unit === 'million' ? 6 : 0;
  const totalPrecision = 2 + scaleDigits;
  if (rawFrac.length > totalPrecision) {
    const overflow = rawFrac.slice(totalPrecision);
    if (/[1-9]/.test(overflow)) return undefined;
  }
  const scaledFrac = rawFrac.slice(0, totalPrecision).padEnd(totalPrecision, '0');
  const centsBig = BigInt(whole) * (10n ** BigInt(totalPrecision)) + BigInt(scaledFrac || '0');
  if (centsBig <= 0n || centsBig > BigInt(Number.MAX_SAFE_INTEGER)) return undefined;
  const cents = Number(centsBig);
  return Math.round((cents / 100) * 100) === cents ? cents : undefined;
}

const FOREIGN_CURRENCY_CODES = 'usd|eur|gbp|jpy|aud|myr|cny|rmb|hkd|nzd|cad|chf|thb|idr|inr|krw|php|vnd|twd|zar|aed|sar|brl|mxn|sek|nok|dkk|pln';
const FOREIGN_CURRENCY_NAMES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(?:u\.?s\.?|united\s+states|american)\s+dollars?\b/i, 'USD'],
  [/^australian\s+dollars?\b/i, 'AUD'],
  [/^canadian\s+dollars?\b/i, 'CAD'],
  [/^hong\s+kong\s+dollars?\b/i, 'HKD'],
  [/^new\s+zealand\s+dollars?\b/i, 'NZD'],
  [/^taiwan\s+dollars?\b/i, 'TWD'],
  [/^euros?\b/i, 'EUR'],
  [/^(?:british\s+pounds?|pounds?\s+sterling)\b/i, 'GBP'],
  [/^japanese\s+yen\b/i, 'JPY'],
  [/^malaysian\s+ringgit\b/i, 'MYR'],
  [/^(?:chinese\s+yuan|renminbi)\b/i, 'CNY'],
  [/^swiss\s+francs?\b/i, 'CHF'],
  [/^(?:thai\s+)?baht\b/i, 'THB'],
  [/^indian\s+rupees?\b/i, 'INR'],
];
const CURRENCY_SYMBOLS: Readonly<Record<string, string>> = {
  '$': 'SGD', 's$': 'SGD', 'sg$': 'SGD', 'sgd$': 'SGD',
  'us$': 'USD', 'au$': 'AUD', 'a$': 'AUD', 'hk$': 'HKD',
  'ca$': 'CAD', 'c$': 'CAD', 'nz$': 'NZD', 'nt$': 'TWD', 'tw$': 'TWD', 'r$': 'BRL',
  rm: 'MYR', '€': 'EUR', '£': 'GBP', '¥': 'JPY', '฿': 'THB', '₹': 'INR', '₩': 'KRW',
  '₱': 'PHP', '₫': 'VND',
};
// An em dash before an amount separates prose. An en dash beside the
// digits can be a minus sign, or a range separator between two amounts.
const MONEY_MINUS_SOURCE = '[-\\u2212\\u2010-\\u2013\\uff0d]';
const MONEY_MINUS_BEFORE = new RegExp(MONEY_MINUS_SOURCE + '\\s*$');
const SIGNED_DIGITS_AHEAD = '(?=\\s*' + MONEY_MINUS_SOURCE + '?\\s*\\d)';
const CURRENCY_SYMBOL_SOURCE = '(?:[a-z]{0,3}\\$|rm' + SIGNED_DIGITS_AHEAD + '|[€£¥฿₹₩₱₫])';
const CURRENCY_CODE_SOURCE = `(?:sgd|${FOREIGN_CURRENCY_CODES})`;
const FOREIGN_CURRENCY_CODE_REGEX = new RegExp(`\\b(?:${FOREIGN_CURRENCY_CODES})(?=\\b|\\d)`, 'i');
const MONETARY_SYMBOL_MENTION_REGEX = new RegExp('(?<![a-z])' + CURRENCY_SYMBOL_SOURCE + SIGNED_DIGITS_AHEAD, 'gi');
const FOREIGN_CURRENCY_NAME_REGEX = new RegExp(
  `\\b(?:${FOREIGN_CURRENCY_NAMES.map(([name]) => name.source.slice(1)).join('|')})`,
  'i'
);

export function hasForeignCurrencyMention(query: string): boolean {
  const evidence = stripReferenceIdsAndNegatedAmounts(query);
  if (FOREIGN_CURRENCY_CODE_REGEX.test(evidence) || FOREIGN_CURRENCY_NAME_REGEX.test(evidence)) return true;
  for (const symbol of evidence.matchAll(MONETARY_SYMBOL_MENTION_REGEX)) {
    if (CURRENCY_SYMBOLS[symbol[0].toLowerCase()] !== 'SGD') return true;
  }
  return false;
}

export function hasNegativeMonetarySign(text: string, matchIndex: number): boolean {
  return MONEY_MINUS_BEFORE.test(text.slice(0, matchIndex));
}

type MonetaryToken = Pick<ExplicitMonetaryMention, 'start' | 'end' | 'valueCents' | 'currency'>;

const WHOLE_NUMBER_SOURCE = '(\\d(?:[\\d,]*\\d)?)';
const MONETARY_NUMBER_SOURCE = `${WHOLE_NUMBER_SOURCE}(?:\\.(\\d+))?(?:\\s*(thousand|million|k|m)\\b)?`;
const TOKEN_START = '(?<![a-zA-Z\\d,./])';
const TOKEN_END = '(?![a-zA-Z\\d]|,\\d|\\.\\d)';
const AMOUNT_PREFIX_REGEX = new RegExp(
  `${TOKEN_START}(${CURRENCY_CODE_SOURCE}${SIGNED_DIGITS_AHEAD}|${CURRENCY_SYMBOL_SOURCE})\\s*(${MONEY_MINUS_SOURCE}?\\s*)${MONETARY_NUMBER_SOURCE}${TOKEN_END}`,
  'gi'
);
const AMOUNT_SUFFIX_REGEX = new RegExp(
  `${TOKEN_START}${MONETARY_NUMBER_SOURCE}\\s*(${CURRENCY_CODE_SOURCE}|dollars?)\\b`,
  'gi'
);
const CENTS_REGEX = new RegExp(`${TOKEN_START}${WHOLE_NUMBER_SOURCE}(?:\\.(\\d+))?\\s*(?:cents?\\b|¢)`, 'gi');
const TRAILING_CURRENCY_CODE_REGEX = new RegExp(`^(${CURRENCY_CODE_SOURCE})\\b(?!\\s*\\d)`, 'i');
const AMOUNT_RANGE_REGEX = new RegExp(
  `^\\s*[-/\\u2212\\u2010-\\u2015\\uff0d]\\s*(?:(?:${CURRENCY_CODE_SOURCE}|${CURRENCY_SYMBOL_SOURCE})\\s*)?\\d`,
  'i'
);
const DOLLAR_RESTATEMENT_PREFIX = new RegExp(
  '(?:\\b(\\d[\\d,]*)(?:\\.(\\d+))?|(' + SPELLED_NUMBER_SOURCE + '))\\s+(?:singapore\\s+)?dollars?\\s*\\(\\s*$',
  'i'
);

function parseMonetaryTokens(query: string): { sanitized: string; tokens: MonetaryToken[]; unresolved: boolean } {
  const sanitized = stripReferenceIdsAndNegatedAmounts(query);
  const tokens: MonetaryToken[] = [];
  const spans: Array<{ start: number; end: number }> = [];
  let unresolved = false;
  const record = (m: RegExpMatchArray, valueCents: number | undefined, currency: string, extraLength = 0) => {
    const start = m.index ?? 0;
    const end = start + m[0].length + extraLength;
    if (spans.some(span => start < span.end && end > span.start)) return;
    spans.push({ start, end });
    const before = sanitized.slice(0, start);
    const after = sanitized.slice(end);
    const parenthesized = /\(\s*$/.test(before) && /^\s*\)/.test(after);
    const restatement = parenthesized ? DOLLAR_RESTATEMENT_PREFIX.exec(before) : null;
    const restatesPositiveDollars = restatement && valueCents !== undefined && currency === 'SGD' && !/^zero$/i.test(restatement[3] ?? '') &&
      !hasNegativeMonetarySign(before, restatement.index ?? 0) &&
      !/\b(?:minus|negative)\s*$/i.test(before.slice(0, restatement.index));
    if (restatesPositiveDollars && restatement[1]) {
      // Treat equivalent numeric and parenthetical expressions as one token.
      spans.push({ start: restatement.index ?? 0, end: start });
      if (parseExactAmountToCents(restatement[1], restatement[2]) !== valueCents) {
        unresolved = true;
        return;
      }
    }
    const negative = hasNegativeMonetarySign(sanitized, start) || (parenthesized && !restatesPositiveDollars);
    if (negative || valueCents === undefined || AMOUNT_RANGE_REGEX.test(after) || /^\s*(?:%|cents?\b)/i.test(after)) {
      unresolved = true;
      return;
    }
    tokens.push({ start, end, valueCents, currency });
  };

  for (const m of sanitized.matchAll(AMOUNT_PREFIX_REGEX)) {
    const prefix = m[1].toLowerCase();
    let currency = CURRENCY_SYMBOLS[prefix] || prefix.toUpperCase();
    const trailing = sanitized.slice((m.index ?? 0) + m[0].length);
    const qualifierStart = /^\s*(?:in\s+)?(?:\(\s*)?/i.exec(trailing)?.[0] ?? '';
    const qualifier = trailing.slice(qualifierStart.length);
    const code = TRAILING_CURRENCY_CODE_REGEX.exec(qualifier);
    const name = FOREIGN_CURRENCY_NAMES.find(([pattern]) => pattern.test(qualifier));
    const qualifiedCurrency = code?.[1].toUpperCase() ?? name?.[1];
    let extraLength = 0;
    if (qualifiedCurrency) {
      const qualifierLength = code?.[0].length ?? name?.[0].exec(qualifier)?.[0].length ?? 0;
      const closingParen = qualifierStart.includes('(')
        ? /^\s*\)/.exec(qualifier.slice(qualifierLength))?.[0].length ?? 0
        : 0;
      extraLength = qualifierStart.length + qualifierLength + closingParen;
      if (prefix === '$') currency = qualifiedCurrency;
      else if (qualifiedCurrency !== currency) unresolved = true;
    }
    const value = m[2].trim() ? undefined : parseExactAmountToCents(m[3], m[4], m[5]);
    record(m, value, currency, extraLength);
  }
  for (const m of sanitized.matchAll(AMOUNT_SUFFIX_REGEX)) {
    const currency = /^dollars?$/i.test(m[4]) ? 'SGD' : m[4].toUpperCase();
    record(m, parseExactAmountToCents(m[1], m[2], m[3]), currency);
  }
  for (const m of sanitized.matchAll(CENTS_REGEX)) {
    const whole = /^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(m[1]) ? Number(m[1].replace(/,/g, '')) : NaN;
    const value = Number.isSafeInteger(whole) && whole > 0 && !(m[2] && /[1-9]/.test(m[2])) ? whole : undefined;
    record(m, value, 'SGD');
  }
  return { sanitized, tokens, unresolved };
}

/** An explicit amount is present but does not represent one supported positive monetary value. */
export function hasUnresolvedMonetaryAmount(query: string): boolean {
  return parseMonetaryTokens(query).unresolved;
}

const SETTLEMENT_ACTION_WORD_REGEX = /\b(paid|pay(?:s|ing)?|payment|settle|settled|settlement|settling|remit|remitted|transfer|transferred|receive(?:s|d)?|deposit(?:s|ed)?|repaid|repay|collect(?:s|ed)?)\b/i;
const COMPLETED_SETTLEMENT_VERB = /\b(?:paid|pays|settled|settles|remitted|remits|transferred|transfers|received|receives|deposited|deposits|repaid|repays|collected|collects)\b/i;
const LEADING_SETTLEMENT_DATE = /^on\s+(?:\d{1,2}[/-]\d{1,2}[/-]\d{4}|\d{4}-\d{1,2}-\d{1,2}|\d{1,2}(?:st|nd|rd|th)?\s+[a-z]+\s+\d{4})\s*,?\s*/i;
const COMPLETED_PAYMENT_INSTRUCTION = /^(?:(?:please|now)\s+)?(?:settle|pay|repay)\s+(?:\b(?:the|our|this|that|remaining)\b|(?:(?:sgd|s\$|\$)\s*)?\d)/i;
const RECORD_MONETARY_SETTLEMENT = /^(?:please\s+)?(?:record|book|post)\s+(?:(?:a|the|our)\s+)?(?:(?:customer|supplier|bank|cash)\s+)?(?:receipt|payment|transfer|settlement)\s+of\s*(?:(?:sgd|s\$|\$)\s*)?\d/i;
const PRINCIPAL_ACTION = /\b(?:paid|pays|settled|remitted|transferred|received|deposited|repaid|collected)\s+(?:(?:another|additional|a\s+further)\s+)?(?:(?:sgd|s\$|\$)\s*)?\d/i;
const PURCHASE_AND_PAY_INSTRUCTION = /^(?:please\s+)?(?:buy|purchase)\b[\s\S]*?(?:\b(?:and|then)\s+|,\s*)pay\s+(?:the full amount|in full)\b/i;
const NON_MONETARY_RECEIPT = /\breceiv(?:e|es|ed)\s+(?:(?:the|a|an|our|their)\s+)?(?:(?:digital|original|revised|tax|supplier|vendor)\s+)*(?:invoice|bill|receipt|quote|statement|goods|inventory|equipment|notice|confirmation)\b/gi;
const PAYMENT_STATUS_SUBJECT = /\b(?:payment|transfer|remittance|cheque|check|giro|paynow|settlement)\b|^(?:it|that|this|they)\b/i;
const OTHER_PAYMENT_SUBJECT = /\b(?:another|other|new|separate|different|unrelated)\s+(?:bank\s+|card\s+)?(?:payment|transfer|remittance|cheque|settlement)\b/i;
const REVERSED_PAYMENT_FUNDS = /\b(?:reversed|returned|clawed\s+back)\s+(?:(?:the|our|its|those)\s+)?(?:funds|money|monies|proceeds)\b|\b(?:funds|money|monies|proceeds)\s+(?:(?:were|was|have\s+been|has\s+been)\s+)?(?:reversed|returned|clawed\s+back)\b/i;
const NEGATED_SETTLEMENT_REGEX = /\b(?:(?:did|does|do|has|have|had|was|were|is|are|will|would|could|should|might|may)\s+not\s+(?:[\w'-]+\s+){0,3}(?:been\s+)?(?:pay|paid|paying|settle|settled|settling|remit|remitted|transfer|transferred|repay|repaid|receive|received|collect|collected|deposit|deposited|clear|cleared|made|make|go\s+through)|(?:didn't|doesn't|don't|hasn't|haven't|hadn't|wasn't|weren't|isn't|aren't|won't|wouldn't|couldn't|shouldn't|never)\s+(?:[\w'-]+\s+){0,3}(?:been\s+)?(?:pay|paid|paying|settle|settled|settling|remit|remitted|transfer|transferred|repay|repaid|receive|received|collect|collected|deposit|deposited|clear|cleared|made|make|go\s+through)|not\s+(?:yet\s+)?(?:paid|settled|remitted|transferred|repaid|received|collected|deposited|made)|unpaid|unsettled|yet\s+to\s+(?:pay|be\s+paid|settle|be\s+settled|remit|repay|receive|be\s+received)|no\s+(?:[\w'-]+\s+){0,3}(?:payment|settlement|transfer|remittance|receipt|repayment|funds|cash|money)\b|nothing\s+(?:has\s+been\s+|was\s+|is\s+)?(?:paid|settled|remitted|transferred|received|repaid)|none\s+of\s+(?:the\s+)?(?:balance|invoice|amount|payable|receivable)\s+(?:has\s+been\s+|was\s+|is\s+)?(?:paid|settled|received))\b/i;
const PENDING_OR_UNEXECUTED_SETTLEMENT_REGEX = /\b(?:queued|in\s+queue|pending|awaiting\s+(?:approval|authori[sz]ation|clearance|processing|confirmation|release|funds|signature)|waiting\s+(?:for\s+)?(?:approval|authori[sz]ation|clearance|processing|confirmation|release)|on\s+hold|held\s+for\s+(?:review|approval|verification)|draft(?:ed)?|initiated\s+only|not\s+yet\s+(?:approved|released|cleared|processed|executed|completed|settled|paid|gone\s+through)|unapproved|unreleased|uncleared|unprocessed)\b/i;
const FAILED_OR_ATTEMPTED_SETTLEMENT_REGEX = /\b(?:(?:tried|attempted|failed|unable|refused)\s+to\s+(?:[\w'-]+\s+){0,2}(?:pay|settle|remit|transfer|repay|receive|deposit|collect)|(?:rejected|declined|bounced|dishonour(?:ed)?|dishonor(?:ed)?|reversed|cancelled|canceled|voided|aborted|blocked|stopped|returned|failed\s+to\s+process)\s+(?:it|them|this|that|(?:the\s+|our\s+|their\s+|a\s+|an\s+|this\s+|that\s+|first\s+|second\s+|retried\s+)?(?:[\w'-]+\s+){0,2}(?:payment|transfer|remittance|cheque|check|giro|paynow|transaction|settlement|collection|receipt))|(?:did\s+not|didn't|has\s+not|hasn't|had\s+not|hadn't|never)\s+(?:yet\s+)?(?:clear|cleared|go\s+through|gone\s+through|went\s+through|succeed|succeeded|complete|completed|process|processed)|(?:transfer|payment|cheque|check|giro|paynow|remittance|transaction|settlement|collection|receipt)(?:\s+[^.!?;]{1,40})?\s+(?:(?:was|were|has\s+been|had\s+been|has)\s+)?(?:also\s+|still\s+|again\s+)?(?:failed|bounced|declined|rejected|dishonour(?:ed)?|dishonor(?:ed)?|reversed|cancelled|canceled|voided|unsuccessful|pending|did\s+not\s+go\s+through|didn't\s+go\s+through|returned\s+unpaid)|(?:payment|transfer)\s+fail(?:ed|ure))\b/i;
const FUTURE_OR_NON_COMPLETED_SETTLEMENT_REGEX = /\b(?:(?:will|shall|'ll|would|'d|might|may|can|could|should|must|ought\s+to|going\s+to|plan(?:s|ning|ned)?\s+to|intend(?:s|ing|ed)?\s+to|expect(?:s|ed|ing)?\s+(?:to|for)|hope(?:s|d|ing)?\s+to|aim(?:s|ed|ing)?\s+to|looking\s+to|about\s+to|want(?:s|ed)?\s+to|schedul(?:e|ed|ing)\s+(?:to|for)|due\s+(?:to|for)|need(?:s)?\s+to)\s+(?:[\w'-]+\s+){0,3}(?:be\s+|have\s+)?(?:pay|paying|paid|payment|settle|settling|settled|settlement|remit|remitting|remitted|transfer|transferring|transferred|repay|repaying|repaid|receive|receiving|received|collect|collected|deposit|depositing|deposited)|to\s+be\s+(?:paid|settled|remitted|transferred|repaid|received|collected)|(?<!\b(?:supplier|trade|accounts?|remaining|outstanding|the)\s+)payable\s+(?:(?:by|via|through)\s+(?:bank(?:\s+transfer)?|cheque|check|giro|paynow|cash)\s+)?(?:in\s+\d+\s*(?:days?|weeks?|months?)|within\s+\d+\s*(?:days?|weeks?|months?)|next\s+(?:week|month|quarter|year)|after\s+\d+|later|on\s+\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|by\s+(?:\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|(?:the\s+)?end\s+of|next\s+))|deferred\s+(?:to|until|till)|(?:pay|settle|remit|transfer|repay|receive|deposit|settlement)\b[^.!?;]{0,60}\b(?:next\s+(?:week|month|quarter|year)|in\s+\d+\s*(?:days?|weeks?|months?)|tomorrow))\b/i;
const INTERROGATIVE_SETTLEMENT_CLAUSE_REGEX = /^\s*(?:how|when|where|why|what|which|whether|can|could|should|would|do|does|did|is|are|will)\s+(?:we|i|the\s+company|our\s+company|they|you|one|a\s+business|it)\b|\b(?:how|when|whether)\s+to\s+(?:pay|settle|remit|transfer|repay)\b/i;
const ADVISORY_REQUEST_CLAUSE_REGEX = /^(?:(?:please|(?:can|could|would)\s+you)\s+)?(?:explain|clarify|advise|tell\s+me)\b/i;
const RETRY_SUCCESS_REGEX = /\b(?:(?:subsequently|later|finally|eventually|then)\s+(?:cleared|paid|settled|succeeded|went\s+through|completed|was\s+successful)|(?:payment|transfer|remittance|cheque|check|giro|paynow|transaction|retry|retried\s+(?:payment|transfer|attempt)|second\s+(?:payment|transfer|attempt)|re-?sent\s+(?:payment|transfer)|it)\s+(?:was\s+|has\s+been\s+|is\s+)?(?:now\s+)?(?:cleared|succeeded|successful|went\s+through|completed|settled)|(?:re-?sent|retried|re-?submitted)\s+(?:it\s+)?and\s+(?:(?:the\s+|our\s+)?(?:payment|transfer|it)\s+)?(?:was\s+)?(?:cleared|succeeded|successful|went\s+through|completed|settled))\b/i;
const JOURNAL_RECORDING_QUESTION_PREFIX_REGEX =
  /^\s*(?:(?:what(?:'s|’s|\s+is|\s+are)|can\s+you\s+(?:show|give|provide|prepare)\s+(?:me\s+)?)\s*(?:the\s+)?(?:journal|accounting|double)[- ]entr(?:y|ies)\s+(?:for|when|where|to\s+record)\b|how\s+(?:do|should)\s+(?:we|you|i|the\s+company|our\s+company|a\s+business|one)\s+(?:record|book|post|account\s+for|journalise|journalize)\b(?:\s+when)?)\s*/i;

function splitSentencesPreservingDecimals(text: string): string[] {
  const sentences: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '?' || ch === '!' || ch === ';') {
      const part = text.slice(start, i + 1).trim();
      if (part) sentences.push(part);
      start = i + 1;
    } else if (ch === '.') {
      const prev = text[i - 1] || '';
      const next = text[i + 1] || '';
      // Never split inside decimal numbers (e.g. "500.00") or abbreviations (e.g. "No. 123", "e.g.").
      const isDecimal = /\d/.test(prev) && /\d/.test(next);
      const isAbbrev = /\b(?:no|ref|mr|mrs|ms|dr|pte|ltd|co|inc|e\.g|i\.e)$/i.test(text.slice(Math.max(0, i - 6), i));
      if (!isDecimal && !isAbbrev) {
        const part = text.slice(start, i + 1).trim();
        if (part) sentences.push(part);
        start = i + 1;
      }
    }
  }
  const tail = text.slice(start).trim();
  if (tail) sentences.push(tail);
  return sentences.length > 0 ? sentences : [text];
}

function reportsSecondPayment(first: string, next: string): boolean {
  if (!PRINCIPAL_ACTION.test(next)) return false;
  if (/\b(?:then|also|another|additional|a\s+further|subsequently|separately)\b/i.test(next)) return true;
  const previousAmounts = parseMonetaryTokens(first).tokens;
  return parseMonetaryTokens(next).tokens.some(amount => !previousAmounts.some(previous =>
    previous.valueCents === amount.valueCents && previous.currency === amount.currency
  ));
}

/**
 * Splits a query into sentence/clause units (preserving decimal numbers) and evaluates
 * chronologically whether the final settlement state is an affirmative, completed payment/settlement
 * (not interrogative, not active/passive/noun negated, not attempted/failed/pending without an explicit successful retry, and not future/conditional/scheduled).
 */
function getCompletedSettlementText(query: string): string | undefined {
  let outcome: 'NONE' | 'COMPLETED' | 'FAILED' = 'NONE';
  let completedText: string | undefined;
  let attemptedText: string | undefined;
  let obligationReference: string | undefined;
  let paymentRole: string | undefined;
  const sentences = splitSentencesPreservingDecimals(query);
  for (const rawSentence of sentences) {
    const trimmed = rawSentence.trim();
    if (!trimmed) continue;
    const isRecordingQuestion = JOURNAL_RECORDING_QUESTION_PREFIX_REGEX.test(trimmed);
    const normalizedSentence = isRecordingQuestion
      ? trimmed.replace(JOURNAL_RECORDING_QUESTION_PREFIX_REGEX, '').trim()
      : trimmed;
    const isQuestionSentence = !isRecordingQuestion && trimmed.endsWith('?');
    const clauses = normalizedSentence
      .replace(/[.?!;]+$/, '')
      .split(/(?:\s*—\s*|\s*,\s*|\s*,?\s+\band\s+)(?=(?:(?:please\s+)?(?:explain|clarify|advise|tell)|how|when|where|why|what|which|whether|can|could|should|would|do|does|did|is|are|will)\b)|\b(?:but|however|whereas|while|although|though|yet)\b/i);
    for (let i = 0; i < clauses.length; i++) {
      const clause = clauses[i].trim();
      if (!clause) continue;
      const isLastClause = i === clauses.length - 1;
      if ((isQuestionSentence && isLastClause) ||
          INTERROGATIVE_SETTLEMENT_CLAUSE_REGEX.test(clause) ||
          ADVISORY_REQUEST_CLAUSE_REGEX.test(clause)) continue;
      if (
        /\b(resign(?:ed|ation)?|pro[ -]?rat(?:e|ed|ion)|last\s+day)\b/i.test(clause) &&
        !/\b(paid|payment|settle|settled|settlement|transfer|transferred|receive(?:s|d)?|deposit(?:s|ed)?)\b/i.test(clause)
      ) {
        continue;
      }
      const statesCompletedAction = COMPLETED_SETTLEMENT_VERB.test(clause.replace(NON_MONETARY_RECEIPT, ''));
      const statusSubject = PAYMENT_STATUS_SUBJECT.test(clause) || statesCompletedAction;
      const referencesPreviousAction = outcome !== 'NONE' &&
        /\b(?:declined|rejected|reversed|cancelled|canceled|returned|blocked|stopped|bounced)\s+(?:it|them|that|this)\b/i.test(clause);
      const clauseReference = extractObligationReference(clause);
      const clauseRole = /\b(?:supplier|vendor|customer|client|shareholder|lender)\b/i.exec(clause)?.[0].toLowerCase()
        .replace('vendor', 'supplier').replace('client', 'customer');
      if (outcome !== 'NONE' && (
        OTHER_PAYMENT_SUBJECT.test(clause) ||
        (obligationReference && clauseReference && clauseReference !== obligationReference) ||
        (paymentRole && clauseRole && paymentRole !== clauseRole)
      )) continue;
      const failed =
        ((statusSubject || referencesPreviousAction) && FAILED_OR_ATTEMPTED_SETTLEMENT_REGEX.test(clause)) ||
        (outcome !== 'NONE' && REVERSED_PAYMENT_FUNDS.test(clause));
      const pending = statusSubject && (
        PENDING_OR_UNEXECUTED_SETTLEMENT_REGEX.test(clause) ||
        /\b(?:awaiting|waiting\s+for)\s+(?:formal\s+)?sign[- ]?off\b/i.test(clause)
      );
      if (failed || pending) {
        outcome = 'FAILED';
        attemptedText ??= completedText || clause;
        obligationReference ??= clauseReference;
        paymentRole ??= clauseRole;
        continue;
      }
      if (statusSubject && NEGATED_SETTLEMENT_REGEX.test(clause)) {
        if (outcome === 'COMPLETED') {
          outcome = 'FAILED';
        }
        continue;
      }
      if (FUTURE_OR_NON_COMPLETED_SETTLEMENT_REGEX.test(clause)) continue;
      const confirmsExecution = RETRY_SUCCESS_REGEX.test(clause) ||
        /\b(?:payment|transfer|remittance|settlement)\s+(?:(?:was|has\s+been)\s+)?(?:made|executed|processed)\b/i.test(clause) ||
        /\bmade\s+(?:(?:the|a|our|their|full)\s+){0,2}(?:payment|transfer|remittance)\b/i.test(clause);
      const undatedClause = clause.replace(LEADING_SETTLEMENT_DATE, '');
      if (confirmsExecution || (outcome !== 'FAILED' && (
        statesCompletedAction || COMPLETED_PAYMENT_INSTRUCTION.test(undatedClause) ||
        RECORD_MONETARY_SETTLEMENT.test(undatedClause) || PURCHASE_AND_PAY_INSTRUCTION.test(undatedClause)
      ))) {
        // Once execution is established, a later confirmation can neither supply a
        // second settlement nor replace the principal of the payment already described.
        if (outcome === 'COMPLETED') {
          if (completedText && reportsSecondPayment(completedText, clause)) return undefined;
          continue;
        }
        completedText = outcome === 'FAILED' && attemptedText ? `${attemptedText}. ${clause}` : clause;
        outcome = 'COMPLETED';
        attemptedText = undefined;
        obligationReference ??= clauseReference;
        paymentRole ??= clauseRole;
      }
    }
  }
  return outcome === 'COMPLETED' ? completedText : undefined;
}

export function hasAffirmativeCompletedSettlement(query: string): boolean {
  return Boolean(getCompletedSettlementText(query));
}

export interface SemanticProvenance {
  tier: SemanticExtractionTier;
  isFallback: boolean;
  engine: string;
  appliedRules?: string[];
  confidenceCapped: boolean;
  notice?: string;
  timestamp?: string;
}

export interface SemanticCurrency {
  value: string | null;
  source: 'explicit' | 'context_inference' | 'unknown';
  confidence: number;
  rationale?: string;
}

export interface TransactionUnderstanding {
  extractionSource?: 'ai' | 'deterministic_fallback';
  provenance: SemanticProvenance;
  reportingEntity: {
    type: 'company' | 'individual' | 'other' | 'unknown';
    description?: string;
  };
  counterparty?: {
    role: CounterpartyRole;
    description?: string;
  };
  transactionType?: TransactionNatureType;
  subject?: string;
  instrument?: InstrumentType;
  ownershipContext?: OwnershipContext;
  paymentStatus?:
    | 'paid'
    | 'unpaid'
    | 'partially_paid'
    | 'unknown';
  amount?: number;
  currency: SemanticCurrency;
  transactionDate?: string | null;
  jurisdiction?: string | null;
  factsMissing: string[];
  assumptions: string[];
  confidence: number;
  followUpAnalysis?: FollowUpEventAnalysis;
  actualMeasurementBasis?: EquityMeasurementBasis;
  projectedMeasurementBasis?: EquityMeasurementBasis;
  measurementBasis?: EquityMeasurementBasis;
  isHypothetical?: boolean;
  underlyingTransaction?: UnderlyingTransactionState;
}

export interface UnderstandingValidationResult {
  isValid: boolean;
  errors: string[];
  normalizedUnderstanding: TransactionUnderstanding;
}

/**
 * Canonical Transaction Nature Types list.
 */
export const VALID_CANONICAL_TRANSACTION_TYPES: readonly TransactionNatureType[] = [
  'share_capital_issuance',
  'capital_reduction',
  'equity_investment_acquisition',
  'lease_contract',
  'lease_payment',
  'rd_capitalization',
  'asset_purchase',
  'depreciation_expense',
  'trade_discount_purchase',
  'customer_advance_payment',
  'customer_invoice',
  'director_expense_settlement',
  'director_fee_payment',
  'expense_payment',
  'rent_payment',
  'inventory_purchase',
  'payroll_payment',
  'tax_payment',
  'tax_provision',
  'dividend_payment',
  'debt_settlement',
  'unclassified_transaction'
] as const;

/**
 * Canonical Balance Sheet Instruments list.
 */
export const VALID_CANONICAL_INSTRUMENTS: readonly InstrumentType[] = [
  'cash_at_bank',
  'accounts_receivable',
  'accounts_payable',
  'own_equity',
  'financial_asset_equity',
  'marketable_securities',
  'debt_instrument',
  'derivative',
  'property_plant_equipment',
  'intangible_asset',
  'right_of_use_asset',
  'lease_liability',
  'director_current_account',
  'contract_liability_deferred_revenue',
  'unknown'
] as const;

/**
 * Normalizes legacy ownership context aliases to canonical members at the boundary.
 */
export function normalizeOwnershipContext(raw?: string): OwnershipContext {
  if (!raw) return 'unknown';
  const clean = raw.trim().toLowerCase();
  if (clean === 'own_equity' || clean === 'own_company_equity') {
    return 'own_equity';
  }
  if (clean === 'external_investment' || clean === 'external_entity_equity') {
    return 'external_investment';
  }
  if (clean === 'not_applicable') {
    return 'not_applicable';
  }
  return 'unknown';
}

/**
 * Normalizes legacy transaction nature aliases to canonical members at the boundary.
 */
export function normalizeTransactionNature(raw?: string): TransactionNatureType | undefined {
  if (!raw) return undefined;
  const clean = raw.trim().toLowerCase();

  // Legacy alias boundary normalization
  if (clean === 'equity_issuance_subscription' || clean === 'share_subscription') {
    return 'share_capital_issuance';
  }
  if (clean === 'software_development_expenditure') {
    return 'rd_capitalization';
  }
  if (clean === 'asset_acquisition') {
    return 'asset_purchase';
  }
  if (clean === 'lease_liability_accrual') {
    return 'lease_contract';
  }

  // Canonical match
  const matched = VALID_CANONICAL_TRANSACTION_TYPES.find(t => t === clean);
  return matched;
}

/**
 * Normalizes legacy instrument aliases to canonical members at the boundary.
 */
export function normalizeInstrument(raw?: string): InstrumentType | undefined {
  if (!raw) return undefined;
  const clean = raw.trim().toLowerCase();

  // Legacy alias boundary normalization
  if (clean === 'equity_instrument') {
    return 'own_equity';
  }
  if (clean === 'fixed_asset') {
    return 'property_plant_equipment';
  }
  if (clean === 'amount_due_to_director') {
    return 'director_current_account';
  }
  if (clean === 'right_of_use_asset_and_lease_liability') {
    return 'right_of_use_asset';
  }
  if (clean === 'bank_transfer') {
    return 'cash_at_bank';
  }
  if (clean === 'bank_loan' || clean === 'loan') {
    return 'debt_instrument';
  }
  // Measurement is a property of an instrument, not a separate instrument type.
  if (clean === 'financial_asset_at_fvtpl') {
    return 'financial_asset_equity';
  }

  // Canonical match
  const matched = VALID_CANONICAL_INSTRUMENTS.find(i => i === clean);
  return matched;
}

function isGeneralCompanyTaxResidencyRuleQuestion(query: string): boolean {
  return /\bincorporat(?:ion|ed)\s+(?:in\s+singapore\s+)?alone\s+(?:enough|sufficient)\s+to\s+(?:make|render)\s+(?:a|any)\s+company\s+(?:a\s+)?tax\s+resident\b/i.test(query) &&
    /\b(?:general|control[ -]and[ -]management)\b/i.test(query) &&
    !/\b(?:our|my|this)\s+company\b/i.test(query);
}

function isGeneralRuleQueryWithoutTransactionFacts(query: string): boolean {
  const activeQuery = removeNegatedJournalDirectives(query).replace(
    /\b(?:do\s+not|don't|dont|never)\s+(?:(?:need|want)\s+to\s+)?(?:calculate|compute|estimate|work\s+out|quantify)\b[^.!?;:]{0,65}/gi,
    ' '
  );
  const asksForGeneralRule =
    /\b(?:as\s+a\s+general\s+rule|general\s+(?:rules?|criteria|conditions|test|restriction|eligibility)|generally\s+(?:claimable|allowed|eligible|qualif\w*))\b/i.test(query) ||
    isGeneralCompanyTaxResidencyRuleQuestion(query);
  const asksForAccountingOutput =
    /\b(?:prepare|create|make|generate|produce|provide|post|record|draft|show|include)\b[^.!?]{0,55}\b(?:journal|double[ -]+entr(?:y|ies)|accounting[ -]+entr(?:y|ies)|debit|credit)\b/i.test(activeQuery) ||
    /\b(?:calculate|compute|estimate|work\s+out|quantify|how\s+much|what\s+amount)\b/i.test(activeQuery);
  const hasTransactionFacts =
    /\b(?:SGD|USD|EUR|GBP|S\$|\$)\s*\d|\b\d[\d,]*(?:\.\d+)?\s*(?:SGD|USD|EUR|GBP)\b|\b\d{1,2}[/-]\d{1,2}[/-]\d{4}\b|\b\d{4}-\d{2}-\d{2}\b/i.test(query) ||
    /\b(?:we|i|our|my|this)\b[^.!?;]{0,100}\b(?:pay(?:s|ing)?|paid|payment|bought|buy|purchased|purchase|acquired|acquire|sold|sale|incurred|expense|cost|invoice|settle|settlement|received|invested|investment|subscription)\b/i.test(query) ||
    /\bthe\s+(?:company|business)\b[^.!?;]{0,80}\b(?:paid|bought|purchased|acquired|sold|incurred|received|invested|subscribed|settled)\b/i.test(query);
  return asksForGeneralRule && !asksForAccountingOutput && !hasTransactionFacts;
}

/**
 * Validates and normalizes raw transaction understanding objects.
 * Acts as a strict validation gate before AI output is accepted.
 */
export function validateAndNormalizeUnderstanding(
  raw: any,
  fallbackJurisdiction: string = 'SG',
  source: 'ai' | 'deterministic_fallback' = 'deterministic_fallback',
  conversationContext?: ConversationAccountingContext,
  userQuery?: string
): UnderstandingValidationResult {
  const errors: string[] = [];

  if (!raw || typeof raw !== 'object') {
    return {
      isValid: false,
      errors: ['Raw understanding payload must be a non-null object'],
      normalizedUnderstanding: {
        extractionSource: source,
        provenance: {
          tier: source === 'ai' ? 'AI_REASONING' : 'DETERMINISTIC_HEURISTIC_FALLBACK',
          isFallback: source !== 'ai',
          engine: 'error_handler',
          appliedRules: ['empty_payload_fallback'],
          confidenceCapped: true,
          notice: 'Empty or invalid understanding payload fallback',
          timestamp: new Date().toISOString()
        },
        reportingEntity: { type: 'unknown' },
        currency: { value: null, source: 'unknown', confidence: 0 },
        factsMissing: ['Invalid or empty understanding payload'],
        assumptions: [],
        confidence: 0
      }
    };
  }

  const validEntityTypes = ['company', 'individual', 'other', 'unknown'];
  const entityType = raw?.reportingEntity?.type;
  if (!entityType || !validEntityTypes.includes(entityType)) {
    errors.push(`Invalid or missing reportingEntity.type: '${entityType}'`);
  }

  const validRoles = [
    'shareholder',
    'customer',
    'supplier',
    'employee',
    'lender',
    'director',
    'government',
    'investor',
    'other',
    'unknown'
  ];
  const counterpartyRole = raw?.counterparty?.role === 'director_shareholder'
    ? 'shareholder'
    : raw?.counterparty?.role;
  if (counterpartyRole && !validRoles.includes(counterpartyRole)) {
    errors.push(`Invalid counterparty.role: '${counterpartyRole}'`);
  }

  const rawOwnership = raw?.ownershipContext;
  let normalizedOwnership: OwnershipContext = 'unknown';
  if (rawOwnership) {
    const validKnownOwnership = [
      'own_equity',
      'external_investment',
      'not_applicable',
      'unknown',
      'own_company_equity',
      'external_entity_equity'
    ];
    if (!validKnownOwnership.includes(rawOwnership)) {
      errors.push(`Invalid ownershipContext: '${rawOwnership}'`);
    } else {
      normalizedOwnership = normalizeOwnershipContext(rawOwnership);
    }
  }

  const validPaymentStatus = ['paid', 'unpaid', 'partially_paid', 'unknown'];
  const paymentStatus = raw?.paymentStatus;
  if (paymentStatus && !validPaymentStatus.includes(paymentStatus)) {
    errors.push(`Invalid paymentStatus: '${paymentStatus}'`);
  }

  const validCurrencySources = ['explicit', 'context_inference', 'unknown'];
  const currSource = raw?.currency?.source;
  if (!currSource || !validCurrencySources.includes(currSource)) {
    errors.push(`Invalid or missing currency.source: '${currSource}'`);
  }

  // Dangerous contradiction invariant checks (no silent correction)
  if (normalizedOwnership === 'own_equity') {
    const inst = (raw?.instrument || '').toLowerCase();
    const subj = (raw?.subject || '').toLowerCase();
    if (inst.includes('fvtpl') || inst.includes('fvtoci') || subj.includes('foreign shares') || inst.includes('financial_asset')) {
      errors.push('Contradictory classification: own_equity cannot be classified as financial asset at FVTPL/FVTOCI (SFRS(I) 1-32 §33).');
    }
    if (counterpartyRole === 'customer' || counterpartyRole === 'supplier') {
      errors.push('Contradictory classification: counterparty for own_equity cannot be customer or supplier.');
    }
  }

  if (normalizedOwnership === 'external_investment') {
    const inst = (raw?.instrument || '').toLowerCase();
    if (inst.includes('own_equity') || inst.includes('share_capital')) {
      errors.push('Contradictory classification: external_investment cannot have own_equity instrument.');
    }
  }

  if (raw?.currency?.source === 'explicit' && !raw?.currency?.value) {
    errors.push('Explicit currency source declared, but currency value is null.');
  }

  if (typeof raw?.amount === 'number' && raw.amount < 0) {
    errors.push('Transaction amount cannot be negative.');
  }

  // Measurement basis validation and normalization
  const rawBasis = raw?.measurementBasis || raw?.followUpAnalysis?.targetMeasurementBasis;
  let validatedBasis: EquityMeasurementBasis | undefined = undefined;
  if (rawBasis) {
    const validBases = ['FVTPL', 'FVOCI', 'AMORTISED_COST', 'COST', 'UNKNOWN'];
    const upper = String(rawBasis).toUpperCase();
    if (validBases.includes(upper)) {
      validatedBasis = upper as EquityMeasurementBasis;
    } else {
      errors.push(`Invalid measurementBasis: '${rawBasis}'`);
    }
  }

  // Dangerous contradiction check: own_equity cannot have FVTPL or FVOCI measurement basis (SFRS(I) 1-32 §33)
  if (normalizedOwnership === 'own_equity' && (validatedBasis === 'FVTPL' || validatedBasis === 'FVOCI')) {
    errors.push('Contradictory classification: own_equity cannot have FVTPL or FVOCI measurement basis (SFRS(I) 1-32 §33).');
  }

  const isHypo = Boolean(raw?.isHypothetical || raw?.followUpAnalysis?.isHypothetical);
  const actualBasis = conversationContext?.actualMeasurementBasis ||
    conversationContext?.underlyingTransaction?.actualMeasurementBasis ||
    (!isHypo && validatedBasis ? validatedBasis : undefined);

  const projectedBasis = isHypo ? (validatedBasis || conversationContext?.projectedMeasurementBasis) : undefined;

  // Follow-up invariant: follow-up claims require active prior context
  if (raw?.followUpAnalysis?.isFollowUp && conversationContext !== undefined) {
    const hasPriorState = Boolean(
      conversationContext.outstandingBalances.length > 0 ||
      conversationContext.recognizedEquityTotal > 0 ||
      conversationContext.underlyingTransaction
    );
    if (!hasPriorState) {
      errors.push('Invalid follow-up claim: followUpAnalysis.isFollowUp is true but conversationContext has no outstanding balances, equity, or underlying transaction.');
    }
  }
  if (userQuery && ['settlement', 'partial_settlement'].includes(raw?.followUpAnalysis?.eventType)) {
    const hasPaymentAction = /\b(paid|pay(?:s|ing)?|payment|settle|settled|settlement|settling|remit|remitted|transfer|transferred|received|deposit|deposited|repaid|repay)\b/i.test(userQuery);
    if (!hasPaymentAction) {
      errors.push('Invalid settlement route: no payment action is stated in the user query.');
    }
  }

  const factsMissing: string[] = Array.isArray(raw?.factsMissing) ? [...raw.factsMissing] : [];
  const assumptions: string[] = Array.isArray(raw?.assumptions) ? [...raw.assumptions] : [];
  const isGeneralRuleQuery = Boolean(userQuery && isGeneralRuleQueryWithoutTransactionFacts(userQuery));

  if ((!raw?.reportingEntity?.type || raw.reportingEntity.type === 'unknown') && !isGeneralRuleQuery) {
    factsMissing.push('Reporting entity perspective is unspecified');
  }

  if (raw?.currency?.source === 'context_inference' && raw?.currency?.rationale) {
    assumptions.push(raw.currency.rationale);
  }

  if (raw?.currency?.source === 'unknown' && !isGeneralRuleQuery) {
    factsMissing.push('Transaction currency is unspecified');
  }

  let confidence = typeof raw?.confidence === 'number'
    ? Math.min(1, Math.max(0, raw.confidence))
    : (errors.length === 0 ? 0.85 : 0.4);

  const isFallback = source === 'deterministic_fallback';
  if (isFallback) {
    confidence = Math.min(0.65, confidence);
  }

  const provenance: SemanticProvenance = raw?.provenance ? {
    ...raw.provenance,
    tier: raw.provenance.tier || (isFallback ? 'DETERMINISTIC_HEURISTIC_FALLBACK' : 'AI_REASONING'),
    isFallback,
    confidenceCapped: isFallback
  } : {
    tier: isFallback ? 'DETERMINISTIC_HEURISTIC_FALLBACK' : 'AI_REASONING',
    isFallback,
    engine: isFallback ? 'heuristic_pattern_matcher' : 'llm_structured',
    appliedRules: isFallback ? (raw?.appliedRules || ['heuristic_lexical_fallback']) : undefined,
    confidenceCapped: isFallback,
    notice: isFallback
      ? 'Heuristic rule fallback: extracted using regex/keyword patterns; not validated by LLM reasoning'
      : undefined,
    timestamp: new Date().toISOString()
  };

  let validatedTxType: TransactionNatureType | undefined = undefined;
  if (raw?.transactionType) {
    const normalizedTx = normalizeTransactionNature(raw.transactionType);
    if (normalizedTx) {
      validatedTxType = normalizedTx;
    } else {
      errors.push(`Invalid transactionType: '${raw.transactionType}'`);
    }
  }

  let validatedInstrument: InstrumentType | undefined = undefined;
  if (raw?.instrument) {
    const normalizedInst = normalizeInstrument(raw.instrument);
    if (normalizedInst) {
      validatedInstrument = normalizedInst;
    } else {
      errors.push(`Invalid instrument: '${raw.instrument}'`);
    }
  }

  const normalized: TransactionUnderstanding = {
    extractionSource: source,
    provenance,
    reportingEntity: {
      type: (raw?.reportingEntity?.type || 'unknown'),
      description: raw?.reportingEntity?.description || undefined
    },
    counterparty: raw?.counterparty ? {
      role: (counterpartyRole || 'unknown'),
      description: raw.counterparty.description || undefined
    } : undefined,
    transactionType: validatedTxType,
    subject: raw?.subject || undefined,
    instrument: validatedInstrument,
    ownershipContext: normalizedOwnership,
    paymentStatus: raw?.paymentStatus || 'unknown',
    amount: typeof raw?.amount === 'number' ? raw.amount : undefined,
    currency: {
      value: raw?.currency?.value ?? null,
      source: raw?.currency?.source || 'unknown',
      confidence: typeof raw?.currency?.confidence === 'number' ? raw.currency.confidence : 0.0,
      rationale: raw?.currency?.rationale || undefined
    },
    transactionDate: raw?.transactionDate || null,
    jurisdiction: raw?.jurisdiction || fallbackJurisdiction,
    factsMissing: Array.from(new Set(factsMissing)),
    assumptions: Array.from(new Set(assumptions)),
    confidence,
    actualMeasurementBasis: actualBasis,
    projectedMeasurementBasis: projectedBasis,
    measurementBasis: validatedBasis || actualBasis,
    isHypothetical: isHypo,
    underlyingTransaction: conversationContext?.underlyingTransaction,
    followUpAnalysis: raw?.followUpAnalysis ? {
      eventType: raw.followUpAnalysis.eventType || 'other',
      isFollowUp: Boolean(raw.followUpAnalysis.isFollowUp),
      targetCriteria: raw.followUpAnalysis.targetCriteria,
      targetTransactionId: raw.followUpAnalysis.targetTransactionId,
      targetMeasurementBasis: raw.followUpAnalysis.targetMeasurementBasis || validatedBasis,
      targetOutstandingAccount: raw.followUpAnalysis.targetOutstandingAccount || undefined,
      settlementAmount: typeof raw.followUpAnalysis.settlementAmount === 'number' ? raw.followUpAnalysis.settlementAmount : undefined,
      remainingReceivableOrPayable: typeof raw.followUpAnalysis.remainingReceivableOrPayable === 'number' ? raw.followUpAnalysis.remainingReceivableOrPayable : undefined,
      settlementAccount: (typeof raw.followUpAnalysis.settlementAccount === 'string' && raw.followUpAnalysis.settlementAccount.trim())
        ? raw.followUpAnalysis.settlementAccount.trim()
        : (userQuery &&
           /\b(?:cash\s+till|petty\s+cash|cash\s+on\s+hand|cash\s+in\s+hand|cash\s+box|cash\s+register|physical\s+cash|in\s+cash|by\s+cash|with\s+cash|using\s+cash|from\s+(?:the\s+)?cash|paid\s+cash|cash\s+payment)\b/i.test(userQuery) &&
           !/\b(?:bank\s+transfer|wire\s+transfer|giro|paynow|cheque|check|bank\s+account|from\s+(?:the\s+)?bank|by\s+bank|via\s+bank|online\s+banking|fast\s+transfer|ibanking)\b/i.test(userQuery)
            ? 'cash_on_hand'
            : 'cash_at_bank'),
      isHypothetical: isHypo,
      explanation: raw.followUpAnalysis.explanation || ''
    } : undefined
  };

  return {
    isValid: errors.length === 0,
    errors,
    normalizedUnderstanding: normalized
  };
}

/**
 * Deterministic Semantic Extractor.
 *
 * Runs 100% offline with zero external dependencies to provide reliable semantic
 * decomposition across natural language query variations.
 */
export class DeterministicSemanticExtractor {
  public extractExplicitMonetaryAmount(query: string): number | undefined {
    return this.extractAmount(query, true);
  }

  public extractExplicitMonetaryMentions(query: string, includeStatementPaymentMethod = false): ExplicitMonetaryMention[] {
    const { sanitized, tokens: rawMatches, unresolved } = parseMonetaryTokens(query);
    if (unresolved) return [];
    if (/\bone dollar\b/i.test(sanitized)) rawMatches.push({ start: -1, end: -1, valueCents: 100, currency: 'SGD' });
    if (/\btwo dollars\b/i.test(sanitized)) rawMatches.push({ start: -2, end: -2, valueCents: 200, currency: 'SGD' });
    if (/\bhalf a dollar\b/i.test(sanitized)) rawMatches.push({ start: -3, end: -3, valueCents: 50, currency: 'SGD' });

    rawMatches.sort((a, b) => a.start - b.start);

    const bankSpanRegex = /\b(?:by\s+bank|via\s+bank|through\s+bank|from\s+(?:the\s+|our\s+)?(?:business\s+)?bank|into\s+(?:the\s+|our\s+)?(?:business\s+)?bank|bank\s+transfer|bank\s+payment|bank\s+account|cheque|check|giro|paynow|wire\s+transfer)\b/i;
    const cashSpanRegex = /\b(?:in\s+cash|with\s+cash|by\s+cash|cash\s+payment|cash\s+paid|petty\s+cash|cash\s+on\s+hand|cash\s+in\s+hand|physical\s+cash|cash\s+till|(?:in|into|from|to|out\s+of)\s+(?:the|our|a|my|business)\s+(?:cash\s+)?till\b)\b/i;
    const totalLabelRegex = /\b(?:total(?:s|ing|led)?|in\s+total|overall|gross\s+(?:amount|expense|cost|invoice|fee|bill|price))\b|\b(?:(?:priced|quoted|billed|invoiced|charged|valued|listed|agreed|contracted|costed)\s+at|costs?|worth|(?:invoice|bill|expense|cost|fee|charge|membership|rent|purchase|sale|contract|price|quote|amount|obligation)\s+(?:is|was|came\s+to|of|amounted\s+to|stands\s+at))\s*$/i;
    const totalAfterRegex = /^\s*(?:,?\s*(?:of\s+which|out\s+of\s+which|towards\s+which|against\s+which)\b|in\s+total\b)/i;

    return rawMatches.map((item, idx) => {
      if (item.start < 0) {
        return {
          valueCents: item.valueCents,
          amount: item.valueCents / 100,
          currency: item.currency,
          isTotalLabel: false,
          start: item.start,
          end: item.end
        };
      }
      const prevEnd = idx > 0 && rawMatches[idx - 1].end >= 0 ? rawMatches[idx - 1].end : 0;
      const nextStart = idx + 1 < rawMatches.length && rawMatches[idx + 1].start >= 0 ? rawMatches[idx + 1].start : sanitized.length;
      const localAfter = sanitized.slice(item.end, Math.min(nextStart, item.end + 40)).split(/(?<!\d)[.!?;](?!\d)|\band\b/i, 1)[0] || '';
      const localBefore = sanitized.slice(Math.max(prevEnd, item.start - 40), item.start).split(/(?<!\d)[.!?;](?!\d)|\band\b/i).at(-1) || '';
      const paymentText = includeStatementPaymentMethod && rawMatches.length === 1
        ? sanitized
        : `${localBefore} ${localAfter}`;
      const hasBank = bankSpanRegex.test(paymentText) || (rawMatches.length === 1 && Boolean(bankStatementSide(sanitized)));
      const hasCash = cashSpanRegex.test(paymentText);
      const rail: 'BANK' | 'CASH' | undefined = hasBank && !hasCash ? 'BANK' : hasCash && !hasBank ? 'CASH' : undefined;
      const isTotalLabel = totalLabelRegex.test(localBefore) || totalAfterRegex.test(localAfter);
      return {
        valueCents: item.valueCents,
        amount: item.valueCents / 100,
        currency: item.currency,
        ...(rail ? { rail } : {}),
        isTotalLabel,
        start: item.start,
        end: item.end
      };
    });
  }

  public extractAllExplicitMonetaryAmounts(query: string): number[] {
    return this.extractExplicitMonetaryMentions(query).map(m => m.amount);
  }

  public extract(
    query: string,
    functionalCurrency: string = 'SGD',
    jurisdiction: string = 'SG',
    conversationContext?: ConversationAccountingContext
  ): TransactionUnderstanding {
    const q = query.toLowerCase();

    // 1. Currency Extraction (Auditable)
    let currency = this.extractCurrency(query, q, functionalCurrency, jurisdiction);

    // 2. Amount Extraction
    let amount = this.extractAmount(query);

    // 3. Entity & Counterparty Perspective
    let { reportingEntity, counterparty } = this.extractEntityPerspective(q);

    // 4. Ownership Context & Subject
    let { ownershipContext, subject, instrument, transactionType } = this.extractTransactionNature(q, reportingEntity, counterparty);

    // 5. Payment Status
    let paymentStatus = this.extractPaymentStatus(q);

    // 5.5 Multi-Turn Conversation & Follow-Up Event Resolution
    let followUpAnalysis: FollowUpEventAnalysis | undefined;
    const hasPriorContext = Boolean(
      conversationContext &&
      (conversationContext.outstandingBalances.length > 0 ||
       conversationContext.recognizedEquityTotal > 0 ||
       conversationContext.underlyingTransaction)
    );
    const startsNewScenario = startsNewAccountingScenario(query, undefined, conversationContext);

    // Require affirmative completion for actual settlements. Hypothetical branches
    // ("what if shareholder pays...") remain allowed strictly as non-committed projections
    // as long as the settlement verb itself is not negated.
    const completedSettlementText = getCompletedSettlementText(query);
    const isHypothetical = /\b(what if|suppose|assuming|if)\b/i.test(completedSettlementText || query);
    const isPaymentOrSettlementAction =
      Boolean(completedSettlementText) ||
      (isHypothetical && SETTLEMENT_ACTION_WORD_REGEX.test(query) && !NEGATED_SETTLEMENT_REGEX.test(query) &&
        !(/\b(resign(?:ed|ation)?|pro[ -]?rat(?:e|ed|ion)|last\s+day)\b/i.test(query) &&
          !/\b(paid|payment|settle|settled|settlement|transfer|transferred|received|deposit|deposited)\b/i.test(query)));

    // Check if query explicitly introduces a new transaction subject distinct from underlying transaction
    const introducesNewSubject = Boolean(
      conversationContext?.underlyingTransaction && (
        (ownershipContext !== 'unknown' &&
         conversationContext.underlyingTransaction.ownershipContext &&
         conversationContext.underlyingTransaction.ownershipContext !== 'unknown' &&
         ownershipContext !== conversationContext.underlyingTransaction.ownershipContext) ||
        (transactionType &&
         !['debt_settlement', 'unclassified_transaction'].includes(transactionType) &&
         transactionType !== conversationContext.underlyingTransaction.type &&
         !isPaymentOrSettlementAction)
      )
    );

    if (hasPriorContext && !startsNewScenario && !introducesNewSubject && isPaymentOrSettlementAction) {
      const settlementText = completedSettlementText || query;
      const settlementLower = settlementText.toLowerCase();
      const settlementAmount = this.extractAmount(settlementText);
      const settlementCurrency = this.extractCurrency(settlementText, settlementLower, functionalCurrency, jurisdiction);
      const isLoanRepayment = settlementLower.includes('repaid') || settlementLower.includes('repay') ||
        ((settlementLower.includes('loan') || settlementLower.includes('debt')) &&
         (settlementLower.includes('principal') || settlementLower.includes('bank')));
      const openBalances = (conversationContext?.outstandingBalances || []).filter(b => b.remainingAmount > 0);
      const isReceivableBalance = (b: { nature?: string; category?: string }): boolean =>
        b.nature === 'RECEIVABLE' || b.nature === 'ASSET' || (!b.nature && b.category === 'ASSET');
      const isPayableBalance = (b: { nature?: string; category?: string }): boolean =>
        b.nature === 'PAYABLE' || b.nature === 'LIABILITY' || (!b.nature && b.category === 'LIABILITY');
      const hasReceivable = openBalances.some(isReceivableBalance);
      const hasPayable = openBalances.some(isPayableBalance);

      const isReceivingPayment = !isLoanRepayment && (
        /\b(?:paid to|paid into|received|deposit(?:ed|s)?|shareholder\s+(?:did\s+)?(?:pay|pays|paid)|(?:customer|client)\s+paid|did pay|did paid)\b/i.test(settlementText) ||
        (/\b(?:client|customer)\b/i.test(settlementText) && /\bpaid\b/i.test(settlementText)) ||
        (hasReceivable && !hasPayable)
      );

      const targetNature: 'RECEIVABLE' | 'PAYABLE' = (isReceivingPayment && !isLoanRepayment) ? 'RECEIVABLE' : 'PAYABLE';
      const hasOpenMatchingNature = openBalances.length === 0 || (targetNature === 'RECEIVABLE' ? hasReceivable : hasPayable);
      const obligationIdentity = detectObligationIdentity(query);
      const namesUnrelatedThirdParty =
        /\b(?:from|to)\s+(?:a|an)\s+(?!customer|client|shareholder|director|supplier|vendor|lender|bank|creditor|debtor)[a-z]+\b/i.test(query) ||
        obligationIdentity.declaresSeparateCounterparty;
      const hasPriorBalanceLinkage = /\b(?:remaining|balance|payable|receivable|invoice|owed|owing|outstanding|that|this|above|previous|prior|same|subsequently|afterwards|then|settle|settled|settling|settlement|shareholder|subscriber|director|customer|client|supplier|vendor|lender|loan|debt|they|he|she|it|the\s+(?:funds|money|monies|proceeds|sum|amount))\b/i.test(query);
      const openBalanceContextText = [
        ...openBalances.map(b => `${b.accountName} ${b.counterpartyRole || ''}`),
        ...(conversationContext?.priorJournals || []).flatMap(g => (g.lines || []).map(l => l.accountName)),
        conversationContext?.underlyingTransaction?.subject || ''
      ].join(' ').toLowerCase();
      const GENERIC_SUBJECT_WORDS = new Set([
        'cash', 'bank', 'current', 'account', 'trade', 'amount', 'from', 'with',
        'into', 'that', 'this', 'other', 'general', 'total', 'balance', 'asset',
        'liability', 'equity', 'revenue', 'expense', 'payable', 'receivable', 'ordinary'
      ]);
      const openSubjectStems = Array.from(new Set(
        (openBalanceContextText.match(/[a-z]{4,}/g) || [])
          .filter(w => !GENERIC_SUBJECT_WORDS.has(w))
          .map(w => w.endsWith('s') && w.length > 4 ? w.slice(0, -1) : w)
      ));
      const queryStems = new Set(
        (q.match(/[a-z]{4,}/g) || [])
          .map(w => w.endsWith('s') && w.length > 4 ? w.slice(0, -1) : w)
      );
      const hasOpenSubjectOverlap = openSubjectStems.some(stem =>
        queryStems.has(stem) || Array.from(queryStems).some(qs => (qs.length >= 5 && stem.startsWith(qs)) || (stem.length >= 5 && qs.startsWith(stem)))
      );
      const forPurposeMatches = [...query.matchAll(/\bfor\s+(?:the\s+|a\s+|an\s+|our\s+)?([a-z][a-z\s-]{2,35}?)(?=\s+(?:by|via|from|into|in|on|at|using|with|through|today|yesterday)\b|[.!?;,]|$)/gi)];
      const hasUnrelatedExpensePurpose = forPurposeMatches.some(m => {
        const phrase = m[1].trim().toLowerCase();
        if (!phrase) return false;
        // Skip settlement/balance/anaphoric "for ..." phrases and "for the journal entry"
        if (/\b(?:balance|payable|receivable|invoice|bill|account|debt|loan|purchase|sale|goods|inventory|share|shares|subscription|allotment|settlement|payment|principal|interest|journal|entry|entries|it|that|this|above|previous|prior|remaining|full|part)\b/i.test(phrase)) {
          return false;
        }
        const phraseStems = (phrase.match(/[a-z]{4,}/g) || []).map(w => w.endsWith('s') && w.length > 4 ? w.slice(0, -1) : w);
        if (phraseStems.length === 0) return false;
        return !phraseStems.some(ps => openSubjectStems.some(os => os === ps || (ps.length >= 5 && os.startsWith(ps)) || (os.length >= 5 && ps.startsWith(os))));
      });

      const declaresSeparateObligation = obligationIdentity.declaresSeparateNewObligation;
      const documentReference = extractObligationReference(settlementText) ||
        extractObligationReference(query);
      const matchesDocumentReference = !documentReference ||
        openBalances.some(balance => balance.documentReference === documentReference);
      const txMatch = query.match(/\b(tx-[a-zA-Z0-9_-]+)\b/i);
      const targetTransactionId = txMatch ? txMatch[1] : undefined;
      const hasPositiveLinkage =
        Boolean(targetTransactionId) ||
        Boolean(documentReference) ||
        hasPriorBalanceLinkage ||
        hasOpenSubjectOverlap ||
        openBalances.some(b => b.accountName && q.includes(b.accountName.toLowerCase()));

      if (
        hasOpenMatchingNature &&
        hasPositiveLinkage &&
        !hasUnrelatedExpensePurpose &&
        !declaresSeparateObligation &&
        !obligationIdentity.referencesClosedObligation &&
        matchesDocumentReference &&
        !hasUnresolvedMonetaryAmount(settlementText) &&
        (!namesUnrelatedThirdParty || Boolean(targetTransactionId))
      ) {
        const targetRole = (settlementLower.includes('shareholder') || settlementLower.includes('subscriber')) ? 'shareholder' :
                           settlementLower.includes('director') ? 'director' :
                           (settlementLower.includes('customer') || settlementLower.includes('client')) ? 'customer' :
                           (settlementLower.includes('supplier') || settlementLower.includes('vendor')) ? 'supplier' :
                           (settlementLower.includes('lender') || settlementLower.includes('loan') || isLoanRepayment) ? 'lender' :
                           (hasPositiveLinkage
                             ? openBalances.find(b => targetNature === 'RECEIVABLE' ? isReceivableBalance(b) : isPayableBalance(b))?.counterpartyRole
                             : undefined);

        const targetCriteria: TargetResolutionCriteria = {
          counterpartyRole: targetRole,
          nature: targetNature,
          transactionId: targetTransactionId,
          documentReference,
          queryTokens: settlementLower.split(/\s+/).filter(Boolean),
          amount: settlementAmount,
          currency: settlementCurrency.value || undefined
        };

        const hasPhysicalCashCue = /\b(?:cash\s+till|petty\s+cash|cash\s+on\s+hand|cash\s+in\s+hand|cash\s+box|cash\s+register|physical\s+cash|in\s+cash|by\s+cash|with\s+cash|using\s+cash|from\s+(?:the\s+)?cash|paid\s+cash|cash\s+payment)\b/i.test(settlementText);
        const hasBankRailCue = /\b(?:bank\s+transfer|wire\s+transfer|giro|paynow|cheque|check|bank\s+account|from\s+(?:the\s+)?bank|by\s+bank|via\s+bank|online\s+banking|fast\s+transfer|ibanking)\b/i.test(settlementText);
        const resolvedSettlementAccount = hasPhysicalCashCue && !hasBankRailCue ? 'cash_on_hand' : 'cash_at_bank';

        followUpAnalysis = {
          eventType: 'settlement',
          isFollowUp: true,
          targetCriteria,
          targetTransactionId,
          targetOutstandingAccount: targetRole ? `${targetRole} balance` : undefined,
          settlementAmount,
          settlementAccount: resolvedSettlementAccount,
          isHypothetical,
          explanation: `Settlement action for ${targetRole || 'counterparty'} ${targetNature.toLowerCase()}`
        };

        // Align transaction nature and perspective to settlement
        amount = settlementAmount;
        currency = settlementCurrency;
        paymentStatus = 'paid';
        instrument = 'cash_at_bank';
        ownershipContext = conversationContext!.underlyingTransaction?.ownershipContext || 'own_equity';
        subject = `Settlement of ${targetRole || 'outstanding'} balance`;
        transactionType = 'debt_settlement';
        reportingEntity = { type: 'company', description: 'Reporting entity is the corporate business' };
        if (!counterparty || counterparty.role === 'unknown') {
          counterparty = {
            role: (targetRole as any) || 'shareholder',
            description: targetRole === 'shareholder' ? 'Company shareholder' : 'Counterparty'
          };
        }

        // Inherit currency if unspecified in query
        if (currency.source === 'unknown') {
          currency = {
            value: conversationContext?.underlyingTransaction?.currency || functionalCurrency,
            source: 'context_inference',
            confidence: 0.95,
            rationale: 'Inherited from active transaction context'
          };
        }
      }
    }

    // Measurement basis extraction from query
    let measurementBasis: EquityMeasurementBasis | undefined = undefined;
    if (/\b(fvoci|fair value through other comprehensive income)\b/i.test(query)) {
      measurementBasis = 'FVOCI';
    } else if (/\b(fvtpl|fair value through profit or loss)\b/i.test(query)) {
      measurementBasis = 'FVTPL';
    } else if (/\b(amortised cost|amortized cost)\b/i.test(query)) {
      measurementBasis = 'AMORTISED_COST';
    } else if (conversationContext?.underlyingTransaction?.actualMeasurementBasis) {
      measurementBasis = conversationContext.underlyingTransaction.actualMeasurementBasis;
    }

    const isMeasurementFollowUp = Boolean(
      hasPriorContext &&
      !introducesNewSubject &&
      !isPaymentOrSettlementAction &&
      (
        /\b(fvoci|fvtpl|amortised cost|amortized cost)\b/i.test(query) ||
        (isHypothetical && (q.includes('classification') || q.includes('treatment') || q.includes('measurement') || q.includes('double entry') || q.includes('journal')))
      )
    );

    if (isMeasurementFollowUp && conversationContext?.underlyingTransaction) {
      const priorTx = conversationContext.underlyingTransaction;
      const targetBasis: EquityMeasurementBasis =
        (/\b(fvoci|fair value through other comprehensive income)\b/i.test(query)) ? 'FVOCI' :
        (/\b(fvtpl|fair value through profit or loss)\b/i.test(query)) ? 'FVTPL' :
        (/\b(amortised cost|amortized cost)\b/i.test(query)) ? 'AMORTISED_COST' :
        (measurementBasis || 'UNKNOWN');

      followUpAnalysis = {
        eventType: 'hypothetical_branch',
        isFollowUp: true,
        targetMeasurementBasis: targetBasis,
        isHypothetical: true,
        explanation: `Hypothetical ${targetBasis} measurement basis for existing transaction`
      };

      // Inherit immutable quantitative transaction facts from prior underlying transaction
      if (amount === undefined && priorTx.totalAmount !== undefined) {
        amount = priorTx.totalAmount;
      }
      if (currency.source === 'unknown') {
        currency = {
          value: priorTx.currency || functionalCurrency,
          source: 'context_inference',
          confidence: 0.95,
          rationale: 'Inherited from active transaction context'
        };
      }
      if (ownershipContext === 'unknown' && priorTx.ownershipContext) {
        ownershipContext = priorTx.ownershipContext;
      }
      if (instrument === 'unknown' && priorTx.instrument) {
        instrument = priorTx.instrument;
      }
      if (!transactionType || transactionType === 'unclassified_transaction') {
        transactionType = priorTx.type;
      }
      if (!subject && priorTx.subject) {
        subject = priorTx.subject;
      }
      measurementBasis = targetBasis;
    } else if (!followUpAnalysis && isHypothetical && hasPriorContext && !introducesNewSubject && conversationContext?.underlyingTransaction) {
      const priorTx = conversationContext.underlyingTransaction;
      followUpAnalysis = {
        eventType: 'hypothetical_branch',
        isFollowUp: true,
        isHypothetical: true,
        explanation: 'Hypothetical parameter variation for existing transaction'
      };

      if (amount === undefined && priorTx.totalAmount !== undefined) {
        amount = priorTx.totalAmount;
      }
      if (currency.source === 'unknown') {
        currency = {
          value: priorTx.currency || functionalCurrency,
          source: 'context_inference',
          confidence: 0.95,
          rationale: 'Inherited from active transaction context'
        };
      }
      if (ownershipContext === 'unknown' && priorTx.ownershipContext) {
        ownershipContext = priorTx.ownershipContext;
      }
      if (instrument === 'unknown' && priorTx.instrument) {
        instrument = priorTx.instrument;
      }
      if (!transactionType || transactionType === 'unclassified_transaction') {
        transactionType = priorTx.type;
      }
      if (!subject && priorTx.subject) {
        subject = priorTx.subject;
      }
    }

    // 6. Facts Missing & Assumptions
    const factsMissing: string[] = [];
    const assumptions: string[] = [];

    if (currency.source === 'context_inference' && currency.rationale) {
      assumptions.push(currency.rationale);
    }

    const generalTaxRuleExplanation = isGeneralRuleQueryWithoutTransactionFacts(query);
    const isCommercialTransaction = !generalTaxRuleExplanation && (
      reportingEntity.type === 'company' ||
      ownershipContext !== 'unknown' ||
      q.includes('pay') ||
      q.includes('bought') ||
      q.includes('invested') ||
      q.includes('subscribed') ||
      q.includes('issued') ||
      q.includes('cost') ||
      q.includes('expense'));

    if (isCommercialTransaction) {
      if (currency.source === 'unknown') {
        factsMissing.push('Currency is not specified');
      }
      // Releasing a previously received customer advance is non-cash.
      const deferredIncomeRelease = /\b(?:customer advance|deferred revenue|unearned revenue)\b/i.test(q) &&
        /\b(?:out of contract liabilities|already recorded|release from)\b/i.test(q);
      if (paymentStatus === 'unknown' && !deferredIncomeRelease) {
        factsMissing.push('Settlement/payment timing is unspecified');
      }
      if (amount === undefined) {
        factsMissing.push('Transaction amount is unspecified');
      }
    }

    // In heuristic fallback, track applied rules and cap confidence at <= 0.65
    const appliedRules: string[] = [];
    if (reportingEntity.type !== 'unknown') appliedRules.push(`reporting_entity:${reportingEntity.type}`);
    if (counterparty && counterparty.role !== 'unknown') appliedRules.push(`counterparty_role:${counterparty.role}`);
    if (ownershipContext !== 'unknown') appliedRules.push(`ownership_context:${ownershipContext}`);
    if (transactionType && transactionType !== 'unclassified_transaction') appliedRules.push(`transaction_type:${transactionType}`);
    if (paymentStatus !== 'unknown') appliedRules.push(`payment_status:${paymentStatus}`);
    if (currency.source !== 'unknown') appliedRules.push(`currency:${currency.source}`);
    if (followUpAnalysis?.isFollowUp) appliedRules.push(`follow_up:${followUpAnalysis.eventType}`);

    let confidence = 0.65;
    if (ownershipContext === 'unknown') confidence -= 0.15;
    if (currency.source === 'unknown') confidence -= 0.10;
    if (amount === undefined) confidence -= 0.10;
    confidence = Math.min(0.65, Math.max(0.20, Math.round(confidence * 100) / 100));

    const provenance: SemanticProvenance = {
      tier: 'DETERMINISTIC_HEURISTIC_FALLBACK',
      isFallback: true,
      engine: 'heuristic_pattern_matcher',
      appliedRules,
      confidenceCapped: true,
      notice: 'Heuristic rule fallback: extracted using regex/keyword patterns; not validated by LLM reasoning',
      timestamp: new Date().toISOString()
    };

    const rawUnderstanding: TransactionUnderstanding = {
      extractionSource: 'deterministic_fallback',
      provenance,
      reportingEntity,
      counterparty,
      transactionType,
      subject,
      instrument,
      ownershipContext,
      paymentStatus,
      amount,
      currency,
      transactionDate: null,
      jurisdiction,
      factsMissing,
      assumptions,
      confidence,
      actualMeasurementBasis: conversationContext?.actualMeasurementBasis || conversationContext?.underlyingTransaction?.actualMeasurementBasis,
      projectedMeasurementBasis: isHypothetical ? (measurementBasis || conversationContext?.projectedMeasurementBasis) : undefined,
      measurementBasis: measurementBasis || conversationContext?.actualMeasurementBasis,
      isHypothetical,
      underlyingTransaction: conversationContext?.underlyingTransaction,
      followUpAnalysis
    };

    const validation = validateAndNormalizeUnderstanding(rawUnderstanding, jurisdiction, 'deterministic_fallback', conversationContext, query);
    return validation.normalizedUnderstanding;
  }

  private extractCurrency(query: string, q: string, _functionalCurrency: string, jurisdiction: string): SemanticCurrency {
    // Explicit Currency Detection
    if (q.includes('usd') || q.includes('us dollar') || q.includes('us$')) {
      return { value: 'USD', source: 'explicit', confidence: 1.0, rationale: 'Explicitly stated as USD / US Dollar' };
    }
    if (q.includes('sgd') || q.includes('singapore dollar') || /(?:s|sg)\$/i.test(query)) {
      return { value: 'SGD', source: 'explicit', confidence: 1.0, rationale: 'Explicitly stated as SGD / Singapore Dollar' };
    }
    if (q.includes('eur') || q.includes('euro')) {
      return { value: 'EUR', source: 'explicit', confidence: 1.0, rationale: 'Explicitly stated as EUR / Euro' };
    }
    if (q.includes('gbp') || q.includes('pound')) {
      return { value: 'GBP', source: 'explicit', confidence: 1.0, rationale: 'Explicitly stated as GBP / British Pound' };
    }

    // Bare "$" Symbol
    const hasDollarSign = query.includes('$');
    if (hasDollarSign) {
      // In Singapore context:
      if (jurisdiction === 'SG') {
        return {
          value: 'SGD',
          source: 'context_inference',
          confidence: 0.90,
          rationale: 'Interpreted as SGD based on Singapore jurisdiction and functional currency context'
        };
      }
      // International / unspecified jurisdiction with ambiguous "$"
      return {
        value: null,
        source: 'unknown',
        confidence: 0.0,
        rationale: 'Ambiguous $ currency symbol without established jurisdiction'
      };
    }

    // Word-based numbers without symbol (e.g. "one dollar")
    if (q.includes('one dollar') || q.includes('dollar')) {
      if (jurisdiction === 'SG') {
        return {
          value: 'SGD',
          source: 'context_inference',
          confidence: 0.85,
          rationale: 'Interpreted as SGD based on Singapore jurisdiction'
        };
      }
      return {
        value: null,
        source: 'unknown',
        confidence: 0.0,
        rationale: 'Unqualified dollar denomination without jurisdiction'
      };
    }

    // No currency mention at all
    return {
      value: null,
      source: 'unknown',
      confidence: 0.0,
      rationale: 'No currency specified in query'
    };
  }

  private extractAmount(query: string, requireExplicitDenomination = false): number | undefined {
    const explicitMentions = this.extractExplicitMonetaryMentions(query);
    if (explicitMentions.length > 0) {
      return explicitMentions[0].amount;
    }

    if (requireExplicitDenomination || hasUnresolvedMonetaryAmount(query)) return undefined;

    const sanitized = stripReferenceIdsAndNegatedAmounts(query);

    // 4. Explicit magnitude abbreviations in commercial context: 3k, 120k (not 30-day or percentages)
    const magMatch = sanitized.match(/(?:for|cost|price|amount|paying|paid|invested)\s*([\d,]+(?:\.\d+)?)\s*(k|m|million|thousand)\b/i);
    if (magMatch && magMatch[1] && magMatch[2]) {
      let val = parseFloat(magMatch[1].replace(/,/g, ''));
      const unit = magMatch[2].toLowerCase();
      if (unit === 'k' || unit === 'thousand') val *= 1000;
      if (unit === 'm' || unit === 'million') val *= 1000000;
      return val;
    }

    // 5. Standalone abbreviated amounts: "additional capital, 100k".
    // Users commonly put the amount at the end of a sentence without a
    // currency or a linking word such as "for". The magnitude suffix makes
    // this unambiguous enough to accept while avoiding dates and percentages.
    const standaloneMagnitudeMatch = query.match(/\b([\d,]+(?:\.\d+)?)\s*(k|m|million|thousand)\b/i);
    if (standaloneMagnitudeMatch && standaloneMagnitudeMatch[1] && standaloneMagnitudeMatch[2]) {
      let val = parseFloat(standaloneMagnitudeMatch[1].replace(/,/g, ''));
      if (isNaN(val)) return undefined;
      const unit = standaloneMagnitudeMatch[2].toLowerCase();
      if (unit === 'k' || unit === 'thousand') val *= 1000;
      if (unit === 'm' || unit === 'million') val *= 1000000;
      return val;
    }

    // 6. Payment verbs with explicit numbers: "paid 1.20", "transferred 500"
    const payVerbMatch = query.match(/(?:paid|paying|transferred|remitted|settled)\s*(?:(?:usd|sgd|\$)\s*)?([\d,]+(?:\.\d+)?)/i);
    if (payVerbMatch && payVerbMatch[1]) {
      const val = parseFloat(payVerbMatch[1].replace(/,/g, ''));
      if (!isNaN(val) && val > 0) return val;
    }

    return undefined;
  }

  private extractEntityPerspective(q: string): {
    reportingEntity: { type: 'company' | 'individual' | 'other' | 'unknown'; description?: string };
    counterparty?: { role: 'shareholder' | 'customer' | 'supplier' | 'employee' | 'lender' | 'director' | 'government' | 'investor' | 'other' | 'unknown'; description?: string };
  } {
    // Corporate perspective indicators
    const isCompany =
      q.includes('company') ||
      q.includes('own company') ||
      q.includes('our company') ||
      q.includes('we issued') ||
      q.includes('we bought') ||
      q.includes('we delivered') ||
      q.includes('customer paid us') ||
      q.includes('client paid') ||
      q.includes('business bill') ||
      q.includes('share capital') ||
      q.includes('shareholder has invested') ||
      q.includes('director paid a company expense') ||
      q.includes('company expense was settled');

    // First-person postings identify whose books are involved without
    // asserting incorporation or another legal form.
    const ownBooks = /\bwe\b[^.!?;]*\b(?:wired|paid|refunded|billed|invoiced|capitali[sz]ed|transferred)\b/i.test(q) ||
      /^(?:refunded|capitalised|capitalized)\s+/i.test(q);
    const reportingEntity = {
      type: (isCompany ? 'company' : ownBooks ? 'other' : 'unknown') as 'company' | 'individual' | 'other' | 'unknown',
      description: isCompany ? 'Reporting entity is the corporate business' : undefined
    };

    // Counterparty Role Identification
    let role: 'shareholder' | 'customer' | 'supplier' | 'employee' | 'lender' | 'director' | 'government' | 'investor' | 'other' | 'unknown' = 'unknown';
    let roleDesc: string | undefined;

    if (q.includes('shareholder') || q.includes('founder') || q.includes('subscriber')) {
      role = 'shareholder';
      roleDesc = 'Company shareholder / equity subscriber';
    } else if (q.includes('director')) {
      role = 'director';
      roleDesc = 'Company director / key management';
    } else if (q.includes('customer') || q.includes('client')) {
      role = 'customer';
      roleDesc = 'Commercial customer / purchaser of goods or services';
    } else if (q.includes('supplier') || q.includes('vendor')) {
      role = 'supplier';
      roleDesc = 'Vendor / trade supplier';
    } else if (q.includes('employee') || q.includes('staff')) {
      role = 'employee';
      roleDesc = 'Employee / payroll recipient';
    } else if (q.includes('lender') || q.includes('bank loan')) {
      role = 'lender';
      roleDesc = 'Financial institution / lender';
    }

    return {
      reportingEntity,
      counterparty: role !== 'unknown' ? { role, description: roleDesc } : undefined
    };
  }

  private extractTransactionNature(
    q: string,
    _reportingEntity: { type: string },
    _counterparty?: { role: string }
  ): {
    ownershipContext: OwnershipContext;
    subject?: string;
    instrument?: InstrumentType;
    transactionType?: TransactionNatureType;
  } {
    // 1. Customer Advance / Deferred Revenue
    const isCustomerAdvance =
      (q.includes('customer') || q.includes('client')) &&
      (q.includes('paid us before') || q.includes('advance for goods') || q.includes('advance') || q.includes('received money from customer before'));

    if (isCustomerAdvance) {
      return {
        ownershipContext: 'not_applicable',
        subject: 'advance payment for goods or services',
        instrument: 'accounts_receivable',
        transactionType: 'customer_advance_payment'
      };
    }

    // 2. Director Expense Settlement
    const isDirectorExpense =
      q.includes('director') &&
      (q.includes('personally') || q.includes('settled by the director') || q.includes('his own money') || q.includes('company expense'));

    if (isDirectorExpense) {
      return {
        ownershipContext: 'not_applicable',
        subject: 'company business expense settled by director',
        instrument: 'director_current_account',
        transactionType: 'director_expense_settlement'
      };
    }

    // 3. External Investment (evaluated before general equity to properly isolate named external assets)
    const isExternalInvestment =
      q.includes('apple') ||
      q.includes('aapl') ||
      q.includes('tesla') ||
      q.includes('tsla') ||
      q.includes('microsoft') ||
      q.includes('transferred apple shares') ||
      (q.includes('bought') && q.includes('shares in')) ||
      (q.includes('invested in') && !q.includes('own company') && !q.includes('share capital'));

    if (isExternalInvestment) {
      return {
        ownershipContext: 'external_investment',
        subject: 'quoted equity securities in external entity',
        instrument: 'financial_asset_equity',
        transactionType: 'equity_investment_acquisition'
      };
    }

    // 4. Own Equity Issuance / Subscription
    const isOwnEquity =
      !isExternalInvestment && (
        q.includes('own company share capital') ||
        ((q.includes('own company') || q.includes('our company')) &&
          /\b(?:share capital|own shares|issued (?:ordinary )?shares|share subscription)\b/.test(q)) ||
        q.includes('share capital was issued') ||
        q.includes('issued one dollar of ordinary shares') ||
        q.includes('issued shares to the founder') ||
        q.includes('shares issued to founder') ||
        q.includes('founder took up shares') ||
        q.includes('subscription money is outstanding') ||
        q.includes('amount subscribed for') ||
        (q.includes('shareholder') && (q.includes('contributed') || q.includes('invested') || q.includes('shares'))) ||
        q.includes('company shares') ||
        (q.includes('share capital') && q.includes('unpaid'))
      );

    if (isOwnEquity) {
      return {
        ownershipContext: 'own_equity',
        subject: 'ordinary share capital of reporting entity',
        instrument: 'own_equity',
        transactionType: 'share_capital_issuance'
      };
    }

    // 5. Commercial Lease (IFRS 16)
    if (
      q.includes('rental agreement') ||
      q.includes('lease agreement') ||
      q.includes('leased') ||
      q.includes('office lease') ||
      q.includes('property lease') ||
      q.includes('tenancy agreement') ||
      (q.includes('lease') && (q.includes('rent') || q.includes('month') || q.includes('year')))
    ) {
      return {
        ownershipContext: 'not_applicable',
        subject: 'commercial property lease',
        instrument: 'right_of_use_asset',
        transactionType: 'lease_contract'
      };
    }

    // 6. General Operating Expense
    if (q.includes('entertainment expenses') || q.includes('office supplies') || q.includes('utility bill')) {
      return {
        ownershipContext: 'not_applicable',
        subject: 'operating expense',
        instrument: 'cash_at_bank',
        transactionType: 'expense_payment'
      };
    }

    // 7. Software Development / Intangible Asset (SFRS(I) 1-38)
    if (q.includes('software') || q.includes('development') || q.includes('r&d') || q.includes('intangible')) {
      return {
        ownershipContext: 'not_applicable',
        subject: 'Software development / R&D expenditure',
        instrument: 'intangible_asset',
        transactionType: 'rd_capitalization'
      };
    }

    // 8. PPE / Motor Vehicle Acquisition (SFRS(I) 1-16)
    if (/\b(?:car|cars|vehicle|vehicles)\b/i.test(q) || q.includes('machinery') || q.includes('equipment')) {
      return {
        ownershipContext: 'not_applicable',
        subject: 'property, plant and equipment acquisition',
        instrument: 'property_plant_equipment',
        transactionType: 'asset_purchase'
      };
    }

    // 9. Trade Discount Purchase / Inventory (SFRS(I) 1-2)
    if (q.includes('trade discount')) {
      return {
        ownershipContext: 'not_applicable',
        subject: 'inventory or goods purchase with trade discount',
        instrument: 'accounts_payable',
        transactionType: 'trade_discount_purchase'
      };
    }

    // 10. Customer Invoice / Sales on Credit
    if ((q.includes('invoice') || q.includes('on credit') || q.includes('consulting') || q.includes('sales')) && (q.includes('customer') || q.includes('client'))) {
      return {
        ownershipContext: 'not_applicable',
        subject: 'trade sales on credit to customer',
        instrument: 'accounts_receivable',
        transactionType: 'customer_invoice'
      };
    }

    // 11. Bank Loan / Debt Borrowing
    if (q.includes('bank loan') || q.includes('loan principal') || (q.includes('loan') && (q.includes('borrow') || q.includes('bank') || q.includes('repaid')))) {
      return {
        ownershipContext: 'not_applicable',
        subject: 'bank loan borrowing',
        instrument: 'debt_instrument',
        transactionType: 'debt_settlement'
      };
    }

    return {
      ownershipContext: 'unknown',
      subject: undefined,
      instrument: undefined,
      transactionType: 'unclassified_transaction'
    };
  }

  private extractPaymentStatus(q: string): 'paid' | 'unpaid' | 'partially_paid' | 'unknown' {
    if (
      q.includes('unpaid') ||
      q.includes("hasn't paid") ||
      q.includes('has not paid') ||
      q.includes('payment pending') ||
      q.includes('outstanding') ||
      q.includes('owes the company') ||
      q.includes('yet to pay') ||
      q.includes('not yet paid')
    ) {
      return 'unpaid';
    }

    if (
      q.includes('partially paid') ||
      q.includes('part paid') ||
      q.includes('half paid') ||
      q.includes('deposit paid')
    ) {
      return 'partially_paid';
    }

    if (
      q.includes('paid') ||
      q.includes('received money') ||
      q.includes('settled') ||
      (/\bwired\b/i.test(q) && hasAffirmativeCompletedSettlement(q.replace(/\bwired\b/gi, 'transferred'))) ||
      q.includes('transfer on') ||
      q.includes('bank transfer')
    ) {
      return 'paid';
    }

    return 'unknown';
  }
}

export const SEMANTIC_EXTRACTION_SYSTEM_PROMPT = `You are an expert economic and accounting transaction classifier for Singapore and international financial reporting.
Your sole task is to analyze the user's natural-language commercial query and extract structured economic facts.
You do NOT generate journal entries or debit/credit lines. You ONLY classify the underlying economic facts.

Return ONLY a JSON object conforming strictly to this JSON schema:
{
  "reportingEntity": {
    "type": "company" | "individual" | "other" | "unknown",
    "description": string
  },
  "counterparty": {
    "role": "shareholder" | "customer" | "supplier" | "employee" | "lender" | "director" | "government" | "investor" | "other" | "unknown",
    "description": string
  },
  "transactionType": ${VALID_CANONICAL_TRANSACTION_TYPES.map(value => JSON.stringify(value)).join(" | ")},
  "subject": string,
  "instrument": ${VALID_CANONICAL_INSTRUMENTS.map(value => JSON.stringify(value)).join(" | ")},
  "ownershipContext": "own_equity" | "external_investment" | "not_applicable" | "unknown",
  "paymentStatus": "paid" | "unpaid" | "partially_paid" | "unknown",
  "amount": number | null,
  "currency": {
    "value": string | null,
    "source": "explicit" | "context_inference" | "unknown",
    "confidence": number,
    "rationale": string
  },
  "transactionDate": string | null,
  "jurisdiction": "SG" | string,
  "factsMissing": string[],
  "assumptions": string[],
  "confidence": number,
  "measurementBasis": "FVTPL" | "FVOCI" | "AMORTISED_COST" | "COST" | "UNKNOWN" | null,
  "isHypothetical": boolean,
  "followUpAnalysis": {
    "eventType": "settlement" | "partial_settlement" | "hypothetical_branch" | "reclassification" | "new_transaction" | "other",
    "isFollowUp": boolean,
    "targetMeasurementBasis": "FVTPL" | "FVOCI" | "AMORTISED_COST" | "COST" | "UNKNOWN" | null,
    "targetOutstandingAccount": string | null,
    "settlementAmount": number | null,
    "remainingReceivableOrPayable": number | null,
    "settlementAccount": string | null,
    "isHypothetical": boolean,
    "explanation": string
  }
}

CRITICAL CLASSIFICATION INVARIANTS:
1. OWN EQUITY VS EXTERNAL INVESTMENT:
   - When a founder, shareholder, or subscriber is investing capital, taking up shares, or being issued/allotted shares in their OWN company / startup:
     * reportingEntity.type = "company"
     * counterparty.role = "shareholder"
     * ownershipContext = "own_equity" (under SFRS(I) 1-32 §33)
     * instrument = "own_equity"
     * NEVER classify this as "external_investment" or a financial asset.
   - When the reporting entity acquires or invests in shares of a THIRD-PARTY entity (e.g. Apple, Tesla, listed equities, foreign stocks):
     * ownershipContext = "external_investment"
2. CUSTOMER ADVANCE / DEFERRED REVENUE:
   - When a customer or client pays before delivery of goods/services:
     * counterparty.role = "customer"
     * transactionType = "customer_advance_payment"
     * paymentStatus = "paid"
3. DIRECTOR EXPENSE SETTLEMENT:
   - When a director, founder, or board member settles or pays a company bill/expense personally:
     * counterparty.role = "director"
     * transactionType = "director_expense_settlement"
4. PAYMENT STATUS:
   - If unpaid, remaining unpaid, owes, yet to pay, cash hasn't arrived, pending call/settlement:
     * paymentStatus = "unpaid"
   - If paid, settled, transferred:
     * paymentStatus = "paid"
   - Use rent_payment when rent was paid and the user has not established whether it settles a recognized lease liability or goes directly to rent expense. Use lease_payment for an established lease liability settlement and expense_payment for an established direct expense.
   - The words "his", "her", "owner", a currency amount, or "payment" alone are NOT payroll evidence. Classify payroll_payment only when the query establishes an employee/wage/remuneration relationship (for example salary, wages, payroll, CPF, or employee).
   - For own-equity contributions using equipment, inventory, intellectual property, or other non-cash/in-kind consideration, retain ownershipContext = "own_equity", paymentStatus = "paid" when consideration was delivered, and add the asset description/fair-value support to factsMissing when absent.
5. CURRENCY:
   - In Singapore context (default), if "$" is used without explicit USD/EUR/etc, set currency.value = "SGD", currency.source = "context_inference", currency.confidence = 0.9.
   - Do NOT assume USD unless explicitly stated ("USD", "US Dollar", "US$").
   - If no currency symbol or code is provided, set currency.value = null, currency.source = "unknown", and add "Transaction currency is unspecified" to factsMissing.
6. AMOUNT:
   - Extract numeric transaction magnitude (e.g. 1 from "$1", 3000 from "3k"). Dates (e.g. 15/12/2026), percentages (9%), terms (30-day), or item counts (5 laptops) are NOT transaction amounts.
7. MULTI-TURN CONVERSATION & FOLLOW-UP SETTLEMENTS:
   - Set isFollowUp=false when the obligation and payment are both described in this message. A later event within one message does not reference a previous turn.
   - A change to an employee's resignation date, work period, salary, or CPF calculation is a payroll recalculation, NOT a settlement. The word "payroll" does not establish that money was paid. Preserve prior employee facts and mark "what if" changes as hypothetical.
   - When [PRIOR CONVERSATION ACCOUNTING CONTEXT] is provided and user asks about payment/settlement (e.g. "what if the shareholder did paid to company bank account", "what if they paid 50 cents"):
     * followUpAnalysis.eventType = "settlement" (or "partial_settlement" if amount < outstanding balance)
     * followUpAnalysis.isFollowUp = true
     * followUpAnalysis.targetOutstandingAccount = name of the receivable/payable from prior context
     * followUpAnalysis.settlementAmount = extracted amount or full outstanding balance if not restated
     * paymentStatus = "paid"
     * instrument = "cash_at_bank"
     * ownershipContext = inherit from prior context (e.g. "own_equity")
     * Do NOT classify this as an external investment or financial asset.
8. MEASUREMENT BASIS & HYPOTHETICAL ACCOUNTING POLICY:
   - When user asks about accounting policy, classification, or what-if alternative (e.g. "what if the investment is FVOCI show me the double entry", "what if instead FVTPL"):
     * measurementBasis = "FVOCI" (or "FVTPL", "AMORTISED_COST")
     * isHypothetical = true
     * followUpAnalysis.eventType = "hypothetical_branch"
     * followUpAnalysis.isFollowUp = true
     * followUpAnalysis.isHypothetical = true
     * followUpAnalysis.targetMeasurementBasis = "FVOCI" (or corresponding basis)
     * Inherit immutable transaction facts (amount, currency, counterparty, ownership) from [PRIOR CONVERSATION ACCOUNTING CONTEXT]!`;

export class AISemanticExtractor {
  public async extract(
    query: string,
    providerOrApiKey?: ProviderSettings | string,
    _functionalCurrency: string = 'SGD',
    _jurisdiction: string = 'SG',
    conversationContext?: ConversationAccountingContext,
    signal?: AbortSignal,
    onUsage?: LlmUsageCallback
  ): Promise<any> {
    let contextPrompt = '';
    if (
      conversationContext &&
      (conversationContext.outstandingBalances.length > 0 ||
       conversationContext.recognizedEquityTotal > 0 ||
       conversationContext.underlyingTransaction)
    ) {
      contextPrompt = `\n[PRIOR CONVERSATION ACCOUNTING CONTEXT]:\n` +
        (conversationContext.underlyingTransaction
          ? `- Underlying Transaction: ${conversationContext.underlyingTransaction.subject} (Type: ${conversationContext.underlyingTransaction.type}, Ownership: ${conversationContext.underlyingTransaction.ownershipContext}, Amount: ${conversationContext.underlyingTransaction.currency} ${conversationContext.underlyingTransaction.totalAmount}, Actual Basis: ${conversationContext.underlyingTransaction.actualMeasurementBasis || 'UNKNOWN'})\n`
          : '') +
        (conversationContext.outstandingBalances.length > 0
          ? `- Outstanding Balances:\n` + conversationContext.outstandingBalances.map(b => `  * ${b.accountName}: ${b.currency} ${b.remainingAmount} (${b.nature}, role: ${b.counterpartyRole})`).join('\n') + '\n'
          : '') +
        `- Recognized Equity Total: ${conversationContext.recognizedEquityTotal}\n`;
    }

    const rawJsonText = await executeStructuredLlmCall(
      `Analyze the following commercial query and extract structured economic facts:\n\nQuery: "${query}"\n${contextPrompt}\nReturn strictly valid JSON conforming to the schema.`,
      SEMANTIC_EXTRACTION_SYSTEM_PROMPT,
      providerOrApiKey,
      {
        jsonMode: true,
        temperature: 0.1,
        onUsage,
        ...(signal ? { signal, timeoutMs: getRequestTimeoutMs(signal, 45_000) } : {})
      }
    );

    const parsed = repairAndParseAIJson(rawJsonText);
    if (parsed && typeof parsed === 'object') {
      parsed.provenance = {
        tier: 'AI_REASONING',
        isFallback: false,
        engine: typeof providerOrApiKey === 'object' ? (providerOrApiKey.activeProvider || 'llm_structured') : 'llm_structured',
        confidenceCapped: false,
        timestamp: new Date().toISOString()
      };
    }
    return parsed;
  }
}

export const defaultAiSemanticExtractor = new AISemanticExtractor();

/**
 * Singleton instance of the deterministic extractor.
 */
export const defaultSemanticExtractor = new DeterministicSemanticExtractor();

/**
 * Primary Transaction Understanding Service.
 * Implements AI structured extraction as the primary path,
 * validated deterministically before retrieval, with a resilient local fallback.
 */
export class TransactionUnderstandingService {
  private deterministicExtractor: DeterministicSemanticExtractor;
  private aiExtractor: AISemanticExtractor;

  constructor(
    deterministicExtractor: DeterministicSemanticExtractor = defaultSemanticExtractor,
    aiExtractor: AISemanticExtractor = defaultAiSemanticExtractor
  ) {
    this.deterministicExtractor = deterministicExtractor;
    this.aiExtractor = aiExtractor;
  }

  public understandTransactionSync(
    query: string,
    functionalCurrency: string = 'SGD',
    jurisdiction: string = 'SG',
    conversationContext?: ConversationAccountingContext
  ): TransactionUnderstanding {
    return this.deterministicExtractor.extract(query, functionalCurrency, jurisdiction, conversationContext);
  }

  public extractExplicitMonetaryAmountSync(query: string): number | undefined {
    return this.deterministicExtractor.extractExplicitMonetaryAmount(query);
  }

  public extractAllExplicitMonetaryAmountsSync(query: string): number[] {
    return this.deterministicExtractor.extractAllExplicitMonetaryAmounts(query);
  }

  public extractExplicitMonetaryMentionsSync(query: string, includeStatementPaymentMethod = false): ExplicitMonetaryMention[] {
    return this.deterministicExtractor.extractExplicitMonetaryMentions(query, includeStatementPaymentMethod);
  }

  public async understandTransaction(
    query: string,
    functionalCurrency: string = 'SGD',
    jurisdiction: string = 'SG',
    providerOrApiKey?: ProviderSettings | string,
    conversationContext?: ConversationAccountingContext,
    signal?: AbortSignal,
    onUsage?: LlmUsageCallback
  ): Promise<TransactionUnderstanding> {
    const hasProvider = Boolean(
      (typeof providerOrApiKey === 'string' && providerOrApiKey.trim().length > 10) ||
      (typeof providerOrApiKey === 'object' && (
        (providerOrApiKey.activeProvider === 'gemini' && Boolean(providerOrApiKey.gemini?.apiKey?.trim() && providerOrApiKey.gemini.apiKey.trim().length > 10)) ||
        (providerOrApiKey.activeProvider === 'azure' && Boolean(providerOrApiKey.azure?.apiKey?.trim() && providerOrApiKey.azure?.endpoint)) ||
        (getOpenAICompatibleConfig(providerOrApiKey)?.apiKey?.trim().length ?? 0) > 10
      ))
    );

    if (hasProvider) {
      try {
        const rawAi = await this.aiExtractor.extract(query, providerOrApiKey, functionalCurrency, jurisdiction, conversationContext, signal, onUsage);
        const validation = validateAndNormalizeUnderstanding(rawAi, jurisdiction, 'ai', conversationContext, query);
        if (validation.isValid) {
          return validation.normalizedUnderstanding;
        }
        console.warn('[SemanticExtractor] AI extraction failed schema validation gate:', validation.errors);
      } catch (err: any) {
        throwIfRequestAborted(signal);
        console.warn('[SemanticExtractor] AI extraction call failed, falling back to deterministic extractor:', err?.message || err);
      }
    }

    // Deterministic fallback path
    return this.understandTransactionSync(query, functionalCurrency, jurisdiction, conversationContext);
  }
}

export const defaultTransactionUnderstandingService = new TransactionUnderstandingService();
