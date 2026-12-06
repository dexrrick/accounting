import assert from 'node:assert/strict';
import { ACCEPTED_IMAGE_TYPES, extractBase64Data, MAX_IMAGE_FILE_SIZE, validateImageFile } from '../../src/utils/imageUtils.ts';
import { buildJournalGroupsFromImageEvidence, buildTransactionGroupsFromImageEvidence, callGeminiAPI, createGeminiImageParts, extractEventSequenceWithGemini, extractImageEvidenceWithGemini, flattenImageEvidence, getMaterialImageUncertainties, processAccountingQuery, supportsGeminiVision } from '../../src/services/geminiService.ts';
import { buildGroundedReasoningContext } from '../../src/services/groundingContextBuilder.ts';
import { RequestProfiler } from '../../src/services/telemetry.ts';
import { invoiceVisionResponse } from '../fixtures/visionEvidenceFixtures.mjs';
import { compileFeedbackReport } from '../../src/services/feedback.ts';

console.log('=== RUNNING VISION ATTACHMENT SUITE ===\n');

assert.deepEqual(ACCEPTED_IMAGE_TYPES, ['image/png', 'image/jpeg', 'image/webp']);
assert.equal(extractBase64Data('data:image/png;base64,aGVsbG8='), 'aGVsbG8=');
assert.equal(extractBase64Data('plain-base64'), 'plain-base64');
assert.equal(validateImageFile({ type: 'image/png', size: MAX_IMAGE_FILE_SIZE } ), null);
assert.match(validateImageFile({ type: 'application/pdf', size: 1 }), /not supported/i);
assert.match(validateImageFile({ type: 'image/jpeg', size: MAX_IMAGE_FILE_SIZE + 1 }), /10 MB/i);
assert.equal(supportsGeminiVision('gemini-3.5-flash-lite'), true);
assert.equal(supportsGeminiVision('gpt-4o'), false);
assert.deepEqual(createGeminiImageParts([{ id: 'img-1', fileName: 'invoice.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,c2FmZQ==', size: 4 }]), [{ inlineData: { mimeType: 'image/png', data: 'c2FmZQ==' } }]);
assert.deepEqual(flattenImageEvidence([{ imageId: 'img-1', documentType: 'supplier_invoice', fields: [{ source: 'image', field: 'total', value: 10900, confidence: 0.97 }] }]), [{ source: 'image', imageId: 'img-1', field: 'total', value: 10900, confidence: 0.97 }]);
assert.equal(getMaterialImageUncertainties([{ imageId: 'img-1', fields: [{ source: 'image', field: 'total', value: 18650, confidence: 0.6 }, { source: 'image', field: 'supplier', value: 'ABC', confidence: 0.6 }] }]).length, 1);
assert.equal(getMaterialImageUncertainties([{ imageId: 'img-1', fields: [{ source: 'image', field: 'total', value: 18650 }] }]).length, 0, 'missing confidence is not a model uncertainty signal');
const extractedJournal = buildJournalGroupsFromImageEvidence([{ imageId: 'img-1', fields: [], journalLines: [{ accountName: 'Inventory', accountCode: 'GL 130', debit: 1000 }, { accountName: 'Cash', accountCode: 'GL 100', credit: 200 }, { accountName: 'Accounts payable', accountCode: 'GL 200', credit: 800 }] }]);
assert.equal(extractedJournal[0].isBalanced, true);
assert.equal(extractedJournal[0].totalDebit, 1000);
assert.equal(extractedJournal[0].totalCredit, 1000);
const extractedTransaction = buildTransactionGroupsFromImageEvidence([{ imageId: 'img-2', fields: [{ source: 'image', field: 'transactionType', value: 'equipment_purchase' }, { source: 'image', field: 'assetName', value: 'Office Equipment' }, { source: 'image', field: 'totalAmount', value: 1200 }, { source: 'image', field: 'immediatePayment', value: 400 }, { source: 'image', field: 'remainingPayable', value: 800 }] }]);
assert.equal(extractedTransaction[0].isBalanced, true);
assert.deepEqual(extractedTransaction[0].lines.map((line) => [line.accountName, line.debit, line.credit]), [['Office Equipment', 1200, 0], ['Cash / Bank', 0, 400], ['Accounts Payable', 0, 800]]);

