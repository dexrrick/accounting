import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { cleanHtmlText } from '../../src/retrieval/sourceAdapters.ts';
import { IRAS_ORDINARY_INPUT_TAX_CONDITIONS } from '../../src/standards/irasReviewedGstGuidance.ts';

// Registries read the Singapore date at startup. Replay the reviewed
// sources as of the baseline date without extending their audit windows.
const SystemDate = globalThis.Date;
globalThis.Date = class extends SystemDate {
  constructor(...args) {
    super(...(args.length ? args : ['2026-12-07T08:00:00Z']));
  }
};
const { processAccountingQuery } = await import('../../src/services/geminiService.ts');
const { validateSemanticQuestionInterpretation } = await import('../../src/services/semanticQuestionUnderstanding.ts');

const model = 'gemini-3.5-flash-lite';
const query = "Our GST-registered Singapore company bought a private motor car for business use. We are not a motor dealer or driving school. Can we recover the input GST, and what restrictions or exceptions should we check? I only need advice, not a journal.";
const interpretation = {
  schemaVersion: 2, jurisdiction: ['Singapore'], authorityCandidates: ['IRAS'], contextualAuthorities: [],
  domain: 'IRAS_GST', population: 'COMPANY', primarySubject: 'input GST recovery on private motor car',
  concepts: [{ concept: 'private motor car', role: 'PRIMARY' }, { concept: 'input GST recovery', role: 'RELATED' }],
  requestedOperation: 'CHECK_ELIGIBILITY', factsExplicitlyProvided: [
    'Our GST-registered Singapore company bought a private motor car for business use.',
    'We are not a motor dealer or driving school.'
  ], confidence: 0.98,
  issues: [{
    subject: 'input GST recovery eligibility for private motor car', domain: 'IRAS_GST', population: 'COMPANY',
    governingAuthorities: ['IRAS'], contextualAuthorities: [], operation: 'CHECK_ELIGIBILITY', mappedTopicIds: [],
    evidenceRequirement: 'AUTHORITATIVE_SOURCE_AND_CASE_FACTS', confidence: 0.98
  }]
};
assert.ok(validateSemanticQuestionInterpretation(interpretation, query));

const provider = { activeProvider: 'gemini', gemini: { apiKey: 'offline-baseline-test-key' } };
const providerUrl = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
const originalFetch = globalThis.fetch;
const motorCarList = readFileSync(new URL('../fixtures/iras-motor-car-qualified-list.txt', import.meta.url), 'utf8')
  .replaceAll('\r\n', '\n').trim();
const reply = value => Response.json({
  candidates: [{ content: { parts: [{ text: JSON.stringify(value) }] }, finishReason: 'STOP' }],
  usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 35 }
});

// Replay the split issues and varied concept wording reported for Groq case 3a.
const splitInterpretation = {
  ...interpretation,
  concepts: [
    { concept: 'input GST recovery eligibility', role: 'PRIMARY' },
    { concept: 'private motor car purchase', role: 'RELATED' },
    { concept: 'restrictions and exceptions', role: 'RELATED' },
    { concept: 'GST restrictions', role: 'RELATED' },
    { concept: 'business use', role: 'RELATED' },
    { concept: 'motor dealer', role: 'RELATED' },
    { concept: 'driving school', role: 'RELATED' }
  ],
  issues: [
    { ...interpretation.issues[0], subject: 'Input GST claim eligibility for a private motor car' },
    { ...interpretation.issues[0], subject: 'Private motor car input-tax restrictions and exceptions', operation: 'EXPLAIN_RULE',
      evidenceRequirement: 'AUTHORITATIVE_SOURCE' }
  ]
};

const unavailable = () => new Response(null, { status: 503 });
const groqCase = JSON.parse(readFileSync(new URL(
  '../../artifacts/phase5-groq-recheck-20261209-pr53/batch-metrics.json', import.meta.url
), 'utf8')).cases.find(row => row.id === '3a');
const definitiveDenial = 'Therefore, the company cannot recover the input GST on this purchase.';

