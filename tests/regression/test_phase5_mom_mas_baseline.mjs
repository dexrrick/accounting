import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { classifyQuestion } from '../../src/classification/questionClassifier.ts';
import { getRequestedQuestionConcepts, reconcileQuestionUnderstanding } from '../../src/services/semanticQuestionUnderstanding.ts';
import { processAccountingQuery } from '../../src/services/geminiService.ts';
import { defaultSourceCache } from '../../src/retrieval/sourceCache.ts';
import { supportMomSalaryPeriodDeadlineConcept } from '../../src/retrieval/acraMomKnowledge20261027b.ts';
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
  return { id, kind: 'RULE', text, issueId: passages[0].issueId, supportIds: passages.map(passage => passage.id),
    factRefs: ['fact-current-question'] };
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
  assert.ok(packet.requestedIssues.every(issue => issue.applicationStatus === 'UNRESOLVED'));
  const queryFact = packet.facts.find(fact => fact.id === 'fact-current-question');
  assert.ok(queryFact, 'The application references the current user facts');
  const missingFacts = {
    ...rule('facts', 'To assess your position, establish what assets you would manage and the investors’ relationship to the manager and investor classifications. The facts provided do not establish that you qualify for an exemption.', exemption),
    kind: 'LIMITATION'
  };
  const gapIds = packet.trustedDeterministicOutputs.filter(output => output.kind === 'EVIDENCE_GAP')
    .map(output => output.id);
  assert.ok(gapIds.length && gapIds.every(id => id.startsWith('gap-')));
  return [
    licence.issueId === exemption.issueId
      ? rule('licence', 'A company carrying on regulated fund management must apply for a Capital Markets Services licence unless an applicable exemption covers it.', licence, exemption)
      : rule('licence', licence.completeAdmittedPassage, licence),
    rule('exemption', 'An existing class exemption removes the licence requirement only where its conditions are met.', exemption),
    missingFacts,
    { ...missingFacts, id: 'gap-only-facts', kind: 'APPLICATION', supportIds: gapIds },
    { ...rule('unsupported-eligibility', 'Your planned business qualifies for a class exemption.', exemption),
      kind: 'APPLICATION', factRefs: [queryFact.id] }
  ];
}

const liveRecheck = JSON.parse(readFileSync(new URL(
  '../../artifacts/phase5-gemini-recheck-20261209-pr51/batch-metrics.json', import.meta.url
), 'utf8'));
function replayLiveInterpretation(testCase, caseId, metrics = liveRecheck) {
  const { semanticV2, outputPreference } = metrics.cases.find(row => row.id === caseId);
  const original = interpretation(testCase);
  return {
    ...testCase, outputPreference, subject: semanticV2.issues[0].subject,
    interpretation: {
      ...original, ...semanticV2,
      concepts: semanticV2.concepts.map(({ label, concept, role }) => ({ concept: label ?? concept, role })),
      issues: semanticV2.issues.map(({ id: _id, status: _status, unresolvedReason: _reason, ...issue }, index) =>
        ({ ...original.issues[index], ...issue }))
    }
  };
}
const liveMom = replayLiveInterpretation(mom, '3c');
const liveMas = replayLiveInterpretation(mas, '3e');
const readRecheck = provider => JSON.parse(readFileSync(new URL(
  `../../artifacts/phase5-${provider}-recheck-20261210-pr58/batch-metrics.json`, import.meta.url
), 'utf8'));
const pr60 = readRecheck('gemini');
const pr60Mom = { ...replayLiveInterpretation(mom, '3c', pr60), liveStyle: true };
const pr60Mas = replayLiveInterpretation(mas, '3e', pr60);
const pr59Mom = { ...replayLiveInterpretation(mom, '3c', readRecheck('groq')), liveStyle: true };

const separateCoverage = mom.query + ' Separately, who is covered by the Employment Act?';
assert.ok(getRequestedQuestionConcepts(separateCoverage, pr60Mom.interpretation)
  .some(concept => concept.label === 'Employment Act provisions'));
const unrecognizedAsk = mom.query + ' Separately, explain the consequences of a disputed payroll arrangement.';
assert.equal(reconcileQuestionUnderstanding(unrecognizedAsk, classifyQuestion(unrecognizedAsk),
  { mode: 'DETERMINISTIC_FALLBACK', assessmentStatus: 'FAILED', failure: 'INVALID_RESPONSE' }
).issuePlan.hasUnmappedResidual, true);

