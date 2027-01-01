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
  { name: 'Bank Charges', category: 'EXPENSE', flow: 'out', labels: ['bank fee','bank fees','bank charge','bank charges','bank service charge','service fee'] },
  { name: 'Repairs and Maintenance', category: 'EXPENSE', flow: 'out', labels: ['routine repair','routine repairs','routine machine repairs','maintenance expense','repairs expense'] },
  { name: 'Refundable Deposits', category: 'ASSET', flow: 'out', labels: ['refundable deposit','security deposit'] },
  { name: 'Trade Payables', category: 'LIABILITY', flow: 'out', labels: ['trade payable','trade payables','accounts payable'] },
  { name: 'Trade Receivables', category: 'ASSET', flow: 'in', labels: ['trade receivable','trade receivables','accounts receivable'] },
  { name: 'Interest Income', category: 'REVENUE', flow: 'in', labels: ['interest income','bank interest'] },
  { name: 'Share Capital', category: 'EQUITY', flow: 'in', labels: ['share capital','ordinary shares'] },
  { name: 'Customer Advances', category: 'LIABILITY', flow: 'in', labels: ['customer advance','unearned revenue','deferred revenue'] },
  { name: 'Service Revenue', category: 'REVENUE', flow: 'in', labels: ['service revenue'] },
  // These roles require an explicit interpretation or user confirmation.
  { name: 'Prepayments', category: 'ASSET', flow: 'out', labels: [] },
  { name: 'Equipment', category: 'ASSET', flow: 'out', labels: [] },
  { name: 'Operating Expense', category: 'EXPENSE', flow: 'out', labels: ['operating expense'] },
  { name: 'Bank Loan', category: 'LIABILITY', flow: 'in', labels: ['loan proceeds'] }
];

export function paymentFacts(query: string) {
  if (hasForeignCurrencyMention(query) || hasUnresolvedMonetaryAmount(query)) return;
  const amounts = facts.extractExplicitMonetaryMentionsSync(query);
  if (amounts.length !== 1 || amounts[0].currency !== 'SGD') return;
  const amount = amounts[0];
  if (amount.start < 0 || amount.end <= amount.start) return;
  // Keep the original source for amounts and validation. Normalize only an
  // explicit payer and rail, never a bare transfer or an instruction to pay.
  const incomingWire = /^(?:our )?(?:customer|client) wired (?:us )?$/i.test(query.slice(0, amount.start));
  const supplierPayment = /^sent (?:our |the )?(?:supplier|vendor) $/i.test(query.slice(0, amount.start));
  let movementText = query.slice(0, amount.start) + ' ' + query.slice(amount.end);
  // A completed debit of the bank's own fee identifies both the account
  // and the direction. Never infer a debit from a fee invoice alone.
  const feeDebit = /^(?:(?:the|our) bank deducted (?:as |for )?(?:a |the )?(?:monthly )?bank (?:fee|charge)|(?:a |the )?bank (?:service )?(?:charge|fee) of was debited)$/i;
  const description = movementText.split(/[.!;\n]/,1)[0].trim().replace(/\s+/g,' ');
  const statement = bankStatementSide(query) ?? (feeDebit.test(description) ? 'CREDIT' : undefined);
  // Excluding a prior accrual is positive evidence of current income.
  if (statement === 'DEBIT' && /\b(?:interest income|bank interest)\b/i.test(movementText)) {
    movementText = movementText.replace(/,?\s+not previously accrued(?=\s*(?:[.!]|$))/i, '');
  }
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
  const normalized = incomingWire ? query.replace(/^(?:our )?(?:customer|client) wired (?:us )?/i, 'Received by bank ') :
    supplierPayment ? query.replace(/^sent /i, 'Paid ') : query;
  const rail = resolveCashOrBankAccount(normalized, 'missing');
  if (rail.conflict) return;
  if (statement && (rail.account?.code === '1000' || ['reversed','returned','disputed','cancelled','failed','will','but'].some(has))) return;
  if (!statement && (!rail.account || !hasAffirmativeCompletedSettlement(normalized))) return;
  // A person's payment on the entity's behalf is not its cash movement.
  if (!statement && !incomingWire && !supplierPayment && !/^(?:(?:we|i|our company|the company) )?(?:paid|received|collected|remitted|settled|spent|transferred)\b/.test(words)) return;
  if (incomingWire || supplierPayment) {
    // Require the document to be the object of this payment. Do not use
    // an incidental mention elsewhere to infer who received the funds.
    const purpose = words.replace(/^(?:(?:our )?(?:customer|client) wired (?:us )?|sent (?:our |the )?(?:supplier|vendor) )/, '');
    if (!/^(?:from (?:the |our )?bank )?(?:against|for|toward|towards) (?:an? |the )?(?:invoice|bill) (?:already in our books|(?:already |previously )?(?:booked|recorded)(?: (?:yesterday|last (?:week|month|year)))?)$/.test(purpose)) return;
  }
  // An isolated cash settlement for a purchase is an outflow. Do not
  // infer direction from 'settled' alone or from another party's payment.
  const paidFor = /^settled\s+$/i.test(query.slice(0, amount.start)) &&
    /^\s+(?:in cash|by bank) for\s/i.test(query.slice(amount.end)) &&
    !['customer','client','received','from','on behalf','refund','reversed'].some(has);
  const side = incomingWire ? 'DEBIT' : statement ?? inferExpectedCashSide(normalized) ??
    (paidFor ? 'CREDIT' : undefined);
  if (!side) return;
  const flow: Flow = side === 'DEBIT' ? 'in' : 'out';
  const instrument = rail.account?.code === '1000' ? 'Cash' : 'Cash at Bank';
  if (amount.rail && amount.rail !== (instrument === 'Cash' ? 'CASH' : 'BANK')) return;
  // The payment catalogue only represents deposits paid. Route receipts to
  // the event compiler, which distinguishes refundable liabilities from advances.
  if (flow === 'in' && has('deposit') && has('refundable')) return;
  const matches = paymentAccounts.filter(account => account.labels.some(has));
  if (matches.length > 1 || matches.some(account => account.flow !== flow)) return;
  // Clear an existing balance only with both a named counterparty and
  // explicit prior recognition. An invoice alone could be a new sale.
  if (incomingWire || supplierPayment) {
    return { flow, instrument, amount: amount.valueCents / 100,
      suggested: incomingWire ? 'Trade Receivables' : 'Trade Payables' };
  }
  // A completed receipt for an explicitly future service is unearned.
  // Keep generic advances and receipts against an invoice in review.
  if (!matches.length && flow === 'in' &&
      /^(?:(?:we|the company|our company) )?received (?:by bank|in cash|by bank transfer) (?:in advance|upfront) for (?:next (?:week|month|year)(?: s)?|a future) (?:workshop|course|class|training session|service|event|seminar|consultation)s?$/.test(words)) {
    return { flow, instrument, amount: amount.valueCents / 100, suggested: 'Customer Advances' };
  }
  const account = matches[0];
  const automatic = account && account.name !== 'Share Capital' &&
    (account.name !== 'Refundable Deposits' || has('refundable')) &&
    (account.name !== 'Bank Charges' || statement === 'CREDIT') &&
    (account.name !== 'Interest Income' || statement === 'DEBIT') &&
    !['goods','invoice','bill','settlement of','accrued','prior','previously','repayment'].some(has);
  return { flow, instrument, amount: amount.valueCents / 100, suggested: automatic ? account.name : undefined };
}

