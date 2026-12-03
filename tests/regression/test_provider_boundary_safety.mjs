import assert from 'node:assert/strict';
import {
  MAX_STRUCTURED_LLM_INPUT_CHARS,
  executeStructuredLlmCall,
  toSafeProviderError
} from '../../src/services/aiTransport.ts';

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

runProviderBoundarySafetyTests().catch(error => {
  console.error('PROVIDER BOUNDARY SAFETY FAILED');
  console.error(error);
  process.exit(1);
});