const liveLead = 'In accordance with the Employment Act, your employer must pay your salary at least once a month and within 7 days after the end of the salary period. There are exceptions for overtime, resignation without notice and other situations.';
const ordinaryLine = 'Within 7 days after the end of the salary period';
const overtimeLine = 'For overtime work, within 14 days after the end of the salary period';
for (const [line, label, otherLine, days] of [
  [ordinaryLine, 'salary payment deadline', overtimeLine, 7],
  [overtimeLine, 'overtime payment deadline', ordinaryLine, 14]
]) {
  assert.equal(supportMomSalaryPeriodDeadlineConcept(`  ▪ ${line} .  `, label), true);
  assert.equal(supportMomSalaryPeriodDeadlineConcept(`${liveLead}\n${otherLine}`, label), false);
  assert.equal(supportMomSalaryPeriodDeadlineConcept(line.replace(`${days} days`, '9 days'), label), false);
}
const { semanticV2: groqMasV2, outputPreference: groqMasOutput } = JSON.parse(readFileSync(new URL(
  '../../artifacts/phase5-groq-recheck-20261209-pr53/batch-metrics.json', import.meta.url
), 'utf8')).cases.find(row => row.id === '3e');
const groqMas = {
  ...mas, outputPreference: groqMasOutput,
  interpretation: { ...interpretation(mas), ...groqMasV2 }
};

const geminiMomV2 = {
  ...liveMom.interpretation,
  confidence: 0.95,
  primarySubject: 'salary and overtime payment deadlines under the Employment Act',
  concepts: [
    { concept: 'ordinary salary payment deadline', role: 'PRIMARY' },
    { concept: 'overtime payment deadline', role: 'PRIMARY' },
    { concept: 'Employment Act overtime provisions', role: 'RELATED' },
    { concept: 'practical payroll steps', role: 'CONTEXT_ONLY' }
  ],
  issues: [{ ...liveMom.interpretation.issues[0], subject: mom.primarySubject, confidence: 0.95 }]
};
const geminiMom = { ...liveMom, interpretation: geminiMomV2 };
const missingDeadlines = [
  { days: 7, conceptId: 'semantic_ordinary_salary_payment_deadline' },
  { days: 14, conceptId: 'semantic_overtime_payment_deadline' }
].map(missingDeadline => ({ ...geminiMom, missingDeadline }));

