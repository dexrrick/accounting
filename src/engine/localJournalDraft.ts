import type { AccountCategory, AccountingScenarioState } from '../types/accounting';
import { defaultTransactionUnderstandingService as facts, hasForeignCurrencyMention,
  hasUnresolvedMonetaryAmount } from '../services/transactionUnderstandingService';
import { compileJournalPlan, describeJournalPlan, eventClauseSources, extractDurationsInUnit } from './journalPlan';
import { resolveExpenseCredit } from './basicTransactions';

const account = (name: string, category: AccountCategory) => ({ name, category });
const bank = account('Cash at Bank', 'ASSET');
const sales = account('Service Revenue', 'REVENUE');
const advance = account('Unearned Revenue', 'LIABILITY');
const payable = account('Trade Payables', 'LIABILITY');
const receivable = account('Trade Receivables', 'ASSET');
type Account = ReturnType<typeof account>;
const entry = (source: string, title: string, debit: Account, credit: Account) =>
  ({ source, title, debit, credit });
const mentions = (source: string) => facts.extractExplicitMonetaryMentionsSync(source);

// Link only two consecutive events from this turn. The compiler enforces
// dated source coverage, rail, full/partial settlement and residual limits.
function settlementPlan(opening: string, settlement: string) {
  // Split coordinated payments at the balance, keeping each amount
  // in its original clause. Only an explicit shared wire can carry over.
  const coordinated = /^(?:we )?wired\b[^.!?;]*?\s+(?=and (?:the )?(?:remainder|balance)\b)/i.exec(settlement);
  if (coordinated) {
    if (mentions(coordinated[0]).length !== 1 ||
        !/\b(?:on receipt|on delivery|immediately)\b/i.test(coordinated[0])) return;
    opening += ' ' + coordinated[0].trim();
    settlement = settlement.slice(coordinated[0].length);
  }
  const prices = mentions(opening);
  const payments = mentions(settlement);
  const incoming = /^(?:we )?(?:received|collected)\b|\b(?:customer|client|they) wired\b/i.test(settlement);
  const outgoing = Boolean(coordinated) || /^(?:we )?(?:paid|settled|wired|transferred)\b/i.test(settlement);
  if (!prices.length || payments.length > 1 || incoming === outgoing ||
      (!coordinated && !/\b(?:bank|wired)\b/i.test(settlement)) ||
      /\b(?:another|other|earlier|previous|separate|unrelated|fee|loan|supplier|third party|customer deposit)\b/i.test(settlement)) return;
  const payment = { source: settlement, title: incoming ? 'Collection' : 'Payment',
    clears: 1, reuseClearedAccount: true, settlementBasis: payments.length ? 'EXPLICIT' : 'FULL_REMAINING',
    ...(incoming ? {debit: bank} : {credit: bank}) };
  if (incoming && prices.length === 1 && payments.length === 1 &&
      /\b(?:billed|invoiced)\b/i.test(opening) && /\b(?:completed|finished|performed|rendered)\b/i.test(opening) &&
      /\b(?:work|services?|job)\b/i.test(opening) && !/\b(?:by|supplier|vendor|paid|received|prepaid|advance)\b/i.test(opening) &&
      (/^(?:we )?(?:billed|invoiced)\b/i.test(opening) || /\b(?:client|customer) owed\b/i.test(opening))) {
    return [entry(opening, 'Work invoiced', receivable, sales), payment];
  }
  if (!outgoing || (coordinated && payments.length)) return;
  if (!coordinated && prices.length === 1 && /\b(?:bill|invoice|invoiced)\b/i.test(opening) &&
      /\b(?:completed|performed|after the job|rendered)\b/i.test(opening) &&
      /^(?:we received|received|supplier|vendor|cleaners)\b/i.test(opening) &&
      !/\b(?:client|customer|paid|prepaid|advance|bank)\b/i.test(opening)) {
    const services = [
      ['cleaning', /\b(?:cleaning|cleaners)\b/i],
      ['maintenance', /\bmaintenance\b/i],
      ['consulting', /\bconsulting\b/i]
    ] as const;
    const matches = services.filter(([,pattern]) => pattern.test(opening));
    if (matches.length !== 1) return;
    const name = matches[0][0];
    const expense = account(name[0].toUpperCase()+name.slice(1)+' Expense', 'EXPENSE');
    return [entry(opening, 'Service bill', expense, payable), payment];
  }
  if (prices.length === 2 && /\b(?:machine|machinery|equipment)\b/i.test(opening) &&
      /\b(?:delivery|delivered|received)\b/i.test(opening) &&
      /\bcapitali[sz]e(?:d)?\b/i.test(opening+' '+settlement) &&
      /\b(?:paying|paid|wired)\b/i.test(opening.slice(prices[0].end, prices[1].start)) &&
      /\b(?:bank|wired)\b/i.test(opening) && /\b(?:balance|remainder|remaining)\b/i.test(opening+' '+settlement)) {
    const purchase = { ...entry(opening, 'Equipment purchase', account('Equipment','ASSET'), payable), paidVia:bank };
    const balance = coordinated
      ? { ...entry(settlement,'Balance paid by wire',payable,bank), clears:1, settlementBasis:'FULL_REMAINING' }
      : payment;
    return [purchase, balance];
  }
}

