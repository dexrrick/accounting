import assert from 'node:assert/strict';
import {
  SEMANTIC_AUTHORITY_VALUES,
  SEMANTIC_CONCEPT_KEYS,
  SEMANTIC_CONCEPT_ROLE_VALUES,
  SEMANTIC_DOMAIN_VALUES,
  SEMANTIC_EVIDENCE_REQUIREMENT_VALUES,
  SEMANTIC_ISSUE_KEYS,
  SEMANTIC_OPERATION_VALUES,
  SEMANTIC_POPULATION_VALUES,
  SEMANTIC_QUESTION_MIN_CONFIDENCE,
  SEMANTIC_QUESTION_SCHEMA_VERSION,
  SEMANTIC_QUESTION_TIMEOUT_MS,
  SEMANTIC_QUESTION_V2_RESPONSE_JSON_SCHEMA,
  SEMANTIC_V2_INTERPRETATION_KEYS,
  SEMANTIC_V2_WIRE_LIMITS,
  interpretSemanticQuestion,
  validateSemanticQuestionInterpretation
} from '../../src/services/semanticQuestionUnderstanding.ts';
import { executeStructuredLlmCall, getOpenAICompatibleRouting } from '../../src/services/aiTransport.ts';
import { callStandardOpenAI } from '../../src/services/azureOpenAiService.ts';
import { classifyQuestion } from '../../src/classification/questionClassifier.ts';
import { diagnoseSemanticContract } from '../evaluation/singapore/semantic-contract-diagnosis.mjs';

const issue = {
  subject: 'general accounting recognition',
  population: 'UNKNOWN',
  domain: 'ACCOUNTING',
  governingAuthorities: ['ACCOUNTING_STANDARDS'],
  contextualAuthorities: [],
  operation: 'EXPLAIN_RULE',
  mappedTopicIds: [],
  evidenceRequirement: 'AUTHORITATIVE_SOURCE',
  confidence: 0.91
};
const valid = {
  schemaVersion: SEMANTIC_QUESTION_SCHEMA_VERSION,
  jurisdiction: ['Singapore'],
  authorityCandidates: ['ACCOUNTING_STANDARDS'],
  contextualAuthorities: [],
  domain: 'ACCOUNTING',
  population: 'UNKNOWN',
  primarySubject: 'general accounting recognition',
  concepts: [{ concept: 'recognition principles', role: 'PRIMARY' }],
  requestedOperation: 'EXPLAIN_RULE',
  requiresUserSpecificFacts: false,
  factsExplicitlyProvided: [],
  confidence: 0.91,
  issues: [issue]
};
const schema = SEMANTIC_QUESTION_V2_RESPONSE_JSON_SCHEMA;
const issueSchema = schema.properties.issues.items;
const conceptSchema = schema.properties.concepts.items;

assert.equal(validateSemanticQuestionInterpretation(valid)?.calculationRequested, false);
assert.equal(diagnoseSemanticContract(valid).rejectionCode, 'NONE', 'diagnostics accept the same shared V2 contract');
assert.deepEqual(schema.required, [...SEMANTIC_V2_INTERPRETATION_KEYS]);
assert.deepEqual(Object.keys(schema.properties), [...SEMANTIC_V2_INTERPRETATION_KEYS]);
assert.equal(schema.type, 'object');
assert.equal(schema.additionalProperties, false);
assert.equal(schema.properties.schemaVersion.type, 'integer');
assert.deepEqual(schema.properties.schemaVersion.enum, [SEMANTIC_QUESTION_SCHEMA_VERSION]);
assert.deepEqual(schema.properties.domain.enum, [...SEMANTIC_DOMAIN_VALUES]);
assert.deepEqual(schema.properties.population.enum, [...SEMANTIC_POPULATION_VALUES]);
assert.deepEqual(schema.properties.authorityCandidates.items.enum, [...SEMANTIC_AUTHORITY_VALUES]);
assert.deepEqual(schema.properties.contextualAuthorities.items.enum, [...SEMANTIC_AUTHORITY_VALUES]);
assert.deepEqual(schema.properties.requestedOperation.enum, [...SEMANTIC_OPERATION_VALUES]);
assert.deepEqual(schema.properties.factsExplicitlyProvided.items, { type: 'string' });
assert.equal(schema.properties.confidence.minimum, SEMANTIC_V2_WIRE_LIMITS.confidenceMinimum);
assert.equal(schema.properties.confidence.maximum, SEMANTIC_V2_WIRE_LIMITS.confidenceMaximum);
assert.equal(schema.properties.issues.minItems, SEMANTIC_V2_WIRE_LIMITS.issueItemsMinimum);
assert.equal(Object.hasOwn(schema.properties.issues, 'maxItems'), false,
  'the Gemini provider schema omits only the issues array cap rejected by the provider');
