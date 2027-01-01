import './statutoryFixtureDate.mjs';
import assert from 'node:assert/strict';
import { parseAccountingQuery } from '../../src/engine/scenarioParser.ts';
import { calculateDoubleEntries } from '../../src/engine/accountingEngine.ts';
import { processAccountingQuery, renderStructuredOfflineResponse } from '../../src/services/geminiService.ts';
import { updateCommittedJournalScenario } from '../../src/services/committedJournal.ts';
import { ACCOUNTING_REQUEST_DEADLINE_MS } from '../../src/services/requestDeadline.ts';
import { validateJournalGroups } from '../../src/verification/journalIntegrity.ts';

console.log('=== RUNNING PHASE 6A BOOKKEEPING LIFECYCLE REGRESSION SUITE ===\n');

const geminiProvider = {
  activeProvider: 'gemini',
  gemini: { apiKey: 'offline-test-gemini-key-123456', model: 'gemini-3.5-flash-lite' },
  azure: {},
  openai: {}
};

async function withMockedFetch(handler, fn) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (!url.startsWith('https://generativelanguage.googleapis.com/')) {
      throw new Error(`Unexpected outbound HTTP request in offline test: ${url}`);
    }
    return handler(url, init);
  };
  try {
    return await fn();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function emptyGeminiResponse() {
  return Response.json({
    candidates: [{ content: { parts: [{ text: '{}' }] } }],
    usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 5 }
  });
}

function assertBalancedGroup(group, label) {
  assert.ok(group, `${label}: group must exist`);
  assert.equal(group.isBalanced, true, `${label}: group must be balanced`);
  assert.ok(group.totalDebit > 0, `${label}: totalDebit must be positive`);
  assert.equal(
    Math.round(group.totalDebit * 100),
    Math.round(group.totalCredit * 100),
    `${label}: debit cents must equal credit cents`
  );
}

// ---------------------------------------------------------------------------
// 1. Full 4-turn Phase 6A lifecycle + incomplete-scenario contamination guard
// ---------------------------------------------------------------------------
{
  const chatHistory = [];
  let currentScenario = null;
  let committedScenario = null;

  await withMockedFetch(async () => emptyGeminiResponse(), async () => {
    // Turn 6a-1: Dated credit purchase of office furniture
    const q1 = 'On 15/11/2026, a GST-registered company bought office furniture for S$5,000 (exclusive of recoverable 9% GST) on 30-day credit.';
    chatHistory.push({ id: 'u1', sender: 'user', text: q1 });
    const r1 = await processAccountingQuery(
      q1,
      currentScenario,
      'SFRS_I',
      geminiProvider,
      'gemini-3.5-flash-lite',
      chatHistory,
      { journal: true, statutory: false }
    );
    assert.equal(r1.displayFullAnswer, true, '6a-1 must display full bookkeeping answer');
    assert.doesNotMatch(r1.messageText, /Statutory evidence unresolved/i);
    assert.equal(r1.scenarioState.isComplete, true, '6a-1 must complete');
    assert.equal(r1.scenarioState.directGroups.length, 1);
    const g1 = r1.scenarioState.directGroups[0];
    assertBalancedGroup(g1, '6a-1');
    assert.equal(g1.eventDate, '15/11/2026');
    assert.equal(g1.lines.find(l => l.accountCode === '1500')?.debit, 5000);
    assert.equal(g1.lines.find(l => l.accountCode === '1190')?.debit, 450);
    assert.equal(g1.lines.find(l => l.accountCode === '2010')?.credit, 5450);
    committedScenario = updateCommittedJournalScenario(committedScenario, r1.scenarioState, 'SFRS_I');
    currentScenario = committedScenario;
    chatHistory.push({ id: 'a1', sender: 'assistant', text: r1.messageText });

    // Turn 6a-2: Partial bank settlement on 25/11/2026
    const q2 = 'On 25/11/2026, we paid S$2,000 by bank transfer.';
    chatHistory.push({ id: 'u2', sender: 'user', text: q2 });
    const r2 = await processAccountingQuery(
      q2,
      currentScenario,
      'SFRS_I',
      geminiProvider,
      'gemini-3.5-flash-lite',
      chatHistory,
      { journal: true, statutory: false }
    );
    assert.equal(r2.displayFullAnswer, true, '6a-2 must display full bookkeeping answer');
    assert.equal(r2.scenarioState.isComplete, true, '6a-2 must complete');
    assert.equal(r2.scenarioState.directGroups.length, 2, '6a-2 must include initial purchase and partial settlement');
    const g2 = r2.scenarioState.directGroups[1];
    assertBalancedGroup(g2, '6a-2');
    assert.equal(g2.eventDate, '25/11/2026');
    assert.equal(g2.lines.find(l => l.accountCode === '2010')?.debit, 2000);
    assert.equal(g2.lines.find(l => l.accountCode === '1010')?.credit, 2000);
    assert.equal(g2.lines.find(l => l.accountCode === '1010')?.accountName, 'Cash at Bank');
    assert.equal(r2.scenarioState.keyParameters?.find(p => p.label === 'Remaining Trade Payables')?.value, 'SGD 3,450');
    committedScenario = updateCommittedJournalScenario(committedScenario, r2.scenarioState, 'SFRS_I');
    currentScenario = committedScenario;
    chatHistory.push({ id: 'a2', sender: 'assistant', text: r2.messageText });

    // Turn 6a-3: Final settlement from cash till on 05/12/2026
    const q3 = 'On 05/12/2026, we paid the remaining S$3,450 from the cash till.';
    chatHistory.push({ id: 'u3', sender: 'user', text: q3 });
    const r3 = await processAccountingQuery(
      q3,
      currentScenario,
      'SFRS_I',
      geminiProvider,
      'gemini-3.5-flash-lite',
      chatHistory,
      { journal: true, statutory: false }
    );
    assert.equal(r3.displayFullAnswer, true, '6a-3 must display full bookkeeping answer');
    assert.equal(r3.scenarioState.isComplete, true, '6a-3 must complete');
    assert.equal(r3.scenarioState.directGroups.length, 3);
    const g3 = r3.scenarioState.directGroups[2];
    assertBalancedGroup(g3, '6a-3');
    assert.equal(g3.eventDate, '05/12/2026');
    assert.equal(g3.lines.find(l => l.accountCode === '2010')?.debit, 3450);
    assert.equal(g3.lines.find(l => l.accountCode === '1000')?.credit, 3450);
    assert.equal(g3.lines.find(l => l.accountCode === '1000')?.accountName, 'Cash on Hand');
    // Prior partial bank settlement must remain Cash at Bank (1010)
    assert.equal(r3.scenarioState.directGroups[1].lines.find(l => l.accountCode === '1010')?.credit, 2000);
    assert.equal(r3.scenarioState.keyParameters?.find(p => p.label === 'Remaining Trade Payables')?.value, 'SGD 0');
    committedScenario = updateCommittedJournalScenario(committedScenario, r3.scenarioState, 'SFRS_I');
    currentScenario = committedScenario;
    chatHistory.push({ id: 'a3', sender: 'assistant', text: r3.messageText });

    // Turn 6a-4: Separate monthly office rent by GIRO on 10/12/2026
    const q4 = 'Separately, we paid monthly office rent of S$3,500 by GIRO on 10/12/2026.';
    chatHistory.push({ id: 'u4', sender: 'user', text: q4 });
    const r4 = await processAccountingQuery(
      q4,
      currentScenario,
      'SFRS_I',
      geminiProvider,
      'gemini-3.5-flash-lite',
      chatHistory,
      { journal: true, statutory: false }
    );
    assert.equal(r4.displayFullAnswer, true, '6a-4 must display full bookkeeping answer');
    assert.equal(r4.scenarioState.isComplete, true, '6a-4 must complete as a new transaction');
    assert.equal(r4.scenarioState.directGroups.length, 1, '6a-4 must not inherit prior furniture groups');
    const g4 = r4.scenarioState.directGroups[0];
    assertBalancedGroup(g4, '6a-4');
    assert.equal(g4.eventDate, '10/12/2026');
    assert.equal(g4.lines[0].accountName, 'Rent Expense');
    assert.equal(g4.lines[0].debit, 3500);
    assert.equal(g4.lines[1].accountCode, '1010');
    assert.equal(g4.lines[1].accountName, 'Cash at Bank');
    assert.equal(g4.lines[1].credit, 3500);
    assert.match(g4.lines[1].lineExplanation || '', /\bGIRO\b/);
    assert.match(r4.messageText, /\bGIRO\b/);

    // Contamination guard: incomplete "from the cash till" scenario followed by standalone rent without "Separately,"
    const incompleteCashTill = await processAccountingQuery(
      'We paid from the cash till.',
      null,
      'SFRS_I',
      geminiProvider,
      'gemini-3.5-flash-lite',
      [{ id: 'inc1', sender: 'user', text: 'We paid from the cash till.' }],
      { journal: true, statutory: false }
    );
    assert.equal(incompleteCashTill.scenarioState.isComplete, false);
    const rentAfterIncomplete = await processAccountingQuery(
      'We paid monthly office rent of S$3,500 by GIRO on 10/12/2026.',
      incompleteCashTill.scenarioState,
      'SFRS_I',
      geminiProvider,
      'gemini-3.5-flash-lite',
      [
        { id: 'inc1', sender: 'user', text: 'We paid from the cash till.' },
        { id: 'inc1a', sender: 'assistant', text: incompleteCashTill.messageText },
        { id: 'inc2', sender: 'user', text: 'We paid monthly office rent of S$3,500 by GIRO on 10/12/2026.' }
      ],
      { journal: true, statutory: false }
    );
    assert.equal(rentAfterIncomplete.scenarioState.isComplete, true, 'standalone rent after incomplete scenario must reset context and complete');
    assert.equal(rentAfterIncomplete.scenarioState.directGroups.length, 1);
    assertBalancedGroup(rentAfterIncomplete.scenarioState.directGroups[0], 'rentAfterIncomplete');
    assert.equal(rentAfterIncomplete.scenarioState.directGroups[0].eventDate, '10/12/2026');
    assert.equal(rentAfterIncomplete.scenarioState.directGroups[0].lines[0].accountName, 'Rent Expense');
    assert.equal(rentAfterIncomplete.scenarioState.directGroups[0].lines[1].accountName, 'Cash at Bank');
    assert.equal(rentAfterIncomplete.scenarioState.directGroups[0].lines[1].credit, 3500);
  });
}

