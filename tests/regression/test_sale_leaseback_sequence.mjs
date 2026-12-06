import assert from 'node:assert/strict';
import { processAccountingQuery } from '../../src/services/geminiService.ts';

const query = `Solaria Tech Pte Ltd is a GST-registered business in Singapore (standard rate: 9%) reporting under SFRS(I) 16 / IFRS 16 Leases, with a financial year ending 31 December.

Transaction 1 (1 Jan 2024 — Sale and Leaseback):
Solaria sold a specialised server rack system to a financing lessor for SGD 200,000 in cash (market value; transfer qualifies as a sale under SFRS(I) 15).
The carrying amount of the asset in Solaria's books immediately prior to the transfer was SGD 120,000 (Original Cost: SGD 180,000; Accumulated Depreciation: SGD 60,000).
Simultaneously, Solaria leased back the equipment for 3 years with annual payments of SGD 50,000, payable annually in arrears on 31 December (each payment subject to 9% GST).
Solaria’s incremental borrowing rate is 6% per annum.
Present value of the leaseback payments (SGD 50,000 annually at 6% for 3 years): SGD 133,651.
(Assume the sale transaction itself is a standard taxable supply subject to 9% GST billed to the lessor and collected on 1 Jan 2024).

Transaction 2 (31 Dec 2024):
Accrued annual finance cost (interest expense) on the lease liability at 6%.
Paid the Year 1 lease payment of SGD 50,000 plus 9% GST via bank transfer.
Recorded annual straight-line depreciation on the newly recognized ROU asset over the 3-year lease term.

Task: Prepare all general journal entries for the sale and leaseback and year-end lease entries.`;