function insurancePlan(opening: string, subsequent: string) {
  if (!/\b(?:paid|used)\b/i.test(opening) || /\b(?:corporate card|company card|cash|loan|salary|contribution)\b/i.test(opening) ||
      mentions(opening).length !== 1 || mentions(subsequent).length ||
      !/\b(?:insurance|policy)\b/i.test(opening) || !/\b(?:company|our|business)\b/i.test(opening) ||
      !/\b(?:director|boss)\b/i.test(opening) || !/\b(?:personally|(?:his|her|their) (?:own )?card)\b/i.test(opening) ||
      !/\b(?:starting next|before cover|in advance|prepaid)\b/i.test(opening) ||
      !/\b(?:even|uniform|straight.line)\b/i.test(subsequent)) return;
  const parts = subsequent.split(/\s+(?=(?:and|then) (?:full |we )?(?:bank )?(?:reimburs|repaid))/i);
  if (parts.length !== 2 || !/\b(?:first|one|1) month\b/i.test(parts[0]) ||
      !/\bfull\b/i.test(parts[1]) || !/\bbank\b/i.test(parts[1])) return;
  const duration = extractDurationsInUnit(opening,'MONTH');
  if (duration.size !== 1) return;
  const [totalPeriods] = duration;
  const prepaid = account('Prepaid Insurance','ASSET');
  const owed = account('Reimbursement Payable','LIABILITY');
  return [
    entry(opening,'Prepaid coverage',prepaid,owed),
    {...entry(parts[0],'First month of coverage',account('Insurance Expense','EXPENSE'),prepaid),
      allocation:{basis:'STRAIGHT_LINE',totalPeriods,elapsedPeriods:1,periodUnit:'MONTH',basisEvent:1}},
    {...entry(parts[1],'Full reimbursement',owed,bank),clears:1,settlementBasis:'FULL_REMAINING'}
  ];
}