assert.equal(SEMANTIC_V2_WIRE_LIMITS.issueItemsMaximum, 12,
  'the application-level V2 issue maximum remains twelve');
assert.equal(issueSchema.additionalProperties, false);
assert.deepEqual(issueSchema.required, [...SEMANTIC_ISSUE_KEYS]);
assert.deepEqual(Object.keys(issueSchema.properties), [...SEMANTIC_ISSUE_KEYS]);
assert.deepEqual(issueSchema.properties.population.enum, [...SEMANTIC_POPULATION_VALUES]);
assert.deepEqual(issueSchema.properties.domain.enum, [...SEMANTIC_DOMAIN_VALUES]);
assert.deepEqual(issueSchema.properties.operation.enum, [...SEMANTIC_OPERATION_VALUES]);
assert.deepEqual(issueSchema.properties.evidenceRequirement.enum, [...SEMANTIC_EVIDENCE_REQUIREMENT_VALUES]);
assert.equal(issueSchema.properties.governingAuthorities.minItems, SEMANTIC_V2_WIRE_LIMITS.issueGoverningAuthorityItems);
assert.equal(issueSchema.properties.governingAuthorities.maxItems, SEMANTIC_V2_WIRE_LIMITS.issueGoverningAuthorityItems);
assert.equal(issueSchema.properties.contextualAuthorities.maxItems, SEMANTIC_V2_WIRE_LIMITS.authorityItems);
assert.equal(issueSchema.properties.mappedTopicIds.maxItems, SEMANTIC_V2_WIRE_LIMITS.mappedTopicIdItems);
assert.equal(issueSchema.properties.confidence.minimum, SEMANTIC_V2_WIRE_LIMITS.confidenceMinimum);
assert.equal(issueSchema.properties.confidence.maximum, SEMANTIC_V2_WIRE_LIMITS.confidenceMaximum);
assert.equal(conceptSchema.additionalProperties, false);
assert.deepEqual(conceptSchema.required, [...SEMANTIC_CONCEPT_KEYS]);
assert.deepEqual(Object.keys(conceptSchema.properties), [...SEMANTIC_CONCEPT_KEYS]);
assert.deepEqual(conceptSchema.properties.role.enum, [...SEMANTIC_CONCEPT_ROLE_VALUES]);
assert.equal(schema.properties.jurisdiction.maxItems, SEMANTIC_V2_WIRE_LIMITS.jurisdictionItems);
assert.equal(schema.properties.authorityCandidates.maxItems, SEMANTIC_V2_WIRE_LIMITS.authorityItems);
assert.equal(schema.properties.concepts.maxItems, SEMANTIC_V2_WIRE_LIMITS.conceptItems);
assert.equal(schema.properties.factsExplicitlyProvided.maxItems, SEMANTIC_V2_WIRE_LIMITS.factItems);
assert.equal(SEMANTIC_QUESTION_MIN_CONFIDENCE, 0.72);
assert.equal(schema.properties.confidence.minimum, 0,
  'the provider schema does not force confidence above the application acceptance threshold');

for (const key of SEMANTIC_V2_INTERPRETATION_KEYS) {
  const missing = structuredClone(valid);
  delete missing[key];
  assert.equal(validateSemanticQuestionInterpretation(missing), undefined, `V2 rejects missing root key ${key}`);
}
const tooManyIssues = structuredClone(valid);
tooManyIssues.issues = Array.from(
  { length: SEMANTIC_V2_WIRE_LIMITS.issueItemsMaximum + 1 },
  () => structuredClone(issue)
);
assert.equal(validateSemanticQuestionInterpretation(tooManyIssues), undefined,
  'application validation still rejects more issues than the configured maximum');
