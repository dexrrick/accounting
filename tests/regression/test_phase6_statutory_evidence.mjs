import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mock } from 'node:test';

mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-11T05:00:00Z') });
const { processAccountingQuery } = await import('../../src/services/geminiService.ts');
const { defaultSourceCache } = await import('../../src/retrieval/sourceCache.ts');
const { validateSemanticQuestionInterpretation, reconcileQuestionUnderstanding } = await import('../../src/services/semanticQuestionUnderstanding.ts');
const { classifyQuestion } = await import('../../src/classification/questionClassifier.ts');
const { buildAuthorityWorkstreams, whtConceptQuotes } = await import('../../src/services/authorityWorkstreams.ts');
const { hasUnqualifiedCorporateWhtRate } = await import('../../src/retrieval/irasMasKnowledge20261027b.ts');
const { REVIEWED_STATUTORY_GUIDANCE } = await import('../../src/standards/reviewedStatutoryGuidance.ts');
const { tryGenerateGroundedSynthesis } = await import('../../src/services/evidenceGroundedSynthesis.ts');
const { resolveMappedOfficialSourceFallback } = await import('../../src/services/groundingContextBuilder.ts');
const { defaultAdvancedSourceRetriever } = await import('../../src/retrieval/advancedSourceRetriever.ts');
const { ControlledWebRetriever } = await import('../../src/retrieval/controlledWebRetriever.ts');
const { SourceCache } = await import('../../src/retrieval/sourceCache.ts');
const { supportGeneralIrasRuleConcept } = await import('../../src/retrieval/irasRuleConceptSupport.ts');

const urlsForAuthority = authority => REVIEWED_STATUTORY_GUIDANCE
  .filter(record => record.authority === authority && (authority !== 'IRAS' || record.id.startsWith('IRAS_REVIEWED_WHT_'))).map(record => record.officialSourceUrl);
const expectedRules = {
  IRAS: [/15\s*th of the second month/i, /date of payment/i, /non-resident compan(?:y|ies)/i],
  CPF: [/last day of the calendar month/i, /14th of the following month/i, /1\.5% per month/i, /day after the due date/i],
  MOM: [/last (?:employment day|day of employment)/i, /3 working days/i, /tax clearance/i],
  ACRA: [/private company/i, /(?:at least|meet) (?:2|two) of/i, /10 million/i, /50 (?:or fewer full-time )?employees/i, /consolidated|entire group/i],
  MAS: [/capital markets services \(CMS\) licence/i, /simplified VCFM regime/i, /solely manages venture capital funds/i]
};
const whtFactRequests = [/payee entity type|payee legal/i, /tax residenc/i, /DTA relief|permanent establishment/i,
  /where (?:any )?services were rendered/i, /date of payment/i];
const markdownUrls = text => [...new Set([...text.matchAll(/\]\(<?(https:\/\/[^\s>]+?)>?(?=\)\s|\)$)/gm)].map(match => match[1]))];

const cases = [
  ['6b', 'IRAS', 'IRAS_INCOME_TAX', 'COMPANY', ['iras-withholding-tax-management-fees', 'iras-wht-treaty-relief', 'iras-wht-filing-payment-due-date'],
    'When does Singapore withholding tax apply to fees paid to an overseas service provider, how does a tax treaty affect it, and when must we file and pay?',
    'Withholding tax on non-resident service fees, treaty relief and filing deadline'],
  ['6b services', 'IRAS', 'IRAS_INCOME_TAX', 'COMPANY', ['iras-withholding-tax-management-fees', 'iras-wht-filing-payment-due-date'],
    'We may hire a foreign consultancy. What determines whether to withhold Singapore tax on its fee and by what date must WHT be lodged and paid?',
    'Withholding tax applicability and filing deadline for overseas consultancy fees'],
  ['6b royalties', 'IRAS', 'IRAS_INCOME_TAX', 'COMPANY', ['iras-withholding-tax-interest-royalties', 'iras-wht-treaty-relief', 'iras-wht-filing-payment-due-date'],
    'What Singapore WHT issues should we check before paying royalties to an overseas licensor, including any DTA relief and remittance deadline?',
    'Withholding tax on outbound royalty payments, DTA relief and filing deadline'],
  ['6b interest', 'IRAS', 'IRAS_INCOME_TAX', 'COMPANY', ['iras-withholding-tax-interest-royalties', 'iras-wht-filing-payment-due-date'],
    'When is withholding tax sent to IRAS if a Singapore borrower pays loan interest to a foreign lender? What determines if withholding applies?',
    'Withholding tax on non-resident interest and filing deadline'],
  ['6c', 'CPF', 'CPF_PAYROLL', 'EMPLOYER', ['cpf-contribution-due-dates'],
    'What is the CPF contribution due date, and what interest does an employer face for late payment?',
    'CPF contribution due date and late-payment interest'],
  ['6c monthly arrears', 'CPF', 'CPF_PAYROLL', 'EMPLOYER', ['cpf-contribution-due-dates'],
    'By when should an employer remit monthly CPF contributions, and what financial penalty applies if they are paid late?',
    'CPF contribution remittance deadline and penalty for arrears'],
  ['6d', 'MOM', 'MOM_EMPLOYMENT', 'EMPLOYEE', ['mom-salary-payment'],
    'Under MOM guidance, when must final salary be paid after dismissal or resignation?',
    'Final salary deadlines after dismissal or resignation'],
  ['6d employer termination', 'MOM', 'MOM_EMPLOYMENT', 'EMPLOYEE', ['mom-salary-payment'],
    'If the employer ends a contract, how soon does MOM say the worker must receive their last salary?',
    'Final salary payment after employer termination'],
  ['6e', 'ACRA', 'ACRA_CORPORATE', 'COMPANY', ['acra_small_company'],
    'How does ACRA determine whether a private company meets the small-company audit exemption?',
    'Small company audit exemption criteria'],
  ['6e subsidiary', 'ACRA', 'ACRA_CORPORATE', 'COMPANY', ['acra_small_company'],
    'Can a small private Singapore subsidiary skip the audit if it belongs to a group with overseas entities?',
    'Small company audit exemption for a subsidiary in a group'],
  ['6f', 'MAS', 'MAS_FUNDS', 'COMPANY', ['mas-vcfm', 'mas-lfmc'],
    'What is the difference between a VCFM and an LFMC for MAS fund management licensing?',
    'VCFM and LFMC fund management licensing comparison'],
  ['6f VC-only firm', 'MAS', 'MAS_FUNDS', 'COMPANY', ['mas-vcfm', 'mas-lfmc'],
    'How does the MAS simplified venture capital fund manager route compare with the usual licensed fund management company route for a firm that manages only venture capital funds?',
    'Simplified venture capital fund manager and licensed fund management company routes']
];

let checkedSynthesis = 0;
let failedFetchReplays = 0;
let abortScope;
const provider = { activeProvider: 'openai', openai: { apiKey: 'offline-test', model: 'offline-test' } };
const reply = value => Response.json({ choices: [{ message: { content: JSON.stringify(value) } }] });
const originalFetch = globalThis.fetch;

