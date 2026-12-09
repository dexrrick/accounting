import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { processAccountingQuery } from '../../src/services/geminiService.ts';
import { defaultSourceCache } from '../../src/retrieval/sourceCache.ts';
import { cleanHtmlText } from '../../src/retrieval/sourceAdapters.ts';
import { MAS_REVIEWED_FUND_MANAGEMENT_GUIDANCE } from '../../src/standards/masReviewedFundManagementGuidance.ts';

const provider = { activeProvider: 'gemini', gemini: { apiKey: 'offline-provider-key', model: 'gemini-3.5-flash-lite' }, openai: {}, azure: {} };
const mom = {
  authority: 'MOM', population: 'EMPLOYEE', domain: 'MOM_EMPLOYMENT',
  query: 'Our employee is covered by the Employment Act and the overtime provisions. Do ordinary salary and overtime have the same payment deadline after the salary period ends? Explain the practical payroll steps and cite the relevant official guidance. No journal is required.',
  subject: 'salary and overtime payment deadlines under Employment Act',
  primarySubject: 'salary and overtime payment deadlines',
  concepts: ['salary payment deadline', 'overtime payment deadline', 'Employment Act overtime provisions'],
  facts: ['Our employee is covered by the Employment Act and the overtime provisions.'],
  sourceUrl: 'https://www.mom.gov.sg/employment-practices/salary/paying-salary',
  pageTitle: 'Paying salary',
  sourceFixture: 'mom-final-salary.html'
};
const mas = {
  authority: 'MAS', population: 'FUND', domain: 'MAS_FUNDS',
  query: "We plan to start managing external investors' portfolios from Singapore. What should we establish about MAS licensing or exemptions before starting, and what facts would you need to assess our position? Do not assume we qualify for an exemption. I only need advisory guidance.",
  subject: 'MAS fund management licensing and exemptions',
  primarySubject: 'MAS licensing or exemptions',
  concepts: ['MAS licensing', 'fund management exemption'],
  facts: ["We plan to start managing external investors' portfolios from Singapore."],
  sourceUrl: 'https://www.mas.gov.sg/regulation/capital-markets/apply-for-licensing-or-registration-of-capital-market-entities/fund-management-licensing',
  pageTitle: 'Fund Management Licensing',
  sourceFixture: 'mas-fund-management.html'
};

function interpretation(testCase) {
  const { authority, population, domain, subject, primarySubject, concepts, facts } = testCase;
  return {
    schemaVersion: 2, jurisdiction: ['Singapore'], authorityCandidates: [authority], contextualAuthorities: [],
    domain, population, primarySubject, concepts: concepts.map((concept, index) => ({ concept, role: index ? 'RELATED' : 'PRIMARY' })),
    requestedOperation: 'EXPLAIN_RULE', requiresUserSpecificFacts: authority === 'MAS', factsExplicitlyProvided: facts, confidence: 0.97,
    issues: [{ subject, domain, population, governingAuthorities: [authority], contextualAuthorities: [],
      operation: 'EXPLAIN_RULE', mappedTopicIds: [], evidenceRequirement: 'AUTHORITATIVE_SOURCE', confidence: 0.97 }]
  };
}

const reply = value => Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(value) }] } }] });
const normalizeQuote = value => value.replace(/•\s*/g, '').replace(/\s+([.,;:])/g, '$1').replace(/\s+/g, ' ').trim();
const retainedMasHtml = readFileSync(new URL(`../fixtures/statutoryCoverageSources/${mas.sourceFixture}`, import.meta.url), 'utf8');
const retainedMasText = normalizeQuote(cleanHtmlText(retainedMasHtml)).replace('a l icensed', 'a licensed');
for (const paragraph of MAS_REVIEWED_FUND_MANAGEMENT_GUIDANCE.sourceText.split('\n\n')) {
  assert.ok(retainedMasText.includes(normalizeQuote(paragraph)), `Reviewed MAS source must reproduce retained official wording: ${paragraph}`);
}

function rule(id, text, ...passages) {
  assert.ok(passages.every(Boolean), `Claim ${id} needs its admitted official passages`);
  return { id, kind: 'RULE', text, issueId: passages[0].issueId, supportIds: passages.map(passage => passage.id), factRefs: [] };
}