const originalFetch = globalThis.fetch;
globalThis.fetch = async () => ({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(invoiceVisionResponse) }] } }] }) });
const extracted = await extractImageEvidenceWithGemini('test-key', 'gemini-3.5-flash-lite', [{ id: 'img-1', fileName: 'invoice.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,c2FmZQ==', size: 4 }]);
globalThis.fetch = originalFetch;
assert.equal(extracted[0].imageId, 'img-1');
assert.equal(extracted[0].fields.find((field) => field.field === 'total')?.value, 10900);

const query = 'Prepare the journal for SGD 55 of stationery paid in cash.';
const context = await buildGroundedReasoningContext(query);
const profiler = new RequestProfiler(query);
const usageMetadata = { promptTokenCount: 80, candidatesTokenCount: 12, cachedContentTokenCount: 30, thoughtsTokenCount: 4 };
const candidate = value => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(value) }] } }] });
const image = { id: 'img-1', fileName: 'invoice.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,c2FmZQ==', size: 4 };
const requestedCalls = [];
globalThis.fetch = async (url, init) => {
  const prompt = JSON.parse(init.body).contents[0].parts[0].text;
  if (prompt.startsWith('Extract chronological accounting EVENT FACTS')) {
    requestedCalls.push('event_extraction');
    return Response.json({ ...candidate({ events: [] }), usageMetadata });
  }
  if (prompt.startsWith('Extract only visible document evidence')) {
    requestedCalls.push('image_extraction');
    return Response.json({ ...candidate(invoiceVisionResponse), usageMetadata });
  }
  assert.match(String(url), /streamGenerateContent/);
  requestedCalls.push('accounting_response');
  return new Response([
    `data: ${JSON.stringify({ ...candidate({}), usageMetadata: { promptTokenCount: 80, cachedContentTokenCount: 30 } })}\n\n`,
    `data: ${JSON.stringify({ usageMetadata: { candidatesTokenCount: 12, thoughtsTokenCount: 4 } })}`
  ].join(''));
};
try {
  await extractEventSequenceWithGemini(query, 'test-key', 'gemini-3.5-flash-lite', undefined, profiler.usageObserver('event_extraction'));
  const response = await callGeminiAPI(query, null, 'SFRS_I', 'test-key', 'gemini-3.5-flash-lite',
    [], context, null, profiler, [image]);
  assert.equal(response.scenarioState.imageEvidence[0].imageId, 'img-1');
  assert.deepEqual(requestedCalls, ['event_extraction', 'image_extraction', 'accounting_response']);
  assert.deepEqual(profiler.generateReport().llm_usage, requestedCalls.map(stage => ({
    stage, provider: 'gemini', inputTokens: 80, outputTokens: 12, cachedInputTokens: 30, thinkingTokens: 4
  })));
} finally {
  globalThis.fetch = originalFetch;
}

try {
  const provider = { activeProvider: 'gemini', gemini: { apiKey: 'test-key-long-enough', model: 'gemini-3.5-flash-lite' } };
  for (const text of ['', 'The attached equipment invoice was paid SGD 1,200 by bank transfer.']) {
    const stages = [];
    globalThis.fetch = async (_url, init) => {
      const prompt = JSON.parse(init.body).contents?.at(-1)?.parts?.[0]?.text || '';
      if (prompt.startsWith('Extract only visible document evidence')) {
        stages.push('image_extraction');
        return Response.json(candidate(invoiceVisionResponse));
      }
      if (prompt.includes('Analyze the following commercial query and extract structured economic facts:')) {
        stages.push('transaction_understanding');
        return Response.json(candidate({}));
      }
      if (prompt.includes('Interpret this question:')) return Response.json(candidate({}));
      return new Response(`data: ${JSON.stringify(candidate({}))}\n\n`);
    };
    const response = await processAccountingQuery(text, null, 'SFRS_I', provider, undefined,
      [{ id: 'attached', sender: 'user', text, images: [image] }]);
    assert.equal(stages.includes('transaction_understanding'), Boolean(text), 'text inference is only useful with user text');
    assert.ok(stages.includes('image_extraction'));
    assert.equal(response.scenarioState.imageEvidence?.[0]?.imageId, image.id);
  }
} finally {
  globalThis.fetch = originalFetch;
}

