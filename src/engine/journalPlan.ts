import { isReceivableAccount } from './accountRoles';
import type { AccountCategory, JournalEntryGroup, JournalLine } from '../types/accounting';
import type { ConversationAccountingContext, OutstandingAccountBalance } from '../types/conversationState';
import {
  defaultTransactionUnderstandingService as transactions,
  hasAffirmativeCompletedSettlement,
  hasForeignCurrencyMention,
  hasUnresolvedMonetaryAmount
} from '../services/transactionUnderstandingService';
import { validateJournalGroups } from '../verification/journalIntegrity';
import { extractExplicitTransactionDate } from './basicTransactions';
import { formatFinancialStatementImpact } from './accountingEngine';

interface Account {
  name: string;
  category: AccountCategory;
  clears?: number;
  clearsPrior?: string;
}

interface CompoundLineAccount extends Account {
  amountIndex?: number;
  derivedRemainder?: boolean;
  fx?: FxSpec;
  settlementBasis?: SettlementBasis;
  fraction?: FractionSpec;
}

interface FxSpec {
  currency: string;
  spotRate: number;
  fxGainAccount?: string;
  fxLossAccount?: string;
}

type SettlementBasis = 'EXPLICIT' | 'FULL_REMAINING' | 'FRACTION';

interface FractionSpec {
  numerator: number;
  denominator: number;
}

interface AllocationSpec {
  basis: 'STRAIGHT_LINE';
  totalPeriods: number;
  elapsedPeriods: number;
  periodUnit: 'MONTH' | 'YEAR' | 'DAY';
  basisEvent?: number;
  residualAmountIndex?: number;
}

interface GstSpec {
  ratePercent: number;
  basis: 'EXCLUSIVE' | 'INCLUSIVE';
  taxAccount: Account;
}

interface Event {
  reuseClearedAccount?: boolean;
  source: string;
  title: string;
  debit?: Account;
  credit?: Account;
  debits?: CompoundLineAccount[];
  credits?: CompoundLineAccount[];
  // For a split, the second amount is paid immediately. The indicated
  // account replaces that portion of the original liability or receivable.
  paidVia?: Account;
  clears?: number;
  clearsPrior?: string;
  settlementBasis?: SettlementBasis;
  fraction?: FractionSpec;
  allocation?: AllocationSpec;
  gst?: GstSpec;
  fx?: FxSpec;
  reverses?: number;
}

export type JournalEventProvenanceKind =
  | 'EXPLICIT'
  | 'DERIVED_SETTLEMENT'
  | 'ALLOCATION'
  | 'GST'
  | 'FX'
  | 'REVERSAL'
  | 'COMPOUND';

export interface JournalEventProvenance {
  kind: JournalEventProvenanceKind;
  source: string;
  totalCents: number;
  explicitRailParts: Array<{ valueCents: number; rail?: 'BANK' | 'CASH' }>;
}

export interface CompileJournalPlanOptions {
  priorContext?: ConversationAccountingContext;
}

const categories = new Set<AccountCategory>([
  'ASSET',
  'LIABILITY',
  'EQUITY',
  'REVENUE',
  'EXPENSE',
  'OTHER_COMPREHENSIVE_INCOME'
]);

function label(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 120 && !/[<>\r\n]/.test(value);
}

function account(value: unknown): value is Account {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Account;
  return label(candidate.name) && categories.has(candidate.category);
}

function key(value: Pick<Account, 'name'>): string {
  return value.name.trim().toLowerCase();
}

// Kept outside serialised model input. Only engine-built groups can have a
// source binding. The final gate checks each payment against its own text.
const settlementBalances = new WeakMap<JournalEntryGroup, { event?: number; label?: string; cents: number; currency?: string }>();
const sources = new WeakMap<JournalEntryGroup, string>();
const provenanceMap = new WeakMap<JournalEntryGroup, JournalEventProvenance>();
const calculationNotes = new WeakMap<JournalEntryGroup, string[]>();

export function journalEventSource(group: JournalEntryGroup) {
  return sources.get(group);
}

export function journalEventProvenance(group: JournalEntryGroup): JournalEventProvenance | undefined {
  return provenanceMap.get(group);
}

// Exact BigInt arithmetic helpers (round half-up).
function mulDivRoundHalfUp(a: bigint, b: bigint, c: bigint): bigint {
  if (c <= 0n) throw new Error('Divisor must be positive');
  const prod = a * b;
  if (prod >= 0n) return (prod + c / 2n) / c;
  return -((-prod + c / 2n) / c);
}