for (const [label, authority, domain, population, mappedTopicIds, query, subject] of cases) {
  const operation = 'EXPLAIN_RULE';
  const interpretation = {
    schemaVersion: 2, jurisdiction: ['Singapore'], authorityCandidates: [authority], contextualAuthorities: [],
    domain, population, primarySubject: subject, concepts: [{ concept: subject, role: 'PRIMARY' }],
    requestedOperation: operation, requiresUserSpecificFacts: true, factsExplicitlyProvided: [], confidence: 0.98,
    issues: [{ subject, population, domain, governingAuthorities: [authority], contextualAuthorities: [],
      operation, mappedTopicIds, evidenceRequirement: 'AUTHORITATIVE_SOURCE_AND_CASE_FACTS', confidence: 0.98 }]
  };
  assert.ok(validateSemanticQuestionInterpretation(interpretation, query), label);
  const reruns = [];
  for (const mode of ['abort', 'failure']) {
    defaultSourceCache.clear();
    let supportCalls = 0;
    let evaluated;
    const fetches = [];
    globalThis.fetch = async (input, init) => {
      const url = String(input?.url || input);
      if (new URL(url).hostname === 'api.openai.com') {
        const messages = JSON.parse(init.body).messages;
        const system = messages[0].content;
        if (messages.at(-1).content.includes('Interpret this question:')) return reply(interpretation);
        if (system.startsWith('EVIDENCE_GROUNDED_SYNTHESIS')) {
          const request = JSON.parse(messages.at(-1).content);
          const packet = request.packet || request;
          const claims = [];
          if (authority === 'IRAS' && mode === 'failure') {
            const applicability = packet.evidencePassages.find(passage =>
              /(?:non-resident compan(?:y|ies)|DTA apply)/i.test(passage.completeAdmittedPassage) &&
              !/15\s*th of the second month|17\s*%/i.test(passage.completeAdmittedPassage));
            if (applicability) {
              const citation = { issueId: applicability.issueId, supportIds: [applicability.id], factRefs: [] };
              claims.push(
                { id: 'applicability', kind: 'RULE', text: applicability.completeAdmittedPassage, ...citation },
                { id: 'unqualified-rate', kind: 'RULE', text: 'Withholding tax on an overseas service provider is 17%.', ...citation },
                { id: 'unverified-provision', kind: 'RULE', text: 'Section 9999 applies. https://example.invalid/official', ...citation }
              );
            }
          }
          return reply({ claims });
        }
        if (system.startsWith('EVIDENCE_GROUNDED_SUPPORT_VERIFICATION')) supportCalls++;
        return reply({ taxClaims: [] });
      }
      fetches.push(url);
      if (mode === 'abort') throw new DOMException('Simulated official-source abort', 'AbortError');
      throw new TypeError('Simulated official-source network failure');
    };
    try {
      const result = await processAccountingQuery(query, null, 'SFRS_I', provider, 'offline-test',
        [{ id: 'statutory-question', sender: 'user', text: query }], { journal: false, statutory: true },
        { onAuthorityWorkstreams: value => { evaluated = value; } });
      const { scenarioState, messageText } = result;
      const journals = ['directGroups', 'committedDirectGroups', 'projectedGroups'].map(key => scenarioState[key]?.length ?? 0);
      assert.deepEqual(journals, [0, 0, 0], label);
      for (const pattern of expectedRules[authority]) assert.match(messageText, pattern, label);
      assert.doesNotMatch(messageText, /Issue plan:|example\.invalid|section 9999/i, label);
      assert.doesNotMatch(messageText, /overseas service provider is 17%/i, label);
      assert.ok(fetches.length <= 10, `${label} made ${fetches.length} mock official-source attempts`);
      const urls = markdownUrls(messageText);
      const allowedUrls = urlsForAuthority(authority);
      assert.ok(urls.length > 0 && urls.every(url => allowedUrls.includes(url)), `${label}: ${urls.join(', ')}`);
      if (authority === 'IRAS') {
        assert.equal(urls.length, 2, `${label}: retain both the WHT scope and deadline sources`);
        for (const pattern of whtFactRequests) assert.match(messageText, pattern, label);
      }
      if (evaluated) {
        for (const issue of evaluated.workstreams.flatMap(stream => stream.issues).filter(issue => issue.sources.length)) {
          assert.equal(issue.applicationStatus, 'UNRESOLVED', label);
          if (authority === 'CPF') {
            assert.equal(issue.evidenceStatus, 'VERIFIED', label);
            assert.ok(!issue.gaps.some(gap => gap.code === 'ISSUE_CONCEPT_UNCOVERED'), label);
          }
        }
      }
      if (fetches.length > 0) failedFetchReplays++;
      if (label === '6b royalties' && evaluated) abortScope = { query, issuePlan: evaluated.issuePlan };
      if (result.synthesisVerification) {
        checkedSynthesis++;
        assert.equal(result.synthesisVerification.semanticVerificationCalls, 0);
        assert.ok(result.synthesisVerification.withheldClaimIds.includes('unqualified-rate'));
        assert.ok(result.synthesisVerification.withheldClaimIds.includes('unverified-provision'));
      }
      assert.equal(supportCalls, 0, `${label}: AUD-01 does not reverify exact admitted quotations`);
      reruns.push({ mode, fetches: fetches.length, journals: journals.join(' / '),
        aud01: result.synthesisVerification ? `verified; ${supportCalls} semantic calls` : 'fallback; no support call',
        issuePlanLeak: false });
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
  console.log(label, JSON.stringify(reruns));
}

assert.ok(checkedSynthesis > 0, 'the replay verifies at least one completed scripted synthesis');
assert.ok(failedFetchReplays > 0, 'some replays attempt official fetches under the simulated outage');
assert.ok(abortScope, 'the royalty workstream exercised the scoped retrieval path');
const fetchDeadline = new AbortController();
let canceledFetches = 0;
const canceled = await buildAuthorityWorkstreams(abortScope.query, abortScope.issuePlan, {
  groundingOptions: {
    fetchOptions: {
      signal: fetchDeadline.signal,
      customFetch: async () => {
        canceledFetches++;
        fetchDeadline.abort(new DOMException('Simulated live-source deadline', 'AbortError'));
        throw fetchDeadline.signal.reason;
      }
    }
  }
});
assert.ok(canceledFetches > 0 && canceledFetches <= 10, 'the live stage was canceled independently of the accounting request');
assert.ok(urlsForAuthority('IRAS').every(url => canceled.workstreams.some(stream =>
  stream.sources.some(source => source.officialSourceUrl === url && source.provenance === 'LOCAL_STATIC'))),
  'both reviewed WHT sources survive a canceled live stage');

assert.equal(hasUnqualifiedCorporateWhtRate('The WHT rate is 17%. This sometimes includes fees paid to a non-resident company for work performed in Singapore.'), true);
assert.equal(hasUnqualifiedCorporateWhtRate('For covered services performed in Singapore by a non-resident company, 17% may apply subject to the relevant DTA.'), false);
assert.equal(hasUnqualifiedCorporateWhtRate('For services provided in Singapore by a non-resident company, the prevailing Corporate Income Tax rate of 17% applies, subject to any applicable DTA.'), false);
assert.equal(hasUnqualifiedCorporateWhtRate('For services carried out in Singapore by a non-resident company, 17% withholding tax applies subject to DTA relief.'), false);
assert.equal(hasUnqualifiedCorporateWhtRate('For services supplied in Singapore by a non-resident company, 17% withholding tax applies subject to DTA relief.'), false);
assert.equal(hasUnqualifiedCorporateWhtRate('Payments to a non-resident company for services are subject to 17% withholding tax.'), true);
assert.equal(hasUnqualifiedCorporateWhtRate('For services provided in Singapore, 17% withholding tax applies.'), true);
assert.equal(hasUnqualifiedCorporateWhtRate('For fees paid to a non-resident company attributable to work outside Singapore, 17% withholding tax applies.'), true);
assert.equal(hasUnqualifiedCorporateWhtRate('For fees paid to a non-resident company attributable to work not in Singapore, 17% withholding tax applies.'), true);
assert.equal(hasUnqualifiedCorporateWhtRate('For services not performed in Singapore by a non-resident company, 17% withholding tax applies.'), true);

// ---------------------------------------------------------------------------
// Phase 6D: AUD-01 MOM 7-day paraphrases + counterfactuals, and 17% WHT paraphrase
// ---------------------------------------------------------------------------
{
  const targetDate = '2026-12-11';
  const momRecord = REVIEWED_STATUTORY_GUIDANCE.find(r => r.id === 'MOM_REVIEWED_SALARY_PAYMENT');
  const whtRecord = REVIEWED_STATUTORY_GUIDANCE.find(r => r.id === 'IRAS_REVIEWED_WHT_SERVICES');
  assert.ok(momRecord && whtRecord);

  const makeSynthInput = (record, query, domain, auth, quote) => {
    const issueId = 'issue-' + record.id.toLowerCase();
    const population = auth === 'MOM' ? 'EMPLOYEE' : 'COMPANY';
    const claimObj = {
      recordId: record.id, quote, text: quote, supportKind: 'EXACT_SOURCE_QUOTE',
      canonicalUrl: record.officialSourceUrl, sourceAdmissionOptions: { targetDate }
    };
    const issue = {
      issueId, subject: record.principleSummary || record.ruleTitle || record.id,
      population, domain, operation: 'EXPLAIN_RULE', evidenceRequirement: 'AUTHORITATIVE_SOURCE',
      governingAuthority: auth, sourceSections: [], lifecycle: {},
      evidenceStatus: 'VERIFIED', applicationStatus: 'NOT_REQUIRED',
      verifiedClaims: [claimObj], sources: [record], gaps: []
    };
    return {
      query, standard: 'SFRS_I', provider, history: [],
      response: {
        scenarioState: {
          scenarioType: 'STATUTORY_ADVISORY', transactionTitle: query, amount: 0,
          transactionCurrency: 'SGD', functionalCurrency: 'SGD', transactionDate: '', eventDate: '',
          directGroups: [], missingFacts: [], missingFields: [], isComplete: true
        },
        evidenceQuality: { eligibleRecords: [record], missingFacts: [], targetDate }
      },
      workstreams: {
        query, issuePlan: {}, requestCompletenessContext: {},
        workstreams: [{
          id: 'ws-' + issueId, authority: auth, domain, sourceSections: [], populations: [population],
          issues: [issue], evidenceStatus: 'VERIFIED', applicationStatus: 'NOT_REQUIRED',
          verifiedClaims: [claimObj], sources: [record], gaps: []
        }],
        evidenceStatus: 'VERIFIED', applicationStatus: 'NOT_REQUIRED', status: 'VERIFIED', gaps: []
      }
    };
  };

  const runAud01 = async (record, query, domain, auth, quote, claimText) => {
    const call = async (prompt, system) => {
      const packet = JSON.parse(prompt);
      if (system.startsWith('EVIDENCE_GROUNDED_SUPPORT_VERIFICATION')) {
        return JSON.stringify({ verdicts: packet.claims.map(item => ({ claimId: item.claimId, support: 'SUPPORTED', claimType: 'RULE' })) });
      }
      const passage = packet.evidencePassages[0];
      return JSON.stringify({
        claims: [{ id: 'test-claim', kind: 'RULE', text: claimText, supportIds: [passage.id], factRefs: [], issueId: passage.issueId }]
      });
    };
    return tryGenerateGroundedSynthesis(makeSynthInput(record, query, domain, auth, quote), { call });
  };

  const momQuote = 'Employee resigns and does not serve the notice period | Within 7 days of the last day of employment.';
  for (const faithful of [
    'If an employee resigns without serving the notice period, payment is due within 7 days after the last day of employment.',
    'If an employee resigns without serving the notice period, payment is due within 7 days from the last day of employment.'
  ]) {
    const res = await runAud01(momRecord, 'When must final salary be paid if an employee resigns without notice?', 'MOM_EMPLOYMENT', 'MOM', momQuote, faithful);
    assert.ok(res, `MOM 7-day paraphrase should be retained: ${faithful}`);
    assert.ok(res.verification.admittedClaimIds.includes('test-claim'));
  }

  for (const counterfactual of [
    'If an employee resigns without serving the notice period, payment is due within 7 working days of the last day of employment.',
    'If an employee resigns without serving the notice period, payment is due within 7 days before the last day of employment.',
    'If an employee resigns without serving the notice period, payment is due within 7 days prior to the last day of employment.',
    'If an employee resigns without serving the notice period, payment is due within 14 days of the last day of employment.'
  ]) {
    await assert.rejects(
      runAud01(momRecord, 'When must final salary be paid if an employee resigns without notice?', 'MOM_EMPLOYMENT', 'MOM', momQuote, counterfactual),
      /no supportable claims/,
      `Counterfactual MOM claim must be withheld: ${counterfactual}`
    );
  }

  const whtRateQuote = 'For services performed in Singapore, withholding tax is to be imposed at the prevailing Corporate Income Tax rate of 17% on the gross service fees. This is not the final tax.';
  const whtParaphrase = 'For services provided in Singapore by a non-resident company, the prevailing Corporate Income Tax rate of 17% applies, subject to any applicable DTA.';
  const whtRes = await runAud01(whtRecord, 'What WHT rate applies to services provided in Singapore by a non-resident company?', 'IRAS_INCOME_TAX', 'IRAS', whtRateQuote, whtParaphrase);
  assert.ok(whtRes, 'Faithfully scoped 17% WHT paraphrase must pass AUD-01');
  assert.ok(whtRes.verification.admittedClaimIds.includes('test-claim'));
}

// ---------------------------------------------------------------------------
// Phase 6D: Multi-concept live-style replays for 6b and 6c -> 0 live fetches
// ---------------------------------------------------------------------------
{
  const multiConceptReplays = [
    {
      label: '6b multi-concept live-style',
      authority: 'IRAS',
      query: 'When does Singapore withholding tax apply to fees paid to an overseas service provider, how does a tax treaty affect it, and when must we file and pay?',
      interpretation: {
        schemaVersion: 2,
        jurisdiction: ['Singapore'],
        authorityCandidates: ['IRAS'],
        contextualAuthorities: [],
        domain: 'IRAS_INCOME_TAX',
        population: 'COMPANY',
        primarySubject: 'Withholding tax on non-resident service fees, treaty relief and filing deadline',
        concepts: [
          { concept: 'WHT applicability on non-resident service fees', role: 'PRIMARY' },
          { concept: 'Tax treaty effect on withholding tax', role: 'PRIMARY' },
          { concept: 'WHT filing and payment deadline', role: 'PRIMARY' }
        ],
        requestedOperation: 'EXPLAIN_RULE',
        requiresUserSpecificFacts: true,
        factsExplicitlyProvided: [],
        confidence: 0.97,
        issues: [{
          subject: 'Withholding tax on non-resident service fees, treaty relief and filing deadline',
          population: 'COMPANY',
          domain: 'IRAS_INCOME_TAX',
          governingAuthorities: ['IRAS'],
          contextualAuthorities: [],
          operation: 'EXPLAIN_RULE',
          mappedTopicIds: ['iras-withholding-tax-management-fees', 'iras-wht-treaty-relief', 'iras-wht-filing-payment-due-date'],
          evidenceRequirement: 'AUTHORITATIVE_SOURCE_AND_CASE_FACTS',
          confidence: 0.97
        }]
      }
    },
    {
      label: '6c multi-concept COMPANY / DETERMINE_TREATMENT',
      authority: 'CPF',
      query: 'What is the CPF contribution due date, grace period, and late-payment interest for a company?',
      interpretation: {
        schemaVersion: 2,
        jurisdiction: ['Singapore'],
        authorityCandidates: ['CPF'],
        contextualAuthorities: [],
        domain: 'CPF_PAYROLL',
        population: 'COMPANY',
        primarySubject: 'CPF contribution due date, grace period and late-payment interest',
        concepts: [
          { concept: 'Month-end CPF contribution due date', role: 'PRIMARY' },
          { concept: 'Grace period cutoff by 14th of following month', role: 'PRIMARY' },
          { concept: 'Late-payment interest at 1.5% per month and $5 minimum', role: 'PRIMARY' }
        ],
        requestedOperation: 'DETERMINE_TREATMENT',
        requiresUserSpecificFacts: true,
        factsExplicitlyProvided: [],
        confidence: 0.97,
        issues: [{
          subject: 'CPF contribution due date, grace period and late-payment interest',
          population: 'COMPANY',
          domain: 'CPF_PAYROLL',
          governingAuthorities: ['CPF'],
          contextualAuthorities: [],
          operation: 'DETERMINE_TREATMENT',
          mappedTopicIds: ['cpf-contribution-due-dates'],
          evidenceRequirement: 'AUTHORITATIVE_SOURCE_AND_CASE_FACTS',
          confidence: 0.97
        }]
      }
    }
  ];

  for (const replay of multiConceptReplays) {
    assert.ok(validateSemanticQuestionInterpretation(replay.interpretation, replay.query), replay.label);
    defaultSourceCache.clear();
    let evaluated;
    const fetches = [];
    globalThis.fetch = async (input, init) => {
      const url = String(input?.url || input);
      if (new URL(url).hostname === 'api.openai.com') {
        const messages = JSON.parse(init.body).messages;
        if (messages.at(-1).content.includes('Interpret this question:')) return reply(replay.interpretation);
        return reply({ claims: [] });
      }
      fetches.push(url);
      throw new TypeError(`Unexpected live official fetch in ${replay.label}: ${url}`);
    };
    try {
      const res = await processAccountingQuery(
        replay.query, null, 'SFRS_I', provider, 'offline-test',
        [{ id: 'q', sender: 'user', text: replay.query }],
        { journal: false, statutory: true },
        { onAuthorityWorkstreams: value => { evaluated = value; } }
      );
      assert.equal(fetches.length, 0, `${replay.label} must be satisfied locally with 0 live fetches (got ${fetches.length})`);
      for (const pattern of expectedRules[replay.authority]) assert.match(res.messageText, pattern, replay.label);
      const issues = evaluated?.workstreams.flatMap(s => s.issues) || [];
      assert.ok(issues.length > 0, `${replay.label} must evaluate at least one issue`);
      for (const issue of issues) {
        assert.equal(issue.evidenceStatus, 'VERIFIED', `${replay.label} issue must be VERIFIED`);
        assert.ok(!issue.gaps.some(g => g.code === 'ISSUE_CONCEPT_UNCOVERED'), `${replay.label} must have zero ISSUE_CONCEPT_UNCOVERED gaps`);
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
}

// ---------------------------------------------------------------------------
// Phase 6D: Multi-clause specific WHT treaty queries must be withheld
// ---------------------------------------------------------------------------
{
  const whtServicesSourceText = readFileSync(
    new URL('../fixtures/statutoryKnowledge20261027b/iras-mas-wht-services-native.html', import.meta.url),
    'utf8'
  );
  const canonicalTreatyConcept = {
    id: 'semantic_effect_of_a_tax_treaty_on_withholding_tax_applic',
    label: 'Effect of a tax treaty on withholding-tax applicability',
    terms: ['tax treaty effect', 'withholding-tax applicability']
  };
  const arbitraryTreatyConcept = {
    id: 'arbitrary-wht-treaty-effect',
    label: 'Tax treaty effect on withholding tax',
    terms: ['tax treaty', 'withholding tax']
  };

  for (const generalQuery of [
    'When does Singapore withholding tax apply to fees paid to an overseas service provider, how does a tax treaty affect it, and when must we file and pay?',
    'How do tax treaties affect withholding tax on payments to non-residents?'
  ]) {
    for (const concept of [canonicalTreatyConcept, arbitraryTreatyConcept]) {
      assert.equal(supportGeneralIrasRuleConcept({
        sourceText: whtServicesSourceText,
        query: generalQuery,
        domainId: 'IRAS_CORPORATE_TAX',
        topicIds: ['iras-withholding-tax', 'iras-wht-treaty-relief'],
        subject: concept.label,
        population: 'COMPANY',
        concepts: [concept]
      }), true, `General treaty query must stay supported (${concept.id}): ${generalQuery}`);
    }
  }

  const specificMultiClauseTreatyQueries = [
    'We are paying royalties to a Japanese company. How does a tax treaty affect it?',
    'If our Singapore company pays royalties of S$50,000 to a UK licensor, how does a tax treaty affect WHT?',
    'We pay consulting fees of S$50,000 to a Japanese company. How does a tax treaty affect it?',
    'If a company pays service fees of S$50,000 to a UK consultant, how does a tax treaty affect WHT?',
    'We pay service fees to a U.S. company. How does a tax treaty affect it?',
    'We are engaging a U.K. consultant for work. How does a tax treaty affect WHT?'
  ];

  for (const specificQuery of specificMultiClauseTreatyQueries) {
    for (const concept of [canonicalTreatyConcept, arbitraryTreatyConcept]) {
      assert.equal(supportGeneralIrasRuleConcept({
        sourceText: whtServicesSourceText,
        query: specificQuery,
        domainId: 'IRAS_CORPORATE_TAX',
        topicIds: ['iras-withholding-tax', 'iras-wht-treaty-relief'],
        subject: concept.label,
        population: 'COMPANY',
        concepts: [concept]
      }), false, `Multi-clause specific treaty query must return false from supportGeneralIrasRuleConcept (${concept.id}): ${specificQuery}`);
    }

    const interpretation = {
      schemaVersion: 2,
      jurisdiction: ['Singapore'],
      authorityCandidates: ['IRAS'],
      contextualAuthorities: [],
      domain: 'IRAS_INCOME_TAX',
      population: 'COMPANY',
      primarySubject: 'Effect of a tax treaty on withholding-tax applicability',
      concepts: [{ concept: 'Tax treaty effect on withholding tax', role: 'PRIMARY' }],
      requestedOperation: 'EXPLAIN_RULE',
      requiresUserSpecificFacts: true,
      factsExplicitlyProvided: [],
      confidence: 0.97,
      issues: [{
        subject: 'Effect of a tax treaty on withholding-tax applicability',
        population: 'COMPANY',
        domain: 'IRAS_INCOME_TAX',
        governingAuthorities: ['IRAS'],
        contextualAuthorities: [],
        operation: 'EXPLAIN_RULE',
        mappedTopicIds: ['iras-withholding-tax', 'iras-wht-treaty-relief'],
        evidenceRequirement: 'AUTHORITATIVE_SOURCE_AND_CASE_FACTS',
        confidence: 0.97
      }]
    };
    assert.ok(validateSemanticQuestionInterpretation(interpretation, specificQuery), specificQuery);
    const understanding = { mode: 'SEMANTIC_INTERPRETATION', interpretation };
    const reconciled = reconcileQuestionUnderstanding(specificQuery, classifyQuestion(specificQuery), understanding);
    const offlineWorkstreams = await buildAuthorityWorkstreams(specificQuery, reconciled.issuePlan, {
      questionUnderstanding: understanding,
      groundingOptions: {
        fetchOptions: {
          customFetch: async url => {
            throw new TypeError(`Simulated official-source offline failure: ${String(url)}`);
          }
        }
      }
    });
    const workstreamIssues = offlineWorkstreams.workstreams.flatMap(s => s.issues);
    assert.ok(workstreamIssues.length > 0, `Specific treaty workstream must produce IRAS issue: ${specificQuery}`);
    assert.ok(workstreamIssues.every(issue => issue.evidenceStatus !== 'VERIFIED'),
      `Specific multi-clause treaty workstream must remain unresolved/unverified: ${specificQuery}`);

    defaultSourceCache.clear();
    let evaluated;
    globalThis.fetch = async (input, init) => {
      const url = String(input?.url || input);
      if (new URL(url).hostname === 'api.openai.com') {
        const messages = JSON.parse(init.body).messages;
        if (messages.at(-1).content.includes('Interpret this question:')) return reply(interpretation);
        return reply({ claims: [] });
      }
      throw new TypeError(`Simulated official-source offline failure: ${url}`);
    };
    try {
      const res = await processAccountingQuery(
        specificQuery, null, 'SFRS_I', provider, 'offline-test',
        [{ id: 'q-specific-treaty', sender: 'user', text: specificQuery }],
        { journal: false, statutory: true },
        { onAuthorityWorkstreams: value => { evaluated = value; } }
      );
      if (evaluated) {
        const issues = evaluated.workstreams.flatMap(s => s.issues);
        assert.ok(issues.every(issue => issue.evidenceStatus !== 'VERIFIED'),
          `Specific multi-clause treaty query must remain unresolved/unverified: ${specificQuery}`);
      }
      assert.doesNotMatch(res.messageText, /DTA can change withholding-tax treatment for covered income/i,
        `Specific multi-clause treaty query must withhold generic treaty conclusion: ${specificQuery}`);
      assert.match(res.messageText, /unresolved|incomplete|not verified|cannot establish|cannot be established|does not cover|evidence gap/i,
        `Specific multi-clause treaty query must report unresolved/withheld evidence: ${specificQuery}`);
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
}

// ---------------------------------------------------------------------------
// Phase 6D: Bounded per-request live discovery fan-out cap
// ---------------------------------------------------------------------------
{
  const candidatePool = Array.from({ length: 12 }, (_, idx) =>
    `https://www.iras.gov.sg/taxes/corporate-income-tax/company-tax-residency-eci-foreign-income-guide-${idx + 1}`
  );
  let uncachedDiscoveryFetches = 0;
  const discoveryUrls = new Set(candidatePool);
  const discoveryAdapter = {
    async discoverOfficialSourceCandidates() {
      return candidatePool.slice(0, 4);
    },
    getCandidateTitle() { return 'Company Tax Residency ECI Foreign-Sourced Income'; },
    getLastFetchTrace() { return []; }
  };
  const officialDomainSearchAdapter = {
    async searchOfficialDomainCandidates() {
      return candidatePool.slice(4, 12);
    },
    getCandidateTitle() { return 'Company Tax Residency ECI Foreign-Sourced Income'; },
    getLastSearchTrace() { return []; }
  };
  const customFetch = async (urlValue) => {
    const url = String(urlValue);
    if (discoveryUrls.has(url)) uncachedDiscoveryFetches++;
    return new Response('<html><head><title>Company Tax Residency ECI Foreign-Sourced Income | IRAS</title></head><body><main><p>Unrelated general page.</p></main></body></html>', {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' }
    });
  };
  const webRetriever = new ControlledWebRetriever(undefined, new SourceCache());
  await resolveMappedOfficialSourceFallback(
    ['iras-corporate-tax-residency', 'iras-cit-eci', 'iras-foreign-sourced-income'],
    'company tax residency ECI foreign sourced income discovery cap test',
    defaultAdvancedSourceRetriever,
    {
      webRetriever,
      discoveryAdapter,
      officialDomainSearchAdapter,
      authorityLevelDiscovery: true,
      fetchOptions: { customFetch, timeoutMs: 2000, useCache: false }
    }
  );
  assert.ok(uncachedDiscoveryFetches > 0 && uncachedDiscoveryFetches <= 8,
    `Discovery fan-out must be bounded to <= 8 uncached fetches overall (got ${uncachedDiscoveryFetches})`);

  uncachedDiscoveryFetches = 0;
  await resolveMappedOfficialSourceFallback(
    ['iras-corporate-tax-residency', 'iras-cit-eci', 'iras-foreign-sourced-income'],
    'company tax residency ECI foreign sourced income discovery cap with prior evidence',
    defaultAdvancedSourceRetriever,
    {
      webRetriever: new ControlledWebRetriever(undefined, new SourceCache()),
      discoveryAdapter,
      officialDomainSearchAdapter,
      localEvidenceAdequate: true,
      fetchOptions: { customFetch, timeoutMs: 2000, useCache: false }
    }
  );
  assert.ok(uncachedDiscoveryFetches > 0 && uncachedDiscoveryFetches <= 6,
    `Discovery fan-out must be bounded to <= 6 uncached fetches when local/mapped evidence exists (got ${uncachedDiscoveryFetches})`);
}

// ---------------------------------------------------------------------------
// Workstream 3A: IRAS WHT 17% company rate adjacent quote + general DTA sub-concepts
// ---------------------------------------------------------------------------
{
  const { isIrasWhtCompanyRatePassage } = await import('../../src/retrieval/irasMasKnowledge20261027b.ts');
  const whtUrl = 'https://www.iras.gov.sg/taxes/withholding-tax/payments-to-non-resident-company/payments-that-are-subject-to-withholding-tax';
  const companyRatePara = 'For services performed in Singapore, withholding tax is to be imposed at the prevailing Corporate Income Tax rate of 17% on the gross service fees. This is not the final tax. If the non-resident company wishes to claim deduction for the expenses incurred in deriving the service income, it must submit the certified accounts and tax computation for IRAS\' examination. When the net income and tax have been determined, any tax withheld in excess of the tax on the net income will be refunded.';
  const adjacentDtaPara = 'If the company is a resident of a jurisdiction with which Singapore has an Avoidance of Double Tax Agreement (DTA), the DTA may provide for relief from double taxation, depending on the provision of the DTA.';
  assert.equal(isIrasWhtCompanyRatePassage(`${companyRatePara}\n\n${adjacentDtaPara}`, whtUrl), true,
    'Verbatim 17% non-resident company rate passage with adjacent IRAS DTA paragraph must stay allowed');
  assert.equal(isIrasWhtCompanyRatePassage(`${companyRatePara}\n\nAnother fee is taxed at 17%.`, whtUrl), false,
    'An unqualified 17% outside the verbatim non-resident company rate passage must still be blocked');

  const whtServicesSourceText = readFileSync(
    new URL('../fixtures/statutoryKnowledge20261027b/iras-mas-wht-services-native.html', import.meta.url),
    'utf8'
  );
  const dtaOnlySubConcept = {
    id: 'c-dta-subconcept',
    label: 'DTA relief applicability',
    terms: ['double tax agreement', 'tax treaty effect']
  };
  assert.equal(supportGeneralIrasRuleConcept({
    sourceText: whtServicesSourceText,
    query: 'How do tax treaties affect withholding tax on payments to non-residents?',
    domainId: 'IRAS_CORPORATE_TAX',
    topicIds: ['iras-withholding-tax', 'iras-wht-treaty-relief'],
    subject: 'Effect of a tax treaty on withholding-tax applicability',
    population: 'COMPANY',
    concepts: [dtaOnlySubConcept]
  }), true, 'General DTA sub-concept without explicit "withholding tax" binds under general WHT treaty subject');
  assert.equal(supportGeneralIrasRuleConcept({
    sourceText: whtServicesSourceText,
    query: 'We pay royalties to a Japanese company. How does a tax treaty affect it?',
    domainId: 'IRAS_CORPORATE_TAX',
    topicIds: ['iras-withholding-tax', 'iras-wht-treaty-relief'],
    subject: 'Effect of a tax treaty on withholding-tax applicability',
    population: 'COMPANY',
    concepts: [dtaOnlySubConcept]
  }), false, 'Specific-country/payment treaty query must still fail closed for DTA sub-concepts');
}

// ---------------------------------------------------------------------------
// Workstream 3B: MAS VCFM vs LFMC Fund + Determine_Treatment local coverage + quantitative exclusion
// ---------------------------------------------------------------------------
{
  const vcfmQuery = 'We plan to launch a venture capital fund in Singapore. Should we apply as a VCFM or full LFMC, and what are the admission requirements?';
  const vcfmReplay = {
    schemaVersion: 2,
    jurisdiction: ['Singapore'],
    authorityCandidates: ['MAS'],
    contextualAuthorities: [],
    domain: 'MAS_FUNDS',
    population: 'FUND',
    primarySubject: 'VCFM versus LFMC licensing path and admission criteria',
    concepts: [
      { concept: 'VCFM vs LFMC', role: 'PRIMARY' },
      { concept: 'Simplified admission criteria', role: 'PRIMARY' },
      { concept: 'Dedicated office and representative requirements', role: 'PRIMARY' }
    ],
    requestedOperation: 'DETERMINE_TREATMENT',
    requiresUserSpecificFacts: true,
    factsExplicitlyProvided: [],
    confidence: 0.96,
    issues: [{
      subject: 'VCFM versus LFMC licensing path and admission criteria',
      population: 'FUND',
      domain: 'MAS_FUNDS',
      governingAuthorities: ['MAS'],
      contextualAuthorities: [],
      operation: 'DETERMINE_TREATMENT',
      mappedTopicIds: ['mas-vcfm', 'mas-lfmc'],
      evidenceRequirement: 'AUTHORITATIVE_SOURCE_AND_CASE_FACTS',
      confidence: 0.96
    }]
  };
  assert.ok(validateSemanticQuestionInterpretation(vcfmReplay, vcfmQuery), '6f-Sibling VCFM replay must validate');
  defaultSourceCache.clear();
  let evaluated;
  const fetches = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input?.url || input);
    if (new URL(url).hostname === 'api.openai.com') {
      const messages = JSON.parse(init.body).messages;
      if (messages.at(-1).content.includes('Interpret this question:')) return reply(vcfmReplay);
      return reply({ claims: [] });
    }
    fetches.push(url);
    throw new TypeError(`Unexpected live official fetch in 6f-Sibling: ${url}`);
  };
  try {
    const res = await processAccountingQuery(
      vcfmQuery, null, 'SFRS_I', provider, 'offline-test',
      [{ id: 'q-vcfm', sender: 'user', text: vcfmQuery }],
      { journal: false, statutory: true },
      { onAuthorityWorkstreams: value => { evaluated = value; } }
    );
    assert.equal(fetches.length, 0, `6f-Sibling VCFM/LFMC must resolve locally with 0 live fetches (got ${fetches.length})`);
    const masIssues = evaluated?.workstreams.flatMap(s => s.issues) || [];
    assert.ok(masIssues.length > 0);
    for (const issue of masIssues) {
      assert.equal(issue.evidenceStatus, 'VERIFIED', '6f-Sibling MAS issue must be VERIFIED');
      assert.equal(issue.applicationStatus, 'UNRESOLVED', '6f-Sibling MAS applicationStatus must stay UNRESOLVED');
      assert.ok(!issue.gaps.some(g => g.code === 'ISSUE_CONCEPT_UNCOVERED'), '6f-Sibling must have zero ISSUE_CONCEPT_UNCOVERED gaps');
    }
    assert.match(res.messageText, /simplified VCFM regime/i);
  } finally {
    globalThis.fetch = originalFetch;
  }

  // Negative control: quantitative portfolio threshold query must NOT be answered locally by MAS_REVIEWED_VCFM_LICENSING
  const quantVcfmQuery = 'What is the portfolio percentage threshold for qualifying investments under the MAS VCFM regime?';
  const quantInterpretation = {
    ...vcfmReplay,
    primarySubject: 'VCFM portfolio percentage threshold for qualifying investments',
    concepts: [{ concept: 'portfolio percentage threshold for qualifying investments', role: 'PRIMARY' }],
    issues: [{
      ...vcfmReplay.issues[0],
      subject: 'VCFM portfolio percentage threshold for qualifying investments',
      mappedTopicIds: ['mas-vcfm']
    }]
  };
  const quantUnderstanding = { mode: 'SEMANTIC_INTERPRETATION', assessmentStatus: 'PASSED', interpretation: quantInterpretation };
  const quantReconciled = reconcileQuestionUnderstanding(quantVcfmQuery, classifyQuestion(quantVcfmQuery), quantUnderstanding);
  const quantWs = await buildAuthorityWorkstreams(quantVcfmQuery, quantReconciled.issuePlan, {
    questionUnderstanding: quantUnderstanding,
    groundingOptions: { localOnly: true }
  });
  assert.ok(quantWs.workstreams.flatMap(s => s.issues).every(i => i.evidenceStatus !== 'VERIFIED'),
    'Quantitative VCFM threshold question must remain unverified when only overview guidance exists');
}

// ---------------------------------------------------------------------------
// Workstream 3C: IRAS commercial delivery van GST under iras-gst-input-tax and iras-gst-motor-vehicles
// ---------------------------------------------------------------------------
{
  const { createAuthorityEvidencePresentation } = await import('../../src/utils/authorityEvidencePresentation.ts');
  const { renderAuthorityEvidenceResponseText } = await import('../../src/services/authorityEvidenceResponse.ts');
  const { IRAS_ORDINARY_INPUT_TAX_CONDITIONS } = await import('../../src/standards/irasReviewedGstGuidance.ts');
  const nativeInputTax = readFileSync(new URL('../fixtures/statutoryKnowledge20261027b/iras-mas-input-tax-native.html',
    import.meta.url), 'utf8');
  const generalConditions = nativeInputTax.split('<h2 id="title1">')[1].split('<h2 id="title2">')[0];
  const nativeConditions = [...generalConditions.matchAll(/<p(?:\s+id="titleF5")?>((?:[1-8]\. |You can claim input tax incurred on your purchases)[\s\S]*?)<\/p>/g)]
    .map(([, paragraph]) => paragraph.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim());
  assert.deepEqual(IRAS_ORDINARY_INPUT_TAX_CONDITIONS.split('\n\n'), nativeConditions,
    'the reviewed ordinary conditions must match every numbered item verbatim');

  async function resolveVehicleInputTax(vehicle, date, mappedTopicIds, groundingOptions) {
    const query = `A GST-registered company purchased a ${vehicle} on ${date} for SGD 60,000 plus 9% GST paid by bank transfer. Prepare the journal entry and confirm whether the input GST can be claimed under IRAS rules.`;
    const interp6g = {
      schemaVersion: 2,
      jurisdiction: ['Singapore'],
      authorityCandidates: ['ACCOUNTING_STANDARDS', 'IRAS'],
      contextualAuthorities: [],
      domain: 'ACCOUNTING',
      population: 'COMPANY',
      primarySubject: `Purchase of a ${vehicle} and input GST claimability`,
      concepts: [
        { concept: `Journal entry for the purchase of a ${vehicle}`, role: 'PRIMARY' },
        { concept: `Input GST claimability on the purchase of a ${vehicle}`, role: 'PRIMARY' }
      ],
      requestedOperation: 'PREPARE_JOURNAL',
      requiresUserSpecificFacts: true,
      factsExplicitlyProvided: [],
      confidence: 0.96,
      issues: [
        {
          subject: `Journal entry for the purchase of a ${vehicle}`,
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
          subject: `Input GST claimability on the purchase of a ${vehicle}`,
          population: 'COMPANY',
          domain: 'IRAS_GST',
          governingAuthorities: ['IRAS'],
          contextualAuthorities: [],
          operation: 'DETERMINE_TREATMENT',
          mappedTopicIds,
          evidenceRequirement: 'AUTHORITATIVE_SOURCE_AND_CASE_FACTS',
          confidence: 0.94
        }
      ]
    };
    const valid6g = validateSemanticQuestionInterpretation(interp6g, query);
    assert.ok(valid6g, `Vehicle interpretation must validate (${vehicle}, ${mappedTopicIds.join(',')})`);
    const understanding6g = { mode: 'SEMANTIC_INTERPRETATION', assessmentStatus: 'PASSED', interpretation: valid6g };
    const reconciled6g = reconcileQuestionUnderstanding(query, classifyQuestion(query), understanding6g);
    const workstreams = await buildAuthorityWorkstreams(query, reconciled6g.issuePlan, {
      questionUnderstanding: understanding6g, groundingOptions
    });
    return { query, workstreams };
  }

  for (const mappedTopicIds of [['iras-gst-input-tax'], ['iras-gst-motor-vehicles']]) {
    const fetches = [];
    const { query, workstreams: ws6g } = await resolveVehicleInputTax('commercial delivery van', '01/10/2026', mappedTopicIds, {
      fetchOptions: { customFetch: async url => {
        fetches.push(String(url));
        return new Response('', { status: 500 });
      } }
    });
    assert.deepEqual(fetches, [], 'the commercial-vehicle and ordinary conditions resolve without external fetches');
    const irasStream = ws6g.workstreams.find(s => s.authority === 'IRAS');
    assert.equal(irasStream?.evidenceStatus, 'VERIFIED', `6g IRAS stream must be VERIFIED (${mappedTopicIds.join(',')})`);
    assert.equal(irasStream?.applicationStatus, 'UNRESOLVED', `6g IRAS applicationStatus must stay UNRESOLVED (${mappedTopicIds.join(',')})`);
    assert.ok(irasStream?.sources.some(src => src.id === 'IRAS_GST_MOTOR_CAR_CLAIM_CONDITIONS'), '6g must admit IRAS_GST_MOTOR_CAR_CLAIM_CONDITIONS');
    const motorClaims = irasStream?.verifiedClaims.filter(claim => claim.recordId === 'IRAS_GST_MOTOR_CAR_CLAIM_CONDITIONS') ?? [];
    const vehicleRule = motorClaims.find(claim =>
      /Yes, input tax claims are allowed on motor vehicles \(e\.g\. lorry, van, motorcycle\).*?'motor car'\*, if the conditions for claiming input tax are met\.\s*\*Constructed or adapted for the carriage of not more than seven passengers excluding the driver, and the weight of which unladen does not exceed 3,000 kilograms\./s.test(claim.quote));
    assert.equal(vehicleRule?.supportKind, 'EXACT_SOURCE_QUOTE',
      'the issue must retain the verbatim commercial-vehicle exception with its asterisk footnote');
    assert.ok(motorClaims.some(claim => claim.quote === IRAS_ORDINARY_INPUT_TAX_CONDITIONS &&
      claim.supportKind === 'EXACT_SOURCE_QUOTE' && /conditions-for-claiming-input-tax$/.test(claim.canonicalUrl)),
      'the same issue must retain the complete IRAS ordinary conditions as a cited quote');
    const rendered6g = renderAuthorityEvidenceResponseText(createAuthorityEvidencePresentation(ws6g), true);
    assert.match(rendered6g, /lorries|van|motorcycle/i, '6g rendered answer must surface non-motor-car commercial vehicle exception');
    assert.match(rendered6g, /conditions-for-claiming-input-tax/, '6g rendered answer must cite IRAS input-tax page');

    const result = await tryGenerateGroundedSynthesis({
      query, standard: 'SFRS_I', provider, history: [], workstreams: ws6g,
      response: { scenarioState: { directGroups: [], missingFields: [] }, messageText: '' }
    }, {
      async call(rawPrompt, system) {
        const packet = JSON.parse(rawPrompt);
        if (!system.startsWith('EVIDENCE_GROUNDED_SYNTHESIS')) {
          return JSON.stringify({ verdicts: packet.claims.map(claim => ({
            claimId: claim.claimId, support: 'SUPPORTED', claimType: 'RULE'
          })) });
        }
        const vehiclePassage = packet.evidencePassages.find(passage => passage.completeAdmittedPassage === vehicleRule.quote);
        const conditionsPassage = packet.evidencePassages.find(passage => passage.issueId === vehiclePassage?.issueId &&
          passage.completeAdmittedPassage === IRAS_ORDINARY_INPUT_TAX_CONDITIONS);
        assert.ok(vehiclePassage && conditionsPassage, '6g must supply both source passages to the same synthesis issue');
        const text = [
          'The ordinary input-tax conditions include business use, a valid tax invoice for local purchases, and attribution to taxable supplies or supplies that would be taxable if made in Singapore.',
          'Input tax must not be disallowed under Regulation 26 or Regulation 27.',
          'Other motor vehicles such as lorries, vans and motorcycles may qualify if they meet the ordinary input-tax conditions and fall outside the motor car definition.',
          'A motor car is constructed or adapted to carry no more than 7 passengers excluding the driver and has an unladen weight not exceeding 3,000 kg.'
        ].join(' ');
        return JSON.stringify({ claims: [{ id: 'commercial-input-tax', kind: 'RULE', text,
          issueId: vehiclePassage.issueId, supportIds: [vehiclePassage.id, conditionsPassage.id], factRefs: [] }] });
      }
    });
    assert.ok(result?.verification.admittedClaimIds.includes('commercial-input-tax'),
      'AUD-01 must admit the combined input-tax conditions and motor car definition');
    assert.match(result.messageText, /for the purpose of your business/);
    assert.match(result.messageText, /valid tax invoices/);
    assert.match(result.messageText, /directly attributable to taxable supplies/);
    assert.match(result.messageText, /Regulation 26 or Regulation 27/);
    assert.match(result.messageText, /7 passengers excluding the driver.*?3,000 kg/);
    assert.deepEqual(fetches, [], '6g synthesis uses the locally admitted IRAS rules');
  }

  // Counterfactual: pre-2023 dated commercial delivery van query must NOT admit IRAS_GST_MOTOR_CAR_CLAIM_CONDITIONS locally
  const { workstreams: pre2023 } = await resolveVehicleInputTax('commercial delivery van', '01/06/2021',
    ['iras-gst-input-tax'], { localOnly: true });
  const irasPre2023 = pre2023.workstreams.find(s => s.authority === 'IRAS');
  assert.ok(!irasPre2023?.sources.some(src => src.id === 'IRAS_GST_MOTOR_CAR_CLAIM_CONDITIONS'),
    'pre-2023 queries cannot use the current motor-vehicle guidance');
  assert.notEqual(irasPre2023?.evidenceStatus, 'VERIFIED');

  const { workstreams: privateCar } = await resolveVehicleInputTax('private passenger motor car', '01/10/2026',
    ['iras-gst-motor-vehicles'], { localOnly: true });
  const privateCarText = renderAuthorityEvidenceResponseText(createAuthorityEvidencePresentation(privateCar), true);
  assert.match(privateCarText, /disallowed under Regulation 27/);
  assert.ok(!privateCar.workstreams.find(s => s.authority === 'IRAS')?.verifiedClaims
    .some(claim => claim.quote === IRAS_ORDINARY_INPUT_TAX_CONDITIONS),
    'the commercial-vehicle supplement does not apply to a private motor car');
}

// Phase 6H workstreams exercise the real reconciliation and source admission
// with no recorded network authorization, even when local admission fails.
{
  const { defaultQueryTopicResolver } = await import('../../src/retrieval/queryTopicResolver.ts');
  const { queryHasSpecificWhtTreatyScope } = await import('../../src/retrieval/irasMasKnowledge20261027b.ts');
  const topicsFor = query => defaultQueryTopicResolver.decomposeQuery(query).topics.map(topic => topic.id);
  const evaluation = async (query, authority, domain, population, issues, {
    localOnly = false, conceptLabels = issues.map(issue => issue.subject)
  } = {}) => {
    const semantics = {
      schemaVersion: 2, jurisdiction: ['Singapore'], authorityCandidates: [authority], contextualAuthorities: [],
      domain, population, primarySubject: issues[0].subject,
      concepts: conceptLabels.map(concept => ({ concept, role: 'PRIMARY' })),
      requestedOperation: issues[0].operation, requiresUserSpecificFacts: true, factsExplicitlyProvided: [], confidence: 0.96,
      issues: issues.map(issue => ({
        ...issue, domain, population, governingAuthorities: [authority], contextualAuthorities: [],
        evidenceRequirement: issue.evidenceRequirement ?? 'AUTHORITATIVE_SOURCE_AND_CASE_FACTS', confidence: 0.96
      }))
    };
    const interpretation = validateSemanticQuestionInterpretation(semantics, query);
    assert.ok(interpretation, query);
    const understanding = { mode: 'SEMANTIC_INTERPRETATION', assessmentStatus: 'PASSED', interpretation };
    const { issuePlan } = reconcileQuestionUnderstanding(query, classifyQuestion(query), understanding);
    let fetches = 0;
    defaultSourceCache.clear();
    globalThis.fetch = async () => {
      fetches++;
      throw new Error('Phase 6H tests are offline.');
    };
    try {
      const result = await buildAuthorityWorkstreams(query, issuePlan, {
        questionUnderstanding: understanding, groundingOptions: { localOnly }
      });
      if (!localOnly) assert.equal(fetches, 0, JSON.stringify({ query, issues: result.workstreams.flatMap(s => s.issues.map(i =>
        [i.subject, i.gaps.map(gap => gap.code), i.retrievalIntent?.topicIds])) }));
      return result;
    } finally {
      globalThis.fetch = originalFetch;
    }
  };

  const consultancyQuery = 'What withholding tax applies to consultancy fees paid to a non-resident company for services provided in Singapore, how can a tax treaty affect it, and what is the filing and payment deadline?';
  for (const query of [
    'When does Singapore withholding tax apply to fees paid to an overseas service provider, how does a tax treaty affect it, and when must we file and pay?',
    consultancyQuery
  ]) {
    assert.ok(topicsFor(query).includes('iras-wht-treaty-relief'), query);
    assert.ok(!topicsFor(query).includes('iras-double-tax-agreements'), query);
    const res = await evaluation(query, 'IRAS', 'IRAS_INCOME_TAX', 'COMPANY', [
      { subject: 'Withholding tax on non-resident company service fees in Singapore', operation: 'DETERMINE_TREATMENT',
        mappedTopicIds: ['iras-withholding-tax', 'iras-withholding-tax-management-fees'] },
      { subject: 'Effect of a tax treaty on withholding-tax applicability', operation: 'EXPLAIN_RULE',
        mappedTopicIds: ['iras-wht-treaty-relief'] },
      { subject: 'Withholding tax filing and payment deadline', operation: 'FILING_REQUIREMENT',
        mappedTopicIds: ['iras-wht-filing-payment-due-date'] }
    ]);
    const stream = res.workstreams.find(item => item.authority === 'IRAS');
    const [service, treaty, deadline] = stream.issues;
    const rate = service.verifiedClaims.find(claim => claim.recordId === 'IRAS_REVIEWED_WHT_SERVICES' &&
      /For services performed in Singapore, withholding tax is to be imposed at the prevailing Corporate Income Tax rate of 17%[\s\S]+will be refunded\./.test(claim.quote));
    assert.ok(rate, JSON.stringify({ query, service: service.verifiedClaims.map(claim => claim.quote), gaps: service.gaps }));
    assert.ok(service.verifiedClaims.some(claim => /technical support services, training, consultancy/.test(claim.quote)), query);
    assert.ok(service.verifiedClaims.some(claim => /may be reduced if relief is available under an applicable tax treaty/.test(claim.quote)), query);
    assert.equal(service.applicationStatus, 'UNRESOLVED');
    assert.ok([service, treaty, deadline].every(issue => issue.evidenceStatus === 'VERIFIED'),
      JSON.stringify([service, treaty, deadline].flatMap(issue => issue.gaps)));
    assert.ok(treaty.verifiedClaims.some(claim => claim.recordId === 'IRAS_REVIEWED_WHT_SERVICES' &&
      /DTA may provide for relief from double taxation/.test(claim.quote)), query);
    assert.ok(deadline.verifiedClaims.some(claim => claim.recordId === 'IRAS_REVIEWED_WHT_DEADLINE' &&
      /15 th of the second month/.test(claim.quote)), query);
    const synthesizeWht = ({ includeQualified = true, includeTreaty = true } = {}) => tryGenerateGroundedSynthesis({
      query, standard: 'SFRS_I', provider, history: [], workstreams: res,
      response: { scenarioState: { directGroups: [], missingFields: [] }, messageText: '' }
    }, {
      async call(rawPrompt, system) {
        const packet = JSON.parse(rawPrompt);
        if (!system.startsWith('EVIDENCE_GROUNDED_SYNTHESIS')) {
          return JSON.stringify({ verdicts: packet.claims.map(claim => ({ claimId: claim.claimId, support: 'SUPPORTED', claimType: 'RULE' })) });
        }
        const passage = packet.evidencePassages.find(entry => entry.completeAdmittedPassage === rate.quote);
        assert.ok(passage, 'issue-local verbatim 17% quote must reach the synthesis packet');
        const serviceDta = packet.evidencePassages.find(entry => entry.issueId === passage.issueId &&
          /This rate may be reduced if relief is available under an applicable tax treaty/.test(entry.completeAdmittedPassage));
        const treatyDta = packet.evidencePassages.find(entry => entry.issueId === treaty.issueId &&
          /DTA may provide for relief from double taxation/.test(entry.completeAdmittedPassage));
        const treatyService = packet.evidencePassages.find(entry => entry.issueId === treaty.issueId &&
          /technical support services, training, consultancy/.test(entry.completeAdmittedPassage));
        assert.ok(serviceDta && treatyDta && treatyService, 'each issue must own its DTA and service-scope premises');
        const citations = { issueId: passage.issueId, supportIds: [passage.id, serviceDta.id], factRefs: [] };
        const claims = [{ id: 'unqualified17', kind: 'RULE', text: 'The withholding tax rate is 17%.', ...citations }];
        if (includeTreaty) {
          claims.unshift({ id: 'treaty-effect', kind: 'RULE',
            text: 'Withholding tax applies to the covered consultancy fees attributable to work done in Singapore. A DTA may provide relief from double taxation depending on its provisions.',
            issueId: treatyDta.issueId, supportIds: [treatyService.id, treatyDta.id], factRefs: [] });
        }
        if (includeQualified) {
          claims.unshift({ id: 'scoped17', kind: 'RULE',
            text: 'For services provided in Singapore by a non-resident company, withholding tax is imposed at the prevailing corporate income tax rate of 17% on the gross service fees, subject to relief under an applicable tax treaty.',
            ...citations });
        }
        return JSON.stringify({ claims });
      }
    });
    const synthesis = await synthesizeWht();
    assert.ok(synthesis?.verification.admittedClaimIds.includes('scoped17'), query);
    assert.ok(synthesis.verification.admittedClaimIds.includes('treaty-effect'), query);
    assert.ok(synthesis.verification.withheldClaimIds.includes('unqualified17'), query);
    assert.ok(!synthesis.verification.claims.some(claim => claim.withheldReason === 'CROSS_ISSUE_EVIDENCE'), query);
    assert.ok(!synthesis.verification.admittedClaimIds.some(id => id.startsWith('verified-wht-company-rate-')), query);

    if (query === consultancyQuery) {
      const retained = await synthesizeWht({ includeQualified: false });
      assert.ok(retained.verification.admittedClaimIds.includes('treaty-effect'));
      assert.ok(retained.verification.withheldClaimIds.includes('unqualified17'));
      assert.equal(retained.verification.claims.find(claim => claim.claimId === 'unqualified17')?.withheldReason,
        'UNSUPPORTED_NUMERIC_OR_PROVISION');
      assert.equal(retained.verification.admittedClaimIds.filter(id => id.startsWith('verified-wht-company-rate-')).length, 1);
      const rateLine = retained.messageText.split('\n').find(line => line.startsWith(rate.quote));
      assert.ok(rateLine?.includes('prevailing Corporate Income Tax rate of 17%'));
      assert.match(rateLine, /\bnon-resident company\b/);
      assert.ok(rateLine.includes('](' + rate.canonicalUrl + ')'), 'the verbatim retained rate must cite the official IRAS source');
      assert.equal(retained.verification.providerCalls, synthesis.verification.providerCalls);
      await assert.rejects(synthesizeWht({ includeQualified: false, includeTreaty: false }),
        /Evidence-grounded synthesis produced no supportable claims/);
    }
  }

  const conciseWhtQuery = 'What withholding tax applies to consultancy fees paid to a non-resident company for services provided in Singapore, how does a tax treaty affect it, and when must we file and pay?';
  const whtIssues = [
    { subject: 'Withholding tax on non-resident company consultancy fees for services provided in Singapore',
      operation: 'DETERMINE_TREATMENT', mappedTopicIds: ['iras-withholding-tax', 'iras-withholding-tax-management-fees'] },
    { subject: 'Effect of a tax treaty on withholding-tax applicability',
      operation: 'EXPLAIN_INTERACTION', mappedTopicIds: ['iras-wht-treaty-relief'] },
    { subject: 'Withholding tax filing and payment deadline',
      operation: 'FILING_REQUIREMENT', mappedTopicIds: ['iras-wht-filing-payment-due-date'] }
  ];
  const conciseLabels = ['Withholding tax on consultancy fees', 'Effect of a tax treaty', 'Filing and payment deadline'];
  for (const [operation, serviceLabel, treatyLabel] of [
    ['EXPLAIN_INTERACTION', conciseLabels[0], conciseLabels[1]],
    ['EXPLAIN_RULE', 'Consultancy fee withholding tax', 'Tax treaty impact'],
    ['DETERMINE_TREATMENT', conciseLabels[0], conciseLabels[1]]
  ]) {
    const result = await evaluation(conciseWhtQuery, 'IRAS', 'IRAS_INCOME_TAX', 'COMPANY',
      [whtIssues[0], { ...whtIssues[1], operation,
        ...(operation === 'EXPLAIN_INTERACTION' ? { evidenceRequirement: 'UNRESOLVED' } : {}) }, whtIssues[2]],
      { conceptLabels: [serviceLabel, treatyLabel, conciseLabels[2]] });
    const [service, treaty, deadline] = result.workstreams.find(stream => stream.authority === 'IRAS').issues;
    assert.equal(treaty.operation, operation);
    for (const issue of [service, treaty, deadline]) {
      assert.equal(issue.evidenceStatus, 'VERIFIED', JSON.stringify(issue.gaps));
      assert.equal(issue.applicationStatus, 'UNRESOLVED', issue.subject);
    }
    assert.ok(service.verifiedClaims.some(claim => claim.recordId === 'IRAS_REVIEWED_WHT_SERVICES' &&
      /For services performed in Singapore, withholding tax is to be imposed at the prevailing Corporate Income Tax rate of 17%/.test(claim.quote)));
    assert.ok(treaty.verifiedClaims.some(claim => claim.recordId === 'IRAS_REVIEWED_WHT_SERVICES' &&
      /DTA may provide for relief from double taxation/.test(claim.quote)));
    assert.ok(treaty.verifiedClaims.some(claim => claim.recordId === 'IRAS_REVIEWED_WHT_SERVICES' &&
      /technical support services, training, consultancy/.test(claim.quote)));
    assert.ok(deadline.verifiedClaims.some(claim => claim.recordId === 'IRAS_REVIEWED_WHT_DEADLINE' &&
      /15 th of the second month/.test(claim.quote)));
  }

  for (const [query, serviceLabel, treatyLabel, deadlineLabel] of [
    ['When does Singapore withholding tax apply to fees paid to an overseas service provider, how does a tax treaty affect it, and when must we file and pay?',
      'Withholding tax applicability', 'Tax treaty', 'When must we file and pay'],
    ['What withholding tax applies to consultancy fees paid to a non-resident company for services provided in Singapore, how can a tax treaty affect it, and what is the filing and payment deadline?',
      'Singapore withholding tax', 'Double tax agreement', 'Filing and payment']
  ]) {
    assert.ok(!topicsFor(query).includes('iras-individual-double-tax-agreements'), query);
    const result = await evaluation(query, 'IRAS', 'IRAS_INCOME_TAX', 'COMPANY', [
      { ...whtIssues[0], operation: 'CHECK_ELIGIBILITY' },
      { ...whtIssues[1], subject: 'How a tax treaty affects withholding tax', operation: 'CHECK_ELIGIBILITY',
        evidenceRequirement: 'AUTHORITATIVE_SOURCE' },
      { ...whtIssues[2], subject: 'When to file and pay withholding tax', operation: 'EXPLAIN_RULE',
        evidenceRequirement: 'AUTHORITATIVE_SOURCE',
        mappedTopicIds: ['iras-withholding-tax', 'iras-wht-filing-payment-due-date'] }
    ], { conceptLabels: [serviceLabel, treatyLabel, deadlineLabel] });
    const [service, treaty, deadline] = result.workstreams.find(stream => stream.authority === 'IRAS').issues;
    assert.equal(treaty.operation, 'CHECK_ELIGIBILITY');
    assert.equal(deadline.operation, 'EXPLAIN_RULE');
    const [serviceIssue, treatyIssue, deadlineIssue] = result.issuePlan.issues;
    assert.ok([serviceIssue, treatyIssue, deadlineIssue].every(issue =>
      !issue.mappedTopicIds.includes('iras-individual-double-tax-agreements')));
    assert.ok(deadlineIssue.mappedTopicIds.includes('iras-wht-filing-payment-due-date'));
    assert.ok(!deadlineIssue.mappedTopicIds.includes('iras-withholding-tax'));
    for (const issue of [service, treaty, deadline]) {
      assert.equal(issue.evidenceStatus, 'VERIFIED', JSON.stringify(issue.gaps));
      assert.equal(issue.applicationStatus, 'UNRESOLVED', issue.subject);
    }
    assert.ok(service.verifiedClaims.some(claim => claim.recordId === 'IRAS_REVIEWED_WHT_SERVICES' &&
      /For services performed in Singapore, withholding tax is to be imposed at the prevailing Corporate Income Tax rate of 17%[\s\S]+will be refunded\./.test(claim.quote)));
    assert.ok(treaty.verifiedClaims.some(claim => claim.recordId === 'IRAS_REVIEWED_WHT_SERVICES' &&
      /DTA may provide for relief from double taxation/.test(claim.quote)));
    assert.ok(deadline.verifiedClaims.some(claim => claim.recordId === 'IRAS_REVIEWED_WHT_DEADLINE' &&
      /15 th of the second month/.test(claim.quote)));
  }
  const whtFilingSubject = 'When to file and pay Singapore withholding tax';
  assert.ok(topicsFor(whtFilingSubject).includes('iras-wht-filing-payment-due-date'));
  for (const subject of [whtFilingSubject, 'Filing and payment deadline', 'When should we remit?']) {
    const query = 'When does Singapore withholding tax apply to fees paid to an overseas service provider, how does a tax treaty affect it, and when must we file and pay?';
    const result = await evaluation(query, 'IRAS', 'IRAS_INCOME_TAX', 'COMPANY', [
      { ...whtIssues[0], subject: 'Withholding tax on service fees paid to an overseas service provider' },
      { ...whtIssues[1], subject: 'Effect of a tax treaty', operation: 'EXPLAIN_RULE' },
      { ...whtIssues[2], subject, operation: 'EXPLAIN_RULE',
        mappedTopicIds: ['iras-withholding-tax', 'iras-wht-filing-payment-due-date'] }
    ], { conceptLabels: ['Applicability of Singapore withholding tax', 'Effect of a tax treaty', subject] });
    assert.deepEqual(result.issuePlan.issues.map(issue => issue.mappedTopicIds), [
      ['iras-withholding-tax'], ['iras-wht-treaty-relief'], ['iras-wht-filing-payment-due-date']
    ]);
    const issues = result.workstreams.find(stream => stream.authority === 'IRAS').issues;
    assert.equal(issues.length, 3);
    for (const issue of issues) {
      assert.equal(issue.evidenceStatus, 'VERIFIED', JSON.stringify(issue.gaps));
      assert.equal(issue.applicationStatus, 'UNRESOLVED', issue.subject);
    }
    assert.ok(issues[0].verifiedClaims.some(claim => claim.recordId === 'IRAS_REVIEWED_WHT_SERVICES' &&
      /For services performed in Singapore, withholding tax is to be imposed at the prevailing Corporate Income Tax rate of 17%[\s\S]+will be refunded\./.test(claim.quote)));
    assert.ok(issues[1].verifiedClaims.some(claim => claim.recordId === 'IRAS_REVIEWED_WHT_SERVICES' &&
      /DTA may provide for relief from double taxation/.test(claim.quote)));
    assert.ok(issues[2].verifiedClaims.some(claim => claim.recordId === 'IRAS_REVIEWED_WHT_DEADLINE' &&
      /15 th of the second month/.test(claim.quote)));
  }
  for (const subject of ['Transfer pricing documentation filing deadline', 'Stamp duty filing deadline',
    'Tax treaty effect for employment income']) {
    const query = 'When must we file and pay withholding tax on services paid to an overseas service provider? ' +
      'How does a tax treaty affect it? Separately, explain the ' + subject.toLowerCase() + '.';
    const result = await evaluation(query, 'IRAS', 'IRAS_INCOME_TAX', 'COMPANY', [
      whtIssues[0], whtIssues[1], whtIssues[2], { subject, operation: 'EXPLAIN_RULE', mappedTopicIds: [] }
    ], { localOnly: true });
    const separateIssue = result.issuePlan.issues.find(issue => issue.subject === subject);
    assert.ok(separateIssue);
    assert.ok(!separateIssue.mappedTopicIds.includes('iras-wht-treaty-relief'), subject);
    assert.ok(!separateIssue.mappedTopicIds.includes('iras-wht-filing-payment-due-date'), subject);
  }
  const individualDtaQuery = 'How does a tax treaty affect withholding tax on employment income of an individual employee on overseas secondment?';
  assert.ok(topicsFor(individualDtaQuery).includes('iras-individual-double-tax-agreements'), individualDtaQuery);

  const { getCoverageTopicsByIds } = await import('../../src/standards/coverageRegistry.ts');
  const whtConceptEvidence = (label, index, topicId) => whtConceptQuotes(
    getCoverageTopicsByIds([topicId])[0],
    { ...whtIssues[index], status: 'MAPPED', domain: 'IRAS_INCOME_TAX', population: 'COMPANY',
      governingAuthorities: ['IRAS'] },
    conciseWhtQuery,
    REVIEWED_STATUTORY_GUIDANCE.find(record => record.id ===
      (index === 2 ? 'IRAS_REVIEWED_WHT_DEADLINE' : 'IRAS_REVIEWED_WHT_SERVICES')),
    { label, topicIds: [topicId] }
  );
  assert.ok(whtConceptEvidence(conciseLabels[0], 0, 'iras-withholding-tax').some(quote => /rate of 17%/.test(quote)));
  assert.ok(whtConceptEvidence(conciseLabels[1], 1, 'iras-wht-treaty-relief').some(quote => /DTA may provide/.test(quote)));
  assert.ok(whtConceptEvidence(conciseLabels[2], 2, 'iras-wht-filing-payment-due-date').some(quote => /15 th/.test(quote)));
  assert.ok(whtConceptEvidence('Withholding tax rate', 0, 'iras-withholding-tax').some(quote => /rate of 17%/.test(quote)));
  assert.ok(whtConceptEvidence('DTA', 1, 'iras-wht-treaty-relief').some(quote => /DTA may provide/.test(quote)));
  for (const label of ['Royalties', 'Loan interest', 'Dividends', 'Rent', 'Domestic service fees', 'Late payment fine']) {
    assert.deepEqual(whtConceptEvidence(label, 0, 'iras-withholding-tax'), [], label);
  }

  for (const [label, index, topicId] of [
    ['Withholding tax late filing penalty', 2, 'iras-wht-filing-payment-due-date'],
    ['Withholding tax late filing penalty and filing deadline', 2, 'iras-wht-filing-payment-due-date'],
    ['Certificate of Residence application', 1, 'iras-wht-treaty-relief'],
    ["Withholding tax on director's fees", 0, 'iras-withholding-tax'],
    ['Withholding tax on resident company services', 0, 'iras-withholding-tax'],
    ['Withholding tax on resident company services provided in Singapore', 0, 'iras-withholding-tax-management-fees']
  ]) assert.deepEqual(whtConceptEvidence(label, index, topicId), [], label);

  for (const query of [
    'How does the DTA with Japan affect withholding tax?',
    'What is the effect of a tax treaty on WHT for a U.S. or U.K. company?',
    'How does a tax treaty affect withholding tax on payments to a Japanese company?',
    'How does a tax treaty affect WHT on royalties, interest, dividends, rent or director fees?',
    'How does a tax treaty affect WHT on the SGD 25,000 owed to our consultant?',
    'How does a tax treaty affect withholding tax on a payment to ACME Ltd?'
  ]) {
    assert.equal(queryHasSpecificWhtTreatyScope(query), true, query);
    assert.ok(topicsFor(query).includes('iras-double-tax-agreements'), query);
  }

  for (const query of [
    'When are monthly CPF contributions due, when does enforcement action start, and what late-payment interest applies?',
    'What are the legal due date, enforcement cut-off and interest penalty on monthly CPF contribution arrears?',
    'For monthly CPF contribution arrears, what penalty and late-payment interest apply?'
  ]) {
    const topics = topicsFor(query);
    assert.ok(topics.includes('cpf-contribution-due-dates'), query);
    assert.ok(!topics.includes('cpf_contribution_rates'), query);
    const res = await evaluation(query, 'CPF', 'CPF_PAYROLL', 'EMPLOYER', [
      { subject: 'CPF contribution due date, enforcement and late-payment interest', operation: 'EXPLAIN_RULE',
        mappedTopicIds: ['cpf-contribution-due-dates'] }
    ]);
    const issue = res.workstreams[0].issues[0];
    assert.equal(issue.evidenceStatus, 'VERIFIED', JSON.stringify(issue.gaps));
    assert.ok(issue.verifiedClaims.some(claim => claim.recordId === 'CPF_REVIEWED_CONTRIBUTION_ENFORCEMENT'), query);
  }
  for (const query of [
    'What CPF contribution rates apply to an employee age 55?',
    'When are CPF contributions due, and what contribution rates and age bands apply?',
    'When are CPF contributions due, and how much do I contribute for these Ordinary Wages?'
  ]) assert.ok(topicsFor(query).includes('cpf_contribution_rates'), query);

  const masQuery = 'Our firm solely manages venture capital funds. How does the simplified VCFM regime compare with a standard LFMC, and what admission and assessment factors apply?';
  for (const operation of ['EXPLAIN_INTERACTION', 'COMPARE', 'EXPLAIN_RULE', 'CHECK_ELIGIBILITY', 'DETERMINE_TREATMENT']) {
    const res = await evaluation(masQuery, 'MAS', 'MAS_FUNDS', 'FUND', [
      { subject: 'VCFM and LFMC fund management licensing comparison', operation, mappedTopicIds: ['mas-vcfm', 'mas-lfmc'] }
    ]);
    const issue = res.workstreams[0].issues[0];
    assert.equal(issue.evidenceStatus, 'VERIFIED', JSON.stringify([operation, issue.gaps]));
    assert.equal(issue.applicationStatus, 'UNRESOLVED', operation);
    assert.ok(issue.verifiedClaims.some(claim => claim.recordId === 'MAS_REVIEWED_VCFM_LICENSING' &&
      claim.canonicalUrl?.startsWith('https://www.mas.gov.sg/')), operation);
  }
  const split = await evaluation(masQuery, 'MAS', 'MAS_FUNDS', 'COMPANY', [
    { subject: 'Simplified VCFM regime', operation: 'EXPLAIN_RULE', mappedTopicIds: ['mas-vcfm'] },
    { subject: 'Standard LFMC licensing', operation: 'COMPARE', mappedTopicIds: ['mas-lfmc'] },
    { subject: 'MAS assessment factors and admission criteria', operation: 'CHECK_ELIGIBILITY', mappedTopicIds: ['mas-vcfm', 'mas-lfmc'] }
  ]);
  assert.equal(split.workstreams[0].issues.length, 3);
  for (const issue of split.workstreams[0].issues) {
    assert.equal(issue.evidenceStatus, 'VERIFIED', JSON.stringify([issue.subject, issue.gaps]));
    assert.equal(issue.applicationStatus, 'UNRESOLVED', issue.subject);
    assert.ok(issue.verifiedClaims.some(claim => claim.recordId === 'MAS_REVIEWED_VCFM_LICENSING'), issue.subject);
  }
  for (const query of [
    'What is the VCFM portfolio percentage threshold for qualifying investments?',
    'What filing checklist does the VCFM toolkit require compared with the LFMC toolkit?'
  ]) {
    const result = await evaluation(query, 'MAS', 'MAS_FUNDS', 'FUND', [
      { subject: query, operation: 'COMPARE', mappedTopicIds: ['mas-vcfm'] }
    ], { localOnly: true });
    assert.ok(result.workstreams.every(stream => stream.sources.every(record => record.id !== 'MAS_REVIEWED_VCFM_LICENSING')), query);
  }
}

mock.timers.reset();