function localPlan(query: string) {
  const amounts = mentions(query);
  if (!amounts.length || amounts.length > 3 || amounts.some(m => m.currency !== 'SGD' || m.start < 0) ||
      /[?%]|\b(?:if|may|might|would|will|should|pending|failed|cancelled|reversed|disputed|never|not|unpaid|partial|split|half|discount|interest|loan|tax|gst|fx|instead|incorrect|ignore the|planned|scheduled|prior balance)\b/i.test(query)) return;
  if (/\b(?:proposed|plan to|expect to|intend to|could|void|chargeback|reversal|rejected|refused|unsuccessful|didn.t|hasn.t|wasn.t|isn.t|nor|or|except|less|deduct|prior invoice|separately|tomorrow|partly|partially|instalments?|fees?|additional|credit note)\b/i.test(query)) return;
  // A negated prior accrual is evidence for a concession, never a
  // general exception to the ban on negative payment instructions.
  const remaining = query.replace(/\bno (?:prior provision|refund was accrued|refund liability)\b/gi,'');
  if (/\b(?:no|without|unsettled|outstanding balance|on hold|shortfall|part payment|unconfirmed|provisional|overpayment|unrelated|unearned portion)\b/i.test(remaining)) return;
  if (amounts.length === 1) {
    // Match the whole movement around the extracted price. A cash receipt
    // alone does not establish performance or rule out a prior invoice.
    const movement = (query.slice(0,amounts[0].start)+' PRICE '+query.slice(amounts[0].end))
      .replace(/\s+/g,' ').trim()
      .replace(/[.!] (?:please )?(?:give|show|prepare|record|post)(?: the)? (?:journal entr(?:y|ies)|double entry)(?: for each event)?(?: in SGD)?[.!]?$/i,'')
      .replace(/[.!]$/,'');
    const completedService = /^(?:we )?(?:received|collected) PRICE (?:in )?cash for (?:a |the )?(?:(?:consulting|training|advisory|maintenance) )?(?:service|consultation|lesson|session|haircut|repair|cleaning) (?:delivered|performed|completed|rendered)(?: today)?$/i;
    const physicalPayment = /^(?:our )?(?:client|customer) handed (?:us|over) PRICE in (?:bank)?notes after we (?:completed the service|finished the job|(?:cleaned|repaired|cut|styled|washed) their (?:car|hair|office|equipment))$/i;
    if ((completedService.test(movement) || physicalPayment.test(movement)) &&
        !/\b(?:bank|card|prepaid|advance|invoiced|billed|deposit|refund|previous|prior|future|uncompleted)\b/i.test(movement)) {
      return [entry(query,'Cash received for completed service',account('Cash','ASSET'),sales)];
    }
    if (/^(?:we )?earned PRICE on (?:our )?savings(?: account)? and it (?:hit the bank|was credited to (?:our |the )?bank)(?: today)?[.,] (?:nothing booked yet|nothing previously accrued)$/i.test(movement)) {
      return [entry(query,'Savings income received',bank,account('Interest Income','REVENUE'))];
    }
    const concession = /\b(?:price concession|price reduction|reduced the price|cut the price)\b/i.test(query);
    if (concession && /\brevenue\b/i.test(query) && /\b(?:booked|recogni[sz]ed)\b/i.test(query) &&
        /\b(?:no prior provision|no refund was accrued|no refund liability)\b/i.test(query) &&
        /^(?:we )?(?:refunded|repaid)\b|^we\b[^.!?]*\bwired\b[^.!?]*\bback\b/i.test(query) &&
        /\b(?:bank|wired)\b/i.test(query) && !/\b(?:supplier|vendor|cash|card|deposit|inventory|goods|received)\b/i.test(query)) {
      if (/\b(?:provision|accrued|liability)\b/i.test(remaining)) return;
      return [entry(query,'Price concession on recognised revenue',sales,bank)];
    }
    if (/^(?:our )?(?:client|customer) wired us\b/i.test(query) && /\b(?:upfront|in advance)\b/i.test(query) &&
        /\b(?:yet to|before performance|before delivery)\b/i.test(query) &&
        !/\b(?:deposit|invoice|refund|balance|cash|card|delivered|completed|performed|earned)\b/i.test(query)) {
      return [entry(query,'Customer advance before performance',bank,advance)];
    }
    if (/\b(?:customer advance|unearned revenue|deferred revenue)\b/i.test(query) &&
        /\b(?:completed|delivered|performed|is over)\b/i.test(query) && /\bfull\b/i.test(query) &&
        /\b(?:release|out of contract liabilities)\b/i.test(query) &&
        !/\b(?:bank|cash|refund|cancel|received|payment|paid)\b/i.test(query)) {
      return [entry(query,'Release of customer advance',advance,sales)];
    }
    if (/\b(?:power|electricity|utilities)\b/i.test(query) && /\b(?:cost us|incurred)\b/i.test(query) &&
        /\binvoice\b/i.test(query) && /\boutstanding\b/i.test(query) &&
        resolveExpenseCredit(query)?.name === payable.name) {
      return [entry(query,'Utilities incurred',account('Utilities Expense','EXPENSE'),payable)];
    }
  }
  const spans = eventClauseSources(query);
  if (spans?.length !== 2) return;
  const [opening,settlement] = spans;
  const insurance = insurancePlan(opening,settlement);
  if (insurance) return insurance;
  if (/\b(?:cash|card|director|refund|deposit|reimbursement)\b/i.test(query)) return;
  return settlementPlan(opening,settlement);
}

export function buildLocalJournalDraft(query: string) {
  if (hasForeignCurrencyMention(query) || hasUnresolvedMonetaryAmount(query)) return;
  const plan = localPlan(query);
  if (!plan) return;
  const groups = compileJournalPlan(plan,query);
  if (!groups) return;
  // Keep the original group objects so that the compiler's evidence bindings
  // and per-event remaining balances survive validation and display.
  for (const group of groups) group.authorityStatus = 'CONDITIONAL';
  const scenarioState: AccountingScenarioState = {
    scenarioType:'PAYMENT_DRAFT', transactionTitle:groups[0].title, rawQuery:query,
    queryIntent:'TRANSACTION', functionalCurrency:'SGD', transactionCurrency:'SGD',
    authorityStatus:'CONDITIONAL', directGroups:groups, missingFields:[], isComplete:true
  };
  const messageText = ['### Journal draft for review', describeJournalPlan(groups),
    'Confirm the accounts and timing before posting. No balances have been committed.'].join('\n\n');
  return { scenarioState, messageText, displayFullAnswer:true, answerPath:'PAYMENT_DRAFT' };
}