function decimalToScaled(value: number | string): { num: bigint; scale: bigint } | undefined {
  const raw = typeof value === 'number'
    ? (Number.isFinite(value) ? value.toString() : '')
    : (typeof value === 'string' ? value.trim().replace(/,/g, '') : '');
  if (!raw) return undefined;
  const match = raw.match(/^([+-])?(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/);
  if (!match) return undefined;
  const sign = match[1] === '-' ? -1n : 1n;
  const intPart = match[2];
  const fracPart = match[3] || '';
  const exp = match[4] ? Number.parseInt(match[4], 10) : 0;
  if (!Number.isInteger(exp) || Math.abs(exp) > 18) return undefined;
  const digits = BigInt(intPart + fracPart);
  const netFrac = fracPart.length - exp;
  if (netFrac >= 0) {
    return { num: sign * digits, scale: 10n ** BigInt(netFrac) };
  }
  return { num: sign * digits * (10n ** BigInt(-netFrac)), scale: 1n };
}

function scaledEqual(a: { num: bigint; scale: bigint }, b: { num: bigint; scale: bigint }): boolean {
  return a.num * b.scale === b.num * a.scale;
}

function centsToNumber(cents: bigint): number | undefined {
  if (cents < BigInt(-Number.MAX_SAFE_INTEGER) || cents > BigInt(Number.MAX_SAFE_INTEGER)) return undefined;
  return cents === 0n ? 0 : Number(cents) / 100;
}

function formatCents(cents: number | bigint, currency = 'SGD'): string {
  const val = typeof cents === 'bigint' ? Number(cents) / 100 : cents / 100;
  return `${currency.toUpperCase()} ${val.toLocaleString('en-SG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

// Stable one-based references let providers propose accounts without
// transcribing amounts. Unpriced text stays attached to the source span.
export function pricedEventSources(query: string): string[] | undefined {
  const starts: number[] = [];
  for (const part of query.matchAll(/\S[\s\S]*?(?:[;.!?](?=\s)|$)/g)) {
    if (transactions.extractExplicitMonetaryMentionsSync(part[0]).length) starts.push(part.index);
  }
  if (starts.length < 2 || starts.length > 20) return;
  starts[0] = 0;
  return starts.map((start, i) => query.slice(start, starts[i + 1]).trim());
}

const ECONOMIC_ACTION_CLAUSE_REGEX = /\b(?:reimburs(?:ed|ement)|wired|paid|pay(?:s|ing)?|received?|collect(?:ed|s|ing)?|settl(?:ed?|es|ing)|bought|buy(?:s|ing)?|purchas(?:ed?|es|ing)|acquir(?:ed?|es|ing)|sold|sell(?:s|ing)?|invoic(?:ed?|es|ing)|bill(?:ed|s|ing)?|borrow(?:ed|s|ing)?|lent|lend(?:s|ing)?|loan(?:ed|s|ing)?|repa(?:id|y|ys|ying)|remit(?:ted|s|ting)?|transfer(?:red|s|ring)?|deposit(?:ed|s|ing)?|withdraw(?:n|s|ing)?|drew|amortis(?:ed?|es|ing)|amortiz(?:ed?|es|ing)|depreciat(?:ed?|es|ing)|revers(?:ed?|es|ing)|cancel(?:led|ed|s|ing)?|void(?:ed|s|ing)?|return(?:ed|s|ing)?|refund(?:ed|s|ing)?|dispos(?:ed?|es|ing)|incur(?:red|s|ring)?|accru(?:ed?|es|ing)|declar(?:ed?|es|ing)|issu(?:ed?|es|ing)|wrote\s+off|write\s+off|written\s+off|recognis(?:ed?|es|ing)|recogniz(?:ed?|es|ing)|cleared|paid\s+off|charged)\b/i;
const EXCLUSION_CLAUSE_REGEX = /^(?:please\s+)?(?:ignore|exclude|disregard|omit|skip|without|assume\s+no|no)\s+(?:gst|tax|depreciation|amorti[sz]ation|interest|discount|fx|foreign\s+exchange)\b|^no\s+gst\.?$/i;
const OUTPUT_ONLY_CLAUSE_REGEX = /^(?:please\s+)?(?:show|prepare|provide|present|give|record|post|draft|generate|output|list|state|explain|compute|calculate|summari[sz]e)\s+(?:the\s+|me\s+|all\s+)?(?:journal(?:\s+entr(?:y|ies))?|accounting\s+entr(?:y|ies)|double\s+entr(?:y|ies)|entr(?:y|ies)|treatment|impact|answer)\b/i;
const PERIOD_OR_SETTLEMENT_CUE_REGEX = /\b(?:paid|received?|collected|settled|bought|sold|invoiced|billed|depreciation|amorti[sz]ation|month|year|day|half|quarter|remaining|balance)\b/i;

export function eventClauseSources(query: string): string[] | undefined {
  const parts = Array.from(query.matchAll(/\S[\s\S]*?(?:[;.!?](?=\s)|$)/g));
  if (parts.length < 2) return undefined;

  const starts: number[] = [];
  let hasAnyMonetary = false;

  for (const part of parts) {
    const text = part[0].trim();
    const hasMonetary = transactions.extractExplicitMonetaryMentionsSync(text).length > 0;
    if (hasMonetary) {
      hasAnyMonetary = true;
      starts.push(part.index!);
      continue;
    }

    const isExclusion = EXCLUSION_CLAUSE_REGEX.test(text);
    const isOutputOnly = OUTPUT_ONLY_CLAUSE_REGEX.test(text) && !PERIOD_OR_SETTLEMENT_CUE_REGEX.test(text);
    if (isExclusion || isOutputOnly || !ECONOMIC_ACTION_CLAUSE_REGEX.test(text)) {
      continue;
    }

    starts.push(part.index!);
  }

  if (!hasAnyMonetary || starts.length < 2 || starts.length > 20) return undefined;
  starts[0] = 0;
  return starts.map((start, i) => query.slice(start, starts[i + 1]).trim());
}

type LedgerKind = 'RECEIVABLE' | 'PAYABLE' | 'PREPAYMENT' | 'INVENTORY' | 'DEPRECIABLE_ASSET' | 'DEPOSIT';

interface LedgerEntry {
  account: Account;
  kind: LedgerKind;
  originalCents: number;
  remaining: number;
  payable: boolean;
  fx?: {
    foreignRemainingCents: bigint;
    bookingRateNum: bigint;
    bookingRateDen: bigint;
    currency: string;
  };
}

function classifyAssetLedgerKind(accountName: string): LedgerKind | undefined {
  if (isReceivableAccount(accountName)) return 'RECEIVABLE';
  if (/\bprepaid\b|\bprepayment\b/i.test(accountName)) return 'PREPAYMENT';
  if (/\bdeposit\b/i.test(accountName)) return 'DEPOSIT';
  if (/\b(?:inventory|inventories|stock|merchandise)\b/i.test(accountName)) return 'INVENTORY';
  if (/\b(?:equipment|machinery|machine|vehicle|building|furniture|fixture|computer|laptop|server|plant|ppe|property|software|intangible|right-of-use|rou)\b/i.test(accountName)) {
    return 'DEPRECIABLE_ASSET';
  }
  return undefined;
}

function isStrictObligationKind(kind: LedgerKind): boolean {
  return kind === 'RECEIVABLE' || kind === 'PAYABLE' || kind === 'DEPOSIT';
}

function extractFxRateCandidates(text: string, currency: string): {
  rates: string[];
  equationSpans: Array<{ start: number; end: number }>;
} {
  const rates: string[] = [];
  const equationSpans: Array<{ start: number; end: number }> = [];
  const ccy = currency.replace(/[^A-Z]/gi, '');
  if (!ccy) return { rates, equationSpans };

  const eqForward = new RegExp(`\\b1(?:\\.0+)?\\s*${ccy}\\s*=\\s*(?:sgd\\s*)?(\\d+(?:\\.\\d+)?)(?:\\s*sgd)?\\b`, 'gi');
  for (const m of text.matchAll(eqForward)) {
    rates.push(m[1]);
    equationSpans.push({ start: m.index ?? 0, end: (m.index ?? 0) + m[0].length });
  }
  const eqPrefix = new RegExp(`\\b${ccy}\\s*1(?:\\.0+)?\\s*=\\s*(?:sgd\\s*)?(\\d+(?:\\.\\d+)?)(?:\\s*sgd)?\\b`, 'gi');
  for (const m of text.matchAll(eqPrefix)) {
    rates.push(m[1]);
    equationSpans.push({ start: m.index ?? 0, end: (m.index ?? 0) + m[0].length });
  }
  const pairRegex = new RegExp(`\\b${ccy}\\s*\\/\\s*sgd\\s*(?:@|at|=|:)?\\s*(\\d+(?:\\.\\d+)?)\\b`, 'gi');
  for (const m of text.matchAll(pairRegex)) {
    rates.push(m[1]);
  }
  const namedRateRegex = /\b(?:spot|fx|exchange|conversion|settlement)\s+rate\s*(?:of|is|was|at|=|:)?\s*(\d+(?:\.\d+)?)\b|\brate\s*(?:of|is|was|at|=|:)\s*(\d+(?:\.\d+)?)\b/gi;
  for (const m of text.matchAll(namedRateRegex)) {
    rates.push(m[1] || m[2]);
  }
  const atRateRegex = /(?:@|\bat)\s+(\d+(?:\.\d+)?)(?!\s*(?:%|percent|sgd|usd|eur|gbp|aud|myr|cny|rmb|jpy|hkd|nzd|cad|chf|dollars?|cents?|months?|years?|days?|weeks?)\b)/gi;
  for (const m of text.matchAll(atRateRegex)) {
    rates.push(m[1]);
  }

  return { rates, equationSpans };
}

function validateAndCorroborateFx(
  fx: FxSpec,
  source: string,
  query: string
): { currency: string; scaled: { num: bigint; scale: bigint }; equationSpans: Array<{ start: number; end: number }> } | undefined {
  if (!fx || typeof fx.currency !== 'string') return undefined;
  const currency = fx.currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency) || currency === 'SGD') return undefined;
  if (typeof fx.spotRate !== 'number' || !Number.isFinite(fx.spotRate) || fx.spotRate <= 0) return undefined;
  if (fx.fxGainAccount !== undefined && !label(fx.fxGainAccount)) return undefined;
  if (fx.fxLossAccount !== undefined && !label(fx.fxLossAccount)) return undefined;

  const targetScaled = decimalToScaled(fx.spotRate);
  if (!targetScaled || targetScaled.num <= 0n) return undefined;

  const inSource = extractFxRateCandidates(source, currency);
  if (inSource.rates.length > 0) {
    const matched = inSource.rates.some(r => {
      const s = decimalToScaled(r);
      return Boolean(s && scaledEqual(s, targetScaled));
    });
    if (!matched) return undefined;
    return { currency, scaled: targetScaled, equationSpans: inSource.equationSpans };
  }

  const inQuery = extractFxRateCandidates(query, currency);
  const uniqueQueryRates = new Map<string, { num: bigint; scale: bigint }>();
  for (const r of inQuery.rates) {
    const s = decimalToScaled(r);
    if (s) uniqueQueryRates.set(`${s.num}/${s.scale}`, s);
  }
  if (uniqueQueryRates.size === 1) {
    const only = Array.from(uniqueQueryRates.values())[0];
    if (scaledEqual(only, targetScaled)) {
      return { currency, scaled: targetScaled, equationSpans: inSource.equationSpans };
    }
  }
  return undefined;
}

function extractPercentMentions(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\b(\d+(?:\.\d+)?)\s*(?:%|percent\b)/gi)) {
    out.push(m[1]);
  }
  return out;
}

function corroborateGstRate(ratePercent: number, source: string, query: string): boolean {
  const target = decimalToScaled(ratePercent);
  if (!target || target.num <= 0n) return false;
  const sourcePcts = extractPercentMentions(source);
  if (sourcePcts.length > 0) {
    return sourcePcts.some(p => {
      const s = decimalToScaled(p);
      return Boolean(s && scaledEqual(s, target));
    });
  }
  if (!/\b(?:gst|tax)\b/i.test(query)) return false;
  const queryPcts = extractPercentMentions(query);
  if (queryPcts.length === 0) return false;
  return queryPcts.every(p => {
    const s = decimalToScaled(p);
    return Boolean(s && scaledEqual(s, target));
  });
}

const WORD_NUMBERS: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  eighteen: 18,
  twenty: 20,
  'twenty-four': 24,
  'thirty-six': 36,
  'forty-eight': 48,
  sixty: 60
};

export function extractDurationsInUnit(text: string, targetUnit: 'MONTH' | 'YEAR' | 'DAY'): Set<number> {
  const out = new Set<number>();
  const addDuration = (count: number, unit: 'MONTH' | 'YEAR' | 'DAY') => {
    if (!Number.isInteger(count) || count <= 0) return;
    if (unit === targetUnit) {
      out.add(count);
    } else if (targetUnit === 'MONTH' && unit === 'YEAR') {
      out.add(count * 12);
    } else if (targetUnit === 'YEAR' && unit === 'MONTH' && count % 12 === 0) {
      out.add(count / 12);
    }
  };

  for (const m of text.matchAll(/\b(\d+)\s*[-\s]?\s*(months?|mos?|years?|yrs?|days?)\b/gi)) {
    const n = Number.parseInt(m[1], 10);
    const rawUnit = m[2].toLowerCase();
    const unit = rawUnit.startsWith('m') ? 'MONTH' : rawUnit.startsWith('y') ? 'YEAR' : 'DAY';
    addDuration(n, unit);
  }
  const wordAlternation = Object.keys(WORD_NUMBERS).join('|');
  const wordDurationRegex = new RegExp(`\\b(${wordAlternation})\\s+[-\\s]?\\s*(months?|years?|days?)\\b`, 'gi');
  for (const m of text.matchAll(wordDurationRegex)) {
    const n = WORD_NUMBERS[m[1].toLowerCase()];
    const rawUnit = m[2].toLowerCase();
    const unit = rawUnit.startsWith('m') ? 'MONTH' : rawUnit.startsWith('y') ? 'YEAR' : 'DAY';
    if (n) addDuration(n, unit);
  }
  if (/\b(?:monthly|per\s+month|first\s+month)\b/i.test(text)) addDuration(1, 'MONTH');
  if (/\b(?:annual(?:ly)?|per\s+annum|per\s+year|first\s+year)\b/i.test(text)) addDuration(1, 'YEAR');
  if (/\b(?:daily|per\s+day|first\s+day)\b/i.test(text)) addDuration(1, 'DAY');
  return out;
}

function corroborateAllocationPeriods(
  allocation: AllocationSpec,
  eventSource: string,
  basisSource?: string
): boolean {
  const combinedDurations = extractDurationsInUnit(`${basisSource || ''} ${eventSource}`, allocation.periodUnit);
  const eventDurations = extractDurationsInUnit(eventSource, allocation.periodUnit);
  return combinedDurations.has(allocation.totalPeriods) && eventDurations.has(allocation.elapsedPeriods);
}

function corroborateFraction(fraction: FractionSpec, source: string): boolean {
  const { numerator, denominator } = fraction;
  if (!Number.isInteger(numerator) || !Number.isInteger(denominator) || denominator <= 0 || numerator <= 0 || numerator > denominator) {
    return false;
  }
  const escaped = new RegExp(`(?:^|[^\\d])${numerator}\\s*\\/\\s*${denominator}(?:$|[^\\d])`);
  if (escaped.test(source)) return true;

  if (numerator === 1 && denominator === 2 && /\bhalf\b/i.test(source)) return true;
  if (numerator === 1 && denominator === 4 && /\b(?:quarter|one[-\s]?quarter)\b/i.test(source)) return true;
  if (numerator === 3 && denominator === 4 && /\bthree[-\s]?quarters?\b/i.test(source)) return true;
  if (numerator === 1 && denominator === 3 && /\b(?:one[-\s]?|a\s+)?third\b/i.test(source)) return true;
  if (numerator === 2 && denominator === 3 && /\btwo[-\s]?thirds?\b/i.test(source)) return true;

  const pctMatches = extractPercentMentions(source);
  for (const pctStr of pctMatches) {
    const scaledPct = decimalToScaled(pctStr);
    if (!scaledPct) continue;
    // Check pct / 100 === numerator / denominator
    if (scaledPct.num * BigInt(denominator) === BigInt(numerator) * 100n * scaledPct.scale) {
      return true;
    }
  }
  return false;
}

// Only an immediately linked, unpriced payment against the sole open
// payable may inherit its amount. Never borrow a balance from another turn.
function completedLinkedPayment(source: string, balances: Map<number, LedgerEntry>, target: LedgerEntry | undefined): boolean {
  if (!target?.payable || target.kind !== 'PAYABLE' ||
      [...balances.values()].filter(b => b.remaining > 0).length !== 1 ||
      !hasAffirmativeCompletedSettlement(source)) return false;
  const statement = source.split(/[.!?;]/, 1)[0].trim();
  return /^(?:we\s+)?(?:paid|settled)\s+by\s+bank(?:\s+(?:a|one|the following|next)\s+(?:day|week|month)(?:\s+later)?)?$/i.test(statement) &&
    !/\b(?:part\w*|deposit|instal\w*|tranche|half|failed|cancelled|reversed|pending|disputed|unpaid|not|another|instead)\b|%/i.test(source);
}

function corroborateFullRemaining(source: string): boolean {
  if (/\b(?:not|never|pending|failed|reversed|cancelled|disputed|unpaid)\b/i.test(source)) return false;
  if (!/\b(?:remaining|remainder|balance|in\s+full|full(?:\s+(?:amount|settlement|payment))?|settled\s+in\s+full|paid\s+off|cleared|rest\s+of)\b/i.test(source)) {
    return false;
  }
  if (/\b(?:half|part\s+of|partial(?:ly)?|deposit|install?ment|tranche)\b|%/i.test(source)) {
    return false;
  }
  return true;
}

function resolvePriorBalanceTarget(
  clearsPrior: string,
  priorContext?: ConversationAccountingContext
): OutstandingAccountBalance | undefined {
  const balances = priorContext?.outstandingBalances;
  if (!balances?.length || !label(clearsPrior)) return undefined;
  const target = clearsPrior.trim();
  const targetLower = target.toLowerCase();

  const byKey = balances.filter(b => b.balanceKey === target && b.remainingAmount > 0);
  if (byKey.length === 1) return byKey[0];

  const byTxId = balances.filter(b => b.transactionId && b.transactionId === target && b.remainingAmount > 0);
  if (byTxId.length === 1) return byTxId[0];
  if (byTxId.length > 1) return undefined;

  const byDocRef = balances.filter(b => b.documentReference && b.documentReference.toLowerCase() === targetLower && b.remainingAmount > 0);
  if (byDocRef.length === 1) return byDocRef[0];
  if (byDocRef.length > 1) return undefined;

  const byAccountName = balances.filter(b => b.accountName.trim().toLowerCase() === targetLower && b.remainingAmount > 0);
  if (byAccountName.length === 1) return byAccountName[0];
  return undefined;
}

function resolvePriorBalanceFx(
  priorBal: OutstandingAccountBalance,
  priorContext?: ConversationAccountingContext
): { foreignRemainingCents: bigint; bookingRateNum: bigint; bookingRateDen: bigint; currency: string } | undefined {
  const ccy = priorBal.currency.toUpperCase();
  if (ccy === 'SGD') return undefined;

  const nameLower = priorBal.accountName.trim().toLowerCase();
  let foreignNetCents = 0n;
  let rateScaled: { num: bigint; scale: bigint } | undefined;

  for (const grp of priorContext?.priorJournals || []) {
    if (priorBal.transactionId && grp.transactionId !== priorBal.transactionId) continue;
    for (const line of grp.lines) {
      if (line.accountName.trim().toLowerCase() !== nameLower) continue;
      if (line.foreignCurrency?.toUpperCase() !== ccy || !line.exchangeRate) continue;
      const lineRateScaled = decimalToScaled(line.exchangeRate);
      if (!lineRateScaled || lineRateScaled.num <= 0n) continue;
      if (rateScaled && !scaledEqual(rateScaled, lineRateScaled)) {
        return undefined;
      }
      if (!rateScaled) {
        rateScaled = lineRateScaled;
      }
      const fDr = BigInt(Math.round((line.foreignDebit || 0) * 100));
      const fCr = BigInt(Math.round((line.foreignCredit || 0) * 100));
      foreignNetCents += priorBal.category === 'LIABILITY' ? (fCr - fDr) : (fDr - fCr);
    }
  }

  if (foreignNetCents > 0n && rateScaled && rateScaled.num > 0n) {
    return {
      foreignRemainingCents: foreignNetCents,
      bookingRateNum: rateScaled.num,
      bookingRateDen: rateScaled.scale,
      currency: ccy
    };
  }

  const fallbackRate = priorContext?.underlyingTransaction?.acquisitionFxRate;
  if (fallbackRate && Number.isFinite(fallbackRate) && fallbackRate > 0) {
    const s = decimalToScaled(fallbackRate);
    if (s && s.num > 0n) {
      const remainingFuncCents = BigInt(Math.round(priorBal.remainingAmount * 100));
      const foreignApprox = mulDivRoundHalfUp(remainingFuncCents, s.scale, s.num);
      if (foreignApprox > 0n) {
        return {
          foreignRemainingCents: foreignApprox,
          bookingRateNum: s.num,
          bookingRateDen: s.scale,
          currency: ccy
        };
      }
    }
  }

  return undefined;
}

export function compileJournalPlan(
  input: unknown,
  query: string,
  options?: CompileJournalPlanOptions
): JournalEntryGroup[] | undefined {
  if (!Array.isArray(input) || input.length < 1 || input.length > 20 || hasUnresolvedMonetaryAmount(query)) return;

  const usesSourceIds = input.some(event => event?.sourceId !== undefined);
  let references: string[] | undefined;
  if (usesSourceIds) {
    const priced = pricedEventSources(query);
    if (priced && priced.length === input.length) {
      references = priced;
    } else {
      const claused = eventClauseSources(query);
      if (claused && claused.length === input.length) {
        references = claused;
      }
    }
    if (
      !references ||
      references.length !== input.length ||
      input.some((event, i) => event?.sourceId !== i + 1 || event.source !== undefined)
    ) {
      return;
    }
  }

  const events: Event[] = references
    ? input.map((event, i) => ({ ...event, source: references[i] }))
    : input;

  const amounts = (text: string) => transactions.extractExplicitMonetaryMentionsSync(text);
  const all = amounts(query);
  const hasPriorOpenBalance = Boolean(options?.priorContext?.outstandingBalances?.some(b => b.remainingAmount > 0));
  if (!all.length && !hasPriorOpenBalance) return;
  if (all.some(m => !Number.isSafeInteger(m.valueCents) || m.valueCents <= 0)) return;

  const groups: JournalEntryGroup[] = [];
  const balances = new Map<number, LedgerEntry>();
  const assetBases = new Map<number, LedgerEntry>();
  const priorBalancesRemaining = new Map<string, number>();
  const reversedEvents = new Set<number>();
  const chart = new Map<string, AccountCategory>();
  let offset = 0;
  let used = 0;
  let usedPriorContext = false;

  for (const proposed of events) {
    let event = proposed;
    if (proposed?.reuseClearedAccount !== undefined) {
      // Only an explicit link to this plan can supply the other side.
      // Never overwrite a conflicting proposal or guess a prior balance.
      if (proposed.reuseClearedAccount !== true || !proposed.clears || proposed.clearsPrior !== undefined ||
          proposed.fx || proposed.allocation || proposed.gst || proposed.paidVia || proposed.reverses ||
          proposed.debits || proposed.credits || typeof proposed.source !== 'string') return;
      const entry = balances.get(proposed.clears);
      if (!entry || entry.fx || entry.remaining <= 0 || !['PAYABLE','RECEIVABLE'].includes(entry.kind)) return;
      const funds = entry.payable ? proposed.credit : proposed.debit;
      const side = entry.payable ? 'debit' : 'credit';
      if (proposed[side] !== undefined || !account(funds) || funds.category !== 'ASSET' ||
          !/^(?:cash at bank|bank(?: account)?)$/i.test(funds.name.trim()) ||
          !/\b(?:bank|wired)\b/i.test(proposed.source)) return;
      event = { ...proposed, [side]: { name: entry.account.name, category: entry.account.category } };
    }
    if (!event || !label(event.title) || typeof event.source !== 'string' || !event.source.trim()) return;

    const start = query.indexOf(event.source, offset);
    if (start < 0 || query.slice(offset, start).trim()) return;
    offset = start + event.source.length;
    if (offset < query.length && !/\s|[.;,]/.test(query[offset]) && !/[.;,\s]$/.test(event.source)) return;

    const date = extractExplicitTransactionDate(event.source);
    if (date.invalid) return;

    const facts = amounts(event.source);
    for (const fact of facts) {
      if (fact.valueCents !== all[used]?.valueCents || fact.currency !== all[used]?.currency) return;
      used++;
    }

    const id = groups.length + 1;
    const isCompound = event.debits !== undefined || event.credits !== undefined;
    const isReversal = event.reverses !== undefined;

    // Validate FX configuration on the event (if any).
    let validatedEventFx:
      | { currency: string; scaled: { num: bigint; scale: bigint }; equationSpans: Array<{ start: number; end: number }>; gainAccount: string; lossAccount: string }
      | undefined;

    if (event.fx !== undefined) {
      const corroborated = validateAndCorroborateFx(event.fx, event.source, query);
      if (!corroborated) return;
      validatedEventFx = {
        ...corroborated,
        gainAccount: event.fx.fxGainAccount?.trim() || 'Foreign Exchange Gain',
        lossAccount: event.fx.fxLossAccount?.trim() || 'Foreign Exchange Loss'
      };
    }

    // Determine transaction facts after excluding any explicit FX rate equation tokens (e.g., "1 USD = 1.35 SGD").
    const txFacts = validatedEventFx
      ? facts.filter(f => !validatedEventFx!.equationSpans.some(span => f.start >= span.start && f.end <= span.end))
      : facts;

    if (!event.fx && !(isCompound && [...(event.debits || []), ...(event.credits || [])].some(l => l.fx))) {
      if (hasForeignCurrencyMention(event.source) || txFacts.some(f => f.currency !== 'SGD')) return;
    } else if (validatedEventFx) {
      if (txFacts.some(f => f.currency !== validatedEventFx!.currency)) return;
    }

    const notes: string[] = [];
    const lines: JournalLine[] = [];
    let totalDebitCents = 0n;
    let totalCreditCents = 0n;
    let provenanceKind: JournalEventProvenanceKind = 'EXPLICIT';
    let relatedEventIds: string[] | undefined;

    const pushLine = (
      a: Account,
      cents: bigint,
      isDebit: boolean,
      fxMeta?: { currency: string; foreignCents: bigint; rate: number }
    ) => {
      const amt = centsToNumber(cents);
      if (amt === undefined || amt <= 0) return false;
      const foreignAmt = fxMeta ? centsToNumber(fxMeta.foreignCents) : undefined;
      if (fxMeta && (foreignAmt === undefined || foreignAmt <= 0)) return false;
      lines.push({
        id: `event-${id}-${lines.length + 1}`,
        accountCode: '',
        accountName: a.name.trim(),
        category: a.category,
        debit: isDebit ? amt : 0,
        credit: isDebit ? 0 : amt,
        ...(fxMeta ? {
          foreignCurrency: fxMeta.currency,
          foreignDebit: isDebit ? foreignAmt : undefined,
          foreignCredit: isDebit ? undefined : foreignAmt,
          exchangeRate: fxMeta.rate
        } : {}),
        lineExplanation: event.title
      });
      if (isDebit) totalDebitCents += cents;
      else totalCreditCents += cents;
      return true;
    };

    // -----------------------------------------------------------------------
    // MODE A: Explicit reversal of an earlier event in the same plan
    // -----------------------------------------------------------------------
    if (isReversal) {
      if (
        event.paidVia || event.clears !== undefined || event.clearsPrior !== undefined ||
        event.gst || event.allocation || event.fx || isCompound ||
        event.settlementBasis || event.fraction
      ) {
        return;
      }
      const targetId = event.reverses!;
      if (!Number.isInteger(targetId) || targetId < 1 || targetId >= id || reversedEvents.has(targetId)) return;
      const targetGroup = groups[targetId - 1];
      if (!targetGroup || !targetGroup.isBalanced) return;
      const targetCents = Math.round(targetGroup.totalDebit * 100);
      if (txFacts.length > 1) return;
      if (txFacts.length === 1 && txFacts[0].valueCents !== targetCents) return;

      const priorOpen = balances.get(targetId);
      const priorAsset = assetBases.get(targetId);
      if ((priorOpen && priorOpen.remaining !== priorOpen.originalCents) || (priorAsset && priorAsset.remaining !== priorAsset.originalCents)) {
        return;
      }
      if (priorOpen) priorOpen.remaining = 0;
      if (priorAsset) priorAsset.remaining = 0;

      reversedEvents.add(targetId);
      for (const l of targetGroup.lines) {
        lines.push({
          id: `event-${id}-${lines.length + 1}`,
          accountCode: l.accountCode,
          accountName: l.accountName,
          category: l.category,
          debit: l.credit,
          credit: l.debit,
          ...(l.foreignCurrency ? {
            foreignCurrency: l.foreignCurrency,
            foreignDebit: l.foreignCredit,
            foreignCredit: l.foreignDebit,
            exchangeRate: l.exchangeRate
          } : {}),
          lineExplanation: event.title
        });
      }
      totalDebitCents = BigInt(targetCents);
      totalCreditCents = BigInt(targetCents);
      provenanceKind = 'REVERSAL';
      relatedEventIds = [`proposal-${targetId}`];
      notes.push(`Reversal of entry ${targetId}`);
    }
    // -----------------------------------------------------------------------
    // MODE B: Period-based straight-line allocation
    // -----------------------------------------------------------------------
    else if (event.allocation !== undefined) {
      const alloc = event.allocation;
      if (
        !account(event.debit) || !account(event.credit) || key(event.debit) === key(event.credit) ||
        event.paidVia || event.clears !== undefined || event.clearsPrior !== undefined ||
        event.gst || event.fx || isCompound || event.settlementBasis || event.fraction
      ) {
        return;
      }
      if (
        alloc.basis !== 'STRAIGHT_LINE' ||
        !Number.isInteger(alloc.totalPeriods) || alloc.totalPeriods <= 0 ||
        !Number.isInteger(alloc.elapsedPeriods) || alloc.elapsedPeriods <= 0 ||
        alloc.elapsedPeriods > alloc.totalPeriods ||
        !['MONTH', 'YEAR', 'DAY'].includes(alloc.periodUnit)
      ) {
        return;
      }

      let costCents: bigint;
      let basisSource: string | undefined;
      let basisPrior: LedgerEntry | undefined;

      if (alloc.basisEvent !== undefined) {
        if (!Number.isInteger(alloc.basisEvent) || alloc.basisEvent < 1 || alloc.basisEvent >= id) return;
        basisPrior = assetBases.get(alloc.basisEvent);
        if (!basisPrior || (basisPrior.kind !== 'PREPAYMENT' && basisPrior.kind !== 'DEPRECIABLE_ASSET')) return;
        if (basisPrior.kind === 'PREPAYMENT') {
          if (key(event.credit) !== key(basisPrior.account) || event.credit.category !== basisPrior.account.category) return;
        } else {
          const isContra = /\baccumulated\s+(?:depreciation|amorti[sz]ation)\b/i.test(event.credit.name);
          if (event.credit.category !== 'ASSET' || (!isContra && key(event.credit) !== key(basisPrior.account))) return;
        }
        costCents = BigInt(basisPrior.originalCents);
        basisSource = sources.get(groups[alloc.basisEvent - 1]);
      } else {
        if (!txFacts.length) return;
        costCents = BigInt(txFacts[0].valueCents);
      }

      let residualCents = 0n;
      if (alloc.residualAmountIndex !== undefined) {
        if (
          !Number.isInteger(alloc.residualAmountIndex) ||
          alloc.residualAmountIndex < 0 ||
          alloc.residualAmountIndex >= txFacts.length
        ) {
          return;
        }
        residualCents = BigInt(txFacts[alloc.residualAmountIndex].valueCents);
      }

      if (residualCents < 0n || residualCents >= costCents) return;
      if (!corroborateAllocationPeriods(alloc, event.source, basisSource)) return;

      const allocatedCents = mulDivRoundHalfUp(
        costCents - residualCents,
        BigInt(alloc.elapsedPeriods),
        BigInt(alloc.totalPeriods)
      );
      if (allocatedCents <= 0n) return;

      if (basisPrior) {
        if (allocatedCents > BigInt(basisPrior.remaining)) return;
        if (BigInt(basisPrior.remaining) - allocatedCents < residualCents) return;
        basisPrior.remaining -= Number(allocatedCents);
      }

      if (!pushLine(event.debit, allocatedCents, true)) return;
      if (!pushLine(event.credit, allocatedCents, false)) return;

      provenanceKind = 'ALLOCATION';
      if (alloc.basisEvent !== undefined) {
        relatedEventIds = [`proposal-${alloc.basisEvent}`];
      }
      const unitLabel = alloc.periodUnit.toLowerCase() + (alloc.totalPeriods === 1 ? '' : 's');
      notes.push(
        `Straight-line allocation (${alloc.elapsedPeriods}/${alloc.totalPeriods} ${unitLabel}): ` +
        `(${formatCents(costCents)} - ${formatCents(residualCents)}) × ${alloc.elapsedPeriods}/${alloc.totalPeriods} = ${formatCents(allocatedCents)}`
      );
    }
    // -----------------------------------------------------------------------
    // MODE C: Compound multi-line entry (debits[] / credits[])
    // -----------------------------------------------------------------------
    else if (isCompound) {
      if (
        !Array.isArray(event.debits) || !Array.isArray(event.credits) ||
        event.debits.length === 0 || event.credits.length === 0 ||
        event.paidVia || event.gst || event.allocation || event.settlementBasis || event.fraction
      ) {
        return;
      }

      const debitKeys = new Set<string>();
      const creditKeys = new Set<string>();
      let remainderCount = 0;

      for (const d of event.debits) {
        if (!account(d)) return;
        const k = key(d);
        if (debitKeys.has(k)) return;
        debitKeys.add(k);
        if (d.derivedRemainder) remainderCount++;
      }
      for (const c of event.credits) {
        if (!account(c)) return;
        const k = key(c);
        if (creditKeys.has(k) || debitKeys.has(k)) return;
        creditKeys.add(k);
        if (c.derivedRemainder) remainderCount++;
      }
      if (remainderCount > 1) return;

      interface ResolvedCompoundLine {
        line: CompoundLineAccount;
        side: 'DEBIT' | 'CREDIT';
        cents?: bigint;
        fxMeta?: { currency: string; foreignCents: bigint; rate: number };
      }

      const resolvedLines: ResolvedCompoundLine[] = [];
      const usedFactIndices = new Set<number>();

      const resolveSideLine = (line: CompoundLineAccount, side: 'DEBIT' | 'CREDIT', sideLength: number): ResolvedCompoundLine | undefined => {
        if (line.derivedRemainder) {
          if (line.amountIndex !== undefined || line.clears !== undefined || line.clearsPrior !== undefined) return undefined;
          return { line, side };
        }

        let fxConfig = validatedEventFx;
        if (line.fx) {
          const lineFx = validateAndCorroborateFx(line.fx, event.source, query);
          if (!lineFx) return undefined;
          fxConfig = {
            ...lineFx,
            gainAccount: line.fx.fxGainAccount?.trim() || 'Foreign Exchange Gain',
            lossAccount: line.fx.fxLossAccount?.trim() || 'Foreign Exchange Loss'
          };
        }

        let rawAmountCents: bigint | undefined;
        let factCurrency = 'SGD';
        if (line.amountIndex !== undefined) {
          if (!Number.isInteger(line.amountIndex) || line.amountIndex < 0 || line.amountIndex >= txFacts.length) return undefined;
          rawAmountCents = BigInt(txFacts[line.amountIndex].valueCents);
          factCurrency = txFacts[line.amountIndex].currency;
          usedFactIndices.add(line.amountIndex);
        } else if (txFacts.length === 1 && sideLength === 1) {
          rawAmountCents = BigInt(txFacts[0].valueCents);
          factCurrency = txFacts[0].currency;
          usedFactIndices.add(0);
        } else if (line.clears !== undefined || line.clearsPrior !== undefined) {
          // Derived settlement line in compound entry
          if (!line.settlementBasis || line.settlementBasis === 'EXPLICIT') return undefined;
        } else {
          return undefined;
        }

        if (fxConfig && rawAmountCents !== undefined) {
          if (factCurrency !== fxConfig.currency) return undefined;
          const funcCents = mulDivRoundHalfUp(rawAmountCents, fxConfig.scaled.num, fxConfig.scaled.scale);
          return {
            line,
            side,
            cents: funcCents,
            fxMeta: {
              currency: fxConfig.currency,
              foreignCents: rawAmountCents,
              rate: line.fx?.spotRate ?? event.fx!.spotRate
            }
          };
        }

        if (factCurrency !== 'SGD' && rawAmountCents !== undefined) return undefined;
        return { line, side, cents: rawAmountCents };
      };

      for (const d of event.debits) {
        const res = resolveSideLine(d, 'DEBIT', event.debits.length);
        if (!res) return undefined;
        resolvedLines.push(res);
      }
      for (const c of event.credits) {
        const res = resolveSideLine(c, 'CREDIT', event.credits.length);
        if (!res) return undefined;
        resolvedLines.push(res);
      }

      if (usedFactIndices.size !== txFacts.length) return;

      // Resolve any derived-settlement line against clears / clearsPrior before remainder calculation.
      for (const item of resolvedLines) {
        if (item.line.clears !== undefined && item.line.clearsPrior !== undefined) return;
        if (item.line.clears !== undefined) {
          const prior = balances.get(item.line.clears);
          if (!prior) return;
          if ((item.side === 'DEBIT') !== prior.payable) return;
          if (key(item.line) !== key(prior.account) || item.line.category !== prior.account.category) return;
          let settleCents: number;
          if (item.line.settlementBasis === 'FULL_REMAINING') {
            if (!corroborateFullRemaining(event.source) || prior.remaining <= 0) return;
            settleCents = prior.remaining;
          } else if (item.line.settlementBasis === 'FRACTION') {
            if (!item.line.fraction || !corroborateFraction(item.line.fraction, event.source) || prior.remaining <= 0) return;
            settleCents = Number(mulDivRoundHalfUp(BigInt(prior.remaining), BigInt(item.line.fraction.numerator), BigInt(item.line.fraction.denominator)));
          } else {
            if (item.cents === undefined) return;
            settleCents = Number(item.cents);
          }
          if (settleCents <= 0 || settleCents > prior.remaining) return;
          prior.remaining -= settleCents;
          item.cents = BigInt(settleCents);
          relatedEventIds = [...(relatedEventIds || []), `proposal-${item.line.clears}`];
        } else if (item.line.clearsPrior !== undefined) {
          const priorBal = resolvePriorBalanceTarget(item.line.clearsPrior, options?.priorContext);
          if (!priorBal) return;
          const isPayablePrior = priorBal.nature === 'PAYABLE' || priorBal.category === 'LIABILITY';
          if ((item.side === 'DEBIT') !== isPayablePrior) return;
          if (key(item.line) !== priorBal.accountName.trim().toLowerCase() || item.line.category !== priorBal.category) return;
          const rem = priorBalancesRemaining.get(priorBal.balanceKey) ?? Math.round(priorBal.remainingAmount * 100);
          let settleCents: number;
          if (item.line.settlementBasis === 'FULL_REMAINING') {
            if (!corroborateFullRemaining(event.source) || rem <= 0) return;
            settleCents = rem;
          } else if (item.line.settlementBasis === 'FRACTION') {
            if (!item.line.fraction || !corroborateFraction(item.line.fraction, event.source) || rem <= 0) return;
            settleCents = Number(mulDivRoundHalfUp(BigInt(rem), BigInt(item.line.fraction.numerator), BigInt(item.line.fraction.denominator)));
          } else {
            if (item.cents === undefined) return;
            settleCents = Number(item.cents);
          }
          if (settleCents <= 0 || settleCents > rem) return;
          priorBalancesRemaining.set(priorBal.balanceKey, rem - settleCents);
          item.cents = BigInt(settleCents);
          usedPriorContext = true;
        } else {
          // Ensure non-linked compound line doesn't silently clear an open strict obligation.
          for (const prior of balances.values()) {
            if (!isStrictObligationKind(prior.kind)) continue;
            if ((item.side === 'DEBIT') === prior.payable && key(prior.account) === key(item.line)) return;
          }
        }
      }

      // Compute derivedRemainder if present.
      const remainderItem = resolvedLines.find(r => r.line.derivedRemainder);
      const knownDebits = resolvedLines
        .filter(r => r.side === 'DEBIT' && !r.line.derivedRemainder)
        .reduce((sum, r) => sum + (r.cents ?? 0n), 0n);
      const knownCredits = resolvedLines
        .filter(r => r.side === 'CREDIT' && !r.line.derivedRemainder)
        .reduce((sum, r) => sum + (r.cents ?? 0n), 0n);

      if (remainderItem) {
        const diff = remainderItem.side === 'DEBIT' ? (knownCredits - knownDebits) : (knownDebits - knownCredits);
        if (diff <= 0n) return;
        remainderItem.cents = diff;
      }

      for (const item of resolvedLines) {
        if (!item.cents || item.cents <= 0n) return;
        if (!pushLine(item.line, item.cents, item.side === 'DEBIT', item.fxMeta)) return;
      }

      if (totalDebitCents <= 0n || totalDebitCents !== totalCreditCents) return;

      // Record open obligations in balances and depreciable/prepayment/inventory bases in assetBases
      // only when unambiguously singular in the compound event.
      const openObligations: LedgerEntry[] = [];
      const openAssetBases: LedgerEntry[] = [];
      for (const item of resolvedLines) {
        if (item.line.clears !== undefined || item.line.clearsPrior !== undefined) continue;
        if (item.side === 'CREDIT' && item.line.category === 'LIABILITY') {
          const kind: LedgerKind = /\b(?:deposit|unearned|deferred|contract\s+liability|advance)\b/i.test(item.line.name)
            ? 'DEPOSIT'
            : 'PAYABLE';
          openObligations.push({
            account: item.line,
            kind,
            originalCents: Number(item.cents!),
            remaining: Number(item.cents!),
            payable: true
          });
        } else if (item.side === 'DEBIT' && item.line.category === 'ASSET') {
          const kind = classifyAssetLedgerKind(item.line.name);
          if (kind === 'RECEIVABLE' || kind === 'DEPOSIT') {
            openObligations.push({
              account: item.line,
              kind,
              originalCents: Number(item.cents!),
              remaining: Number(item.cents!),
              payable: false
            });
          } else if (kind === 'PREPAYMENT' || kind === 'DEPRECIABLE_ASSET' || kind === 'INVENTORY') {
            openAssetBases.push({
              account: item.line,
              kind,
              originalCents: Number(item.cents!),
              remaining: Number(item.cents!),
              payable: false
            });
          }
        }
      }
      if (openObligations.length === 1) {
        balances.set(id, openObligations[0]);
      }
      if (openAssetBases.length === 1) {
        assetBases.set(id, openAssetBases[0]);
      }

      provenanceKind = validatedEventFx || resolvedLines.some(r => r.fxMeta) ? 'FX' : 'COMPOUND';
    }
    // -----------------------------------------------------------------------
    // MODE D: Standard V1 / V2 simple 2-party / split / GST / FX / settlement
    // -----------------------------------------------------------------------
    else {
      if (!account(event.debit) || !account(event.credit) || key(event.debit) === key(event.credit)) return;

      const { debit, credit, paidVia } = event;
      const links = [event.clears, debit.clears, credit.clears].filter(v => v !== undefined);
      const priorLinks = [event.clearsPrior, debit.clearsPrior, credit.clearsPrior].filter(v => v !== undefined);
      if (links.length > 1 || priorLinks.length > 1 || (links.length > 0 && priorLinks.length > 0)) return;
      if (paidVia?.clears !== undefined || paidVia?.clearsPrior !== undefined) return;

      const clears = links[0];
      const clearsPrior = priorLinks[0];
      const settlementBasis: SettlementBasis = event.settlementBasis || 'EXPLICIT';
      if (!['EXPLICIT', 'FULL_REMAINING', 'FRACTION'].includes(settlementBasis)) return;
      if (event.fraction !== undefined && settlementBasis !== 'FRACTION') return;

      // Validate GST if present
      let gstSpec: { rateScaled: { num: bigint; scale: bigint }; basis: 'EXCLUSIVE' | 'INCLUSIVE'; taxAccount: Account; ratePercent: number } | undefined;
      if (event.gst !== undefined) {
        if (
          validatedEventFx !== undefined ||
          clears !== undefined || clearsPrior !== undefined ||
          settlementBasis !== 'EXPLICIT' ||
          typeof event.gst.ratePercent !== 'number' ||
          !Number.isFinite(event.gst.ratePercent) ||
          event.gst.ratePercent <= 0 || event.gst.ratePercent > 100 ||
          (event.gst.basis !== 'EXCLUSIVE' && event.gst.basis !== 'INCLUSIVE') ||
          !account(event.gst.taxAccount) ||
          (event.gst.taxAccount.category !== 'ASSET' && event.gst.taxAccount.category !== 'LIABILITY') ||
          key(event.gst.taxAccount) === key(debit) ||
          key(event.gst.taxAccount) === key(credit) ||
          (paidVia && key(event.gst.taxAccount) === key(paidVia))
        ) {
          return;
        }
        if (!corroborateGstRate(event.gst.ratePercent, event.source, query)) return;
        const rateScaled = decimalToScaled(event.gst.ratePercent);
        if (!rateScaled) return;
        gstSpec = {
          rateScaled,
          basis: event.gst.basis,
          taxAccount: event.gst.taxAccount,
          ratePercent: event.gst.ratePercent
        };
      }

      // Case D1: Settling an earlier event in the same plan (clears) or prior turn (clearsPrior)
      if (clears !== undefined || clearsPrior !== undefined) {
        if (paidVia) return;

        let priorPayable: boolean;
        let priorAccountName: string;
        let priorAccountCategory: AccountCategory;
        let priorRemainingCents: number;
        let priorFx: LedgerEntry['fx'] | undefined;
        let priorLedgerEntry: LedgerEntry | undefined;
        let priorBalEntry: OutstandingAccountBalance | undefined;

        if (clears !== undefined) {
          priorLedgerEntry = balances.get(clears);
          if (!priorLedgerEntry) return;
          if (priorLedgerEntry.payable ? credit.clears !== undefined : debit.clears !== undefined) return;
          priorPayable = priorLedgerEntry.payable;
          priorAccountName = priorLedgerEntry.account.name;
          priorAccountCategory = priorLedgerEntry.account.category;
          priorRemainingCents = priorLedgerEntry.remaining;
          priorFx = priorLedgerEntry.fx;
        } else {
          priorBalEntry = resolvePriorBalanceTarget(clearsPrior!, options?.priorContext);
          if (!priorBalEntry || priorBalEntry.category === 'EQUITY') return;
          const isPayablePrior = priorBalEntry.nature === 'PAYABLE' || priorBalEntry.category === 'LIABILITY';
          if (isPayablePrior ? credit.clearsPrior !== undefined : debit.clearsPrior !== undefined) return;
          priorPayable = isPayablePrior;
          priorAccountName = priorBalEntry.accountName;
          priorAccountCategory = priorBalEntry.category;
          priorRemainingCents = priorBalancesRemaining.get(priorBalEntry.balanceKey) ?? Math.round(priorBalEntry.remainingAmount * 100);
          priorFx = resolvePriorBalanceFx(priorBalEntry, options?.priorContext);
          if (priorBalEntry.currency.toUpperCase() !== 'SGD' && !priorFx) return;
          usedPriorContext = true;
        }

        const target = priorPayable ? debit : credit;
        if (key(target) !== priorAccountName.trim().toLowerCase() || target.category !== priorAccountCategory) return;
        if (priorRemainingCents <= 0) return;

        // Currency consistency between prior obligation and settlement
        if (priorFx && !validatedEventFx) return;
        if (!priorFx && validatedEventFx) return;
        if (priorFx && validatedEventFx && priorFx.currency !== validatedEventFx.currency) return;

        if (priorFx && validatedEventFx) {
          // Foreign currency settlement with realized FX gain/loss
          if (txFacts.length > 1) return;
          let settleForeignCents: bigint;
          if (settlementBasis === 'FULL_REMAINING') {
            if (!corroborateFullRemaining(event.source) || priorFx.foreignRemainingCents <= 0n) return;
            settleForeignCents = priorFx.foreignRemainingCents;
            if (txFacts.length === 1 && BigInt(txFacts[0].valueCents) !== settleForeignCents) return;
          } else if (settlementBasis === 'FRACTION') {
            if (!event.fraction || !corroborateFraction(event.fraction, event.source) || priorFx.foreignRemainingCents <= 0n) return;
            settleForeignCents = mulDivRoundHalfUp(
              priorFx.foreignRemainingCents,
              BigInt(event.fraction.numerator),
              BigInt(event.fraction.denominator)
            );
            if (txFacts.length === 1 && BigInt(txFacts[0].valueCents) !== settleForeignCents) return;
          } else {
            if (txFacts.length !== 1) return;
            settleForeignCents = BigInt(txFacts[0].valueCents);
          }

          if (settleForeignCents <= 0n || settleForeignCents > priorFx.foreignRemainingCents) return;

          const carryingCents = settleForeignCents === priorFx.foreignRemainingCents
            ? BigInt(priorRemainingCents)
            : mulDivRoundHalfUp(settleForeignCents, priorFx.bookingRateNum, priorFx.bookingRateDen);
          if (carryingCents <= 0n || carryingCents > BigInt(priorRemainingCents)) return;

          const cashCents = mulDivRoundHalfUp(settleForeignCents, validatedEventFx.scaled.num, validatedEventFx.scaled.scale);
          if (cashCents <= 0n) return;

          priorFx.foreignRemainingCents -= settleForeignCents;
          const nextRemaining = priorRemainingCents - Number(carryingCents);
          if (priorLedgerEntry) priorLedgerEntry.remaining = nextRemaining;
          if (priorBalEntry) priorBalancesRemaining.set(priorBalEntry.balanceKey, nextRemaining);

          const settleRateNum = event.fx!.spotRate;
          const bookingRateNum = Number(priorFx.bookingRateNum) / Number(priorFx.bookingRateDen);
          const cashAccount = priorPayable ? credit : debit;
          const obAccount = priorPayable ? debit : credit;

          if (priorPayable) {
            if (!pushLine(obAccount, carryingCents, true, { currency: priorFx.currency, foreignCents: settleForeignCents, rate: bookingRateNum })) return;
            const fxDiff = cashCents - carryingCents;
            if (fxDiff > 0n) {
              if (!pushLine({ name: validatedEventFx.lossAccount, category: 'EXPENSE' }, fxDiff, true)) return;
              notes.push(`FX settlement (${priorFx.currency} ${formatCents(settleForeignCents, '').trim()} @ ${settleRateNum}): cash ${formatCents(cashCents)} vs carrying ${formatCents(carryingCents)} -> FX loss ${formatCents(fxDiff)}`);
            } else if (fxDiff < 0n) {
              if (!pushLine({ name: validatedEventFx.gainAccount, category: 'REVENUE' }, -fxDiff, false)) return;
              notes.push(`FX settlement (${priorFx.currency} ${formatCents(settleForeignCents, '').trim()} @ ${settleRateNum}): cash ${formatCents(cashCents)} vs carrying ${formatCents(carryingCents)} -> FX gain ${formatCents(-fxDiff)}`);
            }
            if (!pushLine(cashAccount, cashCents, false, { currency: priorFx.currency, foreignCents: settleForeignCents, rate: settleRateNum })) return;
          } else {
            if (!pushLine(cashAccount, cashCents, true, { currency: priorFx.currency, foreignCents: settleForeignCents, rate: settleRateNum })) return;
            const fxDiff = cashCents - carryingCents;
            if (fxDiff < 0n) {
              if (!pushLine({ name: validatedEventFx.lossAccount, category: 'EXPENSE' }, -fxDiff, true)) return;
              notes.push(`FX settlement (${priorFx.currency} ${formatCents(settleForeignCents, '').trim()} @ ${settleRateNum}): cash ${formatCents(cashCents)} vs carrying ${formatCents(carryingCents)} -> FX loss ${formatCents(-fxDiff)}`);
            } else if (fxDiff > 0n) {
              if (!pushLine({ name: validatedEventFx.gainAccount, category: 'REVENUE' }, fxDiff, false)) return;
              notes.push(`FX settlement (${priorFx.currency} ${formatCents(settleForeignCents, '').trim()} @ ${settleRateNum}): cash ${formatCents(cashCents)} vs carrying ${formatCents(carryingCents)} -> FX gain ${formatCents(fxDiff)}`);
            }
            if (!pushLine(obAccount, carryingCents, false, { currency: priorFx.currency, foreignCents: settleForeignCents, rate: bookingRateNum })) return;
          }

          provenanceKind = 'FX';
        } else {
          // SGD settlement (explicit or derived)
          if (txFacts.length > 1) return;
          let settleCents: number;
          if (settlementBasis === 'FULL_REMAINING') {
            if (!corroborateFullRemaining(event.source) &&
                !(clears === id - 1 && txFacts.length === 0 && credit.category === 'ASSET' && /^(?:cash at bank|bank(?: account)?)$/i.test(credit.name.trim()) &&
                  completedLinkedPayment(event.source, balances, priorLedgerEntry))) return;
            settleCents = priorRemainingCents;
            if (txFacts.length === 1 && txFacts[0].valueCents !== settleCents) return;
            provenanceKind = 'DERIVED_SETTLEMENT';
            notes.push(`Derived settlement (full remaining balance): ${formatCents(settleCents)}`);
          } else if (settlementBasis === 'FRACTION') {
            if (!event.fraction || !corroborateFraction(event.fraction, event.source)) return;
            settleCents = Number(
              mulDivRoundHalfUp(
                BigInt(priorRemainingCents),
                BigInt(event.fraction.numerator),
                BigInt(event.fraction.denominator)
              )
            );
            if (txFacts.length === 1 && txFacts[0].valueCents !== settleCents) return;
            provenanceKind = 'DERIVED_SETTLEMENT';
            notes.push(`Derived settlement (${event.fraction.numerator}/${event.fraction.denominator} of ${formatCents(priorRemainingCents)}): ${formatCents(settleCents)}`);
          } else {
            if (txFacts.length !== 1) return;
            settleCents = txFacts[0].valueCents;
            provenanceKind = 'EXPLICIT';
          }

          if (settleCents <= 0 || settleCents > priorRemainingCents) return;
          const nextRemaining = priorRemainingCents - settleCents;
          if (priorLedgerEntry) priorLedgerEntry.remaining = nextRemaining;
          if (priorBalEntry) priorBalancesRemaining.set(priorBalEntry.balanceKey, nextRemaining);

          if (!pushLine(debit, BigInt(settleCents), true)) return;
          if (!pushLine(credit, BigInt(settleCents), false)) return;
        }

        if (clears !== undefined) {
          relatedEventIds = [`proposal-${clears}`];
        } else if (priorBalEntry?.transactionId) {
          relatedEventIds = [priorBalEntry.transactionId];
        }
      }
      // Case D2: Initial / standalone simple event (with optional paidVia, gst, fx)
      else {
        if (settlementBasis !== 'EXPLICIT') return;
        const rawTotal = txFacts[0]?.valueCents;
        if (!rawTotal || txFacts.length !== (paidVia ? 2 : 1)) return;

        // Disallow silent reversal of a recorded strict obligation without clears.
        for (const prior of balances.values()) {
          if (!isStrictObligationKind(prior.kind)) continue;
          const target = prior.payable ? debit : credit;
          if (key(prior.account) === key(target)) return;
        }

        const rawPaid = paidVia ? txFacts[1]?.valueCents : 0;
        const receivable = debit.category === 'ASSET' && isReceivableAccount(debit.name);
        const payable = credit.category === 'LIABILITY';
        if (
          paidVia &&
          (!account(paidVia) || paidVia.category !== 'ASSET' || [key(debit), key(credit)].includes(key(paidVia)) ||
            !rawPaid || (gstSpec?.basis !== 'EXCLUSIVE' && rawPaid >= rawTotal) || (!payable && !receivable) ||
            (gstSpec && (gstSpec.taxAccount.category === 'ASSET' ? !payable : payable)))
        ) {
          return;
        }

        let totalFuncCents: bigint;
        let paidFuncCents: bigint;
        let fxBookingMeta: { currency: string; totalForeignCents: bigint; paidForeignCents: bigint; rate: number; rateScaled: { num: bigint; scale: bigint } } | undefined;

        if (validatedEventFx) {
          const totalForeignCents = BigInt(rawTotal);
          const paidForeignCents = BigInt(rawPaid);
          totalFuncCents = mulDivRoundHalfUp(totalForeignCents, validatedEventFx.scaled.num, validatedEventFx.scaled.scale);
          paidFuncCents = paidVia
            ? mulDivRoundHalfUp(paidForeignCents, validatedEventFx.scaled.num, validatedEventFx.scaled.scale)
            : 0n;
          if (paidVia && (paidFuncCents <= 0n || paidFuncCents >= totalFuncCents)) return;
          fxBookingMeta = {
            currency: validatedEventFx.currency,
            totalForeignCents,
            paidForeignCents,
            rate: event.fx!.spotRate,
            rateScaled: validatedEventFx.scaled
          };
          notes.push(
            `FX translation: ${validatedEventFx.currency} ${formatCents(totalForeignCents, '').trim()} @ ${event.fx!.spotRate} = ${formatCents(totalFuncCents)}`
          );
          provenanceKind = 'FX';
        } else {
          totalFuncCents = BigInt(rawTotal);
          paidFuncCents = BigInt(rawPaid);
        }

        if (gstSpec) {
          let netCents: bigint;
          let taxCents: bigint;
          let grossCents: bigint;
          if (gstSpec.basis === 'EXCLUSIVE') {
            netCents = totalFuncCents;
            taxCents = mulDivRoundHalfUp(netCents, gstSpec.rateScaled.num, 100n * gstSpec.rateScaled.scale);
            grossCents = netCents + taxCents;
          } else {
            grossCents = totalFuncCents;
            netCents = mulDivRoundHalfUp(
              grossCents,
              100n * gstSpec.rateScaled.scale,
              100n * gstSpec.rateScaled.scale + gstSpec.rateScaled.num
            );
            taxCents = grossCents - netCents;
          }
          if (netCents <= 0n || taxCents <= 0n || paidFuncCents >= grossCents) return;

          if (gstSpec.taxAccount.category === 'ASSET') {
            // Input GST on purchase
            if (!pushLine(debit, netCents, true)) return;
            if (!pushLine(gstSpec.taxAccount, taxCents, true)) return;
            if (paidVia) {
              if (!pushLine(paidVia, paidFuncCents, !payable)) return;
            }
            if (!pushLine(credit, payable ? grossCents - paidFuncCents : grossCents, false)) return;
          } else {
            // Output GST on sale
            if (!pushLine(debit, payable ? grossCents : grossCents - paidFuncCents, true)) return;
            if (paidVia) {
              if (!pushLine(paidVia, paidFuncCents, !payable)) return;
            }
            if (!pushLine(credit, netCents, false)) return;
            if (!pushLine(gstSpec.taxAccount, taxCents, false)) return;
          }

          if (!validatedEventFx) provenanceKind = 'GST';
          notes.push(
            `GST (${gstSpec.ratePercent}% ${gstSpec.basis.toLowerCase()}): Net ${formatCents(netCents)}, GST ${formatCents(taxCents)}, Gross ${formatCents(grossCents)}`
          );

          const openFuncCents = Number(grossCents - paidFuncCents);
          if (payable) {
            const kind: LedgerKind = /\b(?:deposit|unearned|deferred|contract\s+liability|advance)\b/i.test(credit.name) ? 'DEPOSIT' : 'PAYABLE';
            balances.set(id, { account: credit, kind, originalCents: openFuncCents, remaining: openFuncCents, payable: true });
          } else if (debit.category === 'ASSET') {
            const kind = classifyAssetLedgerKind(debit.name);
            if (kind === 'RECEIVABLE' || kind === 'DEPOSIT') {
              balances.set(id, { account: debit, kind, originalCents: openFuncCents, remaining: openFuncCents, payable: false });
            }
          }
          if (debit.category === 'ASSET') {
            const assetKind = classifyAssetLedgerKind(debit.name);
            if (assetKind === 'PREPAYMENT' || assetKind === 'DEPRECIABLE_ASSET' || assetKind === 'INVENTORY') {
              const assetCostCents = Number(gstSpec.taxAccount.category === 'ASSET' ? netCents : grossCents);
              assetBases.set(id, { account: debit, kind: assetKind, originalCents: assetCostCents, remaining: assetCostCents, payable: false });
            }
          }
        } else {
          // Standard V1 / FX booking
          const openFuncCents = totalFuncCents - paidFuncCents;
          const drCents = payable ? totalFuncCents : openFuncCents;
          const crCents = payable ? openFuncCents : totalFuncCents;

          const drFx = fxBookingMeta ? {
            currency: fxBookingMeta.currency,
            foreignCents: payable ? fxBookingMeta.totalForeignCents : (fxBookingMeta.totalForeignCents - fxBookingMeta.paidForeignCents),
            rate: fxBookingMeta.rate
          } : undefined;
          const crFx = fxBookingMeta ? {
            currency: fxBookingMeta.currency,
            foreignCents: payable ? (fxBookingMeta.totalForeignCents - fxBookingMeta.paidForeignCents) : fxBookingMeta.totalForeignCents,
            rate: fxBookingMeta.rate
          } : undefined;
          const viaFx = fxBookingMeta && paidVia ? {
            currency: fxBookingMeta.currency,
            foreignCents: fxBookingMeta.paidForeignCents,
            rate: fxBookingMeta.rate
          } : undefined;

          if (!pushLine(debit, drCents, true, drFx)) return;
          if (paidVia) {
            if (!pushLine(paidVia, paidFuncCents, !payable, viaFx)) return;
          }
          if (!pushLine(credit, crCents, false, crFx)) return;

          if (payable) {
            const kind: LedgerKind = /\b(?:deposit|unearned|deferred|contract\s+liability|advance)\b/i.test(credit.name) ? 'DEPOSIT' : 'PAYABLE';
            balances.set(id, {
              account: credit,
              kind,
              originalCents: Number(openFuncCents),
              remaining: Number(openFuncCents),
              payable: true,
              ...(fxBookingMeta ? {
                fx: {
                  foreignRemainingCents: fxBookingMeta.totalForeignCents - fxBookingMeta.paidForeignCents,
                  bookingRateNum: fxBookingMeta.rateScaled.num,
                  bookingRateDen: fxBookingMeta.rateScaled.scale,
                  currency: fxBookingMeta.currency
                }
              } : {})
            });
          } else if (debit.category === 'ASSET') {
            const kind = classifyAssetLedgerKind(debit.name);
            if (kind === 'RECEIVABLE' || kind === 'DEPOSIT') {
              balances.set(id, {
                account: debit,
                kind,
                originalCents: Number(openFuncCents),
                remaining: Number(openFuncCents),
                payable: false,
                ...(fxBookingMeta ? {
                  fx: {
                    foreignRemainingCents: fxBookingMeta.totalForeignCents - fxBookingMeta.paidForeignCents,
                    bookingRateNum: fxBookingMeta.rateScaled.num,
                    bookingRateDen: fxBookingMeta.rateScaled.scale,
                    currency: fxBookingMeta.currency
                  }
                } : {})
              });
            }
          }
          if (debit.category === 'ASSET') {
            const assetKind = classifyAssetLedgerKind(debit.name);
            if (assetKind === 'PREPAYMENT' || assetKind === 'DEPRECIABLE_ASSET' || assetKind === 'INVENTORY') {
              assetBases.set(id, {
                account: debit,
                kind: assetKind,
                originalCents: Number(totalFuncCents),
                remaining: Number(totalFuncCents),
                payable: false
              });
            }
          }
        }
      }
    }

    if (lines.length < 2 || totalDebitCents <= 0n || totalDebitCents !== totalCreditCents) return;

    for (const line of lines) {
      const name = line.accountName.toLowerCase();
      if (chart.has(name) && chart.get(name) !== line.category) return;
      chart.set(name, line.category);
    }

    const totalNum = centsToNumber(totalDebitCents);
    if (totalNum === undefined || totalNum <= 0) return;

    const group: JournalEntryGroup = {
      id: `proposal-${id}`,
      authorityStatus: 'AI_PROPOSED',
      title: event.title,
      eventDate: date.date || 'Date unspecified',
      lines,
      totalDebit: totalNum,
      totalCredit: totalNum,
      isBalanced: true,
      citations: [],
      summary: event.title,
      rationalePoints: [],
      ...(relatedEventIds ? { relatedEventIds } : {})
    };

    // Record remaining balances for display in describeJournalPlan
    if (event.allocation?.basisEvent !== undefined) {
      const prior = assetBases.get(event.allocation.basisEvent);
      if (prior) {
        settlementBalances.set(group, { event: event.allocation.basisEvent, cents: prior.remaining });
      }
    } else if (!isCompound && !isReversal) {
      const links = [event.clears, event.debit?.clears, event.credit?.clears].filter(v => v !== undefined);
      const priorLinks = [event.clearsPrior, event.debit?.clearsPrior, event.credit?.clearsPrior].filter(v => v !== undefined);
      if (links[0] !== undefined) {
        const b = balances.get(links[0])!;
        settlementBalances.set(group, {
          event: links[0],
          cents: b.remaining
        });
      } else if (priorLinks[0] !== undefined) {
        const priorBal = resolvePriorBalanceTarget(priorLinks[0], options?.priorContext);
        if (priorBal) {
          settlementBalances.set(group, {
            label: priorBal.accountName,
            cents: priorBalancesRemaining.get(priorBal.balanceKey) ?? 0
          });
        }
      } else if (event.paidVia) {
        const b = balances.get(id);
        if (b) {
          settlementBalances.set(group, { event: id, cents: b.remaining });
        }
      }
    }

    const mentionsForRail = transactions.extractExplicitMonetaryMentionsSync(event.source, true);
    const explicitRailParts = provenanceKind === 'EXPLICIT'
      ? (mentionsForRail.length === 1 ? mentionsForRail.filter(m => m.rail) : mentionsForRail.slice(1))
          .map(m => ({ valueCents: m.valueCents, ...(m.rail ? { rail: m.rail } : {}) }))
      : [];

    sources.set(group, event.source);
    provenanceMap.set(group, {
      kind: provenanceKind,
      source: event.source,
      totalCents: Number(totalDebitCents),
      explicitRailParts
    });
    if (notes.length > 0) {
      calculationNotes.set(group, notes);
    }

    groups.push(group);
  }

  if (
    query.slice(offset).trim() ||
    used !== all.length ||
    !validateJournalGroups(groups, {
      rawQuery: query,
      ...(usedPriorContext ? { hasPriorContextAmount: true } : {})
    }).isValid
  ) {
    return;
  }

  return groups;
}

export function describeJournalPlan(groups: JournalEntryGroup[], functionalCurrency = 'SGD'): string {
  const func = functionalCurrency.toUpperCase();
  const body = groups.map((g, i) => {
    const entries = g.lines.map(l => {
      const value = (l.debit || l.credit).toLocaleString('en-SG', { minimumFractionDigits: 2 });
      const fxVal = l.foreignDebit || l.foreignCredit;
      const fxTag = l.foreignCurrency && fxVal && l.exchangeRate
        ? ` (${l.foreignCurrency} ${fxVal.toLocaleString('en-SG', { minimumFractionDigits: 2 })} @ ${l.exchangeRate})`
        : '';
      return `* **${l.debit ? 'Debit' : 'Credit'}** ${l.accountName} — ${func} ${value}${fxTag}`;
    });
    const notes = calculationNotes.get(g);
    if (notes?.length) {
      for (const note of notes) {
        entries.push(`  * ${note}`);
      }
    }
    const balance = settlementBalances.get(g);
    if (balance) {
      const amount = (balance.cents / 100).toLocaleString('en-SG', { minimumFractionDigits: 2 });
      if (balance.event !== undefined) {
        entries.push(`Remaining on entry ${balance.event} after this payment: ${func} ${amount}`);
      } else if (balance.label) {
        entries.push(`Remaining on ${balance.label} after this payment: ${func} ${amount}`);
      }
    }
    return [`#### ${i + 1}. ${g.title} (${g.eventDate})`, ...entries].join('\n');
  }).join('\n\n');

  const impact = formatFinancialStatementImpact(groups, func);
  return impact ? `${body}\n\n${impact}` : body;
}