// ---------------------------------------------------------------------------
// 2. Unseen sibling 4-turn lifecycle
// ---------------------------------------------------------------------------
{
  const chatHistory = [];
  let currentScenario = null;
  let committedScenario = null;

  await withMockedFetch(async () => emptyGeminiResponse(), async () => {
    const s1 = 'On 03/08/2026, a GST-registered company purchased warehouse machinery for S$12,000 excluding recoverable 9% GST on 60-day credit.';
    chatHistory.push({ id: 's1', sender: 'user', text: s1 });
    const r1 = await processAccountingQuery(s1, currentScenario, 'SFRS_I', geminiProvider, 'gemini-3.5-flash-lite', chatHistory, { journal: true, statutory: false });
    assert.equal(r1.scenarioState.isComplete, true);
    assertBalancedGroup(r1.scenarioState.directGroups[0], 'sibling-1');
    assert.equal(r1.scenarioState.directGroups[0].eventDate, '03/08/2026');
    assert.equal(r1.scenarioState.directGroups[0].lines.find(l => l.accountCode === '1500')?.debit, 12000);
    assert.equal(r1.scenarioState.directGroups[0].lines.find(l => l.accountCode === '1190')?.debit, 1080);
    assert.equal(r1.scenarioState.directGroups[0].lines.find(l => l.accountCode === '2010')?.credit, 13080);
    committedScenario = updateCommittedJournalScenario(committedScenario, r1.scenarioState, 'SFRS_I');
    currentScenario = committedScenario;
    chatHistory.push({ id: 'sa1', sender: 'assistant', text: r1.messageText });

    const s2 = 'On 18/08/2026, we paid S$5,000 via PayNow.';
    chatHistory.push({ id: 's2', sender: 'user', text: s2 });
    const r2 = await processAccountingQuery(s2, currentScenario, 'SFRS_I', geminiProvider, 'gemini-3.5-flash-lite', chatHistory, { journal: true, statutory: false });
    assert.equal(r2.scenarioState.isComplete, true);
    assert.equal(r2.scenarioState.directGroups.length, 2);
    assertBalancedGroup(r2.scenarioState.directGroups[1], 'sibling-2');
    assert.equal(r2.scenarioState.directGroups[1].eventDate, '18/08/2026');
    assert.equal(r2.scenarioState.directGroups[1].lines.find(l => l.accountCode === '2010')?.debit, 5000);
    assert.equal(r2.scenarioState.directGroups[1].lines.find(l => l.accountCode === '1010')?.credit, 5000);
    assert.match(r2.scenarioState.directGroups[1].lines.find(l => l.accountCode === '1010')?.lineExplanation || '', /\bPayNow\b/);
    assert.match(r2.messageText, /\bPayNow\b/);
    assert.equal(r2.scenarioState.keyParameters?.find(p => p.label === 'Remaining Trade Payables')?.value, 'SGD 8,080');
    committedScenario = updateCommittedJournalScenario(committedScenario, r2.scenarioState, 'SFRS_I');
    currentScenario = committedScenario;
    chatHistory.push({ id: 'sa2', sender: 'assistant', text: r2.messageText });

    const s3 = 'On 01/09/2026, we paid the remaining balance from petty cash.';
    chatHistory.push({ id: 's3', sender: 'user', text: s3 });
    const r3 = await processAccountingQuery(s3, currentScenario, 'SFRS_I', geminiProvider, 'gemini-3.5-flash-lite', chatHistory, { journal: true, statutory: false });
    assert.equal(r3.scenarioState.isComplete, true);
    assert.equal(r3.scenarioState.directGroups.length, 3);
    assertBalancedGroup(r3.scenarioState.directGroups[2], 'sibling-3');
    assert.equal(r3.scenarioState.directGroups[2].eventDate, '01/09/2026');
    assert.equal(r3.scenarioState.directGroups[2].lines.find(l => l.accountCode === '2010')?.debit, 8080);
    assert.equal(r3.scenarioState.directGroups[2].lines.find(l => l.accountCode === '1000')?.credit, 8080);
    assert.equal(r3.scenarioState.directGroups[2].lines.find(l => l.accountCode === '1000')?.accountName, 'Cash on Hand');
    assert.equal(r3.scenarioState.keyParameters?.find(p => p.label === 'Remaining Trade Payables')?.value, 'SGD 0');
    committedScenario = updateCommittedJournalScenario(committedScenario, r3.scenarioState, 'SFRS_I');
    currentScenario = committedScenario;
    chatHistory.push({ id: 'sa3', sender: 'assistant', text: r3.messageText });

    const s4 = 'Separately, we paid monthly office utilities of S$1,800 by cheque on 04/09/2026.';
    chatHistory.push({ id: 's4', sender: 'user', text: s4 });
    const r4 = await processAccountingQuery(s4, currentScenario, 'SFRS_I', geminiProvider, 'gemini-3.5-flash-lite', chatHistory, { journal: true, statutory: false });
    assert.equal(r4.scenarioState.isComplete, true);
    assert.equal(r4.scenarioState.directGroups.length, 1);
    assertBalancedGroup(r4.scenarioState.directGroups[0], 'sibling-4');
    assert.equal(r4.scenarioState.directGroups[0].eventDate, '04/09/2026');
    assert.equal(r4.scenarioState.directGroups[0].lines[0].accountName, 'Utilities Expense');
    assert.equal(r4.scenarioState.directGroups[0].lines[0].debit, 1800);
    assert.equal(r4.scenarioState.directGroups[0].lines[1].accountCode, '1010');
    assert.equal(r4.scenarioState.directGroups[0].lines[1].accountName, 'Cash at Bank');
    assert.equal(r4.scenarioState.directGroups[0].lines[1].credit, 1800);
    assert.match(r4.scenarioState.directGroups[0].lines[1].lineExplanation || '', /\bcheque\b/i);
    assert.match(r4.messageText, /\bcheque\b/i);
  });
}

// ---------------------------------------------------------------------------
// 3. Commercial vehicles + Singapore GST Reg 27 negative controls
// ---------------------------------------------------------------------------
{
  const van = await parseAccountingQuery(
    'A GST-registered company purchased a commercial delivery van on 01/10/2026 for SGD 60,000 plus 9% GST paid by bank transfer.',
    null
  );
  assert.equal(van.isComplete, true, '6g commercial delivery van must complete');
  assertBalancedGroup(van.directGroups[0], '6g-van');
  assert.equal(van.directGroups[0].eventDate, '01/10/2026');
  assert.equal(van.directGroups[0].lines.find(l => l.accountCode === '1500')?.debit, 60000);
  assert.match(van.directGroups[0].lines.find(l => l.accountCode === '1500')?.accountName || '', /Motor Vehicles/);
  assert.equal(van.directGroups[0].lines.find(l => l.accountCode === '1190')?.debit, 5400);
  assert.equal(van.directGroups[0].lines.find(l => l.accountCode === '1010')?.credit, 65400);
  assert.equal(van.directGroups[0].lines.some(l => l.accountCode === '2010'), false, 'full immediate payment leaves zero Trade Payables');

  const forkliftGiro = await parseAccountingQuery(
    'On 12/10/2026, a GST-registered company purchased a forklift for S$40,000 plus recoverable 9% GST via GIRO.',
    null
  );
  assert.equal(forkliftGiro.isComplete, true, 'forklift via GIRO must complete');
  assertBalancedGroup(forkliftGiro.directGroups[0], 'forklift-giro');
  assert.equal(forkliftGiro.directGroups[0].lines.find(l => l.accountCode === '1500')?.debit, 40000);
  assert.equal(forkliftGiro.directGroups[0].lines.find(l => l.accountCode === '1190')?.debit, 3600);
  assert.equal(forkliftGiro.directGroups[0].lines.find(l => l.accountCode === '1010')?.credit, 43600);
  assert.equal(forkliftGiro.directGroups[0].lines.some(l => l.accountCode === '2010'), false);

  const forkliftReversed = await parseAccountingQuery(
    'On 12/10/2026, a GST-registered company paid S$40,000 plus 9% GST by bank transfer for a forklift.',
    null
  );
  assert.equal(forkliftReversed.isComplete, true, 'reversed paid-for-forklift phrasing must complete');
  assertBalancedGroup(forkliftReversed.directGroups[0], 'forklift-reversed');
  assert.equal(forkliftReversed.directGroups[0].lines.find(l => l.accountCode === '1500')?.debit, 40000);
  assert.equal(forkliftReversed.directGroups[0].lines.find(l => l.accountCode === '1190')?.debit, 3600);
  assert.equal(forkliftReversed.directGroups[0].lines.find(l => l.accountCode === '1010')?.credit, 43600);
  assert.equal(forkliftReversed.directGroups[0].lines.some(l => l.accountCode === '2010'), false);

  // Reg 27 negative control: ambiguous private motor car must fail closed with no 1190 line
  const privateCarAmbiguous = await parseAccountingQuery(
    'On 15/10/2026, a GST-registered company purchased a private motor car for SGD 120,000 (exclusive of 9% GST) paid by bank transfer.',
    null
  );
  assert.equal(privateCarAmbiguous.isComplete, false, 'private motor car without Reg 25(1) / non-recoverable confirmation must fail closed');
  assert.deepEqual(privateCarAmbiguous.directGroups, []);
  const recovField = privateCarAmbiguous.missingFields.find(f => f.fieldKey === 'gstRecoverability');
  assert.ok(recovField, 'must push gstRecoverability missingField');
  assert.match(recovField.prompt, /Reg\s*27/i);
  assert.match(recovField.prompt, /Reg\s*25\(1\)/i);

  // Explicit non-recoverable private motor car capitalises SGD 130,800 into 1500 with no 1190 line
  const privateCarNonRecov = await parseAccountingQuery(
    'On 15/10/2026, a GST-registered company purchased a private motor car for SGD 120,000 (exclusive of non-recoverable 9% GST) paid by bank transfer.',
    null
  );
  assert.equal(privateCarNonRecov.isComplete, true, 'explicit non-recoverable private motor car must complete');
  assertBalancedGroup(privateCarNonRecov.directGroups[0], 'private-car-non-recov');
  assert.equal(privateCarNonRecov.directGroups[0].lines.find(l => l.accountCode === '1500')?.debit, 130800);
  assert.equal(privateCarNonRecov.directGroups[0].lines.some(l => l.accountCode === '1190'), false);
  assert.equal(privateCarNonRecov.directGroups[0].lines.find(l => l.accountCode === '1010')?.credit, 130800);
}