// A restoration is not an upgrade. The user still has to identify the
// funding account before the engine can construct even a conditional draft.
export function repairFundingChoices(query: string) {
  const source = withoutExcludedGst(query);
  const amounts = facts.extractExplicitMonetaryMentionsSync(source);
  if (amounts.length !== 1 || amounts[0].currency !== 'SGD' || hasForeignCurrencyMention(source) ||
      hasUnresolvedMonetaryAmount(source) || resolveCashOrBankAccount(source, 'missing').account) return [];
  const {start, end} = amounts[0];
  const purpose = source.slice(0, start) + 'AMOUNT' + source.slice(end);
  if (!/^(?:we )?transferred AMOUNT to (?:fix|repair) (?:the|our|a) [a-z]+[.]\s*(?:it|the [a-z]+) (?:just |only )?(?:works|runs|operates) as before[.!]?(?:\s*(?:give|show|prepare) journal entr(?:y|ies)(?: for each event)?(?: in SGD)?[.!]?)?$/i.test(purpose.trim())) return [];
  return ['Cash at Bank', 'Cash'].map(value => ({label: value, value}));
}

export function buildPaymentDraft(query: string, confirmedAccount?: string) {
  const movement = paymentFacts(query);
  if (!movement) return;
  if (movement.suggested && confirmedAccount && movement.suggested !== confirmedAccount) return;
  const selected = confirmedAccount ?? movement.suggested;
  const account = paymentAccounts.find(a => a.name === selected && a.flow === movement.flow);
  if (!account) return;
  return renderDraft(query, movement.instrument, account);
}

function renderDraft(query: string, instrument: string, account: Account) {
  const funds = { name: instrument, category: 'ASSET' as const };
  const incoming = account.flow === 'in';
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
// select an account, never an amount, currency or payment direction.
export function resolvePaymentChoice(scenario: AccountingScenarioState, selection: string) {
  if (scenario.scenarioType !== 'PAYMENT_REVIEW' || scenario.isComplete) return;
  if (scenario.missingFields.some(field => field.fieldKey === 'paymentMethod' &&
      field.suggestions?.some(option => option.value === selection))) {
    if (!repairFundingChoices(scenario.rawQuery).some(choice => choice.value === selection)) return;
    const source = withoutExcludedGst(scenario.rawQuery);
    const repair = paymentAccounts.find(account => account.name === 'Repairs and Maintenance');
    if (!repair) return;
    const draft = renderDraft(source, selection, repair);
    if (!draft) return;
    draft.scenarioState.rawQuery = scenario.rawQuery;
    return draft;
  }
  if (!scenario.missingFields.some(field => field.fieldKey === 'paymentCounterAccount' &&
        field.suggestions?.some(option => option.value === selection))) return;
  const draft = buildPaymentDraft(withoutExcludedGst(scenario.rawQuery), selection);
  if (!draft) return;
  draft.scenarioState.rawQuery = scenario.rawQuery;
  return draft;
}