async function runCase({ failUnderstanding = false, failSynthesis = false, meaning = interpretation, testQuery = query, expectDiscovery = false, replayGroqClaims = false, replayGeminiDuplicates = false } = {}) {
  const stages = [];
  let mockFailure;
  let groundedContext;
  let proposedClaims;
  let workstreams;
  const externalFetches = [];

  globalThis.fetch = async (input, init) => {
    try {
      const url = typeof input === 'object' && input?.url ? input.url : String(input);
      if (!url.startsWith(providerUrl.split(':generateContent')[0])) {
        externalFetches.push(url);
        assert.ok(expectDiscovery, `Unexpected external fetch ${url}`);
        return new Response(null, { status: 404 });
      }
      if (url.includes(':streamGenerateContent')) {
        stages.push('accounting_response');
        assert.ok(expectDiscovery, 'the local IRAS match needs no accounting-response call');
        return unavailable();
      }
      assert.equal(url, providerUrl);
      const request = JSON.parse(init.body);
      const system = request.systemInstruction?.parts?.[0]?.text;
      const prompt = request.contents.at(-1).parts[0].text;
      if (prompt.includes('Interpret this question:')) {
        stages.push('question_understanding');
        return failUnderstanding ? unavailable() : reply(meaning);
      }
      if (system.startsWith('EVIDENCE_GROUNDED_SUPPORT_VERIFICATION')) {
        stages.push('claim_verification');
        const packet = JSON.parse(prompt);
        assert.deepEqual(packet.claims.map(item => item.claimId),
          replayGeminiDuplicates ? ['mixed-rule'] : proposedClaims.map(item => item.id));
        for (const claim of packet.claims) {
          assert.ok(claim.citedPassages.length, `claim ${claim.claimId} has independently admitted evidence`);
          assert.deepEqual(claim.citedPassages.map(passage => passage.id),
            proposedClaims.find(proposed => proposed.id === claim.claimId).supportIds);
          if (claim.claimId === 'c3') assert.ok(claim.citedFacts.some(fact => fact.id === 'fact-current-question'));
        }
        if (replayGroqClaims || replayGeminiDuplicates) {
          const mixedRule = packet.claims.find(claim => claim.claimId === 'mixed-rule');
          assert.equal(mixedRule.kind, 'RULE');
          assert.equal(mixedRule.mustRemainConditional, true);
          assert.ok(mixedRule.questionWideUnresolvedFacts.some(fact => /vehicle registration/i.test(fact)));
          assert.match(system, /definitive outcome.*is DEFINITIVE_APPLICATION, never RULE.*mustRemainConditional is true/);
        }
        return reply({ verdicts: packet.claims.map(claim => ({
          claimId: claim.claimId, support: 'SUPPORTED',
          claimType: claim.claimId === 'mixed-rule' ? 'DEFINITIVE_APPLICATION'
            : claim.kind === 'APPLICATION' ? 'CONDITIONAL_APPLICATION' : 'RULE'
        })) });
      }
      assert.ok(system.startsWith('EVIDENCE_GROUNDED_SYNTHESIS'), 'only synthesis follows understanding before verification');
      stages.push('grounded_synthesis');
      assert.match(system, /Cite each provision and figure in supportIds/);
      assert.match(system, /For each APPLICATION, cite admitted rules in supportIds and relevant user facts .* in factRefs/);
      assert.match(system, /Use RULE for general rules only\. Put case-specific conclusions in separate APPLICATION claims/);
      assert.match(system, /UNRESOLVED applicationStatus, open factRequests.*never a definitive yes\/no/);
      const itemSchema = request.generationConfig.responseFormat.text.schema.properties.claims.items;
      assert.ok(itemSchema.required.includes('kind'));
      assert.deepEqual(itemSchema.properties.kind, {
        type: 'string', enum: ['RULE', 'APPLICATION', 'ACCOUNTING', 'LIMITATION']
      });
      const envelope = JSON.parse(prompt);
      const packet = envelope.packet || envelope;
      assert.equal(packet.query, testQuery);
      if (expectDiscovery) return unavailable();
      assert.ok(!packet.facts.some(fact => /^Numerical quantities stated: [ ,]*$/.test(fact.text)));
      const passages = packet.evidencePassages.map(({ bindingRef, ...passage }) => ({
        ...packet.evidenceBindings?.find(binding => binding.id === bindingRef),
        ...passage
      }));
      const restriction = passages.find(passage => /disallowed under Regulation 27/.test(passage.completeAdmittedPassage) &&
        /wholly or partly for business purposes/.test(passage.completeAdmittedPassage));
      const exclusions = passages.find(passage => passage.issueId === restriction?.issueId && passage.completeAdmittedPassage.includes(motorCarList));
      const thirdParty = passages.find(passage => /from 1 Jan 2023.*is used by a third party/i.test(passage.completeAdmittedPassage));
      const connected = passages.find(passage => /both of the following conditions/.test(passage.completeAdmittedPassage) &&
        /not ancillary/.test(passage.completeAdmittedPassage) && /connected person is GST- registered/.test(passage.completeAdmittedPassage));
      const service = passages.find(passage => /pay-per-trip.*chauffeured/.test(passage.completeAdmittedPassage));
      assert.ok(restriction && exclusions && thirdParty && connected && service,
        'the complete motor-car rule, definition, and qualified exception passages reached synthesis');
      if (!failUnderstanding) {
        assert.ok(passages.every(passage => /^IRAS_GST_MOTOR_CAR_/.test(passage.sourceRecordId)),
          'the synthesis packet uses the reviewed motor-car excerpts');
      }
      if (failSynthesis) return unavailable();
      if (replayGroqClaims) {
        const [c1, c2] = groqCase.proposedClaims;
        // Passage IDs are assigned within each packet. Rebind the replay to the same verified premises.
        assert.equal(restriction.sourceRecordId, 'IRAS_GST_MOTOR_CAR_DEFINITION_EXCLUSIONS');
        assert.equal(exclusions.sourceRecordId, restriction.sourceRecordId);
        assert.equal(exclusions.issueId, restriction.issueId);
        const replayCitations = { issueId: restriction.issueId, supportIds: [restriction.id, exclusions.id] };
        const generalRule = {
          ...c1, ...replayCitations,
          text: 'Regulation 27 generally disallows input GST on the purchase of a motor car used by the company or its employees, even for business use. Regulation 25(1) excludes taxis and school-transport cars, among other categories.'
        };
        proposedClaims = [
          generalRule,
          { ...c2, ...replayCitations,
            text: 'If your company or employees use a motor car with no applicable exclusion, input GST on the purchase is blocked. To assess your purchase, confirm the vehicle registration, who uses the vehicle, and whether it is owned or hired.' },
          { ...generalRule, id: 'mixed-rule', text: generalRule.text + ' ' + definitiveDenial }
        ];
        return reply({ claims: proposedClaims });
      }
      const rule = (id, text, passages) => ({
        id, kind: 'RULE', text, issueId: passages[0].issueId, supportIds: passages.map(passage => passage.id), factRefs: []
      });
      proposedClaims = [
        rule('restriction', 'Regulation 27 generally blocks input GST on the purchase and running expenses of a motor car used by the company or its employees, even when the car is used wholly for business. Check whether the vehicle is excluded under Regulation 25(1).', [restriction, exclusions]),
        {
          id: 'recovery', kind: 'APPLICATION', issueId: restriction.issueId, supportIds: [restriction.id, exclusions.id], factRefs: ['fact-current-question'],
          text: 'If your company or its employees use the car and it falls within the Regulation 25(1) definition with no applicable exclusion, the GST on this purchase is blocked even though you bought it for business use.'
        },
        rule('connected', 'For a connected person’s use, check the ordinary input-tax conditions, the extent of recovery of the motor-car expenses and whether the recovery is ancillary to a primary supply. The GST-registered connected person cannot claim input tax on the recovered motor-car expenses.', [connected])
      ];
      if (replayGeminiDuplicates) {
        assert.equal(restriction.sourceRecordId, 'IRAS_GST_MOTOR_CAR_DEFINITION_EXCLUSIONS');
        proposedClaims = [
          rule('restriction-first', restriction.completeAdmittedPassage, [restriction]),
          rule('restriction-repeat', restriction.completeAdmittedPassage, [restriction]),
          rule('exclusions', exclusions.completeAdmittedPassage, [exclusions]),
          { ...rule('mixed-rule', definitiveDenial, [restriction]), factRefs: ['fact-current-question'] }
        ];
      }
      if (failUnderstanding || meaning === splitInterpretation) {
        proposedClaims.push(
          rule('c2', 'The motor car definition caps carriage at 7 passengers exclusive of the driver and its unladen weight at 3,000 kg. The definition excludes vehicles in the listed categories.', [exclusions]),
          {
            id: 'c3', kind: 'APPLICATION', issueId: restriction.issueId, supportIds: [restriction.id, exclusions.id], factRefs: ['fact-current-question'],
            text: 'If your motor car carries more than 7 passengers exclusive of the driver or weighs over 3,000 kilograms unladen, it falls outside the definition in Regulation 25(1). Check the dealer exclusion under Regulation 25(1)(f) and the driving-school exclusion under Regulation 25(1)(h).'
          }
        );
      }
      return reply({ claims: proposedClaims });
    } catch (error) {
      mockFailure = error;
      throw error;
    }
  };

  try {
    const result = await processAccountingQuery(testQuery, null, 'SFRS_I', provider, undefined, [],
      { journal: false, statutory: true }, {
        onGroundedContext: value => { groundedContext = value; },
        onAuthorityWorkstreams: value => { workstreams = value; }
      });
    if (mockFailure) throw mockFailure;
    return { result, groundedContext, stages, externalFetches, workstreams };
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function assertNoJournalGroups(result) {
  assert.equal(result.scenarioState.directGroups.length, 0);
  assert.equal(result.scenarioState.committedDirectGroups?.length ?? 0, 0);
  assert.equal(result.scenarioState.projectedGroups?.length ?? 0, 0);
}

try {
  const { result, groundedContext, stages } = await runCase();
  assert.deepEqual(stages, ['question_understanding', 'grounded_synthesis', 'claim_verification']);
  assert.equal(groundedContext.sourceMapFallbackTrace.path, 'NOT_NEEDED');
  assert.deepEqual(groundedContext.evidenceQuality.uncoveredTopicIds, []);
  assert.deepEqual(groundedContext.evidenceQuality.uncoveredConcepts, []);
  const reviewed = groundedContext.evidenceQuality.eligibleRecords.filter(record => /^IRAS_GST_MOTOR_CAR_/.test(record.id));
  assert.equal(reviewed.length, 2);
  assert.ok(reviewed.every(record => record.sourceStatus === 'VERIFIED' && record.provenance === 'LOCAL_STATIC' &&
    record.evidenceTier === 'OFFICIAL_GUIDANCE' && record.isVerbatimText));
  const nativeCapture = readFileSync(new URL('../fixtures/statutoryKnowledge20261027b/iras-mas-input-tax-native.html', import.meta.url));
  const native = reviewed.find(record => record.id === 'IRAS_GST_MOTOR_CAR_CLAIM_CONDITIONS');
  const normalizeHtmlTable = text => text.replace(/\s+/g, ' ').replace(/\s+\|\s+/g, ' ').trim();
  assert.equal(native.documentHash, createHash('sha256').update(nativeCapture).digest('hex'));
  const ordinaryConditionsSuffix = `\n\n${IRAS_ORDINARY_INPUT_TAX_CONDITIONS}`;
  assert.ok(native.sourceText.endsWith(ordinaryConditionsSuffix));
  // The numbered conditions come from a separate heading and are checked against the native capture in Phase 6.
  const motorAccordion = native.sourceText.slice(0, -ordinaryConditionsSuffix.length);
  assert.ok(motorAccordion.length > 0);
  assert.ok(normalizeHtmlTable(cleanHtmlText(nativeCapture.toString())).includes(normalizeHtmlTable(motorAccordion)),
    'the complete motor-car accordion matches a contiguous passage in the retained native capture');
  const detailedCapture = JSON.parse(readFileSync(new URL(
    '../../artifacts/advisory-quality-review-20261110/answers/iras-private-car.json', import.meta.url
  ), 'utf8')).authorityWorkstreams.workstreams.find(stream => stream.authority === 'IRAS').sources[0];
  const detailed = reviewed.find(record => record.id === 'IRAS_GST_MOTOR_CAR_DEFINITION_EXCLUSIONS');
  assert.equal(detailed.documentHash, detailedCapture.documentHash);
  assert.ok(detailedCapture.sourceText.includes(detailed.sourceText),
    'the restriction and complete definition list match a contiguous passage in the retained Motor Vehicles capture');
  assert.equal(result.answerPath, 'AI_GROUNDED_SYNTHESIS');
  assert.match(result.messageText, /Regulation 27 generally blocks input GST/);
  assert.match(result.messageText, /the GST on this purchase is blocked even though you bought it for business use/);
  assert.match(result.messageText, /extent of recovery of the motor-car expenses/);
  assert.ok(result.scenarioState.officialAnswerLinks.some(link => /\/Motor-Vehicles-Expenses$/.test(link.url)));
  assertNoJournalGroups(result);

  const split = await runCase({ meaning: splitInterpretation });
  assert.equal(split.groundedContext.questionUnderstanding.interpretation.issues.length, 2);
  assert.deepEqual(split.stages, ['question_understanding', 'grounded_synthesis', 'claim_verification']);
  assert.deepEqual(split.externalFetches, []);
  assert.equal(split.groundedContext.sourceMapFallbackTrace.path, 'NOT_NEEDED');
  assert.deepEqual(split.groundedContext.evidenceQuality.uncoveredTopicIds, []);
  assert.deepEqual(split.groundedContext.evidenceQuality.uncoveredConcepts, []);
  assert.equal(split.result.answerPath, 'AI_GROUNDED_SYNTHESIS');
  assert.match(split.result.messageText, /Regulation 27 generally blocks input GST/);
  assert.ok(split.result.messageText.includes(motorCarList));
  assert.deepEqual(split.result.synthesisVerification.withheldClaimIds, []);
  assertNoJournalGroups(split.result);

  const groq = await runCase({ meaning: { ...interpretation, ...groqCase.semanticV2 }, replayGroqClaims: true });
  assert.deepEqual(groq.externalFetches, []);
  assert.deepEqual(groq.stages, ['question_understanding', 'grounded_synthesis', 'claim_verification']);
  assert.equal(groq.result.answerPath, 'AI_GROUNDED_SYNTHESIS');
  assert.deepEqual(groq.result.synthesisVerification.admittedClaimIds, ['c1', 'c2']);
  const mixedRule = groq.result.synthesisVerification.claims.find(claim => claim.claimId === 'mixed-rule');
  assert.equal(mixedRule.semanticSupport, 'SUPPORTED');
  assert.equal(mixedRule.withheldReason, 'SEMANTIC_VERIFICATION_REJECTED');
  assert.ok(!groq.result.messageText.includes(definitiveDenial));
  assert.match(groq.result.messageText, /Regulation 27 generally disallows input GST/);
  assert.ok(groq.result.messageText.includes(motorCarList), 'the two-passage rule renders all Regulation 25(1)(a)–(h) exclusions');
  assert.match(groq.result.messageText, /confirm the vehicle registration/);
  assertNoJournalGroups(groq.result);

  const duplicate = await runCase({ replayGeminiDuplicates: true });
  assert.deepEqual(duplicate.result.synthesisVerification.admittedClaimIds,
    ['restriction-first', 'restriction-repeat', 'exclusions']);
  assert.deepEqual(duplicate.result.synthesisVerification.withheldClaimIds, ['mixed-rule']);
  assert.equal(duplicate.result.messageText.match(/disallowed under Regulation 27/g)?.length, 1);
  assert.ok(duplicate.result.messageText.includes(motorCarList));
  assert.ok(!duplicate.result.messageText.includes(definitiveDenial));
  assertNoJournalGroups(duplicate.result);

  const distinctIssue = {
    ...splitInterpretation.issues[1], subject: 'GST reverse charge on imported services', mappedTopicIds: []
  };
  const distinct = await runCase({
    meaning: { ...splitInterpretation, issues: [...splitInterpretation.issues, distinctIssue],
      concepts: [...splitInterpretation.concepts, { concept: 'GST reverse charge on imported services', role: 'RELATED' }] },
    testQuery: `${query} Separately, explain GST reverse charge on imported services.`, expectDiscovery: true
  });
  assert.ok(distinct.externalFetches.length > 0);
  assert.notEqual(distinct.groundedContext.sourceMapFallbackTrace.path, 'NOT_NEEDED');
  const reverseCharge = distinct.workstreams.workstreams.flatMap(stream => stream.issues)
    .find(issue => issue.subject === distinctIssue.subject);
  assert.ok(reverseCharge?.lifecycle.retrievalAttempted, 'the separate reverse-charge issue attempts its own discovery');
  assert.equal(reverseCharge.evidenceStatus, 'INSUFFICIENT', 'failed offline retrieval remains an evidence gap');

  const recovered = await runCase({ failUnderstanding: true });
  assert.deepEqual(recovered.stages, [
    'question_understanding', 'question_understanding', 'grounded_synthesis', 'claim_verification'
  ]);
  assert.equal(recovered.groundedContext.questionUnderstanding.mode, 'DETERMINISTIC_FALLBACK');
  assert.equal(recovered.groundedContext.sourceMapFallbackTrace.path, 'NOT_NEEDED');
  const classification = recovered.groundedContext.classification;
  assert.equal(classification.intent, 'STATUTORY_ADVISORY');
  assert.equal(classification.accountingAnalysisRequired, false);
  assert.equal(classification.journalEntryRequired, false);
  assert.deepEqual(classification.authorities, ['IRAS']);
  assert.deepEqual(classification.domains, ['IRAS_GST']);
  assert.equal(classification.multiAuthority, false);
  assert.equal(recovered.result.answerPath, 'AI_GROUNDED_SYNTHESIS');
  assert.equal(recovered.result.providerStatus, 'SUCCEEDED');
  assert.match(recovered.result.messageText, /Regulation 27 generally blocks input GST/);
  assert.match(recovered.result.messageText, /the GST on this purchase is blocked even though you bought it for business use/);
  assert.ok(recovered.result.messageText.includes(motorCarList),
    'the shortened list rule renders the full, admitted Regulation 25(1) exclusions');
  for (const id of ['c2', 'c3']) {
    const decision = recovered.result.synthesisVerification.claims.find(claim => claim.claimId === id);
    assert.equal(decision?.outcome, 'ADMITTED');
    assert.equal(decision?.semanticSupport, 'SUPPORTED');
    assert.ok(!Object.hasOwn(decision, 'withheldReason'));
  }
  assert.ok(recovered.result.scenarioState.officialAnswerLinks.some(link => /\/Motor-Vehicles-Expenses$/.test(link.url)));
  assertNoJournalGroups(recovered.result);

  const fallback = await runCase({ failUnderstanding: true, failSynthesis: true });
  // A transient 503 gets one bounded retry at each generation stage.
  assert.deepEqual(fallback.stages, ['question_understanding', 'question_understanding', 'grounded_synthesis', 'grounded_synthesis']);
  assert.equal(fallback.result.answerPath, 'AI_GROUNDED_SYNTHESIS_FALLBACK');
  assert.equal(fallback.result.advisoryFailureStatus, 'OTHER');
  const message = fallback.result.messageText;
  assert.match(message, /The provider could not complete the answer/);
  assert.match(message, /Regulation 27/);
  assert.match(message, /Regulation 25\(1\)/);
  assert.ok(message.replace(/^> ?/gm, '').includes(motorCarList),
    'the fallback quotes the complete Regulation 25(1) exclusions');
  assert.doesNotMatch(message, /Other authority requirements have not been verified/);
  assertNoJournalGroups(fallback.result);
} finally {
  globalThis.Date = SystemDate;
}
console.log('Phase 5 IRAS offline Gemini baseline passed');
