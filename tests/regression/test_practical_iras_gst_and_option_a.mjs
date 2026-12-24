import assert from 'node:assert/strict';
import { processAccountingQuery } from '../../src/services/geminiService.ts';
import { UNIFIED_SOURCE_REGISTRY } from '../../src/standards/unifiedSourceModel.ts';
import { hasVerifiedSourceUrlProvenance } from '../../src/standards/approvedSourceRegistry.ts';
import { isEligibleForOptionAGeneralGuidance } from '../../src/services/practicalAdvisorySynthesis.ts';
import { evaluateSingaporeTaxPractical } from '../../src/services/singaporeTaxCalculator.ts';

const benchmarkQuestions = [
  {
    id: 'Q1',
    query: 'Our Singapore-incorporated company has annual revenue of SGD 3.5 million, derives only 17% corporate income, and does not claim foreign tax credit, group relief, investment allowance, or carry-back. Does it qualify for Form C-S or Form C-S (Lite), and what is the filing deadline?',
    domain: 'IRAS_INCOME_TAX',
    assertResult(res) {
      assert.equal(res.displayFullAnswer, true, 'Q1 displayFullAnswer must be true');
      assert.match(res.messageText, /qualifies to file Form C-S/i);
      assert.match(res.messageText, /30 November/i);
      assert.doesNotMatch(res.messageText, /incomplete for this question/i);
    }
  },
  {
    id: 'Q2',
    query: 'Our Singapore business crossed SGD 1,000,000 in taxable turnover at the end of the 2026 calendar year under compulsory retrospective GST registration. By what date must we apply to IRAS and what is the effective date of GST registration?',
    domain: 'IRAS_GST',
    assertResult(res) {
      assert.equal(res.displayFullAnswer, true, 'Q2 displayFullAnswer must be true');
      assert.match(res.messageText, /30 January 2027/);
      assert.match(res.messageText, /1 March 2027/);
    }
  },
  {
    id: 'Q3',
    query: 'Calculate the output GST payable and net revenue for a SGD 1,090 GST-inclusive local standard-rated supply at 9% GST.',
    domain: 'IRAS_GST',
    assertResult(res) {
      assert.equal(res.displayFullAnswer, true, 'Q3 displayFullAnswer must be true');
      assert.match(res.messageText, /SGD 90\.00/);
      assert.match(res.messageText, /SGD 1,000\.00/);
      assert.match(res.messageText, /9\/109/);
    }
  },
  {
    id: 'Q4',
    query: 'A company incurred SGD 25,000 on qualifying non-structural office renovation (flooring and fixed partitions) in YA 2026. How much Section 14N renovation and refurbishment deduction can it claim per Year of Assessment or under the 1-year write-off election?',
    domain: 'IRAS_INCOME_TAX',
    assertResult(res) {
      assert.equal(res.displayFullAnswer, true, 'Q4 displayFullAnswer must be true');
      assert.match(res.messageText, /SGD 8,333\.33/);
      assert.match(res.messageText, /SGD 25,000\.00/);
      assert.match(res.messageText, /300,000/);
      assert.ok(
        !res.messageText.includes('Nature of the expense and what was acquired or supplied'),
        'Q4 must not emit redundant generic expense boilerplate'
      );
      assert.ok(
        !res.messageText.includes('Description and scope of the renovation'),
        'Q4 must not emit redundant renovation scope boilerplate'
      );
    }
  },
  {
    id: 'Q5',
    query: 'A Singapore company incurred SGD 12,000 in staff medical expenses while total qualifying employee remuneration was SGD 1,000,000, and it has not implemented any Portable Medical Benefits Scheme (PMBS). Under Section 14(5), how much medical expense is tax-deductible and how much must be added back?',
    domain: 'IRAS_INCOME_TAX',
    assertResult(res) {
      assert.equal(res.displayFullAnswer, true, 'Q5 displayFullAnswer must be true');
      assert.match(res.messageText, /SGD 10,000\.00/);
      assert.match(res.messageText, /SGD 2,000\.00/);
      assert.match(res.messageText, /1%/);
    }
  },
  {
    id: 'Q6',
    query: 'A company paid SGD 3,200 for petrol, maintenance, and parking on an S-plated private passenger car used by a director for client visits. How much is tax-deductible under Section 15(1)(k) for corporate income tax?',
    domain: 'IRAS_INCOME_TAX',
    assertResult(res) {
      assert.equal(res.displayFullAnswer, true, 'Q6 displayFullAnswer must be true');
      assert.match(res.messageText, /SGD 0\.00/);
      assert.match(res.messageText, /SGD 3,200\.00/);
      assert.match(res.messageText, /non-deductible/i);
      assert.match(res.messageText, /Section 15\(1\)\(k\)/i);
    }
  },
  {
    id: 'Q7',
    query: 'A qualifying newly incorporated Singapore company in its first Year of Assessment has normal chargeable income of SGD 150,000 under the Start-Up Tax Exemption (SUTE) scheme. How much income is tax-exempt?',
    domain: 'IRAS_INCOME_TAX',
    assertResult(res) {
      assert.equal(res.displayFullAnswer, true, 'Q7 displayFullAnswer must be true');
      assert.match(res.messageText, /SGD 100,000\.00/);
      assert.match(res.messageText, /SGD 75,000\.00/);
      assert.match(res.messageText, /SGD 25,000\.00/);
    }
  },
  {
    id: 'Q8',
    query: 'A newly incorporated Singapore company prepared its first financial statements covering 15 months from incorporation to its first Financial Year End. How does IRAS determine its corporate tax basis period and Years of Assessment?',
    domain: 'IRAS_INCOME_TAX',
    assertResult(res) {
      assert.equal(res.displayFullAnswer, true, 'Q8 displayFullAnswer must be true');
      assert.match(res.messageText, /3 months/i);
      assert.match(res.messageText, /12 months/i);
      assert.match(res.messageText, /two separate basis periods/i);
    }
  }
];

