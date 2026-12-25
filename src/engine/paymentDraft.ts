import { bankStatementSide, inferExpectedCashSide } from './paymentDirection';
import type { AccountingScenarioState, AccountCategory } from '../types/accounting';
import { defaultTransactionUnderstandingService as facts, hasAffirmativeCompletedSettlement,
  hasForeignCurrencyMention, hasUnresolvedMonetaryAmount } from '../services/transactionUnderstandingService';
import { resolveCashOrBankAccount, withoutExcludedGst } from './basicTransactions';
import { compileJournalPlan, describeJournalPlan } from './journalPlan';

type Flow = 'in' | 'out';
type Account = { name: string; category: AccountCategory; flow: Flow; labels: string[] };

// A counter-account and its normal cash movement. Both must be supported
// independently. A bank deposit alone cannot distinguish borrowing from sales.
export const paymentAccounts: readonly Account[] = [
  { name: 'Bank Charges', category: 'EXPENSE', flow: 'out', labels: ['bank fee','bank fees','bank charge','bank charges','service fee'] },
  { name: 'Repairs and Maintenance', category: 'EXPENSE', flow: 'out', labels: ['routine repairs','routine machine repairs','maintenance expense','repairs expense'] },
  { name: 'Refundable Deposits', category: 'ASSET', flow: 'out', labels: ['refundable deposit','security deposit'] },
  { name: 'Trade Payables', category: 'LIABILITY', flow: 'out', labels: ['trade payable','trade payables','accounts payable'] },
  { name: 'Trade Receivables', category: 'ASSET', flow: 'in', labels: ['trade receivable','trade receivables','accounts receivable'] },
  { name: 'Interest Income', category: 'REVENUE', flow: 'in', labels: ['interest income','bank interest'] },
  { name: 'Share Capital', category: 'EQUITY', flow: 'in', labels: ['share capital','ordinary shares'] },
  { name: 'Customer Advances', category: 'LIABILITY', flow: 'in', labels: ['customer advance','unearned revenue','deferred revenue'] },
  { name: 'Service Revenue', category: 'REVENUE', flow: 'in', labels: ['service revenue'] },
  { name: 'Operating Expense', category: 'EXPENSE', flow: 'out', labels: ['operating expense'] },
  { name: 'Bank Loan', category: 'LIABILITY', flow: 'in', labels: ['loan proceeds'] }
];