try {
  for (const status of [400, 401, 403, 404, 413, 429, 500, 502, 503, 504]) {
    const calls = [];
    globalThis.fetch = async input => {
      calls.push(String(input));
      return calls.length === 1
        ? new Response('private upstream error', { status })
        : Response.json(candidate({}));
    };
    const request = callGeminiAPI(query, null, 'SFRS_I', 'test-key', 'gemini-3.5-flash-lite',
      [], context, null, new RequestProfiler(query));
    if (status < 500) {
      await assert.rejects(request, error => {
        assert.match(error.message, new RegExp(`HTTP ${status}`));
        assert.doesNotMatch(error.message, /private upstream error/);
        return true;
      });
      assert.equal(calls.length, 1);
    } else {
      await request;
      assert.equal(calls.length, 2);
      assert.match(calls[1], /:generateContent$/);
    }
    assert.match(calls[0], /:streamGenerateContent/);
  }

  let imageProviderCalls = 0;
  globalThis.fetch = async () => {
    imageProviderCalls++;
    throw new Error('Unsupported image requests must stop before fetching');
  };
  for (const activeProvider of ['azure', 'openai', 'offline']) {
    const attachmentQuery = 'Please check the attached invoice for SGD 5,000.';
    const response = await processAccountingQuery(attachmentQuery, null, 'SFRS_I', {
      activeProvider,
      azure: { endpoint: 'test-azure', apiKey: 'offline-test-key' },
      openai: { apiKey: 'offline-test-key' }
    }, undefined, [{ id: 'attached', sender: 'user', text: attachmentQuery, images: [image] }]);
    assert.match(response.messageText, /Select a Gemini model/);
    assert.equal(response.providerStatus, 'NOT_ATTEMPTED');
    assert.equal(response.imageAnalysisFailed, true);
    assert.deepEqual(response.scenarioState.directGroups, []);
  }
  assert.equal(imageProviderCalls, 0);
  const historicalAttachment = await processAccountingQuery('What does amortisation mean?', null, 'SFRS_I', {
    activeProvider: 'offline'
  }, undefined, [{ id: 'historical', sender: 'user', text: 'Read the previous invoice', images: [image] }]);
  assert.doesNotMatch(historicalAttachment.messageText, /Image analysis unavailable/);
  const repeatedQuestion = 'New scenario: what does amortisation mean?';
  const olderMatchingAttachment = await processAccountingQuery(repeatedQuestion, null, 'SFRS_I', {
    activeProvider: 'offline'
  }, undefined, [
    { id: 'earlier', sender: 'user', text: repeatedQuestion, images: [image] },
    { id: 'latest', sender: 'user', text: 'Thanks for checking that.' }
  ]);
  assert.doesNotMatch(olderMatchingAttachment.messageText, /Image analysis unavailable/);
} finally {
  globalThis.fetch = originalFetch;
}

globalThis.window = { location: { href: 'https://example.test' } };
const feedback = compileFeedbackReport({
  description: 'Vision request failed', messages: [{ id: 'u1', sender: 'user', timestamp: '15/09/2026', text: 'Check this invoice', images: [{ id: 'img-1', fileName: 'invoice.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,private-image-content', size: 4 }] }], scenario: null,
  providerSettings: { activeProvider: 'gemini', gemini: { apiKey: 'key', model: 'gemini-3.5-flash-lite' }, azure: { endpoint: '', apiKey: '', deploymentName: '', apiVersion: '' }, openai: { apiKey: '', model: '' } }, theme: 'light', fontSize: 'large', outputPreference: { journal: false, statutory: false }
});
assert.deepEqual(feedback.attachments, { imagesAttached: 1, imageTypes: ['image/png'] });
assert.equal(JSON.stringify(feedback).includes('private-image-content'), false);

const unbalancedJournal = await processAccountingQuery('show me double entry', {
  scenarioType: 'UNIVERSAL', rawQuery: 'test', transactionTitle: 'Pending valuation', functionalCurrency: 'SGD', transactionCurrency: 'SGD',
  directGroups: [{ id: 'pending', title: 'Pending valuation', eventDate: '15/09/2026', summary: '', lines: [], totalDebit: 0, totalCredit: 0, isBalanced: false, citations: [], rationalePoints: [] }],
  isComplete: false, missingFields: []
}, 'SFRS_I');
assert.match(unbalancedJournal.messageText, /No Double Entry Available Yet/);

console.log('✓ MIME validation and base64 extraction passed.');