const originalFetch = globalThis.fetch;

try {
  // ---------------------------------------------------------------------------
  // 1. Offline suite (provider = undefined, globalThis.fetch throws)
  // ---------------------------------------------------------------------------
  globalThis.fetch = async () => {
    throw new Error('Offline mode: network fetch must not be called.');
  };

  for (const item of benchmarkQuestions) {
    const res = await processAccountingQuery(item.query, null, 'SFRS_I', undefined);
    item.assertResult(res);
    assert.deepEqual(res.scenarioState.directGroups || [], [], `${item.id} offline keeps directGroups empty`);
  }
  console.log('Part 1 passed: all 8 benchmark questions offline.');

  // ---------------------------------------------------------------------------
  // 2. Online suite with mocked gemini-3.5-flash-lite returning generic
  //    subject + mappedTopicIds: [] in question_understanding
  // ---------------------------------------------------------------------------
  const geminiProvider = {
    activeProvider: 'gemini',
    gemini: { apiKey: 'test-gemini-flash-lite-key', model: 'gemini-3.5-flash-lite' },
    openai: {},
    azure: {}
  };

  let activeOnlineItem = benchmarkQuestions[0];
  let optionAMode = false;
  let optionARequested = false;
  let fabricatedMode = false;
  let strictStatutoryMode = false;
  let suteUnitSwapMode = false;

  const geminiJsonResponse = payload =>
    new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }],
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 40 }
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );

  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'object' && input?.url ? input.url : String(input);
    if (!url.includes('generativelanguage.googleapis.com')) {
      throw new Error(`Unexpected external fetch during mocked test: ${url}`);
    }
    const body = JSON.parse(String(init?.body || '{}'));
    const systemText = body.systemInstruction?.parts?.[0]?.text || '';
    const userText = body.contents?.[0]?.parts?.[0]?.text || '';

    if (userText.includes('Interpret this question:')) {
      if (fabricatedMode) {
        return geminiJsonResponse({
          schemaVersion: 2,
          jurisdiction: ['Singapore'],
          authorityCandidates: [],
          contextualAuthorities: [],
          domain: 'UNKNOWN',
          population: 'COMPANY',
          primarySubject: 'fictional Singapore Widgets Code section 900 filing deadline',
          concepts: [{ concept: 'fictional Singapore Widgets Code section 900 filing deadline', role: 'PRIMARY' }],
          requestedOperation: 'FILING_REQUIREMENT',
          requiresUserSpecificFacts: false,
          factsExplicitlyProvided: [],
          confidence: 0.96,
          issues: [{
            subject: 'fictional Singapore Widgets Code section 900 filing deadline',
            population: 'COMPANY',
            domain: 'UNKNOWN',
            governingAuthorities: [],
            contextualAuthorities: [],
            operation: 'FILING_REQUIREMENT',
            mappedTopicIds: [],
            evidenceRequirement: 'AUTHORITATIVE_SOURCE',
            confidence: 0.96
          }]
        });
      }

      if (optionAMode || strictStatutoryMode) {
        return geminiJsonResponse({
          schemaVersion: 2,
          jurisdiction: ['Singapore'],
          authorityCandidates: ['IRAS'],
          contextualAuthorities: [],
          domain: 'IRAS_INCOME_TAX',
          population: 'COMPANY',
          primarySubject: 'Section 14R pre-commencement expenses deduction',
          concepts: [{ concept: 'Section 14R pre-commencement expenses deduction', role: 'PRIMARY' }],
          requestedOperation: 'DETERMINE_TREATMENT',
          requiresUserSpecificFacts: true,
          factsExplicitlyProvided: [],
          confidence: 0.95,
          issues: [{
            subject: 'Section 14R pre-commencement expenses deduction',
            population: 'COMPANY',
            domain: 'IRAS_INCOME_TAX',
            governingAuthorities: ['IRAS'],
            contextualAuthorities: [],
            operation: 'DETERMINE_TREATMENT',
            mappedTopicIds: [],
            evidenceRequirement: 'AUTHORITATIVE_SOURCE_AND_CASE_FACTS',
            confidence: 0.95
          }]
        });
      }

      return geminiJsonResponse({
        schemaVersion: 2,
        jurisdiction: ['Singapore'],
        authorityCandidates: ['IRAS'],
        contextualAuthorities: [],
        domain: activeOnlineItem.domain,
        population: 'COMPANY',
        primarySubject: 'Singapore corporate tax treatment',
        concepts: [{ concept: 'Singapore corporate tax treatment', role: 'PRIMARY' }],
        requestedOperation: 'DETERMINE_TREATMENT',
        requiresUserSpecificFacts: true,
        factsExplicitlyProvided: [],
        confidence: 0.95,
        issues: [{
          subject: 'Singapore corporate tax treatment',
          population: 'COMPANY',
          domain: activeOnlineItem.domain,
          governingAuthorities: ['IRAS'],
          contextualAuthorities: [],
          operation: 'DETERMINE_TREATMENT',
          mappedTopicIds: [],
          evidenceRequirement: 'AUTHORITATIVE_SOURCE_AND_CASE_FACTS',
          confidence: 0.95
        }]
      });
    }

    if (systemText.startsWith('EVIDENCE_GROUNDED_SYNTHESIS')) {
      const parsed = JSON.parse(userText);
      const packet = parsed.packet || parsed;
      const passage = packet.evidencePassages[0];
      assert.ok(passage, `${activeOnlineItem.id} synthesis packet must include an admitted passage`);
      if (suteUnitSwapMode) {
        const practicalOutput = (packet.trustedDeterministicOutputs || []).find(
          item => item.kind === 'PRACTICAL_TAX_EVALUATION'
        );
        return geminiJsonResponse({
          claims: [
            {
              id: 'c-unit-swap',
              kind: 'RULE',
              text: 'The 75% corporate tax rate applies to the company.',
              supportIds: [passage.id],
              factRefs: [],
              ...(passage.issueId ? { issueId: passage.issueId } : {})
            },
            ...(practicalOutput ? [{
              id: 'c-unit-swap-citing-calc',
              kind: 'RULE',
              text: 'The 75% corporate tax rate applies under SUTE.',
              supportIds: [passage.id, practicalOutput.id],
              factRefs: [],
              ...(passage.issueId ? { issueId: passage.issueId } : {})
            }] : [])
          ]
        });
      }
      // Return a general rule sentence from the admitted passage; retainMissingPracticalTaxClaims
      // must supply the exact verified practical calculation when figures/dates are omitted.
      const firstSentence = passage.completeAdmittedPassage.split(/(?<=[.!?])\s+/)[0] || passage.completeAdmittedPassage;
      return geminiJsonResponse({
        claims: [{
          id: 'c1',
          kind: 'RULE',
          text: firstSentence,
          supportIds: [passage.id],
          factRefs: [],
          ...(passage.issueId ? { issueId: passage.issueId } : {})
        }]
      });
    }

    if (systemText.startsWith('EVIDENCE_GROUNDED_SUPPORT_VERIFICATION')) {
      const packet = JSON.parse(userText);
      return geminiJsonResponse({
        verdicts: packet.claims.map(claim => ({
          claimId: claim.claimId,
          support: 'SUPPORTED',
          claimType: 'RULE'
        }))
      });
    }

    if (systemText.includes('The verified statutory/accounting evidence pipeline did not match a complete verified primary source passage')) {
      optionARequested = true;
      const payload = JSON.parse(userText);
      const candidateIds = (payload.candidateSources || []).map(item => item.id);
      const chosenId = candidateIds[0];
      return geminiJsonResponse({
        directAnswer: 'Section 14R of the Income Tax Act 1947 may allow certain revenue expenses incurred in the 12 months preceding the deemed date of commencement of business to be deducted, subject to statutory conditions. <script>alert(1)</script> See https://evil.example/fake for details.',
        keyPoints: [
          'Expenses must be revenue in nature and not otherwise prohibited under Section 15. [fake](https://evil.example/fake)',
          'Verify the deemed date of business commencement and whether the expenditure falls within the statutory 1-year lookback window.'
        ],
        conditionsToVerify: [
          'Confirm the exact date business commenced (first dollar of revenue or commercial commencement) versus expenses incurred 18 months earlier. <img src=x onerror=alert(1)>'
        ],
        relatedSourceIds: chosenId ? [chosenId, 'NON_EXISTENT_FABRICATED_ID'] : ['NON_EXISTENT_FABRICATED_ID']
      });
    }

    return geminiJsonResponse({
      directAnswer: 'General accounting/statutory placeholder response.'
    });
  };

  for (const item of benchmarkQuestions) {
    activeOnlineItem = item;
    const res = await processAccountingQuery(
      item.query,
      null,
      'SFRS_I',
      geminiProvider,
      'gemini-3.5-flash-lite'
    );
    assert.equal(res.answerPath, 'AI_GROUNDED_SYNTHESIS', `${item.id} online must use AI_GROUNDED_SYNTHESIS`);
    item.assertResult(res);
    assert.deepEqual(res.scenarioState.directGroups || [], [], `${item.id} online keeps directGroups empty`);
    assert.doesNotMatch(
      res.messageText,
      /Some claims could not be established from the admitted evidence and stated facts, so they have been withheld\./,
      `${item.id} must not print withheld warning when practical claim covers the issue`
    );
    const links = res.scenarioState.officialAnswerLinks || [];
    assert.ok(links.length > 0, `${item.id} must attach verified officialAnswerLinks`);
    for (const link of links) {
      assert.match(
        link.url,
        /^https:\/\/(?:www\.)?(?:iras\.gov\.sg|sso\.agc\.gov\.sg)\//,
        `${item.id} link must be a verified IRAS/SSO URL: ${link.url}`
      );
    }
  }
  console.log('Part 2 passed: all 8 benchmark questions online with generic flash-lite subject & mappedTopicIds: [].');

  // ---------------------------------------------------------------------------
  // 3. Option A Tiered-Provenance General Guidance on an unmapped Singapore tax
  //    question (Section 14R pre-commencement expenses)
  // ---------------------------------------------------------------------------
  optionAMode = true;
  optionARequested = false;
  const section14RQuery = 'Does Section 14R allow a deduction for pre-commencement marketing expenses incurred 18 months before our Singapore company made its first sale?';
  const optionARes = await processAccountingQuery(
    section14RQuery,
    null,
    'SFRS_I',
    geminiProvider,
    'gemini-3.5-flash-lite'
  );
  assert.equal(optionARequested, true, 'Option A guidance generator must be invoked for unmapped Section 14R query');
  assert.equal(optionARes.answerPath, 'AI_OPTION_A_GENERAL_GUIDANCE');
  assert.equal(optionARes.displayFullAnswer, true);
  assert.ok(optionARes.messageText.includes('General Guidance (Unverified'));
  assert.doesNotMatch(optionARes.messageText, /evil\.example/i);
  assert.doesNotMatch(optionARes.messageText, /<script/i);
  assert.doesNotMatch(optionARes.messageText, /<img/i);
  assert.deepEqual(optionARes.scenarioState.directGroups || [], [], 'Option A keeps directGroups empty');
  const optionALinks = optionARes.scenarioState.officialAnswerLinks || [];
  for (const link of optionALinks) {
    const matchedRecord = Object.values(UNIFIED_SOURCE_REGISTRY).find(
      record => (record.canonicalSourceUrl || record.officialSourceUrl) === link.url
    );
    assert.ok(matchedRecord && hasVerifiedSourceUrlProvenance(matchedRecord), `Option A link must come from UNIFIED_SOURCE_REGISTRY: ${link.url}`);
  }
  optionAMode = false;
  console.log('Part 3 passed: Option A tiered-provenance guidance sanitizes untrusted URLs/HTML and preserves verified registry links.');

  // ---------------------------------------------------------------------------
  // 4. Negative controls
  // ---------------------------------------------------------------------------
  fabricatedMode = true;
  const fabricatedQuery = 'What is the filing deadline under Singapore Widgets Code section 900?';
  const fabricatedRes = await processAccountingQuery(
    fabricatedQuery,
    null,
    'SFRS_I',
    geminiProvider,
    'gemini-3.5-flash-lite'
  );
  assert.notEqual(
    fabricatedRes.answerPath,
    'AI_OPTION_A_GENERAL_GUIDANCE',
    'Fabricated statute probe must not enter Option A general guidance'
  );
  assert.equal(
    isEligibleForOptionAGeneralGuidance({
      query: fabricatedQuery,
      provider: geminiProvider,
      response: { answerPath: 'AUTHORITY_EVIDENCE', providerStatus: 'NOT_ATTEMPTED' }
    }),
    false,
    'isEligibleForOptionAGeneralGuidance rejects fabricated statute probes'
  );
  fabricatedMode = false;

  strictStatutoryMode = true;
  const strictStatutoryRes = await processAccountingQuery(
    section14RQuery,
    null,
    'SFRS_I',
    geminiProvider,
    'gemini-3.5-flash-lite',
    [],
    { journal: false, statutory: true }
  );
  assert.notEqual(
    strictStatutoryRes.answerPath,
    'AI_OPTION_A_GENERAL_GUIDANCE',
    'Strict statutory preference { journal: false, statutory: true } must not use Option A general guidance'
  );
  assert.equal(
    isEligibleForOptionAGeneralGuidance({
      query: section14RQuery,
      provider: geminiProvider,
      response: { answerPath: 'AUTHORITY_EVIDENCE', providerStatus: 'NOT_ATTEMPTED' },
      outputPreference: { journal: false, statutory: true }
    }),
    false,
    'isEligibleForOptionAGeneralGuidance rejects strict statutory preference'
  );
  strictStatutoryMode = false;
  console.log('Part 4 passed: negative controls verified.');

  // ---------------------------------------------------------------------------
  // 5. Edge-case hardening: "Pte Ltd" collision & unit-swapped SUTE claim
  // ---------------------------------------------------------------------------
  assert.deepEqual(
    evaluateSingaporeTaxPractical('ABC Pte Ltd has chargeable income of SGD 150,000. How much is tax-exempt?'),
    [],
    '"ABC Pte Ltd" must not trigger Partial Tax Exemption (PTE)'
  );
  assert.deepEqual(
    evaluateSingaporeTaxPractical('ABC Pte. Ltd. has normal chargeable income of SGD 150,000. What is the exemption amount?'),
    [],
    '"ABC Pte. Ltd." must not trigger Partial Tax Exemption (PTE)'
  );
  assert.deepEqual(
    evaluateSingaporeTaxPractical('Under YA 2019, a qualifying company under SUTE had chargeable income of SGD 150,000. How much is tax-exempt?'),
    [],
    'Pre-YA 2020 SUTE query must not use post-YA 2020 tiers'
  );
  assert.deepEqual(
    evaluateSingaporeTaxPractical('Our business expects taxable turnover in the next 12 months to exceed SGD 1,000,000 under prospective GST registration. By when must we apply?'),
    [],
    'Prospective compulsory GST registration query must not return retrospective calendar-year timeline'
  );
  assert.deepEqual(
    evaluateSingaporeTaxPractical('We bought office equipment for SGD 1,090 GST-inclusive. Calculate the GST amount.'),
    [],
    'Purchase / input-tax query must not trigger standard-rated output GST evaluator'
  );
  assert.deepEqual(
    evaluateSingaporeTaxPractical('A company incurred SGD 25,000 on Section 14N renovation in YA 2026 after previously claiming SGD 10,000. How much is deductible?'),
    [],
    'Multi-amount Section 14N query with prior claim must not compute from first mention alone'
  );
  assert.deepEqual(
    evaluateSingaporeTaxPractical('A newly incorporated company closed its first financial statements covering 30 months. How does IRAS determine its basis period?'),
    [],
    'Basis period > 24 months must not trigger 2-basis-period split'
  );
  assert.deepEqual(
    evaluateSingaporeTaxPractical('A car-hire company incurred SGD 3,200 for petrol on a passenger car. How much is tax-deductible under Section 15(1)(k)?'),
    [],
    'Motor-car statutory exception (car-hire) must bail out of unconditional SGD 0.00 disallowance'
  );

  const pmbsNegatedRes = evaluateSingaporeTaxPractical(
    'A company incurred SGD 12,000 in medical expenses with SGD 1,000,000 employee remuneration and has not implemented PMBS or portable inpatient shield plans. How much is deductible under Section 14(5)?'
  );
  assert.equal(pmbsNegatedRes.length, 1);
  assert.match(pmbsNegatedRes[0].directAnswer, /1% of total qualifying employee remuneration/i);

  activeOnlineItem = benchmarkQuestions[6];
  suteUnitSwapMode = true;
  const suteUnitSwapRes = await processAccountingQuery(
    benchmarkQuestions[6].query,
    null,
    'SFRS_I',
    geminiProvider,
    'gemini-3.5-flash-lite'
  );
  suteUnitSwapMode = false;
  assert.equal(suteUnitSwapRes.answerPath, 'AI_GROUNDED_SYNTHESIS');
  assert.doesNotMatch(suteUnitSwapRes.messageText, /75% corporate tax rate/i, 'Unit-swapped 75% corporate tax rate claim must not be admitted on SUTE');
  assert.ok(
    suteUnitSwapRes.synthesisVerification?.withheldClaimIds.includes('c-unit-swap'),
    'c-unit-swap must be withheld'
  );
  assert.ok(
    suteUnitSwapRes.synthesisVerification?.withheldClaimIds.includes('c-unit-swap-citing-calc'),
    'c-unit-swap-citing-calc must be withheld even when citing calc-practical-*'
  );
  const unitSwapVerdict = suteUnitSwapRes.synthesisVerification?.claims.find(c => c.claimId === 'c-unit-swap');
  assert.equal(unitSwapVerdict?.withheldReason, 'UNSUPPORTED_NUMERIC_OR_PROVISION');
  benchmarkQuestions[6].assertResult(suteUnitSwapRes);
  console.log('Part 5 passed: Pte Ltd collision, edge-case guards, and unit-swapped SUTE claim rejection verified.');
} finally {
  globalThis.fetch = originalFetch;
}

const discountedSale = 'After an 8% discount, the final GST-exclusive sale price is S$1,000. ';
const outputTax = suffix => evaluateSingaporeTaxPractical(discountedSale + suffix, undefined, '2025-01-01');
assert.match(outputTax('Calculate output GST at 9%.')[0].directAnswer, /SGD 90\.00/);
assert.match(outputTax('Calculate output GST using 9% GST.')[0].directAnswer, /SGD 90\.00/);
for (const suffix of ['Calculate output GST.', 'Calculate output GST at 8%.', 'Calculate output GST at 9% or 8% GST.', 'Calculate output GST at 9.5%.']) {
  assert.deepEqual(outputTax(suffix), []);
}