export function paymentFacts(query: string) {
  if (hasForeignCurrencyMention(query) || hasUnresolvedMonetaryAmount(query)) return;
  const amounts = facts.extractExplicitMonetaryMentionsSync(query);
  if (amounts.length !== 1 || amounts[0].currency !== 'SGD') return;
  const amount = amounts[0];
  if (amount.start < 0 || amount.end <= amount.start) return;
  const movementText = query.slice(0, amount.start) + ' ' + query.slice(amount.end);
  // A single price is not necessarily a single event. A separate instruction
  // may request entries but cannot supply a payment method for an earlier bill.
  const clauses = movementText.split(/[.!;\n]+/).map(part => part.trim()).filter(Boolean);
  if (clauses.length > 1 && !clauses.slice(1).every(clause =>
    /^(?:please )?(?:give|show|prepare|record|post)(?: the)? (?:journal entr(?:y|ies)|double entry)(?: for each event)?(?: in SGD)?$/i.test(clause))) return;
  if (!clauses.length) return;
  const words = clauses[0]
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const text = ' ' + words + ' ';
  const has = (label: string) => text.includes(' ' + label + ' ');
  // Only an isolated completed movement is eligible. Never turn an
  // instruction, disputed payment, adjustment or split into a cash entry.
  if (/[?%]/.test(query) || /\d/.test(words) ||
      ['if','pending','unpaid','not','never','no','reversal','refund','partial','split','discount','tax','gst',
       'director','personal','card','then','also','or','and','cashback','balance','advance payment','partially','outstanding'].some(has)) return;
  const rail = resolveCashOrBankAccount(query, 'missing');
  if (rail.conflict) return;
  const statement = bankStatementSide(query);
  if (statement && (rail.account?.code === '1000' || ['reversed','returned','disputed','cancelled','failed','will','but'].some(has))) return;
  if (!statement && (!rail.account || !hasAffirmativeCompletedSettlement(query))) return;
  // A person's payment on the entity's behalf is not its cash movement.
  if (!statement && !/^(?:(?:we|i|our company|the company) )?(?:paid|received|collected|remitted|settled|spent|transferred)\b/.test(words)) return;
  const side = inferExpectedCashSide(query);
  if (!side) return;
  const flow: Flow = side === 'DEBIT' ? 'in' : 'out';
  const instrument = rail.account?.code === '1000' ? 'Cash' : 'Cash at Bank';
  if (amount.rail && amount.rail !== (instrument === 'Cash' ? 'CASH' : 'BANK')) return;
  const matches = paymentAccounts.filter(account => account.labels.some(has));
  if (matches.length > 1 || matches.some(account => account.flow !== flow)) return;
  const account = matches[0];
  const automatic = account && account.name !== 'Share Capital' &&
    (account.name !== 'Refundable Deposits' || has('refundable')) &&
    (account.name !== 'Bank Charges' || statement === 'CREDIT') &&
    (account.name !== 'Interest Income' || statement === 'DEBIT') &&
    !['goods','invoice','bill','settlement of','accrued','prior','previously','repayment'].some(has);
  return { flow, instrument, amount: amount.valueCents / 100, suggested: automatic ? account.name : undefined };
}

export function buildPaymentDraft(query: string, confirmedAccount?: string) {
  const movement = paymentFacts(query);
  if (!movement) return;
  if (movement.suggested && confirmedAccount && movement.suggested !== confirmedAccount) return;
  const selected = confirmedAccount ?? movement.suggested;
  const account = paymentAccounts.find(a => a.name === selected && a.flow === movement.flow);
  if (!account) return;
  const funds = { name: movement.instrument, category: 'ASSET' as const };
  const incoming = movement.flow === 'in';
  const title = account.name + (incoming ? ' receipt' : ' payment');
  const groups = compileJournalPlan([{ source: query, title,
    debit: incoming ? funds : account, credit: incoming ? account : funds }],query);
  if (!groups) return;
  const scenarioState: AccountingScenarioState = {
    scenarioType: 'PAYMENT_DRAFT', transactionTitle: title, rawQuery: query, queryIntent: 'TRANSACTION',
    functionalCurrency: 'SGD', transactionCurrency: 'SGD', authorityStatus: 'CONDITIONAL',
    directGroups: groups.map(group => ({ ...group, authorityStatus: 'CONDITIONAL' })),
    missingFields: [], isComplete: true
  };
  const messageText = ['### Payment draft for review', 'Calculated offline from the stated amount.', describeJournalPlan(groups),
    'Check the account and payment direction before posting. This draft does not change committed balances.'].join('\n\n');
  return { scenarioState, messageText, displayFullAnswer: true, answerPath: 'PAYMENT_DRAFT' };
}

// Rebuild from the original user evidence on selection. The chat card can
// select a counter-account, never an amount, currency or payment direction.
export function resolvePaymentChoice(scenario: AccountingScenarioState, selection: string) {
  if (scenario.scenarioType !== 'PAYMENT_REVIEW' || scenario.isComplete ||
      !scenario.missingFields.some(field => field.fieldKey === 'paymentCounterAccount' &&
        field.suggestions?.some(option => option.value === selection))) return;
  const draft = buildPaymentDraft(withoutExcludedGst(scenario.rawQuery), selection);
  if (!draft) return;
  draft.scenarioState.rawQuery = scenario.rawQuery;
  return draft;
}