for (const key of SEMANTIC_ISSUE_KEYS) {
  const missing = structuredClone(valid);
  delete missing.issues[0][key];
  assert.equal(validateSemanticQuestionInterpretation(missing), undefined, `V2 rejects missing issue key ${key}`);
}
for (const key of SEMANTIC_CONCEPT_KEYS) {
  const missing = structuredClone(valid);
  delete missing.concepts[0][key];
  assert.equal(validateSemanticQuestionInterpretation(missing), undefined, `V2 rejects missing concept key ${key}`);
}
for (const mutate of [
  value => { value.unexpected = true; },
  value => { value.issues[0].unexpected = true; },
  value => { value.concepts[0].unexpected = true; }
]) {
  const extra = structuredClone(valid);
  mutate(extra);
  assert.equal(validateSemanticQuestionInterpretation(extra), undefined, 'V2 rejects extra keys at each object depth');
}
for (const mutate of [
  value => { value.schemaVersion = 3; },
  value => { value.domain = 'NOT_A_DOMAIN'; },
  value => { value.population = 'NOT_A_POPULATION'; },
  value => { value.authorityCandidates = ['NOT_AN_AUTHORITY']; },
  value => { value.requestedOperation = 'NOT_AN_OPERATION'; },
  value => { value.concepts[0].role = 'NOT_A_ROLE'; },
  value => { value.issues[0].domain = 'NOT_A_DOMAIN'; },
  value => { value.issues[0].population = 'NOT_A_POPULATION'; },
  value => { value.issues[0].governingAuthorities = ['NOT_AN_AUTHORITY']; },
  value => { value.issues[0].operation = 'NOT_AN_OPERATION'; },
  value => { value.issues[0].evidenceRequirement = 'NOT_AN_EVIDENCE_REQUIREMENT'; }
]) {
  const invalid = structuredClone(valid);
  mutate(invalid);
  assert.equal(validateSemanticQuestionInterpretation(invalid), undefined, 'V2 rejects invalid schema versions and enum members');
}

const calculated = structuredClone(valid);
calculated.authorityCandidates = ['CPF'];
calculated.domain = 'CPF_PAYROLL';
calculated.population = 'EMPLOYER';
calculated.requestedOperation = 'CALCULATE';
calculated.requiresUserSpecificFacts = true;
calculated.issues[0] = {
  ...issue,
  subject: 'employer CPF contribution amount',
  population: 'EMPLOYER',
  domain: 'CPF_PAYROLL',
  governingAuthorities: ['CPF'],
  operation: 'CALCULATE'
};
assert.equal(validateSemanticQuestionInterpretation(calculated)?.calculationRequested, true,
  'the internal calculation flag is derived from a valid V2 requestedOperation');
const derivedResult = await interpretSemanticQuestion('What CPF amount is due?', 'synthetic-semantic-provider-key',
  async () => JSON.stringify(calculated));
assert.equal(derivedResult.mode, 'SEMANTIC_INTERPRETATION');
assert.equal(derivedResult.interpretation.calculationRequested, true);
assert.equal(Object.hasOwn(derivedResult.interpretation, 'schemaVersion'), false);

const lowConfidence = structuredClone(valid);
lowConfidence.confidence = SEMANTIC_QUESTION_MIN_CONFIDENCE - 0.01;
const lowConfidenceResult = await interpretSemanticQuestion('Explain a general rule.', 'synthetic-semantic-provider-key',
  async () => JSON.stringify(lowConfidence));
assert.equal(lowConfidenceResult.failure, 'LOW_CONFIDENCE', 'application confidence acceptance remains unchanged');
const malformedResult = await interpretSemanticQuestion('Explain a general rule.', 'synthetic-semantic-provider-key',
  async () => '{ malformed');
assert.equal(malformedResult.failureReason, 'MALFORMED_JSON');
const missingOperation = structuredClone(valid);
delete missingOperation.requestedOperation;
assert.equal(validateSemanticQuestionInterpretation(missingOperation), undefined,
  'a missing operation fails structural validation without consulting cached specificity');
const missingOperationResult = await interpretSemanticQuestion('Explain a general rule.', 'synthetic-semantic-provider-key',
  async () => JSON.stringify(missingOperation));
assert.equal(missingOperationResult.failureReason, 'SCHEMA_MISMATCH');

