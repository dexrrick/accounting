import assert from 'node:assert/strict';
import {
  MAX_STRUCTURED_LLM_INPUT_CHARS,
  executeStructuredLlmCall,
  toSafeProviderError
} from '../../src/services/aiTransport.ts';
import { callAzureOpenAI, callStandardOpenAI } from '../../src/services/azureOpenAiService.ts';
import { callGeminiAPI } from '../../src/services/geminiService.ts';
import { defaultTransactionUnderstandingService } from '../../src/services/transactionUnderstandingService.ts';
import { classifyQuestion } from '../../src/classification/questionClassifier.ts';
import { extractAccountingContext } from '../../src/services/conversationAccountingState.ts';

async function runProviderBoundarySafetyTests() {
  const secret = 'sk-should-never-appear-in-user-visible-errors';
  const safeError = toSafeProviderError('OpenAI', 429);
  assert.match(safeError.message, /OpenAI request failed with HTTP 429/);
  assert.doesNotMatch(safeError.message, /secret|response body/i);

  await assert.rejects(
    () => executeStructuredLlmCall('x'.repeat(MAX_STRUCTURED_LLM_INPUT_CHARS), 'system', secret),
    /character safety limit/
  );

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(`provider echoed ${secret}`, { status: 401 });
  try {
    await assert.rejects(
      () => executeStructuredLlmCall('hello', 'system', secret),
      error => {
        assert.match(error.message, /Gemini API request failed with HTTP 401/);
        assert.doesNotMatch(error.message, new RegExp(secret));
        return true;
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  const chatUsage = {
    prompt_tokens: 100, completion_tokens: 10,
    prompt_tokens_details: { cached_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 3 }
  };
  const geminiReply = {
    candidates: [{ content: { parts: [{ text: '{}' }] } }],
    usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10, cachedContentTokenCount: 0, thoughtsTokenCount: 3 }
  };
  const chatReply = { choices: [{ message: { content: '{}' } }], usage: chatUsage };
  const requests = [
    ['gemini', secret, geminiReply],
    ['openai', { activeProvider: 'openai', openai: { apiKey: secret } }, chatReply],
    ['azure', { activeProvider: 'azure', azure: { apiKey: secret, endpoint: 'test-azure' } }, chatReply]
  ];
  try {
    for (const [provider, config, reply] of requests) {
      let calls = 0;
      const observed = [];
      globalThis.fetch = async () => {
        calls++;
        return Response.json(reply);
      };
      const result = await executeStructuredLlmCall('hello', 'system', config, {
        onUsage: async usage => {
          observed.push(usage);
          throw new Error('Observer rejection');
        }
      });
      assert.equal(result, '{}');
      assert.equal(calls, 1);
      assert.deepEqual(observed, [{ provider, inputTokens: 100, outputTokens: 10, cachedInputTokens: 0, thinkingTokens: 3 }]);
    }
    globalThis.fetch = async () => Response.json({ ...geminiReply, usageMetadata: {
      promptTokenCount: '100', candidatesTokenCount: -1, cachedContentTokenCount: 1.5, thoughtsTokenCount: null
    } });
    let observed = false;
    await executeStructuredLlmCall('hello', 'system', secret, { onUsage: () => { observed = true; } });
    assert.equal(observed, false);
  } finally {
    globalThis.fetch = originalFetch;
  }

  console.log('PASS | Provider boundary safety: input limit and response-body redaction');
}

async function runAccountingGuardrailParityTests() {
  const query = 'Prepare the journal for SGD 100.';
  const context = {
    classification: classifyQuestion(query),
    userFacts: [], missingFacts: [], assumptions: [], primaryEvidence: [],
    officialGuidance: [], curatedSummaries: [], applicationRules: []
  };
  const understanding = defaultTransactionUnderstandingService.understandTransactionSync(query);
  const expense = { accountName: 'Stationery Expense', category: 'EXPENSE', debit: 100 };
  const cashCredit = { accountName: 'Cash at Bank', category: 'ASSET', credit: 100 };
  const equity = { accountName: 'Share Capital', category: 'EQUITY', credit: 100 };
  const cases = [
    {
      code: 'OWN_EQUITY_ASSET_PROHIBITED', facts: { ownershipContext: 'own_equity' },
      lines: [{ accountName: 'FVTPL Shares Investment', category: 'ASSET', debit: 100 }, cashCredit]
    },
    {
      code: 'SEMANTIC_FACT_CONTRADICTION', compact: true, facts: { ownershipContext: 'own_equity', paymentStatus: 'unpaid' },
      lines: [{ accountName: 'Cash at Bank', category: 'ASSET', debit: 100 }, equity]
    },
    {
      code: 'UNJUSTIFIED_FX_CALCULATION', facts: { currency: { value: null, source: 'unknown' } },
      lines: [{ ...expense, foreignCurrency: 'USD' }, cashCredit]
    },
    {
      code: 'FUNCTIONAL_CURRENCY_FX_PROHIBITED', facts: { currency: { value: 'SGD', source: 'explicit' } },
      lines: [{ ...expense, foreignCurrency: 'USD' }, cashCredit]
    },
    { facts: {}, lines: [expense, cashCredit] }
  ];
  const apiKey = 'offline-test-api-key';
  const priorGroup = {
    id: 'confirmed-prior', title: 'Confirmed stationery purchase', eventDate: '01/10/2026',
    lines: [{ ...expense, credit: 0 }, { ...cashCredit, debit: 0 }],
    totalDebit: 100, totalCredit: 100, isBalanced: true, authorityStatus: 'DETERMINISTIC'
  };
  const confirmedPrior = {
    scenarioType: 'BASIC_BOOKKEEPING', transactionTitle: priorGroup.title, rawQuery: 'Paid SGD 100 for stationery.',
    functionalCurrency: 'SGD', transactionCurrency: 'SGD', isComplete: true, missingFields: [],
    committedDirectGroups: [priorGroup]
  };
  confirmedPrior.actualEvents = extractAccountingContext(confirmedPrior).actualEvents;
  const providers = [
    ['Gemini', (grounded, prior = null) => callGeminiAPI(query, prior, 'SFRS_I', apiKey, undefined, [], grounded)],
    ['OpenAI', (grounded, prior = null) => callStandardOpenAI(query, prior, 'SFRS_I', { apiKey }, [], grounded)],
    ['Azure OpenAI', (grounded, prior = null) => callAzureOpenAI(query, prior, 'SFRS_I',
      { apiKey, endpoint: 'test-azure', deploymentName: 'test-model' }, [], grounded)]
  ];
  const originalFetch = globalThis.fetch;
  try {
    for (const { code, compact, facts, lines } of cases) {
      const reply = JSON.stringify({
        messageText: 'Proposed journal.',
        ...(compact ? { requiredAccounts: [] } : {}),
        directGroups: [{ title: 'Provider proposal', eventDate: '01/11/2026', lines }]
      });
      let providerCalls = 0;
      globalThis.fetch = async input => {
        providerCalls++;
        if (String(input).includes(':streamGenerateContent')) {
          return new Response(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: reply }] } }] })}\n\n`);
        }
        return Response.json({ choices: [{ message: { content: reply } }] });
      };
      const grounded = { ...context, semanticUnderstanding: { ...understanding, ...facts } };
      for (const [provider, call] of providers) {
        const result = await call(grounded);
        if (code) {
          assert.match(result.messageText, /AI-Proposed Journal Rejected/, provider);
          assert.deepEqual(result.scenarioState.directGroups, [], provider);
          assert.deepEqual(result.scenarioState.committedDirectGroups, [], provider);
          assert.deepEqual(extractAccountingContext(result.scenarioState).actualEvents, [], provider);
          assert.equal(result.scenarioState.amount, undefined, provider);
          assert.ok(result.scenarioState.missingFields.some(field => field.fieldKey === `guardrail-${code}`), provider);
        } else {
          assert.equal(result.scenarioState.directGroups.length, 1, provider);
          assert.doesNotMatch(result.messageText, /AI-Proposed Journal Rejected/, provider);
        }
        if (compact) {
          const rejectedWithPrior = await call(grounded, confirmedPrior);
          assert.deepEqual(rejectedWithPrior.scenarioState.directGroups, [], provider);
          assert.deepEqual(rejectedWithPrior.scenarioState.committedDirectGroups, [priorGroup], provider);
          assert.deepEqual(extractAccountingContext(rejectedWithPrior.scenarioState).actualEvents, confirmedPrior.actualEvents, provider);
          assert.equal(rejectedWithPrior.scenarioState.isComplete, false, provider);
        }
      }
      assert.equal(providerCalls, providers.length * (compact ? 2 : 1));
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
  console.log('PASS | Accounting guardrail parity across Gemini, OpenAI, and Azure OpenAI');
}

runProviderBoundarySafetyTests().then(runAccountingGuardrailParityTests).catch(error => {
  console.error('PROVIDER BOUNDARY SAFETY FAILED');
  console.error(error);
  process.exit(1);
});