// ---------------------------------------------------------------------------
// 4. Mixed-query internal-deadline timeout survival + abort/statutory controls
// ---------------------------------------------------------------------------
{
  const originalNow = Date.now;
  try {
    // 4a. 6g van + input GST question timing out on internal deadline -> journal survives
    let vanTimeoutCalls = 0;
    const vanRes = await withMockedFetch(async () => {
      if (++vanTimeoutCalls >= 1) {
        Date.now = () => originalNow() + ACCOUNTING_REQUEST_DEADLINE_MS + 1_000;
      }
      return emptyGeminiResponse();
    }, async () => {
      try {
        return await processAccountingQuery(
          'A GST-registered company purchased a commercial delivery van on 01/10/2026 for SGD 60,000 plus 9% GST paid by bank transfer. Can the company claim the input GST?',
          null,
          'SFRS_I',
          geminiProvider,
          'gemini-3.5-flash-lite',
          [],
          { journal: true, statutory: true }
        );
      } finally {
        Date.now = originalNow;
      }
    });
    assert.equal(vanRes.advisoryFailureStatus, 'TIMEOUT');
    assert.notEqual(vanRes.providerStatus, 'FAILED');
    assert.equal(vanRes.deterministicJournalScenario, undefined);
    assert.equal(vanRes.displayFullAnswer, true);
    assert.equal(vanRes.scenarioState.singaporeTaxTreatmentSummary, undefined);
    assert.equal(vanRes.scenarioState.regulatoryMandatesSummary, undefined);
    assert.equal(vanRes.scenarioState.directGroups.length, 1);
    assertBalancedGroup(vanRes.scenarioState.directGroups[0], '6g-timeout-survival');
    assert.equal(vanRes.scenarioState.directGroups[0].eventDate, '01/10/2026');
    assert.equal(validateJournalGroups(vanRes.scenarioState.directGroups, {
      rawQuery: 'A GST-registered company purchased a commercial delivery van on 01/10/2026 for SGD 60,000 plus 9% GST paid by bank transfer. Can the company claim the input GST?'
    }).isValid, true);
    assert.match(vanRes.messageText, /### Statutory Advisory Unavailable/);

    // 4b. Unseen mixed server + capital allowances query timing out -> journal survives with date preserved
    let serverTimeoutCalls = 0;
    const serverQuery = 'On 08/10/2026, our company bought a computer server for SGD 15,000 paid by bank transfer. Can we claim Section 19A capital allowances?';
    const serverRes = await withMockedFetch(async () => {
      if (++serverTimeoutCalls >= 1) {
        Date.now = () => originalNow() + ACCOUNTING_REQUEST_DEADLINE_MS + 1_000;
      }
      return emptyGeminiResponse();
    }, async () => {
      try {
        return await processAccountingQuery(
          serverQuery,
          null,
          'SFRS_I',
          geminiProvider,
          'gemini-3.5-flash-lite',
          [],
          { journal: true, statutory: true }
        );
      } finally {
        Date.now = originalNow;
      }
    });
    assert.equal(serverRes.advisoryFailureStatus, 'TIMEOUT');
    assert.notEqual(serverRes.providerStatus, 'FAILED');
    assert.equal(serverRes.deterministicJournalScenario, undefined, 'conditional BUSINESS_EQUIPMENT_ACQUISITION journal must not be prematurely committed');
    assert.equal(serverRes.displayFullAnswer, true);
    assert.equal(serverRes.scenarioState.singaporeTaxTreatmentSummary, undefined);
    assert.equal(serverRes.scenarioState.regulatoryMandatesSummary, undefined);
    assert.equal(serverRes.scenarioState.directGroups.length, 1);
    assertBalancedGroup(serverRes.scenarioState.directGroups[0], 'server-timeout-survival');
    assert.equal(serverRes.scenarioState.directGroups[0].eventDate, '08/10/2026');
    assert.equal(serverRes.scenarioState.directGroups[0].lines[0].debit, 15000);
    assert.equal(serverRes.scenarioState.directGroups[0].lines[1].accountCode, '1010');
    assert.equal(validateJournalGroups(serverRes.scenarioState.directGroups, { rawQuery: serverQuery }).isValid, true);
    assert.match(serverRes.messageText, /### Statutory Advisory Unavailable/);

    // 4b-det. Deterministic mixed server + capital allowances query timing out -> deterministicJournalScenario populated
    let serverDetCalls = 0;
    const serverDetQuery = 'On 08/10/2026, a GST-registered company bought a computer server for SGD 15,000 (exclusive of recoverable 9% GST) paid by bank transfer. Can we claim Section 19A capital allowances?';
    const serverDetRes = await withMockedFetch(async () => {
      if (++serverDetCalls >= 1) {
        Date.now = () => originalNow() + ACCOUNTING_REQUEST_DEADLINE_MS + 1_000;
      }
      return emptyGeminiResponse();
    }, async () => {
      try {
        return await processAccountingQuery(
          serverDetQuery,
          null,
          'SFRS_I',
          geminiProvider,
          'gemini-3.5-flash-lite',
          [],
          { journal: true, statutory: true }
        );
      } finally {
        Date.now = originalNow;
      }
    });
    assert.equal(serverDetRes.advisoryFailureStatus, 'TIMEOUT');
    assert.notEqual(serverDetRes.providerStatus, 'FAILED');
    assert.equal(serverDetRes.deterministicJournalScenario?.directGroups?.length, 1);
    assertBalancedGroup(serverDetRes.deterministicJournalScenario.directGroups[0], 'server-det-timeout-survival');
    assert.equal(serverDetRes.deterministicJournalScenario.directGroups[0].eventDate, '08/10/2026');

    // 4c. Negative control: callerController.abort() STILL rejects with AbortError
    const callerController = new AbortController();
    await withMockedFetch(async (_url, init) => new Promise((_, reject) => {
      const abort = () => {
        const err = new Error('caller aborted');
        err.name = 'AbortError';
        reject(err);
      };
      if (init?.signal?.aborted) abort();
      else {
        init?.signal?.addEventListener('abort', abort, { once: true });
        setTimeout(() => callerController.abort(), 5);
      }
    }), async () => {
      await assert.rejects(
        processAccountingQuery(
          serverQuery,
          null,
          'SFRS_I',
          geminiProvider,
          'gemini-3.5-flash-lite',
          [],
          { journal: true, statutory: true },
          undefined,
          undefined,
          callerController.signal
        ),
        error => error.name === 'AbortError'
      );
    });

    // 4d. Negative control: pure statutory GST question produces 0 journals and does not fabricate a journal on timeout
    let pureStatCalls = 0;
    await withMockedFetch(async () => {
      if (++pureStatCalls >= 1) {
        Date.now = () => originalNow() + ACCOUNTING_REQUEST_DEADLINE_MS + 1_000;
      }
      return emptyGeminiResponse();
    }, async () => {
      try {
        await assert.rejects(
          processAccountingQuery(
            'Can a GST-registered company claim input GST on a private motor car?',
            null,
            'SFRS_I',
            geminiProvider,
            'gemini-3.5-flash-lite'
          ),
          error => error.name === 'RequestTimeoutError'
        );
      } finally {
        Date.now = originalNow;
      }
    });
    const originalFetch = globalThis.fetch;
    let pureStatOffline;
    globalThis.fetch = async input => {
      const url = String(input);
      if (!url.startsWith('https://www.iras.gov.sg/') && !url.startsWith('https://iras.gov.sg/')) {
        throw new Error(`Unexpected outbound HTTP request in pure statutory control: ${url}`);
      }
      return new Response('Offline test stub', { status: 503 });
    };
    try {
      pureStatOffline = await processAccountingQuery(
        'Can a GST-registered company claim input GST on a private motor car?',
        null,
        'SFRS_I'
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
    assert.equal(pureStatOffline.scenarioState.directGroups?.length || 0, 0, 'pure statutory GST question produces 0 journals');
  } finally {
    Date.now = originalNow;
  }
}

// ---------------------------------------------------------------------------
// 5. Pure bookkeeping clarification survival under configured Gemini provider
// ---------------------------------------------------------------------------
{
  const clarificationQuery = 'On 15/11/2026, our company bought office furniture for S$5,000 with 9% GST on 30-day credit.';
  await withMockedFetch(async () => emptyGeminiResponse(), async () => {
    const res = await processAccountingQuery(
      clarificationQuery,
      null,
      'SFRS_I',
      geminiProvider,
      'gemini-3.5-flash-lite',
      [{ id: 'c1', sender: 'user', text: clarificationQuery }],
      { journal: true, statutory: false }
    );
    assert.equal(res.displayFullAnswer, true, 'pure bookkeeping clarification must display full answer');
    assert.match(res.messageText, /### Clarification Required for Double Entry/);
    assert.doesNotMatch(res.messageText, /Statutory evidence unresolved/i);
    assert.equal(res.scenarioState.directGroups.length, 0);
    assert.equal(res.scenarioState.isComplete, false);
    assert.equal(res.scenarioState.singaporeTaxTreatmentSummary, undefined);
    assert.equal(res.scenarioState.regulatoryMandatesSummary, undefined);
  });
}

// ---------------------------------------------------------------------------
// 6. Exact un-hinted Phase 6A 4-turn lifecycle (CONDITIONAL Turn 1 + cash-till
//    settlement with no dollar figure) in BOTH journal-only & default-chat
// ---------------------------------------------------------------------------
{
  const makeInterpretationPayload = (subject) => ({
    schemaVersion: 2,
    jurisdiction: ['Singapore'],
    authorityCandidates: ['ACCOUNTING_STANDARDS'],
    contextualAuthorities: [],
    domain: 'ACCOUNTING',
    population: 'COMPANY',
    primarySubject: subject,
    concepts: [{ concept: 'journal entry', role: 'PRIMARY' }],
    requestedOperation: 'PREPARE_JOURNAL',
    factsExplicitlyProvided: [],
    confidence: 0.95,
    issues: [{
      subject,
      population: 'COMPANY',
      domain: 'ACCOUNTING',
      governingAuthorities: ['ACCOUNTING_STANDARDS'],
      contextualAuthorities: [],
      operation: 'PREPARE_JOURNAL',
      mappedTopicIds: [],
      evidenceRequirement: 'CASE_FACTS',
      confidence: 0.95
    }]
  });

  const geminiJsonOrSse = (url, payload) => {
    const body = {
      candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }],
      usageMetadata: { promptTokenCount: 25, candidatesTokenCount: 15 }
    };
    if (url.includes(':streamGenerateContent')) {
      return new Response(`data: ${JSON.stringify(body)}\n\n`, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' }
      });
    }
    return Response.json(body);
  };

  for (const mode of [
    { label: 'journal-only', outputPreference: { journal: true, statutory: false } },
    { label: 'default-chat', outputPreference: undefined }
  ]) {
    const chatHistory = [];
    let currentScenario = null;

    await withMockedFetch(async (url, init) => {
      if (mode.outputPreference) return emptyGeminiResponse();
      const req = JSON.parse(init?.body || '{}');
      const prompt = req.contents?.at(-1)?.parts?.map(p => p.text || '').join('\n') || '';
      if (prompt.includes('Interpret this question:')) {
        return geminiJsonOrSse(url, makeInterpretationPayload('office furniture and rent journal'));
      }
      if (prompt.includes('extract structured economic facts')) {
        if (prompt.includes('25/11/2026')) {
          return geminiJsonOrSse(url, {
            reportingEntity: { type: 'company' },
            counterparty: { role: 'supplier' },
            transactionType: 'debt_settlement',
            instrument: 'cash_at_bank',
            ownershipContext: 'not_applicable',
            paymentStatus: 'paid',
            amount: 2000,
            currency: { value: 'SGD', source: 'explicit', confidence: 0.95 },
            transactionDate: '25/11/2026',
            jurisdiction: 'SG',
            factsMissing: [],
            assumptions: [],
            confidence: 0.95,
            followUpAnalysis: {
              eventType: 'partial_settlement',
              isFollowUp: true,
              targetOutstandingAccount: 'Trade Payables',
              settlementAmount: 2000,
              remainingReceivableOrPayable: 3450,
              settlementAccount: 'cash_at_bank',
              isHypothetical: false,
              explanation: 'Partial payment by bank transfer'
            }
          });
        }
        if (prompt.includes('cash till')) {
          return geminiJsonOrSse(url, {
            reportingEntity: { type: 'company' },
            counterparty: { role: 'supplier' },
            transactionType: 'debt_settlement',
            instrument: 'cash_at_bank',
            ownershipContext: 'not_applicable',
            paymentStatus: 'paid',
            amount: null,
            currency: { value: 'SGD', source: 'context_inference', confidence: 0.9 },
            transactionDate: '05/12/2026',
            jurisdiction: 'SG',
            factsMissing: [],
            assumptions: [],
            confidence: 0.95,
            followUpAnalysis: {
              eventType: 'settlement',
              isFollowUp: true,
              targetOutstandingAccount: 'Trade Payables',
              settlementAmount: null,
              remainingReceivableOrPayable: 0,
              settlementAccount: null,
              isHypothetical: false,
              explanation: 'Remaining balance settled'
            }
          });
        }
        if (prompt.includes('office rent')) {
          return geminiJsonOrSse(url, {
            reportingEntity: { type: 'company' },
            counterparty: { role: 'supplier' },
            transactionType: 'expense_payment',
            instrument: 'cash_at_bank',
            ownershipContext: 'not_applicable',
            paymentStatus: 'paid',
            amount: 3500,
            currency: { value: 'SGD', source: 'explicit', confidence: 0.95 },
            transactionDate: '10/12/2026',
            jurisdiction: 'SG',
            factsMissing: [],
            assumptions: [],
            confidence: 0.95
          });
        }
        return geminiJsonOrSse(url, {
          reportingEntity: { type: 'company' },
          counterparty: { role: 'supplier' },
          transactionType: 'asset_purchase',
          instrument: 'property_plant_equipment',
          ownershipContext: 'not_applicable',
          paymentStatus: 'unpaid',
          amount: 5000,
          currency: { value: 'SGD', source: 'explicit', confidence: 0.95 },
          transactionDate: '15/11/2026',
          jurisdiction: 'SG',
          factsMissing: [],
          assumptions: [],
          confidence: 0.95
        });
      }
      // Mock journal response intentionally proposing wrong Cash at Bank on settlement
      return geminiJsonOrSse(url, {
        transactionNature: 'Settlement of Trade Payables',
        treatment: 'Recognise settlement via bank transfer.',
        directGroups: [{
          id: 'ai-wrong-bank-1',
          eventDate: '05/12/2026',
          title: 'Settlement of Trade Payables',
          summary: 'Settled via bank transfer',
          lines: [
            { id: 'l1', accountCode: '2010', accountName: 'Trade Payables', category: 'LIABILITY', debit: 3450, credit: 0 },
            { id: 'l2', accountCode: '1010', accountName: 'Cash at Bank', category: 'ASSET', debit: 0, credit: 3450 }
          ]
        }]
      });
    }, async () => {
      // Turn 1: CONDITIONAL "before 9% GST"
      const q1 = 'On 15/11/2026, a GST-registered company bought office furniture for S$5,000 (before 9% GST) on 30-day credit.';
      chatHistory.push({ id: `${mode.label}-u1`, sender: 'user', text: q1 });
      const r1 = await processAccountingQuery(
        q1,
        currentScenario,
        'SFRS_I',
        geminiProvider,
        'gemini-3.5-flash-lite',
        chatHistory,
        mode.outputPreference
      );
      assert.equal(r1.scenarioState.directGroups.length, 1, `${mode.label} Turn 1: 1 group`);
      const g1 = r1.scenarioState.directGroups[0];
      assertBalancedGroup(g1, `${mode.label}-turn1`);
      assert.equal(g1.eventDate, '15/11/2026');
      assert.equal(g1.authorityStatus, 'CONDITIONAL', `${mode.label} Turn 1: authorityStatus must be CONDITIONAL`);
      assert.equal(g1.lines.find(l => l.accountCode === '1500')?.debit, 5000);
      assert.match(g1.lines.find(l => l.accountCode === '1500')?.accountName || '', /Furniture & Fixtures/);
      assert.equal(g1.lines.find(l => l.accountCode === '1190')?.debit, 450);
      assert.match(g1.lines.find(l => l.accountCode === '1190')?.accountName || '', /GST Input Tax/);
      assert.equal(g1.lines.find(l => l.accountCode === '2010')?.credit, 5450);
      assert.match(g1.lines.find(l => l.accountCode === '2010')?.accountName || '', /Trade Payables/);
      // UI-equivalent state carry-forward across turns (even when CONDITIONAL is not committed)
      currentScenario = r1.scenarioState;
      chatHistory.push({ id: `${mode.label}-a1`, sender: 'assistant', text: r1.messageText });

      // Turn 2: Partial bank settlement on 25/11/2026
      const q2 = 'On 25/11/2026, we paid S$2,000 by bank transfer.';
      chatHistory.push({ id: `${mode.label}-u2`, sender: 'user', text: q2 });
      const r2 = await processAccountingQuery(
        q2,
        currentScenario,
        'SFRS_I',
        geminiProvider,
        'gemini-3.5-flash-lite',
        chatHistory,
        mode.outputPreference
      );
      assert.equal(r2.scenarioState.directGroups.length, 2, `${mode.label} Turn 2: 2 groups`);
      assert.equal(r2.scenarioState.directGroups[0].eventDate, '15/11/2026');
      const g2 = r2.scenarioState.directGroups[1];
      assertBalancedGroup(g2, `${mode.label}-turn2`);
      assert.equal(g2.eventDate, '25/11/2026');
      assert.equal(g2.lines.find(l => l.accountCode === '2010')?.debit, 2000);
      assert.equal(g2.lines.find(l => l.accountCode === '1010')?.credit, 2000);
      assert.equal(g2.lines.find(l => l.accountCode === '1010')?.accountName, 'Cash at Bank');
      assert.equal(r2.scenarioState.keyParameters?.find(p => p.label === 'Remaining Trade Payables')?.value, 'SGD 3,450');
      currentScenario = r2.scenarioState;
      chatHistory.push({ id: `${mode.label}-a2`, sender: 'assistant', text: r2.messageText });

      // Turn 3: Final settlement from cash till with NO dollar figure
      const q3 = 'We settled the remaining balance from the cash till on 05/12/2026.';
      chatHistory.push({ id: `${mode.label}-u3`, sender: 'user', text: q3 });
      const r3 = await processAccountingQuery(
        q3,
        currentScenario,
        'SFRS_I',
        geminiProvider,
        'gemini-3.5-flash-lite',
        chatHistory,
        mode.outputPreference
      );
      assert.equal(r3.scenarioState.directGroups.length, 3, `${mode.label} Turn 3: 3 groups`);
      assert.equal(r3.scenarioState.directGroups[0].eventDate, '15/11/2026');
      assert.equal(r3.scenarioState.directGroups[1].eventDate, '25/11/2026');
      assert.equal(r3.scenarioState.directGroups[1].lines.find(l => l.accountCode === '1010')?.credit, 2000);
      const g3 = r3.scenarioState.directGroups[2];
      assertBalancedGroup(g3, `${mode.label}-turn3`);
      assert.equal(g3.eventDate, '05/12/2026');
      assert.equal(g3.lines.find(l => l.accountCode === '2010')?.debit, 3450);
      assert.equal(g3.lines.find(l => l.accountCode === '1000')?.credit, 3450);
      assert.equal(g3.lines.find(l => l.accountCode === '1000')?.accountName, 'Cash on Hand');
      assert.equal(r3.scenarioState.keyParameters?.find(p => p.label === 'Remaining Trade Payables')?.value, 'SGD 0');
      assert.doesNotMatch(g3.summary || '', /via bank transfer/i);
      for (const line of g3.lines) {
        assert.doesNotMatch(line.lineExplanation || '', /via bank transfer/i);
      }
      currentScenario = r3.scenarioState;
      chatHistory.push({ id: `${mode.label}-a3`, sender: 'assistant', text: r3.messageText });

      // Turn 4: Separate office rent by GIRO on 10/12/2026
      const q4 = 'Separately, we paid monthly office rent of S$3,500 by GIRO on 10/12/2026.';
      chatHistory.push({ id: `${mode.label}-u4`, sender: 'user', text: q4 });
      const r4 = await processAccountingQuery(
        q4,
        currentScenario,
        'SFRS_I',
        geminiProvider,
        'gemini-3.5-flash-lite',
        chatHistory,
        mode.outputPreference
      );
      assert.equal(r4.scenarioState.directGroups.length, 1, `${mode.label} Turn 4: clean single group`);
      const g4 = r4.scenarioState.directGroups[0];
      assertBalancedGroup(g4, `${mode.label}-turn4`);
      assert.equal(g4.eventDate, '10/12/2026');
      assert.equal(g4.lines[0].accountName, 'Rent Expense');
      assert.equal(g4.lines[0].debit, 3500);
      assert.equal(g4.lines[1].accountCode, '1010');
      assert.equal(g4.lines[1].accountName, 'Cash at Bank');
      assert.equal(g4.lines[1].credit, 3500);
      assert.match(g4.lines[1].lineExplanation || '', /\bGIRO\b/);
      assert.match(r4.messageText, /\bGIRO\b/);
    });
  }
}

// ---------------------------------------------------------------------------
// 7. Phase 6D: Journal-selected declarative GST purchases drop spurious
//    IRAS_GST statutory fallback while mixed 6g queries retain IRAS handling
// ---------------------------------------------------------------------------
{
  const geminiJsonOrSse = (url, payload) => {
    const body = {
      candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }],
      usageMetadata: { promptTokenCount: 25, candidatesTokenCount: 15 }
    };
    if (url.includes(':streamGenerateContent')) {
      return new Response(`data: ${JSON.stringify(body)}\n\n`, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' }
      });
    }
    return Response.json(body);
  };

  const makeMixedJournalAndGstPayload = (subject) => ({
    schemaVersion: 2,
    jurisdiction: ['Singapore'],
    authorityCandidates: ['ACCOUNTING_STANDARDS', 'IRAS'],
    contextualAuthorities: ['IRAS'],
    domain: 'MULTI',
    population: 'COMPANY',
    primarySubject: subject,
    concepts: [
      { concept: subject, role: 'PRIMARY' },
      { concept: 'input GST recoverability', role: 'PRIMARY' }
    ],
    requestedOperation: 'PREPARE_JOURNAL',
    factsExplicitlyProvided: [],
    confidence: 0.96,
    issues: [
      {
        subject,
        population: 'COMPANY',
        domain: 'ACCOUNTING',
        governingAuthorities: ['ACCOUNTING_STANDARDS'],
        contextualAuthorities: ['IRAS'],
        operation: 'PREPARE_JOURNAL',
        mappedTopicIds: [],
        evidenceRequirement: 'CASE_FACTS',
        confidence: 0.96
      },
      {
        subject: 'Input GST claimability on purchase',
        population: 'COMPANY',
        domain: 'IRAS_GST',
        governingAuthorities: ['IRAS'],
        contextualAuthorities: [],
        operation: 'DETERMINE_TREATMENT',
        mappedTopicIds: ['iras-gst-input-tax'],
        evidenceRequirement: 'AUTHORITATIVE_SOURCE_AND_CASE_FACTS',
        confidence: 0.94
      }
    ]
  });

  const journalOnlyCases = [
    {
      label: '6a-1 live-style Gemini mock',
      query: 'On 15/11/2026, a GST-registered company bought office furniture for S$5,000 (exclusive of recoverable 9% GST) on 30-day credit.',
      asset: 5000,
      gst: 450,
      payable: 5450
    },
    {
      label: 'unseen machinery credit purchase sibling',
      query: 'On 03/08/2026, a GST-registered company purchased warehouse machinery for S$12,000 excluding recoverable 9% GST on 60-day credit.',
      asset: 12000,
      gst: 1080,
      payable: 13080
    }
  ];

  for (const testCase of journalOnlyCases) {
    await withMockedFetch(async (url, init) => {
      const req = JSON.parse(init?.body || '{}');
      const prompt = req.contents?.at(-1)?.parts?.map(p => p.text || '').join('\n') || '';
      if (prompt.includes('Interpret this question:')) {
        return geminiJsonOrSse(url, makeMixedJournalAndGstPayload(testCase.label));
      }
      return emptyGeminiResponse();
    }, async () => {
      const res = await processAccountingQuery(
        testCase.query,
        null,
        'SFRS_I',
        geminiProvider,
        'gemini-3.5-flash-lite',
        [{ id: 'q', sender: 'user', text: testCase.query }],
        { journal: true, statutory: false }
      );
      assert.equal(res.displayFullAnswer, true, `${testCase.label}: displayFullAnswer must be true`);
      assert.notEqual(res.answerPath, 'AI_GROUNDED_SYNTHESIS_FALLBACK', `${testCase.label}: must not fall back to statutory failure`);
      assert.doesNotMatch(res.messageText, /Statutory evidence unresolved/i, `${testCase.label}: no statutory unresolved fallback`);
      assert.equal(res.scenarioState.isComplete, true, `${testCase.label}: scenario must complete`);
      assert.equal(res.scenarioState.directGroups.length, 1, `${testCase.label}: 1 group`);
      assert.equal(res.scenarioState.committedDirectGroups?.length ?? 0, 0, `${testCase.label}: 0 committed groups before commit`);
      assert.equal(res.scenarioState.projectedGroups?.length ?? 0, 0, `${testCase.label}: 0 projected groups`);
      const grp = res.scenarioState.directGroups[0];
      assertBalancedGroup(grp, testCase.label);
      assert.equal(grp.lines.find(l => l.accountCode === '1500')?.debit, testCase.asset);
      assert.equal(grp.lines.find(l => l.accountCode === '1190')?.debit, testCase.gst);
      assert.equal(grp.lines.find(l => l.accountCode === '2010')?.credit, testCase.payable);
    });
  }

  // Mixed query control (6g): must still invoke statutory handling rather than stripping IRAS_GST
  const mixedVanQuery = 'A GST-registered company purchased a commercial delivery van on 01/10/2026 for SGD 60,000 plus 9% GST paid by bank transfer. Prepare the journal entry and confirm whether the input GST can be claimed under IRAS rules.';
  let mixedGroundedContext;
  let mixedWorkstreams;
  await withMockedFetch(async (url, init) => {
    const req = JSON.parse(init?.body || '{}');
    const prompt = req.contents?.at(-1)?.parts?.map(p => p.text || '').join('\n') || '';
    if (prompt.includes('Interpret this question:')) {
      return geminiJsonOrSse(url, makeMixedJournalAndGstPayload('Commercial delivery van purchase and input GST claimability'));
    }
    return emptyGeminiResponse();
  }, async () => {
    const mixedRes = await processAccountingQuery(
      mixedVanQuery,
      null,
      'SFRS_I',
      geminiProvider,
      'gemini-3.5-flash-lite',
      [{ id: 'mix-1', sender: 'user', text: mixedVanQuery }],
      { journal: true, statutory: true },
      {
        onGroundedContext: ctx => { mixedGroundedContext = ctx; },
        onAuthorityWorkstreams: ws => { mixedWorkstreams = ws; }
      }
    );
    assert.ok(mixedGroundedContext || mixedWorkstreams, '6g mixed query must invoke IRAS statutory handling');
    assert.equal(mixedRes.scenarioState.directGroups.length, 1, '6g mixed query preserves van journal');
    assertBalancedGroup(mixedRes.scenarioState.directGroups[0], '6g-mixed-statutory');
  });
  // Reg 27 negative control under { journal: true, statutory: false } + mocked Gemini provider:
  // ambiguous private motor car query must STILL fail closed on Reg 27 and never emit a 1190 debit.
  const ambiguousCarQuery = 'On 15/10/2026, a GST-registered company purchased a private motor car for SGD 120,000 (exclusive of 9% GST) paid by bank transfer.';
  for (const mockKind of ['empty', 'mixed']) {
    await withMockedFetch(async (url, init) => {
      if (mockKind === 'mixed') {
        const req = JSON.parse(init?.body || '{}');
        const prompt = req.contents?.at(-1)?.parts?.map(p => p.text || '').join('\n') || '';
        if (prompt.includes('Interpret this question:')) {
          return geminiJsonOrSse(url, makeMixedJournalAndGstPayload('Private motor car purchase'));
        }
      }
      return emptyGeminiResponse();
    }, async () => {
      const carRes = await processAccountingQuery(
        ambiguousCarQuery,
        null,
        'SFRS_I',
        geminiProvider,
        'gemini-3.5-flash-lite',
        [{ id: `car-reg27-${mockKind}`, sender: 'user', text: ambiguousCarQuery }],
        { journal: true, statutory: false }
      );
      assert.equal(carRes.scenarioState.isComplete, false, `ambiguous private motor car (${mockKind}) must fail closed under journal-only preference`);
      assert.deepEqual(carRes.scenarioState.directGroups || [], [], `ambiguous private motor car (${mockKind}) must emit no journal groups`);
      assert.equal(
        (carRes.scenarioState.directGroups || []).some(g => g.lines.some(l => l.accountCode === '1190' && l.debit > 0)),
        false,
        `Reg 27 negative control (${mockKind}) must never emit a 1190 debit`
      );
      const gstClarification = (carRes.clarifications || carRes.scenarioState.missingFields || []).find(f => f.fieldKey === 'gstRecoverability');
      assert.ok(gstClarification, `must preserve gstRecoverability clarification (${mockKind})`);
      assert.match(gstClarification.prompt, /Reg\s*27|Regulation\s*27/i, `clarification prompt must reference Reg 27 (${mockKind})`);
      assert.doesNotMatch(carRes.messageText, /\b1190\b|GST Input Tax Receivable/i, `must not emit 1190 debit text (${mockKind})`);
    });
  }

  // Explicit S-plate passenger car under { journal: true, statutory: false } does NOT take pureBookkeepingJournalScope
  // (it routes through the statutory evidence gate rather than stripping statutory safeguards) and never emits 1190
  const sPlateCarQuery = 'On 15/10/2026, a GST-registered company purchased an S-plate private passenger car for use by the company for SGD 120,000 paid by bank transfer.';
  await withMockedFetch(async () => emptyGeminiResponse(), async () => {
    const sPlateRes = await processAccountingQuery(
      sPlateCarQuery,
      null,
      'SFRS_I',
      geminiProvider,
      'gemini-3.5-flash-lite',
      [{ id: 'splate-1', sender: 'user', text: sPlateCarQuery }],
      { journal: true, statutory: false }
    );
    assert.equal(sPlateRes.scenarioState.scenarioType, 'CAR_PURCHASE_STATUTORY');
    assert.equal(sPlateRes.answerPath, 'AI_GROUNDED_SYNTHESIS_FALLBACK', 'CAR_PURCHASE_STATUTORY (HYBRID) must not take pureBookkeepingJournalScope shortcut');
    assert.equal(sPlateRes.scenarioState.directGroups.length, 1);
    assertBalancedGroup(sPlateRes.scenarioState.directGroups[0], 'splate-car');
    assert.equal(sPlateRes.scenarioState.directGroups[0].lines.find(l => l.accountCode === '1700')?.debit, 120000);
    assert.equal(
      (sPlateRes.scenarioState.directGroups || []).some(g => g.lines.some(l => l.accountCode === '1190' && l.debit > 0)),
      false,
      'S-plate car must never emit a 1190 debit'
    );
  });
}

