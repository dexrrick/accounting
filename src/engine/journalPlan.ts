import { isReceivableAccount } from './accountRoles';
import type { AccountCategory, JournalEntryGroup, JournalLine } from '../types/accounting';
import { defaultTransactionUnderstandingService as transactions, hasForeignCurrencyMention, hasUnresolvedMonetaryAmount } from '../services/transactionUnderstandingService';
import { validateJournalGroups } from '../verification/journalIntegrity';
import { extractExplicitTransactionDate } from './basicTransactions';

interface Account { name: string; category: AccountCategory; clears?: number }
interface Event {
  source: string;
  title: string;
  debit: Account;
  credit: Account;
  // For a split, the second amount is paid immediately. The indicated
  // account replaces that portion of the original liability or receivable.
  paidVia?: Account;
  clears?: number;
}

const categories = new Set(['ASSET','LIABILITY','EQUITY','REVENUE','EXPENSE']);
function label(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 120 && !/[<>\r\n]/.test(value);
}
function account(value: Account) {
  return value && label(value.name) && categories.has(value.category);
}
function key(value: Account) { return value.name.trim().toLowerCase(); }

// Kept outside serialised model input. Only engine-built groups can have a
// source binding. The final gate checks each payment against its own text.
const settlementBalances = new WeakMap<JournalEntryGroup, { event: number; cents: number }>();
const sources = new WeakMap<JournalEntryGroup, string>();
export function journalEventSource(group: JournalEntryGroup) { return sources.get(group); }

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

export function compileJournalPlan(input: unknown, query: string): JournalEntryGroup[] | undefined {
  if (!Array.isArray(input) || input.length < 1 || input.length > 20 ||
      hasForeignCurrencyMention(query) || hasUnresolvedMonetaryAmount(query)) return;
  const references = input.some(event => event?.sourceId !== undefined) ? pricedEventSources(query) : undefined;
  if (input.some(event => event?.sourceId !== undefined) &&
      (!references || references.length !== input.length ||
       input.some((event, i) => event?.sourceId !== i + 1 || event.source !== undefined))) return;
  const events: Event[] = references
    ? input.map((event, i) => ({ ...event, source: references[i] })) : input;
  const amounts = (text: string) => transactions.extractExplicitMonetaryMentionsSync(text);
  const all = amounts(query);
  if (!all.length || all.some(m => m.currency !== 'SGD' || !Number.isSafeInteger(m.valueCents) || m.valueCents <= 0)) return;
  const groups: JournalEntryGroup[] = [];
  const balances = new Map<number, { account: Account; remaining: number; payable: boolean }>();
  const chart = new Map<string, AccountCategory>();
  let offset = 0;
  let used = 0;
  for (const event of events) {
    if (!event || !label(event.title) || typeof event.source !== 'string' || !event.source.trim() ||
        !account(event.debit) || !account(event.credit) || key(event.debit) === key(event.credit)) return;
    const start = query.indexOf(event.source, offset);
    if (start < 0 || query.slice(offset, start).trim()) return;
    offset = start + event.source.length;
    if (offset < query.length && !/\s|[.;,]/.test(query[offset]) && !/[.;,\s]$/.test(event.source)) return;
    const date = extractExplicitTransactionDate(event.source);
    if (date.invalid) return;
    const facts = amounts(event.source);
    for (const fact of facts) {
      if (fact.valueCents !== all[used]?.valueCents || fact.currency !== 'SGD') return;
      used++;
    }
    const id = groups.length + 1;
    const { debit, credit, paidVia } = event;
    // Providers can attach the settlement reference to the reversing line.
    // Accept a single unambiguous link and check its side against the ledger.
    const links = [event.clears, debit.clears, credit.clears].filter(id => id !== undefined);
    if (links.length > 1 || paidVia?.clears !== undefined) return;
    const clears = links[0];
    const total = facts[0]?.valueCents;
    if (clears !== undefined) {
      const prior = balances.get(clears);
      if (!prior || paidVia || facts.length > 1) return;
      if (prior.payable ? credit.clears !== undefined : debit.clears !== undefined) return;
      const target = prior.payable ? debit : credit;
      if (key(target) !== key(prior.account) || target.category !== prior.account.category) return;
      // An unstated amount cannot be assumed to clear an entire balance.
      if (!total || total > prior.remaining) return;
      prior.remaining -= total;
    } else {
      if (!total || facts.length !== (paidVia ? 2 : 1)) return;
      // A later reversal of a recorded obligation needs a unique event
      // reference. Never silently apply it to the first matching invoice.
      for (const prior of balances.values()) {
        const target = prior.payable ? debit : credit;
        if (key(prior.account) === key(target)) return;
      }
    }
    const paid = paidVia ? facts[1]?.valueCents : 0;
    const receivable = debit.category === 'ASSET' && isReceivableAccount(debit.name);
    const payable = credit.category === 'LIABILITY';
    if (paidVia && (!account(paidVia) || paidVia.category !== 'ASSET' ||
        [key(debit), key(credit)].includes(key(paidVia)) || !paid || paid >= total ||
        (!payable && !receivable))) return;
    if (clears === undefined && (payable || receivable)) {
      balances.set(id, { account: payable ? credit : debit, remaining: total - paid, payable });
    }
    const lines: JournalLine[] = [];
    function add(a: Account, cents: number, isDebit: boolean) {
      lines.push({ id: `event-${id}-${lines.length + 1}`, accountCode: '',
        accountName: a.name.trim(), category: a.category, debit: isDebit ? cents / 100 : 0,
        credit: isDebit ? 0 : cents / 100, lineExplanation: event.title });
    }
    add(debit, payable ? total : total - paid, true);
    if (paidVia) add(paidVia, paid, !payable);
    add(credit, payable ? total - paid : total, false);
    for (const line of lines) {
      const name = line.accountName.toLowerCase();
      if (chart.has(name) && chart.get(name) !== line.category) return;
      chart.set(name, line.category);
    }
    const group: JournalEntryGroup = {
      id: `proposal-${id}`, authorityStatus: 'AI_PROPOSED', title: event.title,
      eventDate: date.date || 'Date unspecified', lines, totalDebit: total / 100, totalCredit: total / 100,
      isBalanced: true, citations: [], summary: event.title, rationalePoints: [],
      relatedEventIds: clears ? [`proposal-${clears}`] : undefined
    };
    if (clears !== undefined) {
      settlementBalances.set(group, { event: clears, cents: balances.get(clears)!.remaining });
    } else if (paidVia) {
      settlementBalances.set(group, { event: id, cents: total - paid });
    }
    sources.set(group, event.source);
    groups.push(group);
  }
  if (query.slice(offset).trim() || used !== all.length || !validateJournalGroups(groups, {rawQuery: query}).isValid) return;
  return groups;
}

export function describeJournalPlan(groups: JournalEntryGroup[]) {
  return groups.map((g, i) => {
    const entries = g.lines.map(l => {
      const value = (l.debit || l.credit).toLocaleString('en-SG', {minimumFractionDigits: 2});
      return `* **${l.debit ? 'Debit' : 'Credit'}** ${l.accountName} — SGD ${value}`;
    });
    const balance = settlementBalances.get(g);
    if (balance) {
      const amount = (balance.cents / 100).toLocaleString('en-SG', { minimumFractionDigits: 2 });
      entries.push(`Remaining on entry ${balance.event} after this payment: SGD ${amount}`);
    }
    return [`#### ${i + 1}. ${g.title} (${g.eventDate})`, ...entries].join('\n');
  }).join('\n\n');
}