const provider = { activeProvider: 'gemini', gemini: { apiKey: 'test-key-long-enough', model: 'gemini-3.5-flash-lite' } };
const accountingIntent = {
  jurisdiction: ['Singapore'], authorityCandidates: ['ACCOUNTING_STANDARDS'], contextualAuthorities: ['IRAS'],
  domain: 'ACCOUNTING', population: 'COMPANY', primarySubject: 'sale and leaseback accounting entries',
  concepts: [{ concept: 'sale and leaseback', role: 'PRIMARY' }],
  requestedOperation: 'PREPARE_JOURNAL', requiresUserSpecificFacts: true, calculationRequested: false,
  factsExplicitlyProvided: [], confidence: 0.96
};
const makeResponse = value => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(value) }] } }] }), { status: 200 });
const requestKind = init => {
  const body = JSON.parse(init.body);
  const systemText = body.systemInstruction?.parts?.[0]?.text || '';
  const userText = body.contents?.[0]?.parts?.[0]?.text || '';
  if (systemText.includes('Interpret the user question only')) return 'intent';
  if (userText.startsWith('Extract chronological accounting EVENT FACTS')) return 'events';
  return 'unexpected';
};
const originalFetch = globalThis.fetch;
let calls = 0;
let intentCalls = 0;
let eventCalls = 0;
try {
  globalThis.fetch = async (_url, init) => {
    calls += 1;
    const kind = requestKind(init);
    if (kind === 'intent') {
      intentCalls += 1;
      return makeResponse(accountingIntent);
    }
    if (kind === 'events') {
      eventCalls += 1;
      return makeResponse({ events: [
      { id: 'event-1', type: 'sale_and_leaseback', date: '1 Jan 2024', description: 'Sold the asset and leased it back.', confidence: 0.96 },
      { id: 'event-2', type: 'lease_payment', date: '31 Dec 2024', description: 'Paid the first lease instalment and accrued interest.', relatesTo: ['event-1'], confidence: 0.95 }
      ] });
    }
    return new Response('', { status: 500 });
  };
  const result = await processAccountingQuery(query, null, 'SFRS_I', provider, provider.gemini.model, [], { journal: true, statutory: false });
  assert.equal(calls, 2, 'semantic intent and economic-event extraction are separate provider stages');
  assert.equal(intentCalls, 1, 'one semantic-intent call runs before classification');
  assert.equal(eventCalls, 1, 'one economic-event extraction call supplies transaction facts');
  assert.equal(result.scenarioState.scenarioType, 'EVENT_SEQUENCE');
  assert.equal(result.scenarioState.directGroups?.length, 2, result.messageText);
  assert.ok(result.scenarioState.directGroups.every(group => group.isBalanced && group.totalDebit > 0));
  assert.equal(result.scenarioState.directGroups[0].lines.find(line => line.accountName === 'Lease Liability')?.credit, 133651);
  assert.equal(result.scenarioState.directGroups[0].lines.find(line => line.accountName === 'Output GST payable')?.credit, 18000);
  assert.equal(result.scenarioState.directGroups[0].lines.find(line => line.accountName === 'Right-of-Use Asset')?.debit, 80190.6);
  assert.equal(result.scenarioState.directGroups[0].lines.find(line => line.accountName === 'Gain on Sale and Leaseback')?.credit, 26539.6);
  assert.equal(result.scenarioState.directGroups[1].lines.find(line => line.accountName === 'Finance Cost — Lease Liability')?.debit, 8019.06);

  const sale = 'We sold goods for SGD 850 in cash and put the proceeds in the cash till. Prepare the journal entries.';
  const purchaseAndSettlement = 'We bought inventory on credit for SGD 1,000, then paid the supplier SGD 400 by bank transfer. Prepare the journal entries.';
  const unlabelledSequence = 'We sourced inventory on supplier credit for SGD 1,000 before remitting SGD 400 to the supplier. Please prepare the journal entries.';
  const settlementEvents = [
    { type: 'purchase', description: 'Bought inventory on credit.', amount: 1000 },
    { type: 'supplier_settlement', description: 'Paid supplier by bank transfer.', amount: 400 }
  ];
  const returnEvents = [
    { type: 'purchase', description: 'Bought widgets on credit.', amount: 1000, quantity: 100, unitPrice: 10 },
    { type: 'purchase_return', description: 'Returned defective widgets to the supplier.', quantity: 20, relatesTo: ['event-1'] }
  ];
  const allowanceEvents = [
    { type: 'sale', description: 'Sold goods on credit.', amount: 1000 },
    { type: 'credit_note', description: 'Issued a credit note for damaged goods.', amount: 100 }
  ];
  for (const [text, events, expectedDebits] of [
    [sale],
    [purchaseAndSettlement, settlementEvents, [1000, 400]],
    [unlabelledSequence, settlementEvents, [1000, 400]],
    ['We bought inventory on credit for SGD 1,000. We paid the supplier SGD 400 by bank transfer. Prepare the journal entries.',
      settlementEvents, [1000, 400]],
    ['We bought 100 widgets on credit at SGD 10 each and returned 20 defective units to the supplier. Prepare the journal entries.',
      returnEvents, [1000, 200]],
    ['On 5 Oct we bought inventory on credit for SGD 1,000. On 12 Oct we paid the supplier SGD 400 by bank transfer. Prepare the journal entries.',
      settlementEvents, [1000, 400]],
    ['On Oct 5 inventory arrived on supplier credit for SGD 1,000. On Oct 12 we wired SGD 400 to the supplier. Prepare the journal entries.',
      settlementEvents, [1000, 400]],
    ['We sold goods on credit for SGD 1,000 and issued a credit note for SGD 100 for damage. Prepare the journal entries.',
      allowanceEvents, [1000, 100]],
    ['We bought office equipment for SGD 10,000 after a trade discount of SGD 1,000. Prepare the journal entries.']
  ]) {
    let extractionCalls = 0;
    globalThis.fetch = async (_url, init) => {
      const kind = requestKind(init);
      if (kind === 'intent') return makeResponse({ ...accountingIntent, contextualAuthorities: [],
        primarySubject: 'sale or purchase of goods', concepts: [{ concept: 'goods transaction', role: 'PRIMARY' }] });
      if (kind === 'events') {
        extractionCalls += 1;
        return makeResponse({ events });
      }
      return makeResponse({});
    };
    const response = await processAccountingQuery(text, null, 'SFRS_I', provider, provider.gemini.model,
      [], { journal: true, statutory: false });
    assert.equal(extractionCalls, events ? 1 : 0, text);
    const groups = response.scenarioState.directGroups;
    if (expectedDebits) assert.deepEqual(groups?.map(group => group.totalDebit), expectedDebits, response.messageText);
    if (events || text === sale) assert.ok(groups?.length > 0 && groups.every(group => group.isBalanced), response.messageText);
  }

  calls = 0;
  intentCalls = 0;
  eventCalls = 0;
  globalThis.fetch = async (_url, init) => {
    calls += 1;
    const kind = requestKind(init);
    if (kind === 'intent') {
      intentCalls += 1;
      return makeResponse(accountingIntent);
    }
    if (kind === 'events') {
      eventCalls += 1;
      return new Response('', { status: 404 });
    }
    return new Response('', { status: 500 });
  };
  const failed = await processAccountingQuery(query, null, 'SFRS_I', provider, provider.gemini.model, [], { journal: true, statutory: false });
  assert.equal(calls, 2);
  assert.equal(intentCalls, 1);
  assert.equal(eventCalls, 1);
  assert.equal(failed.scenarioState.directGroups?.length, 0);
  assert.match(failed.messageText, /Gemini event extraction returned HTTP 404/);
} finally {
  globalThis.fetch = originalFetch;
}

console.log('PASS | Gemini lease event extraction reaches balanced sale-and-leaseback journals');