// ---------------------------------------------------------------------------
// 8. GENERAL_EXPENSE payment instrument check distinguishes Cash at Bank vs Cash on Hand
// ---------------------------------------------------------------------------
{
  const baseExpenseScenario = {
    scenarioType: 'GENERAL_EXPENSE',
    rawQuery: 'We paid monthly office rent of S$3,500 by GIRO.',
    transactionTitle: 'Office Rent Payment',
    functionalCurrency: 'SGD',
    transactionCurrency: 'SGD',
    amount: 3500,
    expenseAccountName: 'Rent Expense',
    isComplete: true,
    missingFields: []
  };

  const bankScenario = { ...baseExpenseScenario, paymentMethodAccountName: 'Cash at Bank' };
  const bankCalc = calculateDoubleEntries(bankScenario, 'SFRS_I');
  assert.match(bankCalc.groups[0].lines[1].lineExplanation || '', /\bGIRO\b/, 'calculateDoubleEntries must surface GIRO for Cash at Bank');
  const bankRendered = renderStructuredOfflineResponse(bankScenario, 'SFRS_I');
  assert.match(bankRendered.messageText, /\bGIRO\b/, 'renderStructuredOfflineResponse must surface GIRO for Cash at Bank');

  const cashOnHandScenario = { ...baseExpenseScenario, paymentMethodAccountName: 'Cash on Hand' };
  const cashCalc = calculateDoubleEntries(cashOnHandScenario, 'SFRS_I');
  assert.doesNotMatch(cashCalc.groups[0].lines[1].lineExplanation || '', /\bGIRO\b/, 'calculateDoubleEntries must NOT surface GIRO for Cash on Hand');
  const cashRendered = renderStructuredOfflineResponse(cashOnHandScenario, 'SFRS_I');
  assert.doesNotMatch(cashRendered.messageText, /\bGIRO\b/, 'renderStructuredOfflineResponse must NOT surface GIRO for Cash on Hand');
}