const originalFetch = globalThis.fetch;
for (const testCase of [mom, mas, liveMom, liveMas, groqMas, geminiMom, pr60Mom, pr60Mas, pr59Mom, ...missingDeadlines]) {
  const isMom = testCase.authority === 'MOM';
  const { missingDeadline } = testCase;
  defaultSourceCache.clear();
  let sourceHtml = isMom
    ? readFileSync(new URL(`../fixtures/statutoryCoverageSources/${mom.sourceFixture}`, import.meta.url), 'utf8')
    : undefined;
  if (testCase.liveStyle) sourceHtml = `<p>${liveLead}</p>` + sourceHtml;
  if (missingDeadline) {
    sourceHtml = sourceHtml.split('\n').filter(line => !line.includes('<strong>' + missingDeadline.days + ' days</strong>')).join('\n');
  }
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
          assert.doesNotMatch(user, /issue-plan/, 'framing must not create a synthetic issue in the packet');
          if (isMom) {
            assert.match(system, /practical next steps, give concrete actions in a separate concise APPLICATION or RULE with the same issueId/);
            assert.match(system, /Use only admitted rules in supportIds and fact-current-question in factRefs/);
          } else {
            assert.match(system, /applicability is unresolved or the user asks what facts are needed, keep verified general RULE claims and add a separate LIMITATION with the same issueId/);
            assert.match(system, /that issue's admitted passages\. Cite those passages in supportIds and relevant user facts in factRefs/);
            assert.match(system, /Never cite gap-\* IDs in RULE or APPLICATION/);
          }
          if (missingDeadline) {
            assert.ok(!packet.evidencePassages.some(passage =>
              passage.completeAdmittedPassage.toLowerCase().includes('within ' + missingDeadline.days + ' days after the end of the salary period')));
            return reply({ claims: [] });
          }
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
    if (testCase === geminiMom || missingDeadline) {
      const conceptGaps = workstreams.gaps.filter(gap => gap.code === 'ISSUE_CONCEPT_UNCOVERED');
      if (missingDeadline) {
        assert.ok(conceptGaps.some(gap => gap.reason.includes(missingDeadline.conceptId)), JSON.stringify(workstreams.gaps));
        continue;
      }
      assert.deepEqual(conceptGaps, []);
    }
    assert.deepEqual(stages, ['question_understanding', 'grounded_synthesis', 'claim_verification']);
    assert.equal(result.answerPath, 'AI_GROUNDED_SYNTHESIS');
    assert.deepEqual(workstreams.issuePlan.issues.map(issue => [issue.subject, issue.status, issue.mappedTopicIds]),
      (testCase.interpretation || interpretation(testCase)).issues.map(issue =>
        [testCase === pr59Mom ? 'MOM ordinary salary and overtime payment deadlines' : issue.subject,
          'MAPPED', [isMom ? 'mom-salary-payment' : 'mas-fund-management-exemptions']]));
    if ([liveMom, pr60Mom, pr59Mom].includes(testCase)) {
      assert.equal(workstreams.issuePlan.issues[0].evidenceRequirement, 'AUTHORITATIVE_SOURCE');
      assert.equal(workstreams.workstreams[0].issues[0].applicationStatus, 'NOT_REQUIRED');
      assert.ok(!workstreams.gaps.some(gap => gap.code === 'ISSUE_CONCEPT_UNCOVERED'), JSON.stringify(workstreams.gaps));
      assert.ok(!workstreams.gaps.some(gap => gap.code === 'UNROUTED_MATERIAL_CONCEPT' || gap.issueId === 'issue-plan'),
        JSON.stringify(workstreams.gaps));
    }
    if (!isMom) {
      for (const issue of workstreams.issuePlan.issues) {
        assert.equal(issue.evidenceRequirement, 'AUTHORITATIVE_SOURCE_AND_CASE_FACTS');
      }
      for (const issue of workstreams.workstreams.flatMap(stream => stream.issues)) {
        assert.equal(issue.evidenceStatus, 'VERIFIED');
        assert.equal(issue.applicationStatus, 'UNRESOLVED');
        assert.ok(issue.sources.some(source => source.id === MAS_REVIEWED_FUND_MANAGEMENT_GUIDANCE.id &&
          source.provenance === 'LOCAL_STATIC'));
      }
      assert.ok(!workstreams.gaps.some(gap => gap.code === 'UNROUTED_MATERIAL_CONCEPT' || gap.issueId === 'issue-plan'),
        JSON.stringify(workstreams.gaps));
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
      const payrollSteps = verifierPacket.claims.find(claim => claim.claimId === 'c3');
      assert.equal(payrollSteps.issue.issueId, workstreams.issuePlan.issues[0].id);
      assert.deepEqual(payrollSteps.citedPassages.map(passage => passage.issueId), [payrollSteps.issue.issueId, payrollSteps.issue.issueId]);
      assert.match(payrollSteps.citedPassages[0].completeAdmittedPassage, /within 7 days/i);
      assert.match(payrollSteps.citedPassages[1].completeAdmittedPassage, /within 14 days/i);
      assert.ok(payrollSteps.citedFacts.some(fact => fact.id === 'fact-current-question'));
      assert.ok(verification.claims.filter(claim => ['c1', 'c2', 'c3'].includes(claim.claimId)).every(claim =>
        claim.admittedPassageIds.length > 0 && claim.semanticSupport === 'SUPPORTED'));
      assert.match(result.messageText, /Ordinary salary must be paid within 7 days/i);
      assert.match(result.messageText, /Overtime pay must be paid within 14 days/i);
      assert.match(result.messageText, /Track the salary period end and set separate payroll deadlines/i);
    } else {
      assert.deepEqual(verification.admittedClaimIds, ['licence', 'exemption', 'facts']);
      assert.deepEqual(verification.withheldClaimIds, ['unsupported-eligibility', 'gap-only-facts']);
      assert.equal(verification.claims.find(claim => claim.claimId === 'gap-only-facts').withheldReason, 'EVIDENCE_GAP_NON_LIMITATION');
      assert.ok(!verifierPacket.claims.some(claim => claim.claimId === 'gap-only-facts'));
      const factLimitation = verifierPacket.claims.find(claim => claim.claimId === 'facts');
      assert.equal(factLimitation.kind, 'LIMITATION');
      assert.equal(factLimitation.issue.applicationStatus, 'UNRESOLVED');
      assert.equal(factLimitation.citedPassages.length, 1);
      assert.equal(factLimitation.citedPassages[0].issueId, factLimitation.issue.issueId);
      assert.match(factLimitation.citedPassages[0].completeAdmittedPassage, /existing class exemption/);
      assert.ok(factLimitation.citedFacts.some(fact => fact.id === 'fact-current-question'));
      assert.equal(verification.claims.find(claim => claim.claimId === 'unsupported-eligibility').semanticSupport, 'SUPPORTED');
      assert.match(result.messageText, /Capital Markets Services (?:\(CMS\) )?licence/i);
      assert.match(result.messageText, /class exemption removes the licence requirement only where its conditions are met/i);
      assert.match(result.messageText, /investor classifications/i);
      assert.doesNotMatch(result.messageText, /Your planned business qualifies/i);
    }
  } finally {
    globalThis.fetch = originalFetch;
    defaultSourceCache.clear();
  }
}

console.log('Phase 5 Gemini baseline MOM and MAS advisory regressions passed.');
