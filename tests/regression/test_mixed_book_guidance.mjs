import assert from 'node:assert/strict';
import { processAccountingQuery } from '../../src/services/geminiService.ts';
import { generateOptionAPracticalGuidance } from '../../src/services/practicalAdvisorySynthesis.ts';

const query = 'Singapore company, YA 2025. Explain financial reporting and corporate tax deductibility of depreciation on business equipment. No entries needed.';
const provider = 'synthetic-test-key-gemini';
const guidance = {
  directAnswer: 'Allocate the depreciable amount over the useful life of the equipment.',
  keyPoints: [], conditionsToVerify: [], relatedSourceIds: []
};
const input = {query, standard: 'SFRS_I', provider, history: [], bookTreatmentOnly: true};
for (const unsafe of [
  {directAnswer: 'The expense is deductible.'},
  {directAnswer: 'Debit equipment and credit cash.'},
  {directAnswer: 'Post this amount under section 14.'},
  {directAnswer: 'Recognise an asset. https://example.com'},
  {directAnswer: 'Recognise the expense and add back the amount.'},
  {keyPoints: ['Claim the deduction.']},
  {relatedSourceIds: ['invented']},
  {directGroups: []}
]) {
  await assert.rejects(generateOptionAPracticalGuidance(input, {
    call: async () => JSON.stringify({...guidance, ...unsafe})
  }));
}

const issues = ['ACCOUNTING', 'IRAS_INCOME_TAX'].map((domain, i) => ({
  subject: i ? 'tax deductibility of depreciation' : 'depreciation on equipment',
  population: 'COMPANY', domain, governingAuthorities: [i ? 'IRAS' : 'ACCOUNTING_STANDARDS'],
  contextualAuthorities: [], operation: 'DETERMINE_TREATMENT', mappedTopicIds: [],
  evidenceRequirement: 'AUTHORITATIVE_SOURCE_AND_CASE_FACTS', confidence: 0.99
}));
const interpretation = {
  schemaVersion: 2, jurisdiction: ['Singapore'], authorityCandidates: ['UNKNOWN'], contextualAuthorities: [],
  domain: 'UNKNOWN', population: 'COMPANY', primarySubject: 'depreciation',
  concepts: [{concept: 'depreciation', role: 'PRIMARY'}], requestedOperation: 'DETERMINE_TREATMENT',
  factsExplicitlyProvided: [query], confidence: 0.99, issues
};
const original = globalThis.fetch;
try {
  const replies = [];
  for (const choice of [guidance, {...guidance, directAnswer: 'Claim a tax deduction.'}]) {
    const calls = [];
    globalThis.fetch = async (_, init) => {
      const prompt = String(init.body);
      const semantic = prompt.includes('Interpret this question:');
      calls.push(semantic ? 'semantic' : prompt.includes('ONLY financial reporting') ? 'books' : 'other');
      return Response.json({candidates: [{content: {parts: [{text: JSON.stringify(semantic ? interpretation : choice)}]}}]});
    };
    const result = await processAccountingQuery(query, null, 'SFRS_I', provider);
    assert.deepEqual(calls, ['semantic', 'books']);
    assert.match(result.messageText, /does not establish the requested rule for 2025/);
    assert.equal(result.scenarioState.directGroups?.length ?? 0, 0);
    assert.equal(result.scenarioState.isComplete, false);
    replies.push(result);
  }
  assert.ok(replies[0].messageText.includes(guidance.directAnswer));
  assert.ok(replies[0].messageText.endsWith(replies[1].messageText));
  assert.doesNotMatch(replies[1].messageText, /Claim a tax deduction/);
  assert.deepEqual(replies[0].scenarioState.officialAnswerLinks, replies[1].scenarioState.officialAnswerLinks);
} finally {
  globalThis.fetch = original;
}
console.log('Mixed book guidance checks passed');