// ---------------------------------------------------------------------------
// 9. Workstream 4: Asset-purchase phrasing ("costing S$X", "bought S$X of ...")
//    and bank-instrument narration in ASSET_PURCHASE_DISCOUNT + AI_GROUNDED_SYNTHESIS
// ---------------------------------------------------------------------------
{
  const costingMachinery = await parseAccountingQuery(
    'On 01/10/2026, a GST-registered company purchased machinery costing S$8,000 plus 9% recoverable GST on credit.',
    null
  );
  assert.equal(costingMachinery.isComplete, true, 'machinery costing S$8,000 must complete');
  assertBalancedGroup(costingMachinery.directGroups[0], 'costing-machinery');
  assert.equal(costingMachinery.directGroups[0].eventDate, '01/10/2026');
  assert.equal(costingMachinery.directGroups[0].lines.find(l => l.accountCode === '1500')?.debit, 8000);
  assert.equal(costingMachinery.directGroups[0].lines.find(l => l.accountCode === '1190')?.debit, 720);
  assert.equal(costingMachinery.directGroups[0].lines.find(l => l.accountCode === '2010')?.credit, 8720);

  const boughtOfEquipment = await parseAccountingQuery(
    'On 01/10/2026, a GST-registered company bought S$8,000 of office equipment plus 9% recoverable GST on credit.',
    null
  );
  assert.equal(boughtOfEquipment.isComplete, true, 'bought S$8,000 of office equipment must complete');
  assertBalancedGroup(boughtOfEquipment.directGroups[0], 'bought-of-equipment');
  assert.equal(boughtOfEquipment.directGroups[0].eventDate, '01/10/2026');
  assert.equal(boughtOfEquipment.directGroups[0].lines.find(l => l.accountCode === '1500')?.debit, 8000);
  assert.equal(boughtOfEquipment.directGroups[0].lines.find(l => l.accountCode === '1190')?.debit, 720);
  assert.equal(boughtOfEquipment.directGroups[0].lines.find(l => l.accountCode === '2010')?.credit, 8720);

  // Offline structured rendering preserves bank-transfer narration on ASSET_PURCHASE_DISCOUNT
  const vanScenario = await parseAccountingQuery(
    'A GST-registered company purchased a commercial delivery van on 01/10/2026 for SGD 60,000 plus 9% GST paid by bank transfer.',
    null
  );
  const vanRendered = renderStructuredOfflineResponse(vanScenario, 'SFRS_I');
  assert.match(vanRendered.messageText, /via bank transfer/i,
    'renderStructuredOfflineResponse for ASSET_PURCHASE_DISCOUNT must include bank-transfer narration');

  // Mixed query AI_GROUNDED_SYNTHESIS preserves validated deterministic/conditional journal and bank narration in messageText
  const mixedVanQuery = 'A GST-registered company purchased a commercial delivery van on 01/10/2026 for SGD 60,000 plus 9% GST paid by bank transfer. Prepare the journal entry and confirm whether the input GST can be claimed under IRAS rules.';
  const mixedVanInterpretation = {
    schemaVersion: 2,
    jurisdiction: ['Singapore'],
    authorityCandidates: ['ACCOUNTING_STANDARDS', 'IRAS'],
    contextualAuthorities: [],
    domain: 'ACCOUNTING',
    population: 'COMPANY',
    primarySubject: 'Commercial delivery van purchase and input GST claimability',
    concepts: [
      { concept: 'Commercial delivery van purchase journal entry', role: 'PRIMARY' },
      { concept: 'Input GST claimability on commercial delivery van purchase', role: 'PRIMARY' }
    ],
    requestedOperation: 'PREPARE_JOURNAL',
    requiresUserSpecificFacts: true,
    factsExplicitlyProvided: [],
    confidence: 0.96,
    issues: [
      {
        subject: 'Commercial delivery van purchase journal entry',
        population: 'COMPANY',
        domain: 'ACCOUNTING',
        governingAuthorities: ['ACCOUNTING_STANDARDS'],
        contextualAuthorities: [],
        operation: 'PREPARE_JOURNAL',
        mappedTopicIds: [],
        evidenceRequirement: 'CASE_FACTS',
        confidence: 0.96
      },
      {
        subject: 'Input GST claimability on commercial delivery van purchase',
        population: 'COMPANY',
        domain: 'IRAS_GST',
        governingAuthorities: ['IRAS'],
        contextualAuthorities: [],
        operation: 'DETERMINE_TREATMENT',
        mappedTopicIds: ['iras-gst-input-tax'],
        evidenceRequirement: 'AUTHORITATIVE_SOURCE_AND_CASE_FACTS',
        confidence: 0.94
      }
    ]
  };
  await withMockedFetch(async (url, init) => {
    const req = JSON.parse(init?.body || '{}');
    const system = req.systemInstruction?.parts?.[0]?.text || '';
    const prompt = req.contents?.at(-1)?.parts?.map(p => p.text || '').join('\n') || '';
    const reply = obj => {
      const body = { candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }] };
      return url.includes(':streamGenerateContent')
        ? new Response(`data: ${JSON.stringify(body)}\n\n`, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
        : Response.json(body);
    };
    if (prompt.includes('Interpret this question:')) return reply(mixedVanInterpretation);
    if (system.startsWith('EVIDENCE_GROUNDED_SYNTHESIS')) {
      const packet = JSON.parse(prompt);
      const vanPassage = packet.evidencePassages.find(p => /motor vehicles \(e\.g\. lorry, van, motorcycle\)/i.test(p.completeAdmittedPassage));
      assert.ok(vanPassage, '6g synthesis packet must contain commercial motor-vehicle passage');
      return reply({
        claims: [
          {
            id: 'van-rule',
            kind: 'RULE',
            text: vanPassage.completeAdmittedPassage,
            supportIds: [vanPassage.id],
            factRefs: [],
            issueId: vanPassage.issueId
          }
        ]
      });
    }
    if (system.startsWith('EVIDENCE_GROUNDED_SUPPORT_VERIFICATION')) {
      const packet = JSON.parse(prompt);
      return reply({ verdicts: packet.claims.map(c => ({ claimId: c.claimId, support: 'SUPPORTED', claimType: 'RULE' })) });
    }
    return emptyGeminiResponse();
  }, async () => {
    const synthVanRes = await processAccountingQuery(
      mixedVanQuery,
      null,
      'SFRS_I',
      geminiProvider,
      'gemini-3.5-flash-lite',
      [{ id: 'mix-synth-1', sender: 'user', text: mixedVanQuery }],
      { journal: true, statutory: true }
    );
    assert.equal(synthVanRes.answerPath, 'AI_GROUNDED_SYNTHESIS');
    assert.equal(synthVanRes.scenarioState.directGroups.length, 1);
    assertBalancedGroup(synthVanRes.scenarioState.directGroups[0], '6g-synthesis-van');
    assert.match(
      synthVanRes.scenarioState.directGroups[0].lines.find(l => l.accountCode === '1010')?.lineExplanation || '',
      /bank transfer/i,
      'AI_GROUNDED_SYNTHESIS preserves bank transfer on l-bank-pay.lineExplanation'
    );
    assert.match(synthVanRes.messageText, /via bank transfer/i,
      'AI_GROUNDED_SYNTHESIS mixed response must preserve bank-transfer narration in messageText');
    assert.match(synthVanRes.messageText, /### Double-Entry Journal/,
      'AI_GROUNDED_SYNTHESIS mixed response must include the Double-Entry Journal section');
  });

  // 9a. Counterfactual: ambiguous GST price basis (no excl/incl cue) must fail closed with gstPriceBasis
  const ambiguousBasisMachinery = await parseAccountingQuery(
    'On 05/11/2026, a GST-registered company purchased machinery for S$8,000 on credit with 9% recoverable GST.',
    null
  );
  assert.equal(ambiguousBasisMachinery.isComplete, false, 'ambiguous GST price basis on machinery purchase must fail closed');
  assert.ok(
    ambiguousBasisMachinery.missingFields.some(f => f.fieldKey === 'gstPriceBasis'),
    'ambiguous GST price basis must report missingField gstPriceBasis'
  );
  assert.deepEqual(ambiguousBasisMachinery.directGroups, [], 'ambiguous GST price basis must emit no journal groups');

  // 9b. Full 6a-Unseen 3-turn lifecycle: costing machinery + PayNow partial + petty cash final settlement
  {
    const chatHistory = [];
    let currentScenario = null;
    let committedScenario = null;

    await withMockedFetch(async () => emptyGeminiResponse(), async () => {
      const u1 = 'On 05/11/2026, a GST-registered company purchased machinery costing S$8,000 plus 9% recoverable GST on credit.';
      chatHistory.push({ id: '6a-unseen-u1', sender: 'user', text: u1 });
      const r1 = await processAccountingQuery(u1, currentScenario, 'SFRS_I', geminiProvider, 'gemini-3.5-flash-lite', chatHistory, { journal: true, statutory: false });
      assert.equal(r1.scenarioState.isComplete, true, '6a-Unseen turn 1 must complete');
      assert.equal(r1.scenarioState.directGroups.length, 1);
      assertBalancedGroup(r1.scenarioState.directGroups[0], '6a-unseen-1');
      assert.equal(r1.scenarioState.directGroups[0].eventDate, '05/11/2026');
      assert.equal(r1.scenarioState.directGroups[0].lines.find(l => l.accountCode === '1500')?.debit, 8000);
      assert.equal(r1.scenarioState.directGroups[0].lines.find(l => l.accountCode === '1190')?.debit, 720);
      assert.equal(r1.scenarioState.directGroups[0].lines.find(l => l.accountCode === '2010')?.credit, 8720);
      committedScenario = updateCommittedJournalScenario(committedScenario, r1.scenarioState, 'SFRS_I');
      currentScenario = committedScenario;
      chatHistory.push({ id: '6a-unseen-a1', sender: 'assistant', text: r1.messageText });

      const u2 = 'On 10/11/2026, paid S$3,000 towards the machinery via PayNow.';
      chatHistory.push({ id: '6a-unseen-u2', sender: 'user', text: u2 });
      const r2 = await processAccountingQuery(u2, currentScenario, 'SFRS_I', geminiProvider, 'gemini-3.5-flash-lite', chatHistory, { journal: true, statutory: false });
      assert.equal(r2.scenarioState.isComplete, true, '6a-Unseen turn 2 must complete');
      assert.equal(r2.scenarioState.directGroups.length, 2);
      assertBalancedGroup(r2.scenarioState.directGroups[1], '6a-unseen-2');
      assert.equal(r2.scenarioState.directGroups[1].eventDate, '10/11/2026');
      assert.equal(r2.scenarioState.directGroups[1].lines.find(l => l.accountCode === '2010')?.debit, 3000);
      const t2Bank = r2.scenarioState.directGroups[1].lines.find(l => l.accountCode === '1010');
      assert.equal(t2Bank?.accountName, 'Cash at Bank');
      assert.equal(t2Bank?.credit, 3000);
      assert.match(t2Bank?.lineExplanation || '', /\bPayNow\b/);
      assert.match(r2.messageText, /\bPayNow\b/);
      assert.equal(r2.scenarioState.keyParameters?.find(p => p.label === 'Remaining Trade Payables')?.value, 'SGD 5,720');
      committedScenario = updateCommittedJournalScenario(committedScenario, r2.scenarioState, 'SFRS_I');
      currentScenario = committedScenario;
      chatHistory.push({ id: '6a-unseen-a2', sender: 'assistant', text: r2.messageText });

      const u3 = 'On 20/11/2026, paid the remaining S$5,720 from petty cash.';
      chatHistory.push({ id: '6a-unseen-u3', sender: 'user', text: u3 });
      const r3 = await processAccountingQuery(u3, currentScenario, 'SFRS_I', geminiProvider, 'gemini-3.5-flash-lite', chatHistory, { journal: true, statutory: false });
      assert.equal(r3.scenarioState.isComplete, true, '6a-Unseen turn 3 must complete');
      assert.equal(r3.scenarioState.directGroups.length, 3);
      assertBalancedGroup(r3.scenarioState.directGroups[2], '6a-unseen-3');
      assert.equal(r3.scenarioState.directGroups[2].eventDate, '20/11/2026');
      assert.equal(r3.scenarioState.directGroups[2].lines.find(l => l.accountCode === '2010')?.debit, 5720);
      const t3Cash = r3.scenarioState.directGroups[2].lines.find(l => l.accountCode === '1000');
      assert.equal(t3Cash?.accountName, 'Cash on Hand');
      assert.equal(t3Cash?.credit, 5720);
      assert.equal(r3.scenarioState.directGroups[1].lines.find(l => l.accountCode === '1010')?.credit, 3000);
      assert.match(r3.scenarioState.directGroups[1].lines.find(l => l.accountCode === '1010')?.lineExplanation || '', /\bPayNow\b/);
      assert.equal(r3.scenarioState.keyParameters?.find(p => p.label === 'Remaining Trade Payables')?.value, 'SGD 0');
    });
  }

  // 9c. 6g fallback simulation (invalid/withheld synthesis claims -> AI_GROUNDED_SYNTHESIS_FALLBACK):
  //     l-bank-pay.lineExplanation AND messageText STILL preserve bank transfer while statutory evidence fallback renders
  await withMockedFetch(async (url, init) => {
    const req = JSON.parse(init?.body || '{}');
    const system = req.systemInstruction?.parts?.[0]?.text || '';
    const prompt = req.contents?.at(-1)?.parts?.map(p => p.text || '').join('\n') || '';
    const reply = obj => {
      const body = { candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }] };
      return url.includes(':streamGenerateContent')
        ? new Response(`data: ${JSON.stringify(body)}\n\n`, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
        : Response.json(body);
    };
    if (prompt.includes('Interpret this question:')) return reply(mixedVanInterpretation);
    if (system.startsWith('EVIDENCE_GROUNDED_SYNTHESIS')) {
      const packet = JSON.parse(prompt);
      const vanPassage = packet.evidencePassages.find(p => /motor vehicles \(e\.g\. lorry, van, motorcycle\)/i.test(p.completeAdmittedPassage));
      assert.ok(vanPassage, '6g fallback simulation packet must contain commercial motor-vehicle passage');
      return reply({
        claims: [
          {
            id: 'withheld-fabricated-claim',
            kind: 'RULE',
            text: 'The company must file GST Form F5 by 30 June 2025 under fictional Widgets Code.',
            supportIds: [vanPassage.id],
            factRefs: [],
            issueId: vanPassage.issueId
          }
        ]
      });
    }
    if (system.startsWith('EVIDENCE_GROUNDED_SUPPORT_VERIFICATION')) {
      const packet = JSON.parse(prompt);
      return reply({ verdicts: packet.claims.map(c => ({ claimId: c.claimId, support: 'UNSUPPORTED', claimType: 'RULE' })) });
    }
    return emptyGeminiResponse();
  }, async () => {
    const fallbackVanRes = await processAccountingQuery(
      mixedVanQuery,
      null,
      'SFRS_I',
      geminiProvider,
      'gemini-3.5-flash-lite',
      [{ id: 'mix-fallback-1', sender: 'user', text: mixedVanQuery }],
      { journal: true, statutory: true }
    );
    assert.equal(fallbackVanRes.answerPath, 'AI_GROUNDED_SYNTHESIS_FALLBACK');
    assert.equal(fallbackVanRes.displayFullAnswer, true);
    assert.equal(fallbackVanRes.scenarioState.directGroups.length, 1);
    assertBalancedGroup(fallbackVanRes.scenarioState.directGroups[0], '6g-fallback-van');
    const bankPayLine = fallbackVanRes.scenarioState.directGroups[0].lines.find(l => l.id === 'l-bank-pay' || l.accountCode === '1010');
    assert.ok(bankPayLine, '6g fallback must retain bank payment line');
    assert.equal(bankPayLine.lineExplanation, '',
      'non-deterministic fallback group strips lineExplanation per pipeline safety invariant');
    assert.match(fallbackVanRes.messageText, /bank transfer/i,
      '6g fallback messageText must preserve bank transfer');
    assert.match(fallbackVanRes.messageText, /### Double-Entry Journal/,
      '6g fallback messageText must include Double-Entry Journal summary');
    assert.match(fallbackVanRes.messageText, /Statutory Compliance|IRAS|motor vehicles|Regulation 27/i,
      '6g fallback messageText must still render statutory evidence fallback');
    assert.doesNotMatch(fallbackVanRes.messageText, /Widgets Code|30 June 2025/,
      '6g fallback must not retain withheld synthesis claim');
  });
}

