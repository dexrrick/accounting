import assert from 'node:assert/strict';
import { mock } from 'node:test';

mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-11T05:00:00Z') });
const { processAccountingQuery } = await import('../../src/services/geminiService.ts');
const { defaultSourceCache } = await import('../../src/retrieval/sourceCache.ts');
const { validateSemanticQuestionInterpretation } = await import('../../src/services/semanticQuestionUnderstanding.ts');
const { buildAuthorityWorkstreams } = await import('../../src/services/authorityWorkstreams.ts');
const { hasUnqualifiedCorporateWhtRate } = await import('../../src/retrieval/irasMasKnowledge20261027b.ts');
const { REVIEWED_STATUTORY_GUIDANCE } = await import('../../src/standards/reviewedStatutoryGuidance.ts');

const urlsForAuthority = authority => REVIEWED_STATUTORY_GUIDANCE
  .filter(record => record.authority === authority).map(record => record.officialSourceUrl);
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
mock.timers.reset();