const semanticProvider = {
  activeProvider: 'gemini',
  azure: { endpoint: '', apiKey: '', deploymentName: 'gpt-4o', apiVersion: '2024-08-01-preview' },
  gemini: { apiKey: 'synthetic-gemini-provider-key', model: 'gemini-3.5-flash-lite' },
  openai: { apiKey: '', model: 'gpt-4o', baseUrl: '' }
};
for (const provider of ['synthetic-gemini-provider-key', semanticProvider]) {
  let captured;
  const result = await interpretSemanticQuestion('Explain a general accounting recognition rule.', provider,
    async (prompt, systemInstruction, receivedProvider, options) => {
      captured = { prompt, systemInstruction, receivedProvider, options };
      return JSON.stringify(valid);
    });
  assert.equal(result.mode, 'SEMANTIC_INTERPRETATION');
  assert.deepEqual(captured.options.responseJsonSchema, schema,
    'the semantic interpreter provides the schema on both Gemini configuration paths');
  assert.equal(captured.options.jsonMode, true);
  assert.equal(captured.options.timeoutMs, SEMANTIC_QUESTION_TIMEOUT_MS);
  assert.equal(captured.options.temperature, 0);
  assert.deepEqual(Object.keys(captured.options).sort(),
    ['jsonMode', 'responseJsonSchema', 'temperature', 'timeoutMs']);
  assert.ok(captured.prompt.length < 7_000, `V2 prompt stays condensed (${captured.prompt.length} characters)`);
  assert.ok(captured.prompt.includes(SEMANTIC_V2_INTERPRETATION_KEYS.join(', ')));
  assert.ok(captured.prompt.includes(SEMANTIC_DOMAIN_VALUES.join('|')));
}

const fxQuery = 'Our functional currency is SGD. We acquired USD 1,000 of Apple shares on 13/11/2099 at USD/SGD spot rate of 1.30. Prepare the journal entries.';
const fxEvidence = {
  acquisition: { status: 'MISSING', eventText: '', evidenceText: '' },
  disposal: { status: 'MISSING', eventText: '', evidenceText: '' }
};
const nativeProviderResult = { ...valid };
delete nativeProviderResult.requiresUserSpecificFacts;
let fxSchema;
await interpretSemanticQuestion(fxQuery, semanticProvider, async (prompt, _system, _provider, options) => {
  assert.match(prompt, /FX event ownership is a separate fact assessment/);
  fxSchema = options.responseJsonSchema;
  return JSON.stringify({ ...nativeProviderResult, fxTransactionEvidence: fxEvidence });
});
assert.ok(fxSchema.properties.fxTransactionEvidence, 'the FX query retains the dedicated evidence schema');