console.log('PASS | Phase 6A bookkeeping lifecycle, Reg 27, multi-turn boundary, and timeout survival passed');

// Replay a synthetic director-funded policy through the default chat path.
// Test both a multipart final SSE event and a mid-stream provider failure.
{
  const query = 'Boss used his own card for SGD 12000 of company insurance covering the next twelve months. We owe him the full amount. Show the journal entries including monthly recognition.';
  const issue = {
    subject: 'prepaid insurance journal entries', population: 'COMPANY', domain: 'ACCOUNTING',
    governingAuthorities: ['ACCOUNTING_STANDARDS'], contextualAuthorities: [],
    operation: 'PREPARE_JOURNAL', mappedTopicIds: [], evidenceRequirement: 'CASE_FACTS', confidence: 0.95
  };
  const plan = {
    schemaVersion: 2, jurisdiction: ['Singapore'], authorityCandidates: issue.governingAuthorities,
    contextualAuthorities: [], domain: issue.domain, population: issue.population,
    primarySubject: issue.subject, concepts: [{ concept: 'prepaid expense', role: 'PRIMARY' }],
    requestedOperation: issue.operation, factsExplicitlyProvided: ['SGD 12000'], confidence: 0.95, issues: [issue]
  };
  const facts = {
    reportingEntity: { type: 'company' }, counterparty: { role: 'director' },
    transactionType: 'director_expense_settlement', subject: 'Prepaid insurance',
    instrument: 'accounts_payable', ownershipContext: 'not_applicable',
    paymentStatus: 'unpaid', amount: 12000, currency: { value: 'SGD', source: 'explicit', confidence: 1 },
    jurisdiction: 'SG', factsMissing: [], assumptions: [], confidence: 0.95
  };
  const decision = {
    transactionNature: 'Director payment of company prepaid insurance',
    treatment: 'Recognise a prepaid insurance asset and a liability due to the director.',
    requiredAccounts: [
      { accountName: 'Prepaid Insurance', category: 'ASSET', debitCredit: 'DEBIT' },
      { accountName: 'Amount Due to Director', category: 'LIABILITY', debitCredit: 'CREDIT' }
    ], missingFacts: [], assumptions: [], citations: []
  };
  const body = (...texts) => ({ candidates: [{ content: { parts: texts.map(text => ({text})) } }] });
  for (const interrupted of [false, true]) {
    const extraTaxIssue = {
      ...issue, subject: 'insurance expense tax deductibility', domain: 'IRAS_INCOME_TAX',
      governingAuthorities: ['IRAS'], operation: 'DETERMINE_TREATMENT',
      evidenceRequirement: 'AUTHORITATIVE_SOURCE_AND_CASE_FACTS'
    };
    const answers = [interrupted ? {
      ...plan, authorityCandidates: ['ACCOUNTING_STANDARDS', 'IRAS'], issues: [issue, extraTaxIssue]
    } : plan, facts];
    let recovered = false;
    await withMockedFetch(async url => {
      if (answers.length) return Response.json(body(JSON.stringify(answers.shift())));
      const text = JSON.stringify(decision);
      if (url.includes(':streamGenerateContent')) {
        const end = interrupted ? { error: { code: 503 } } : body(text.slice(5, 20), text.slice(20));
        return new Response(`data: ${JSON.stringify(body(text.slice(0, 5)))}\n\ndata: ${JSON.stringify(end)}`);
      }
      recovered = true;
      return Response.json(body(text));
    }, async () => {
      const result = await processAccountingQuery(interrupted ? query + ' No GST.' : query, null, 'SFRS_I', geminiProvider);
      assert.equal(recovered, interrupted);
      assert.match(result.messageText, /SGD 1,000\.00/);
      assert.deepEqual(result.scenarioState.directGroups.map(g => g.lines.map(l => [l.accountName, l.debit, l.credit])),
        [[['Prepaid Insurance', 12000, 0], ['Amount Due to Director', 0, 12000]]]);
    });
  }
}

{
  const { monthlyPrepaymentExample } = await import('../../src/engine/basicTransactions.ts');
  const group = {isBalanced: true, lines: [
    {accountName: 'Prepaid Insurance', category: 'ASSET', debit: 12000, credit: 0},
    {accountName: 'Bank', category: 'ASSET', debit: 0, credit: 12000}
  ]};
  assert.match(monthlyPrepaymentExample('SGD 12,000 insurance for 6 months, monthly recognition', group), /SGD 2,000\.00/);
  for (const input of [
    'USD 12,000 insurance for 6 months, monthly recognition',
    'SGD 12,000 insurance for 7 months, monthly recognition',
    'SGD 12,000 insurance for 6 months and SGD 500 deposit, monthly recognition',
    'SGD 12,000 insurance, monthly recognition',
    'SGD 1,200 insurance for 6 months, monthly recognition'
  ]) assert.equal(monthlyPrepaymentExample(input, group), undefined, input);
}