function salaryClaims(packet) {
  const ordinary = packet.evidencePassages.find(passage => /^• Within 7 days after the end of the salary period/i.test(passage.completeAdmittedPassage));
  const overtime = packet.evidencePassages.find(passage => /^• For overtime work, within 14 days after the end of the salary period/i.test(passage.completeAdmittedPassage));
  return [
    rule('c1', 'Ordinary salary must be paid within 7 days after the end of the salary period.', ordinary),
    rule('c2', 'Overtime pay must be paid within 14 days after the end of the salary period.', overtime),
    rule('c3', 'Track the salary period end and set separate payroll deadlines for ordinary salary and overtime.', ordinary, overtime),
    rule('swapped-ordinary', 'Ordinary salary must be paid within 14 days after the end of the salary period.', overtime),
    rule('swapped-overtime', 'Overtime pay must be paid within 7 days after the end of the salary period.', ordinary)
  ];
}

function licensingClaims(packet) {
  const licence = packet.evidencePassages.find(passage => /holds a capital markets services \(CMS\) licence/.test(passage.completeAdmittedPassage));
  const exemption = packet.evidencePassages.find(passage => /existing class exemption/.test(passage.completeAdmittedPassage));
  assert.ok(licence && exemption, 'Both MAS licensing and qualified exemption passages must reach synthesis');
  assert.ok([licence, exemption].every(passage => (passage.sourceRecordId ||
    packet.evidenceBindings?.find(binding => binding.id === passage.bindingRef)?.sourceRecordId) === MAS_REVIEWED_FUND_MANAGEMENT_GUIDANCE.id));
  assert.equal(packet.requestedIssues[0].applicationStatus, 'UNRESOLVED');
  const queryFact = packet.facts.find(fact => fact.id === 'fact-current-question');
  assert.ok(queryFact, 'The application references the current user facts');
  return [
    rule('licence', 'A company carrying on regulated fund management must apply for a Capital Markets Services licence unless an applicable exemption covers it.', licence, exemption),
    rule('exemption', 'An existing class exemption removes the licence requirement only where its conditions are met.', exemption),
    { ...rule('facts', 'To assess your position, establish what assets you would manage and the investors’ relationship to the manager and investor classifications. The facts provided do not establish that you qualify for an exemption.', exemption),
      kind: 'LIMITATION', factRefs: [queryFact.id] },
    { ...rule('unsupported-eligibility', 'Your planned business qualifies for a class exemption.', exemption),
      kind: 'APPLICATION', factRefs: [queryFact.id] }
  ];
}

const liveRecheck = JSON.parse(readFileSync(new URL(
  '../../artifacts/phase5-gemini-recheck-20261209-pr51/batch-metrics.json', import.meta.url
), 'utf8'));
function replayLiveInterpretation(testCase, caseId) {
  const { semanticV2, outputPreference } = liveRecheck.cases.find(row => row.id === caseId);
  const original = interpretation(testCase);
  return {
    ...testCase, outputPreference, subject: semanticV2.issues[0].subject,
    interpretation: {
      ...original, ...semanticV2,
      issues: semanticV2.issues.map((issue, index) => ({ ...original.issues[index], ...issue }))
    }
  };
}
const liveMom = replayLiveInterpretation(mom, '3c');
const liveMas = replayLiveInterpretation(mas, '3e');