const previousFetch = globalThis.fetch;
const requests = [];
const providerText = JSON.stringify(valid);
const minimalSchema = {
  type: 'object',
  required: ['value'],
  properties: { value: { type: 'string' } }
};
globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  const body = JSON.parse(init.body);
  requests.push({ url, body, headers: init.headers });
  const nativeSchema = body.response_format?.json_schema?.schema;
  const compatibleProviderText = nativeSchema ? JSON.stringify(nativeSchema.properties.fxTransactionEvidence
    ? { ...nativeProviderResult, fxTransactionEvidence: fxEvidence }
    : nativeProviderResult) : providerText;
  const payload = url.includes('generativelanguage.googleapis.com')
    ? { candidates: [{ content: { parts: [{ text: providerText }] } }] }
    : { choices: [{ message: { content: compatibleProviderText } }] };
  return { ok: true, status: 200, json: async () => payload };
};
try {
  await executeStructuredLlmCall('prompt', 'system', 'synthetic-gemini-provider-key', {
    model: 'gemini-3.5-flash-lite', jsonMode: true, temperature: 0, responseJsonSchema: schema
  });
  await executeStructuredLlmCall('prompt', 'system', semanticProvider, {
    model: 'gemini-3.5-flash-lite', jsonMode: true, temperature: 0, responseJsonSchema: schema
  });
  await executeStructuredLlmCall('prompt', 'system', 'synthetic-gemini-provider-key', {
    model: 'gemini-3.5-flash-lite', jsonMode: true, temperature: 0, responseJsonSchema: minimalSchema
  });
  await executeStructuredLlmCall('prompt', 'system', semanticProvider, {
    model: 'gemini-3.5-flash-lite', jsonMode: true, temperature: 0, responseJsonSchema: minimalSchema
  });
  for (const [index, requestSchema] of [[0, schema], [1, schema], [2, minimalSchema], [3, minimalSchema]]) {
    assert.deepEqual(requests[index].body.generationConfig, {
      responseFormat: { text: { mimeType: 'APPLICATION_JSON', schema: requestSchema } },
      temperature: 0
    }, `Gemini request ${index} sends the schema through responseFormat.text.schema`);
    for (const legacyField of ['responseMimeType', 'responseJsonSchema', 'responseSchema', '_responseJsonSchema']) {
      assert.equal(Object.hasOwn(requests[index].body.generationConfig, legacyField), false,
        `Gemini schema request omits legacy generationConfig.${legacyField}`);
    }
  }

  await executeStructuredLlmCall('unrelated Gemini prompt', 'system', semanticProvider, { jsonMode: true });
  await executeStructuredLlmCall('non-JSON Gemini prompt', 'system', semanticProvider, {
    jsonMode: false, responseJsonSchema: schema
  });
  assert.deepEqual(requests[4].body.generationConfig, {
    responseMimeType: 'application/json', temperature: 0.1
  }, 'unrelated Gemini JSON calls keep their existing generation config without a schema');
  assert.deepEqual(requests[5].body.generationConfig, { temperature: 0.1 },
    'jsonMode false suppresses both MIME mode and the optional schema');

  const openai = {
    activeProvider: 'openai',
    azure: semanticProvider.azure,
    gemini: semanticProvider.gemini,
    openai: { apiKey: 'synthetic-openai-provider-key', model: 'gpt-4o', baseUrl: 'https://api.openai.com/v1' }
  };
  await executeStructuredLlmCall('prompt', 'system', openai, { jsonMode: true, responseJsonSchema: schema });
  const azure = {
    activeProvider: 'azure',
    azure: { endpoint: 'https://example.openai.azure.com', apiKey: 'synthetic-azure-provider-key', deploymentName: 'test', apiVersion: '2024-08-01-preview' },
    gemini: semanticProvider.gemini,
    openai: semanticProvider.openai
  };
  await executeStructuredLlmCall('prompt', 'system', azure, { jsonMode: true, responseJsonSchema: schema });
  assert.deepEqual(requests[6].body.response_format, { type: 'json_object' });
  assert.equal(Object.hasOwn(requests[6].body, 'responseJsonSchema'), false, 'OpenAI payload stays unchanged');
  assert.deepEqual(requests[7].body.response_format, { type: 'json_object' });
  assert.equal(Object.hasOwn(requests[7].body, 'responseJsonSchema'), false, 'Azure OpenAI payload stays unchanged');

  const query = 'Explain a general accounting recognition rule.';
  for (const [text, wireSchema, schemaName] of [
    [query, schema, 'semantic_question_v2'],
    [fxQuery, fxSchema, 'semantic_question_fx_v2']
  ]) {
    const start = requests.length;
    const understanding = await interpretSemanticQuestion(text, openai);
    assert.equal(understanding.mode, 'SEMANTIC_INTERPRETATION');
    assert.equal(requests.length - start, 1, 'native schema dispatch requires a single request');
    assert.deepEqual(requests.at(-1).body.response_format, {
      type: 'json_schema', json_schema: { name: schemaName, strict: true, schema: wireSchema }
    }, 'first-party OpenAI receives the selected schema unchanged');
  }

  for (const provider of [
    azure,
    { ...openai, openai: { ...openai.openai, model: 'gpt-4o-2024-05-13' } },
    { ...openai, openai: { ...openai.openai, baseUrl: 'https://custom.example/v1' } },
    { ...openai, activeProvider: 'groq', freeProviderKeys: { groq: 'synthetic-groq-provider-key' } },
    { ...openai, activeProvider: 'openrouter', freeProviderKeys: { openrouter: 'synthetic-openrouter-provider-key' } }
  ]) {
    const understanding = await interpretSemanticQuestion(query, provider);
    assert.equal(understanding.mode, 'SEMANTIC_INTERPRETATION', provider.activeProvider);
    assert.deepEqual(requests.at(-1).body.response_format, { type: 'json_object' },
      `JSON-mode compatibility for ${provider.activeProvider}: ${requests.at(-1).url}`);
  }

  await executeStructuredLlmCall('non-JSON OpenAI prompt', 'system', openai, {
    jsonMode: false, responseJsonSchema: schema, openAiStrictSchemaName: 'semantic_question_v2'
  });
  assert.equal(Object.hasOwn(requests.at(-1).body, 'response_format'), false);

  const groq = { ...openai, activeProvider: 'groq', freeProviderKeys: { groq: 'synthetic-groq-provider-key' } };
  const groqModel = 'openai/gpt-oss-20b';
  const openaiWithSameModel = { ...openai, openai: { ...openai.openai, model: groqModel } };
  const custom = { ...openaiWithSameModel, openai: { ...openaiWithSameModel.openai, baseUrl: 'https://custom.example/v1' } };
  for (const provider of [
    groq, openaiWithSameModel, custom,
    { ...azure, azure: { ...azure.azure, deploymentName: groqModel } },
    { ...openai, activeProvider: 'openrouter', freeProviderKeys: { openrouter: 'synthetic-openrouter-provider-key' } }
  ]) {
    await executeStructuredLlmCall('prompt', 'system', provider);
    const request = requests.at(-1).body;
    if (provider === groq) {
      assert.equal(request.model, groqModel);
      assert.equal(request.reasoning_effort, 'low');
    } else {
      assert.equal(Object.hasOwn(request, 'reasoning_effort'), false, provider.activeProvider);
    }
  }
  assert.equal(getOpenAICompatibleRouting('groq', 'llama-3.3-70b-versatile'), undefined);
  assert.equal(getOpenAICompatibleRouting('openrouter', groqModel).reasoning_effort, undefined);
  await callStandardOpenAI(query, null, 'SFRS_I', openai.openai, [], {
    classification: classifyQuestion(query),
    primaryEvidence: [], officialGuidance: [], curatedSummaries: [], applicationRules: [],
    userFacts: [], missingFacts: [], assumptions: []
  }, null, undefined, undefined, groq);
  assert.equal(requests.at(-1).body.reasoning_effort, 'low', 'the accounting response uses the shared Groq routing');

  const sensitive = 'upstream-echo-of-private-input';
  const errorResponse = (status, code) => Response.json({
    error: { code, message: sensitive, failed_generation: sensitive }
  }, { status });
  let attempts = 0;
  globalThis.fetch = async () => ++attempts === 1
    ? errorResponse(400, 'json_validate_failed')
    : Response.json({ choices: [{ message: { content: providerText } }] });
  assert.equal(await executeStructuredLlmCall('prompt', 'system', groq), providerText);
  assert.equal(attempts, 2);

  for (const [status, code, expectedAttempts, provider] of [
    [400, 'json_validate_failed', 2, groq],
    [400, 'invalid_request_error', 1, groq],
    [401, 'json_validate_failed', 1, groq],
    [403, 'json_validate_failed', 1, groq],
    [429, 'json_validate_failed', 1, groq],
    [400, 'json_validate_failed', 1, openai]
  ]) {
    attempts = 0;
    globalThis.fetch = async () => {
      attempts++;
      return errorResponse(status, code);
    };
    await assert.rejects(executeStructuredLlmCall('prompt', 'system', provider), error => {
      assert.match(error.message, new RegExp(`HTTP ${status}\\.`));
      assert.ok(!error.message.includes(sensitive));
      return true;
    });
    assert.equal(attempts, expectedAttempts, `${provider.activeProvider} HTTP ${status} ${code}`);
  }

  const abort = new AbortController();
  for (const options of [{ signal: abort.signal }, { timeoutMs: 0 }]) {
    attempts = 0;
    globalThis.fetch = async () => {
      attempts++;
      if (options.signal) abort.abort();
      return errorResponse(400, 'json_validate_failed');
    };
    await assert.rejects(executeStructuredLlmCall('prompt', 'system', groq, options), /HTTP 400/);
    assert.equal(attempts, 1, 'cancelled or expired requests do not retry');
  }
} finally {
  globalThis.fetch = previousFetch;
}

console.log('Semantic provider schema, strict validation, and transport payload regressions passed.');