const originalFetch = globalThis.fetch;
for (const testCase of [mom, mas, liveMom, liveMas]) {
  const isMom = testCase.authority === 'MOM';
  defaultSourceCache.clear();
  const sourceHtml = isMom
    ? readFileSync(new URL(`../fixtures/statutoryCoverageSources/${mom.sourceFixture}`, import.meta.url), 'utf8')
    : undefined;
  let workstreams;
  let verifierPacket;
  let mockError;
  const stages = [];
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'object' && input?.url ? input.url : String(input);
    try {
      if (url.includes(':generateContent')) {
        const body = JSON.parse(init.body);
        const system = body.systemInstruction?.parts?.[0]?.text || '';
        const user = body.contents.at(-1).parts[0].text;
        if (system.startsWith('EVIDENCE_GROUNDED_SUPPORT_VERIFICATION')) {
          stages.push('claim_verification');
          verifierPacket = JSON.parse(user);
          return reply({ verdicts: verifierPacket.claims.map(claim => ({
            claimId: claim.claimId,
            support: 'SUPPORTED',
            claimType: claim.claimId === 'unsupported-eligibility' ? 'DEFINITIVE_APPLICATION' :
              claim.claimId === 'facts' ? 'CONDITIONAL_APPLICATION' : 'RULE'
          })) });
        }
        if (system.startsWith('EVIDENCE_GROUNDED_SYNTHESIS')) {
          stages.push('grounded_synthesis');
          const packet = JSON.parse(user);
          assert.equal(packet.query, testCase.query);
          if (testCase === liveMom) assert.doesNotMatch(user, /issue-plan/, 'framing must not create a synthetic issue in the packet');
          return reply({ claims: (isMom ? salaryClaims : licensingClaims)(packet) });
        }
        if (user.includes('Interpret this question:')) {
          stages.push('question_understanding');
          return reply(testCase.interpretation || interpretation(testCase));
        }
        throw new Error(`Unexpected offline provider request ${system.slice(0, 150)}`);
      }
      if (!isMom) throw new Error(`MAS should use the reviewed local source, unexpected fetch: ${url}`);
      if (url === mom.sourceUrl) {
        return new Response(`<!doctype html><html><head><title>${mom.pageTitle} | Ministry of Manpower</title></head><body><main><h1>${mom.pageTitle}</h1>${sourceHtml}</main></body></html>`,
          { headers: { 'Content-Type': 'text/html' } });
      }
      return new Response('', { status: 404 });
    } catch (error) {
      mockError ??= error;
      throw error;
    }
  };
  try {
    const result = await processAccountingQuery(testCase.query, null, 'SFRS_I', provider, 'gemini-3.5-flash-lite', [], testCase.outputPreference, {
      onAuthorityWorkstreams: value => { workstreams = value; }
    });
    if (mockError) throw mockError;
    assert.deepEqual(stages, ['question_understanding', 'grounded_synthesis', 'claim_verification']);
    assert.equal(result.answerPath, 'AI_GROUNDED_SYNTHESIS');
    assert.deepEqual(workstreams.issuePlan.issues.map(issue => [issue.subject, issue.status, issue.mappedTopicIds]),
      [[testCase.subject, 'MAPPED', [isMom ? 'mom-salary-payment' : 'mas-fund-management-exemptions']]]);
    if (testCase === liveMom) {
      assert.ok(!workstreams.gaps.some(gap => gap.code === 'UNROUTED_MATERIAL_CONCEPT' || gap.issueId === 'issue-plan'),
        JSON.stringify(workstreams.gaps));
    }
    if (testCase === liveMas) {
      assert.equal(workstreams.issuePlan.issues[0].evidenceRequirement, 'AUTHORITATIVE_SOURCE_AND_CASE_FACTS');
      const issue = workstreams.workstreams[0].issues[0];
      assert.equal(issue.evidenceStatus, 'VERIFIED');
      assert.equal(issue.applicationStatus, 'UNRESOLVED');
      assert.ok(issue.sources.some(source => source.id === MAS_REVIEWED_FUND_MANAGEMENT_GUIDANCE.id &&
        source.provenance === 'LOCAL_STATIC'));
      assert.ok(!workstreams.gaps.some(gap => gap.code === 'UNROUTED_MATERIAL_CONCEPT'), JSON.stringify(workstreams.gaps));
    }
    assert.ok(result.scenarioState.officialAnswerLinks.some(link => link.url === testCase.sourceUrl));
    for (const field of ['directGroups', 'committedDirectGroups', 'projectedGroups']) {
      assert.equal(result.scenarioState[field]?.length || 0, 0);
    }
    const verification = result.synthesisVerification;
    if (isMom) {
      assert.deepEqual(verification.admittedClaimIds, ['c1', 'c2', 'c3']);
      assert.deepEqual(verification.withheldClaimIds, ['swapped-ordinary', 'swapped-overtime']);
      assert.deepEqual(verifierPacket.claims.map(claim => claim.claimId), ['c1', 'c2', 'c3']);
      assert.ok(verification.claims.filter(claim => ['c1', 'c2', 'c3'].includes(claim.claimId)).every(claim =>
        claim.admittedPassageIds.length > 0 && claim.semanticSupport === 'SUPPORTED'));
      assert.match(result.messageText, /Ordinary salary must be paid within 7 days/i);
      assert.match(result.messageText, /Overtime pay must be paid within 14 days/i);
      assert.match(result.messageText, /Track the salary period end and set separate payroll deadlines/i);
    } else {
      assert.deepEqual(verification.admittedClaimIds, ['licence', 'exemption', 'facts']);
      assert.deepEqual(verification.withheldClaimIds, ['unsupported-eligibility']);
      assert.equal(verification.claims.find(claim => claim.claimId === 'unsupported-eligibility').semanticSupport, 'SUPPORTED');
      assert.match(result.messageText, /investor classifications/i);
      assert.doesNotMatch(result.messageText, /Your planned business qualifies/i);
    }
  } finally {
    globalThis.fetch = originalFetch;
    defaultSourceCache.clear();
  }
}

console.log('Phase 5 Gemini baseline MOM and MAS advisory regressions passed.');
