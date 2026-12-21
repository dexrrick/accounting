import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import { register } from 'tsx/esm/api';

register();
const { SAMPLE_PROMPTS } = await import('../../src/data/sampleScenarios.ts');
const { classifyQuestion } = await import('../../src/classification/questionClassifier.ts');
const {
  reconcileQuestionUnderstanding,
  validateSemanticQuestionInterpretation
} = await import('../../src/services/semanticQuestionUnderstanding.ts');
const { buildAuthorityWorkstreams } = await import('../../src/services/authorityWorkstreams.ts');
const {
  buildGroundedReasoningContext
} = await import('../../src/services/groundingContextBuilder.ts');
const { tryGenerateGroundedSynthesis } = await import('../../src/services/evidenceGroundedSynthesis.ts');
const { createGroundedSynthesisFailureResponse, processAccountingQuery } = await import('../../src/services/geminiService.ts');
const { evaluateEvidenceQuality, matchesRequestedQuestionConcept } = await import('../../src/retrieval/evidenceQualityGate.ts');
const { defaultExternalSourceValidator, removeExplicitlyHiddenMarkup } = await import('../../src/retrieval/externalSourceValidator.ts');
const { extractOfficialDocument } = await import('../../src/retrieval/officialDocumentExtractor.ts');
const { ControlledWebRetriever } = await import('../../src/retrieval/controlledWebRetriever.ts');
const { OfficialDomainSearchAdapter, OfficialSitemapDiscoveryAdapter } = await import('../../src/retrieval/officialSitemapDiscovery.ts');
const { SourceCache } = await import('../../src/retrieval/sourceCache.ts');
const { defaultQueryTopicResolver } = await import('../../src/retrieval/queryTopicResolver.ts');
const { UNIFIED_SOURCE_REGISTRY } = await import('../../src/standards/unifiedSourceModel.ts');
const { parseAccountingQuery } = await import('../../src/engine/scenarioParser.ts');
const { calculateDoubleEntries } = await import('../../src/engine/accountingEngine.ts');
const { createAuthorityEvidencePresentation, hasCurrentAuthorityEvidencePresentation } = await import('../../src/utils/authorityEvidencePresentation.ts');
const { hasCurrentIrasEvidencePresentation } = await import('../../src/utils/irasEvidencePresentation.ts');
const {
  getDisplayableUncommittedJournalGroups,
  selectAccountingScenarioForRequest,
  updateCommittedJournalScenario
} = await import('../../src/services/committedJournal.ts');

let passedSuites = 0;
function markPassed(label) {
  passedSuites += 1;
  console.log(`PASS [${passedSuites}]: ${label}`);
}

const EXPECTED_PROMPT_IDS = [
  'capitalisation-r-and-d',
  'gst-compulsory-reg',
  'entertainment-tax',
  'acra-small-company',
  'cpf-ceilings-2026',
  'mom-leave-ot',
  'car-purchase-blocked',
  'apple-shares-fx',
  'machinery-loan-tradein'
];

assert.equal(SAMPLE_PROMPTS.length, EXPECTED_PROMPT_IDS.length, 'SAMPLE_PROMPTS contains all 9 sample suggestions');
assert.deepEqual(SAMPLE_PROMPTS.map(item => item.id), EXPECTED_PROMPT_IDS, 'all 9 expected SAMPLE_PROMPTS IDs exist');

const getPrompt = id => {
  const prompt = SAMPLE_PROMPTS.find(item => item.id === id);
  assert.ok(prompt, `SAMPLE_PROMPTS includes ${id}`);
  return prompt;
};

const mockOpenAiProvider = {
  activeProvider: 'openai',
  openai: { apiKey: 'test-key-for-sample-query-suggestions', model: 'test-model' },
  gemini: {},
  azure: {}
};

// Block any unexpected live network call during offline regression execution.
const originalGlobalFetch = globalThis.fetch;
globalThis.fetch = async (input) => {
  const url = typeof input === 'string' ? input : input?.url || String(input);
  throw new Error(`Unexpected live network fetch attempted offline: ${url}`);
};

try {
  // =========================================================================
  // Test 1: capitalisation-r-and-d
  // =========================================================================
  {
    const query = getPrompt('capitalisation-r-and-d').query;
    const topicIds = defaultQueryTopicResolver.decomposeQuery(query).topics.map(t => t.id);
    assert.ok(topicIds.includes('sfrsi_intangibles_cap'), 'QueryTopicResolver resolves sfrsi_intangibles_cap');
    assert.ok(topicIds.includes('iras-cit-deductibility'), 'QueryTopicResolver resolves iras-cit-deductibility');

    const understanding = {
      mode: 'SEMANTIC_INTERPRETATION',
      assessmentStatus: 'PASSED',
      interpretation: {
        schemaVersion: 2,
        jurisdiction: ['Singapore'],
        authorityCandidates: ['ACCOUNTING_STANDARDS', 'IRAS'],
        contextualAuthorities: [],
        domain: 'ACCOUNTING',
        population: 'COMPANY',
        primarySubject: 'Software development expenditure capitalisation under SFRS(I) 1-38 and IRAS tax deduction',
        concepts: [
          { concept: 'software development expenditure capitalisation under SFRS(I) 1-38', role: 'PRIMARY' },
          { concept: 'IRAS corporate tax deduction', role: 'PRIMARY' }
        ],
        requestedOperation: 'DETERMINE_TREATMENT',
        requiresUserSpecificFacts: false,
        factsExplicitlyProvided: [],
        confidence: 0.96,
        issues: [
          {
            subject: 'Software development expenditure capitalisation under SFRS(I) 1-38',
            population: 'COMPANY',
            domain: 'ACCOUNTING',
            governingAuthorities: ['ACCOUNTING_STANDARDS'],
            contextualAuthorities: [],
            operation: 'DETERMINE_TREATMENT',
            mappedTopicIds: ['sfrsi_intangibles_cap'],
            evidenceRequirement: 'AUTHORITATIVE_SOURCE',
            confidence: 0.96
          },
          {
            subject: 'Corporate Tax Deductibility',
            population: 'COMPANY',
            domain: 'IRAS_INCOME_TAX',
            governingAuthorities: ['IRAS'],
            contextualAuthorities: [],
            operation: 'DETERMINE_TREATMENT',
            mappedTopicIds: ['iras-cit-deductibility'],
            evidenceRequirement: 'AUTHORITATIVE_SOURCE',
            confidence: 0.96
          }
        ]
      }
    };
    assert.ok(validateSemanticQuestionInterpretation(understanding.interpretation, query));
    const classification = classifyQuestion(query);
    const reconciled = reconcileQuestionUnderstanding(query, classification, understanding);
    assert.equal(reconciled.issuePlan.issues.some(issue => issue.unresolvedReason === 'UNASSIGNED_QUERY_TOPIC'), false,
      'capitalisation-r-and-d resolves without UNASSIGNED_QUERY_TOPIC residual');
    const allMappedTopics = reconciled.issuePlan.issues.flatMap(issue => issue.mappedTopicIds);
    assert.ok(allMappedTopics.includes('sfrsi_intangibles_cap'), 'semantic reconciliation binds sfrsi_intangibles_cap');
    assert.ok(allMappedTopics.includes('iras-cit-deductibility'), 'semantic reconciliation binds iras-cit-deductibility');

    const parsedScenario = await parseAccountingQuery(query);
    assert.equal(parsedScenario.scenarioType, 'CAPITALISATION_SFRS138', 'parses deterministic CAPITALISATION_SFRS138');
    assert.ok(parsedScenario.accountingTreatmentSummary && /SFRS\(I\) 1-38 §54/.test(parsedScenario.accountingTreatmentSummary),
      'deterministic accountingTreatmentSummary explains SFRS(I) 1-38');

    const itaRec = UNIFIED_SOURCE_REGISTRY.ITA_SEC14_GENERAL_DEDUCTION;
    const irasIssue = reconciled.issuePlan.issues.find(issue => issue.domain === 'IRAS_INCOME_TAX');
    assert.ok(irasIssue, 'IRAS_INCOME_TAX issue exists in issuePlan');

    const syntheticWorkstreams = {
      query,
      issuePlan: reconciled.issuePlan,
      evidenceStatus: 'VERIFIED',
      applicationStatus: 'NOT_REQUIRED',
      status: 'VERIFIED',
      gaps: [],
      workstreams: [{
        id: 'ws-iras-cit',
        authority: 'IRAS',
        domain: 'IRAS_INCOME_TAX',
        sourceSections: [],
        populations: ['COMPANY'],
        evidenceStatus: 'VERIFIED',
        applicationStatus: 'NOT_REQUIRED',
        issues: [{
          issueId: irasIssue.id,
          subject: irasIssue.subject,
          domain: irasIssue.domain,
          population: irasIssue.population,
          operation: irasIssue.operation,
          evidenceRequirement: irasIssue.evidenceRequirement,
          governingAuthority: 'IRAS',
          evidenceStatus: 'VERIFIED',
          applicationStatus: 'NOT_REQUIRED',
          lifecycle: { requested: true, mapped: true, retrieved: true, admitted: true, verified: true, covered: true },
          sources: [itaRec],
          verifiedClaims: [{
            recordId: itaRec.id,
            quote: itaRec.sourceText,
            text: itaRec.sourceText,
            supportKind: 'EXACT_SOURCE_QUOTE',
            canonicalUrl: itaRec.canonicalSourceUrl
          }],
          gaps: []
        }],
        verifiedClaims: [{
          recordId: itaRec.id,
          quote: itaRec.sourceText,
          text: itaRec.sourceText,
          supportKind: 'EXACT_SOURCE_QUOTE',
          canonicalUrl: itaRec.canonicalSourceUrl
        }],
        sources: [itaRec],
        gaps: []
      }]
    };

    const synth = await tryGenerateGroundedSynthesis({
      query,
      standard: 'SFRS_I',
      provider: mockOpenAiProvider,
      history: [],
      response: {
        scenarioState: { ...parsedScenario, directGroups: [] },
        evidenceQuality: { eligibleRecords: [itaRec], missingFacts: [], targetDate: '2026-10-02' }
      },
      workstreams: syntheticWorkstreams,
      deterministicAccountingSummary: parsedScenario.accountingTreatmentSummary
    }, {
      call: async (prompt, system) => {
        const payload = JSON.parse(prompt);
        if (system.startsWith('EVIDENCE_GROUNDED_SUPPORT_VERIFICATION')) {
          return JSON.stringify({
            verdicts: payload.claims.map(claim => ({ claimId: claim.claimId, support: 'SUPPORTED', claimType: 'RULE' }))
          });
        }
        const packet = payload.packet || payload;
        const acctOutput = packet.trustedDeterministicOutputs.find(out => out.kind === 'ACCOUNTING_RULE_SUMMARY');
        assert.ok(acctOutput, 'grounded synthesis packet includes ACCOUNTING_RULE_SUMMARY deterministic output');
        assert.equal(acctOutput.accountingSummary, parsedScenario.accountingTreatmentSummary,
          'ACCOUNTING_RULE_SUMMARY matches deterministic SFRS(I) 1-38 accountingTreatmentSummary');
        const irasPassage = packet.evidencePassages[0];
        return JSON.stringify({
          claims: [
            {
              id: 'acct-sfrs138-summary',
              kind: 'ACCOUNTING',
              text: acctOutput.accountingSummary,
              supportIds: [acctOutput.id],
              factRefs: []
            },
            {
              id: 'iras-sec14-rule',
              kind: 'RULE',
              text: irasPassage.completeAdmittedPassage,
              supportIds: [irasPassage.id],
              factRefs: [],
              ...(irasPassage.issueId ? { issueId: irasPassage.issueId } : {})
            }
          ]
        });
      }
    });

    assert.ok(synth, 'grounded synthesis succeeds with ACCOUNTING_RULE_SUMMARY claim');
    assert.ok(synth.messageText.includes(parsedScenario.accountingTreatmentSummary),
      'grounded synthesis preserves deterministic SFRS(I) 1-38 accountingTreatmentSummary');
    assert.equal(/\b(?:14C|Section\s*14C|EIS|Enterprise Innovation Scheme|400%)\b/i.test(synth.messageText), false,
      'grounded synthesis does not synthesize unverified EIS / Section 14C claims');

    const groundedCtx = await buildGroundedReasoningContext(query, null, undefined, undefined, {
      localOnly: true,
      authorityLevelDiscovery: false,
      referenceDate: '2026-10-02',
      questionUnderstanding: reconciled.understanding,
      authorityIssue: { authority: 'IRAS', issue: irasIssue, requestedConcepts: [] }
    });
    const failureResponse = createGroundedSynthesisFailureResponse(
      { messageText: 'fallback', scenarioState: parsedScenario, displayFullAnswer: false },
      query,
      'SFRS_I',
      syntheticWorkstreams,
      groundedCtx,
      'OTHER',
      parsedScenario,
      null,
      [],
      undefined
    );
    assert.equal(failureResponse.scenarioState.accountingTreatmentSummary, parsedScenario.accountingTreatmentSummary,
      'buildGroundedSynthesisFailureResponse preserves CAPITALISATION_SFRS138 deterministic accountingTreatmentSummary');
    assert.equal(failureResponse.scenarioState.singaporeTaxTreatmentSummary, undefined,
      'singaporeTaxTreatmentSummary remains undefined offline');
    assert.equal(/\b(?:14C|Section\s*14C|EIS|Enterprise Innovation Scheme|400%)\b/i.test(failureResponse.messageText), false,
      'buildGroundedSynthesisFailureResponse does not emit unverified EIS / Section 14C claims');
    const supplemental = failureResponse.scenarioState;
    assert.equal(supplemental.primaryDomain, 'ACCOUNTING_SFRS', 'supplemental IRAS evidence preserves the accounting domain');
    assert.equal(supplemental.queryIntent, 'HYBRID', 'combined accounting guidance and admitted IRAS evidence keep hybrid scope');
    assert.ok(hasCurrentIrasEvidencePresentation(
      supplemental.irasEvidencePresentation, query, supplemental.primaryDomain, supplemental.queryIntent
    ), 'the right pane can display the query-bound supplemental IRAS evidence');
    assert.ok(supplemental.irasEvidencePresentation.sourceGroups.some(group => group.passages.length > 0),
      'the supplemental presentation contains admitted source text');
    const offline = await processAccountingQuery(query, null, 'SFRS_I');
    assert.equal(offline.scenarioState.primaryDomain, 'ACCOUNTING_SFRS');
    assert.equal(offline.scenarioState.queryIntent, 'STATUTORY_ADVISORY');
    assert.match(offline.messageText, /research phase expenditure/i, 'offline answer keeps the deterministic accounting explanation');
    assert.doesNotMatch(offline.messageText, /400%/, 'offline answer excludes the unsupported enhanced tax deduction');
    assert.ok(offline.scenarioState.authorityEvidencePresentation?.workstreams.some(stream =>
      stream.authority === 'IRAS' && stream.sources.some(source => source.claims.some(claim =>
        claim.reviewedSourceRecordId === itaRec.id && claim.text === itaRec.sourceText))),
      'offline answer retains admitted IRAS evidence alongside accounting guidance');
    markPassed('Test 1 (capitalisation-r-and-d)');
  }

  // =========================================================================
  // Test 2: gst-compulsory-reg
  // =========================================================================
  {
    const query = getPrompt('gst-compulsory-reg').query;
    const classification = classifyQuestion(query);
    const understanding = {
      mode: 'SEMANTIC_INTERPRETATION',
      assessmentStatus: 'PASSED',
      interpretation: {
        schemaVersion: 2,
        jurisdiction: ['Singapore'],
        authorityCandidates: ['IRAS'],
        contextualAuthorities: [],
        domain: 'IRAS_GST',
        population: 'COMPANY',
        primarySubject: 'GST registration threshold',
        concepts: [
          { concept: 'taxable turnover', role: 'PRIMARY' },
          { concept: 'GST registration', role: 'PRIMARY' }
        ],
        requestedOperation: 'CHECK_ELIGIBILITY',
        requiresUserSpecificFacts: true,
        factsExplicitlyProvided: ['Annual taxable turnover reaches SGD 1.2 million.'],
        confidence: 0.96,
        issues: [{
          subject: 'GST registration eligibility',
          population: 'COMPANY',
          domain: 'IRAS_GST',
          governingAuthorities: ['IRAS'],
          contextualAuthorities: [],
          operation: 'CHECK_ELIGIBILITY',
          mappedTopicIds: ['gst_compulsory_registration'],
          evidenceRequirement: 'AUTHORITATIVE_SOURCE_AND_CASE_FACTS',
          confidence: 0.96
        }]
      }
    };
    assert.ok(validateSemanticQuestionInterpretation(understanding.interpretation, query));
    const reconciled = reconcileQuestionUnderstanding(query, classification, understanding);
    assert.equal(reconciled.issuePlan.issues.length, 1, 'gst-compulsory-reg resolves to single IRAS GST issue');
    assert.equal(reconciled.issuePlan.coverageEstablished, true);
    assert.equal(reconciled.issuePlan.issues.some(issue => issue.unresolvedReason === 'UNASSIGNED_QUERY_TOPIC'), false);
    assert.ok(reconciled.issuePlan.issues[0].mappedTopicIds.includes('gst_compulsory_registration'));
    assert.ok(reconciled.issuePlan.issues[0].mappedTopicIds.includes('iras-gst-turnover-tests'));

    const missingFacts = reconciled.classification.missingFacts;
    assert.ok(missingFacts.some(f => /completed calendar year vs next 12 months/i.test(f)),
      'registration-specific missingFacts ask about calendar-year vs next-12-month period');
    assert.ok(missingFacts.some(f => /taxable supplies vs exempt or out-of-scope/i.test(f)),
      'registration-specific missingFacts ask about taxable vs exempt/out-of-scope supplies');
    assert.equal(missingFacts.some(f => /tax invoice|purchase or supply/i.test(f)), false,
      'no purchase/tax-invoice boilerplate in GST registration missingFacts');

    const workstreams = await buildAuthorityWorkstreams(query, reconciled.issuePlan, {
      questionUnderstanding: reconciled.understanding,
      referenceDate: '2026-10-02',
      groundingOptions: { localOnly: true, authorityLevelDiscovery: false, referenceDate: '2026-10-02' }
    });
    assert.equal(workstreams.evidenceStatus, 'VERIFIED', 'GST threshold workstream resolves VERIFIED offline');
    assert.equal(workstreams.gaps.length, 0, 'GST threshold workstream has zero gaps');
    const presentation = createAuthorityEvidencePresentation(workstreams);
    assert.equal(presentation.evidenceStatus, 'VERIFIED');
    assert.equal(presentation.gaps.length, 0, 'authorityEvidencePresentation has zero evidence gap blocking threshold conclusion');

    const groundedCtx = await buildGroundedReasoningContext(query, reconciled.classification, undefined, {
      localOnly: true,
      authorityLevelDiscovery: false,
      referenceDate: '2026-10-02',
      questionUnderstanding: reconciled.understanding
    });
    const statuteRecord = UNIFIED_SOURCE_REGISTRY.GST_REGISTRATION_COMPULSORY_THRESHOLD;
    const synth = await tryGenerateGroundedSynthesis({
      query,
      standard: 'SFRS_I',
      provider: mockOpenAiProvider,
      history: [],
      response: {
        scenarioState: { directGroups: [] },
        evidenceQuality: groundedCtx.evidenceQuality || { eligibleRecords: [statuteRecord], missingFacts, targetDate: '2026-10-02', uncoveredTopicIds: [] }
      },
      context: groundedCtx,
      workstreams
    }, {
      call: async (prompt, system) => {
        const payload = JSON.parse(prompt);
        if (system.startsWith('EVIDENCE_GROUNDED_SUPPORT_VERIFICATION')) {
          return JSON.stringify({
            verdicts: payload.claims.map(claim => ({
              claimId: claim.claimId,
              support: 'SUPPORTED',
              claimType: 'CONDITIONAL_APPLICATION'
            }))
          });
        }
        const packet = payload.packet || payload;
        const passage = packet.evidencePassages.find(p => p.sourceRecordId === 'GST_REGISTRATION_COMPULSORY_THRESHOLD');
        assert.ok(passage, 'workstream packet carries GST_REGISTRATION_COMPULSORY_THRESHOLD passage');
        return JSON.stringify({
          claims: [{
            id: 'gst-threshold',
            kind: 'RULE',
            text: passage.completeAdmittedPassage,
            supportIds: [passage.id],
            factRefs: [],
            issueId: passage.issueId
          }]
        });
      }
    });
    assert.ok(synth && /\$1,000,000/.test(synth.messageText),
      'grounded synthesis produces complete answer citing $1,000,000 threshold');
    assert.equal(/tax invoice where relevant/i.test(synth.messageText), false,
      'grounded synthesis explanation excludes purchase/tax-invoice boilerplate');
    markPassed('Test 2 (gst-compulsory-reg)');
  }

  // =========================================================================
  // Test 3: entertainment-tax
  // =========================================================================
  {
    const query = getPrompt('entertainment-tax').query;
    const classification = classifyQuestion(query);
    const understanding = {
      mode: 'SEMANTIC_INTERPRETATION',
      assessmentStatus: 'PASSED',
      interpretation: {
        schemaVersion: 2,
        jurisdiction: ['Singapore'],
        authorityCandidates: ['IRAS'],
        contextualAuthorities: [],
        domain: 'IRAS_INCOME_TAX',
        population: 'COMPANY',
        primarySubject: 'Customer entertainment corporate tax deductibility and 9% input GST claim',
        concepts: [
          { concept: 'customer entertainment tax deductibility', role: 'PRIMARY' },
          { concept: 'corporate tax deductibility', role: 'RELATED' },
          { concept: '9% input GST claim', role: 'PRIMARY' }
        ],
        requestedOperation: 'CHECK_ELIGIBILITY',
        requiresUserSpecificFacts: true,
        factsExplicitlyProvided: [],
        confidence: 0.96,
        issues: [
          {
            subject: 'Corporate tax deductibility of customer entertainment expenditure',
            population: 'COMPANY',
            domain: 'IRAS_INCOME_TAX',
            governingAuthorities: ['IRAS'],
            contextualAuthorities: [],
            operation: 'CHECK_ELIGIBILITY',
            mappedTopicIds: ['iras-cit-deductibility'],
            evidenceRequirement: 'AUTHORITATIVE_SOURCE_AND_CASE_FACTS',
            confidence: 0.96
          },
          {
            subject: 'Claiming 9% input GST on customer entertainment expenditure',
            population: 'COMPANY',
            domain: 'IRAS_GST',
            governingAuthorities: ['IRAS'],
            contextualAuthorities: [],
            operation: 'CHECK_ELIGIBILITY',
            mappedTopicIds: ['iras-gst-entertainment', 'iras-gst-input-tax'],
            evidenceRequirement: 'AUTHORITATIVE_SOURCE_AND_CASE_FACTS',
            confidence: 0.96
          }
        ]
      }
    };
    assert.ok(validateSemanticQuestionInterpretation(understanding.interpretation, query));
    const reconciled = reconcileQuestionUnderstanding(query, classification, understanding);
    const citIssue = reconciled.issuePlan.issues.find(i => i.domain === 'IRAS_INCOME_TAX');
    const gstIssue = reconciled.issuePlan.issues.find(i => i.domain === 'IRAS_GST');
    assert.ok(citIssue?.mappedTopicIds.includes('iras-cit-deductibility'), 'CIT issue resolves iras-cit-deductibility');
    assert.ok(gstIssue?.mappedTopicIds.includes('iras-gst-entertainment'), 'GST issue resolves iras-gst-entertainment');
    assert.ok(gstIssue?.mappedTopicIds.includes('iras-gst-input-tax'), 'GST issue resolves iras-gst-input-tax');

    const bizExpUrl = 'https://www.iras.gov.sg/taxes/corporate-income-tax/income-deductions-for-companies/business-expenses';
    const inputTaxUrl = 'https://www.iras.gov.sg/taxes/goods-services-tax-(gst)/claiming-gst-(input-tax)/conditions-for-claiming-input-tax';
    const bizExpHtml = `<!doctype html><html><head><title>Business Expenses | IRAS</title></head><body><main>
      <h1>Business Expenses</h1>
      <p>Income Tax Act 1947 Section 14 governs business expenses. Deductible business expenses are those incurred wholly and exclusively in the production of income. Customer entertainment expenses incurred for business purposes are tax-deductible if they are directly related to the business, not private or domestic expenditure prohibited under Section 15, and supported by records.</p>
    </main></body></html>`;
    // Preserve the live page's scenario list and the complete entertainment item.
    const entertainmentRule = 'You can claim input tax on entertainment expenses if the conditions for claiming input tax are met and you hold a valid tax invoice addressed to you, or a simplified tax invoice for purchases of $1,000 or below (including GST).';
    const inputTaxHtml = `<!doctype html><html><head><title>Conditions for Claiming Input Tax | IRAS</title></head><body><main>
      <h1>Conditions for Claiming Input Tax</h1>
      <h2>Input tax claims on common items</h2>
      <h3>Other expenses and scenarios</h3>
      <p>The following scenarios provide guidance on other situations that businesses commonly ask about when determining whether GST can be claimed.</p>
      <ul>
        <li><strong>Goods given away for free</strong><p>You may claim input tax on goods given away for free if you meet the conditions for claiming input tax.</p></li>
        <li><strong>Entertainment expenses</strong>
          <p>${entertainmentRule}</p>
          <p>As an administrative concession, a receipt containing all the information required in a simplified tax invoice may be used to claim input tax on entertainment expenses exceeding $1,000 (including GST). You must also keep alternative documentary payment evidence and details of the entertainment (for example, names of persons entertained, purpose of entertainment, and the person who incurred the expenses).</p>
          <p>This concession applies only to food and drink expenses. If the expense includes items other than food and drinks (for example, rental of a yacht), a proper tax invoice is required to support the full claim.</p>
          <p>If you provide meals to your team members, these are treated as employee benefits rather than entertainment expenses. You may claim input tax on these meals if they have a close nexus to your business activities and you meet the general conditions for claiming input tax.</p>
          <p>The administrative concession for entertainment expenses does not apply to meals provided to team members. To support your claim for meals provided to team members, you must have a valid tax invoice addressed to your business or a simplified tax invoice for purchases not exceeding S$1,000 (including GST).</p>
        </li>
        <li><strong>Expenses which receive grants, donations or sponsorships</strong><p>You can claim input tax on expenses for which you have received grants, donations or sponsorships, if the conditions for claiming input tax are met.</p></li>
      </ul>
    </main></body></html>`;
    const irasFetch = async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === 'https://www.iras.gov.sg/sitemap') {
        return new Response(`<html><body><main><a href="${bizExpUrl}">Business Expenses</a><a href="${inputTaxUrl}">Conditions for Claiming Input Tax</a></main></body></html>`, {
          status: 200,
          headers: { 'content-type': 'text/html' }
        });
      }
      if (url === bizExpUrl) return new Response(bizExpHtml, { status: 200, headers: { 'content-type': 'text/html' } });
      if (url === inputTaxUrl) return new Response(inputTaxHtml, { status: 200, headers: { 'content-type': 'text/html' } });
      return new Response('Not found', { status: 404 });
    };

    const web = new ControlledWebRetriever(undefined, new SourceCache());
    const workstreams = await buildAuthorityWorkstreams(query, reconciled.issuePlan, {
      questionUnderstanding: reconciled.understanding,
      referenceDate: '2026-10-02',
      groundingOptions: {
        authorityLevelDiscovery: true,
        referenceDate: '2026-10-02',
        webRetriever: web,
        discoveryAdapter: new OfficialSitemapDiscoveryAdapter(web, { customFetch: irasFetch, timeoutMs: 2000 }),
        officialDomainSearchAdapter: new OfficialDomainSearchAdapter(web, { customFetch: irasFetch, timeoutMs: 2000 }),
        fetchOptions: { useCache: false, timeoutMs: 2000, customFetch: irasFetch }
      }
    });

    assert.equal(workstreams.gaps.some(g => g.code === 'UNROUTED_MATERIAL_CONCEPT'), false,
      'entertainment-tax routes CIT and GST concepts with zero UNROUTED_MATERIAL_CONCEPT gaps');
    const citStreamIssue = workstreams.workstreams.flatMap(w => w.issues).find(i => i.domain === 'IRAS_INCOME_TAX');
    const gstStreamIssue = workstreams.workstreams.flatMap(w => w.issues).find(i => i.domain === 'IRAS_GST');
    assert.equal(citStreamIssue?.evidenceStatus, 'VERIFIED', 'IRAS_INCOME_TAX issue is VERIFIED via Business Expenses');
    assert.equal(citStreamIssue?.gaps.some(g => /input tax|gst/i.test(g.subject || g.reason || '')), false,
      'no GST concept leaks onto IRAS_INCOME_TAX issue');
    assert.equal(gstStreamIssue?.gaps.some(g => /deductib/i.test(g.subject || g.reason || '')), false,
      'no CIT deductibility concept leaks onto IRAS_GST issue');

    // Verify extractOfficialDocument + evaluateEvidenceQuality (relevantLiveOnlyForGap) + matchesRequestedQuestionConcept
    const fetchedBiz = await web.fetchOfficialDocument(bizExpUrl, { customFetch: irasFetch });
    const bizDoc = await extractOfficialDocument({
      url: bizExpUrl,
      authority: 'IRAS',
      domain: 'IRAS_TAX',
      expectedTopic: {
        standardIdentifiers: ['Income Tax Act 1947'],
        expectedTitles: ['Business Expenses'],
        topicTerms: ['entertainment expenses', 'deductible']
      },
      standardOrActCode: 'ITA1947',
      legalOrStandardInstrument: 'Income Tax Act 1947',
      documentKind: 'HTML',
      topicIds: ['iras-cit-deductibility']
    }, web, fetchedBiz);
    assert.equal(bizDoc.status, 'SUCCESS', 'stubbed IRAS Business Expenses HTML extracts cleanly');

    const bizLiveRecord = citStreamIssue?.sources.find(r => r.provenance === 'LIVE_EXTERNAL' && r.officialSourceUrl === bizExpUrl);
    const gstLiveRecord = gstStreamIssue?.sources.find(r => r.provenance === 'LIVE_EXTERNAL' && r.officialSourceUrl === inputTaxUrl);
    assert.ok(bizLiveRecord, 'stubbed IRAS Business Expenses resolves live record in workstreams');
    assert.ok(gstLiveRecord, 'stubbed IRAS Conditions for Claiming Input Tax resolves live record in workstreams');

    const localCit = UNIFIED_SOURCE_REGISTRY.ITA_SEC14_GENERAL_DEDUCTION;
    const eqCit = evaluateEvidenceQuality({
      query,
      records: [localCit, bizLiveRecord],
      referenceDate: '2026-10-02',
      missingFacts: [],
      topicIds: ['iras-cit-deductibility'],
      scopedSubject: citIssue.subject,
      scopedPopulation: 'COMPANY',
      sourceMapFallbackTrace: {
        attempted: true,
        selectedRecordIds: [bizLiveRecord.id],
        finalVerifiedUrls: [bizExpUrl],
        attempts: [{
          topicId: 'iras-cit-deductibility',
          fetchStatus: 'SUCCESS',
          titleMatched: true,
          contentMatched: true,
          finalUrl: bizExpUrl
        }]
      }
    });
    assert.ok(eqCit.eligibleRecords.some(r => r.id === bizLiveRecord.id),
      'relevantLiveOnlyForGap retains live IRAS Business Expenses alongside local ITA_SEC14_GENERAL_DEDUCTION');

    const eqGst = evaluateEvidenceQuality({
      query,
      records: [gstLiveRecord],
      referenceDate: '2026-10-02',
      missingFacts: [],
      topicIds: ['iras-gst-entertainment', 'iras-gst-input-tax'],
      scopedSubject: gstIssue.subject,
      scopedPopulation: 'COMPANY',
      sourceMapFallbackTrace: {
        attempted: true,
        selectedRecordIds: [gstLiveRecord.id],
        finalVerifiedUrls: [inputTaxUrl],
        attempts: [{
          topicId: 'iras-gst-entertainment',
          fetchStatus: 'SUCCESS',
          titleMatched: true,
          contentMatched: true,
          finalUrl: inputTaxUrl
        }]
      }
    });
    assert.ok(eqGst.eligibleRecords.some(r => r.id === gstLiveRecord.id),
      'relevantLiveOnlyForGap retains live IRAS Conditions for Claiming Input Tax');
    assert.deepEqual(eqGst.uncoveredTopicIds, [],
      'the admitted entertainment rule covers both scoped GST topics without any local GST record');

    const citConcept = { id: 'cit-ent', label: 'customer entertainment tax deductibility', terms: ['customer entertainment tax deductibility'], topicIds: ['iras-cit-deductibility'] };
    const gstConcept = { id: 'gst-ent', label: '9% input GST on customer entertainment', terms: ['9% input GST on customer entertainment'], topicIds: ['iras-gst-entertainment'] };
    assert.equal(matchesRequestedQuestionConcept(bizDoc.record.sourceText, citConcept, { domainId: 'IRAS_CORPORATE_TAX', topicIds: ['iras-cit-deductibility'], subject: citIssue.subject }), true,
      'Business Expenses satisfies CIT entertainment deductibility concept');
    assert.equal(matchesRequestedQuestionConcept(bizDoc.record.sourceText, gstConcept, { domainId: 'IRAS_GST', topicIds: ['iras-gst-entertainment'], subject: gstIssue.subject }), false,
      'Business Expenses does NOT satisfy GST input-tax entertainment concept');
    assert.equal(matchesRequestedQuestionConcept(gstLiveRecord.sourceText, gstConcept, { domainId: 'IRAS_GST', topicIds: ['iras-gst-entertainment'], subject: gstIssue.subject }), true,
      'Conditions for Claiming Input Tax satisfies GST entertainment concept');
    assert.equal(matchesRequestedQuestionConcept(gstLiveRecord.sourceText, citConcept, { domainId: 'IRAS_CORPORATE_TAX', topicIds: ['iras-cit-deductibility'], subject: citIssue.subject }), false,
      'Conditions for Claiming Input Tax does NOT satisfy CIT entertainment deductibility concept');

    assert.equal(gstStreamIssue.evidenceStatus, 'VERIFIED', 'GST entertainment and input-tax topics are both verified');
    assert.deepEqual(gstStreamIssue.gaps, [], 'GST issue has no coverage gaps');
    const claim = gstStreamIssue.verifiedClaims.find(candidate => candidate.recordId === gstLiveRecord.id &&
      candidate.supportKind === 'EXACT_SOURCE_QUOTE' && candidate.canonicalUrl === inputTaxUrl &&
      candidate.quote.includes(entertainmentRule));
    assert.ok(claim, 'a verified claim preserves the conditional IRAS entertainment rule and official URL');
    assert.match(claim.quote, /names of persons entertained/);
    assert.match(claim.quote, /This concession applies only to food and drink expenses/);
    assert.match(claim.quote, /does not apply to meals provided to team members/);
    assert.ok(gstLiveRecord.sourceText.includes(claim.quote), 'the entire quote is present in the admitted record');
    assert.equal(matchesRequestedQuestionConcept('Entertainment expenses. See the GST filing guide.', gstConcept, {
      domainId: 'IRAS_GST', topicIds: ['iras-gst-entertainment'], subject: gstIssue.subject
    }), false, 'topic mentions alone cannot cover entertainment input-tax eligibility');
    assert.equal(matchesRequestedQuestionConcept(claim.quote, {
      id: 'entertainment-rate', label: 'GST rate on entertainment expenses',
      terms: ['GST rate on entertainment expenses'], topicIds: ['iras-gst-entertainment']
    }, {
      domainId: 'IRAS_GST', topicIds: ['iras-gst-entertainment'], subject: gstIssue.subject
    }), false, 'the eligibility passage does not establish a GST rate');

    // Keep the same official URL and topic terms, but remove the substantive claim rule.
    const incompleteInputTaxHtml = inputTaxHtml.replace(entertainmentRule, 'Read the GST input tax guidance for entertainment expenses.');
    const incompleteFetch = async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === inputTaxUrl) return new Response(incompleteInputTaxHtml, { status: 200, headers: { 'content-type': 'text/html' } });
      return irasFetch(input);
    };
    const incompleteWeb = new ControlledWebRetriever(undefined, new SourceCache());
    const incomplete = await buildAuthorityWorkstreams(query, reconciled.issuePlan, {
      questionUnderstanding: reconciled.understanding,
      referenceDate: '2026-10-02',
      groundingOptions: {
        authorityLevelDiscovery: true,
        referenceDate: '2026-10-02',
        webRetriever: incompleteWeb,
        discoveryAdapter: new OfficialSitemapDiscoveryAdapter(incompleteWeb, { customFetch: incompleteFetch, timeoutMs: 2000 }),
        officialDomainSearchAdapter: new OfficialDomainSearchAdapter(incompleteWeb, { customFetch: incompleteFetch, timeoutMs: 2000 }),
        fetchOptions: { useCache: false, timeoutMs: 2000, customFetch: incompleteFetch }
      }
    });
    const incompleteGstIssue = incomplete.workstreams.flatMap(w => w.issues).find(i => i.domain === 'IRAS_GST');
    assert.equal(incompleteGstIssue?.evidenceStatus, 'INSUFFICIENT',
      'the GST issue fails closed when the official page lacks the entertainment rule');
    markPassed('Test 3 (entertainment-tax)');
  }

  // =========================================================================
  // Test 4: acra-small-company
  // =========================================================================
  {
    const query = getPrompt('acra-small-company').query;
    const classification = classifyQuestion(query);
    const understanding = {
      mode: 'SEMANTIC_INTERPRETATION',
      assessmentStatus: 'PASSED',
      interpretation: {
        schemaVersion: 2,
        jurisdiction: ['Singapore'],
        authorityCandidates: ['ACRA'],
        contextualAuthorities: [],
        domain: 'ACRA_CORPORATE',
        population: 'COMPANY',
        primarySubject: 'ACRA small company audit exemption criteria',
        concepts: [{ concept: 'small company audit exemption', role: 'PRIMARY' }],
        requestedOperation: 'CHECK_ELIGIBILITY',
        requiresUserSpecificFacts: false,
        factsExplicitlyProvided: [],
        confidence: 0.96,
        issues: [{
          subject: 'ACRA small company audit exemption under Section 205C',
          population: 'COMPANY',
          domain: 'ACRA_CORPORATE',
          governingAuthorities: ['ACRA'],
          contextualAuthorities: [],
          operation: 'CHECK_ELIGIBILITY',
          mappedTopicIds: ['acra_small_company'],
          evidenceRequirement: 'AUTHORITATIVE_SOURCE',
          confidence: 0.96
        }]
      }
    };
    assert.ok(validateSemanticQuestionInterpretation(understanding.interpretation, query));
    const reconciled = reconcileQuestionUnderstanding(query, classification, understanding);
    assert.equal(reconciled.issuePlan.issues.some(i => i.unresolvedReason === 'UNASSIGNED_QUERY_TOPIC'), false,
      'acra-small-company binds without UNASSIGNED_QUERY_TOPIC residual');
    const acraIssue = reconciled.issuePlan.issues[0];
    assert.ok(acraIssue.mappedTopicIds.includes('acra_small_company'), 'binds acra_small_company');
    assert.ok(acraIssue.mappedTopicIds.includes('acra_audit-requirements'), 'binds acra_audit-requirements');

    const workstreams = await buildAuthorityWorkstreams(query, reconciled.issuePlan, {
      questionUnderstanding: reconciled.understanding,
      referenceDate: '2026-10-02',
      groundingOptions: { localOnly: true, authorityLevelDiscovery: false, referenceDate: '2026-10-02' }
    });
    assert.equal(workstreams.evidenceStatus, 'VERIFIED', 'ACRA workstream resolves VERIFIED offline');
    assert.equal(workstreams.gaps.length, 0, 'ACRA workstream produces zero gaps');
    assert.ok(workstreams.workstreams.flatMap(w => w.verifiedClaims).some(c => c.recordId === 'ACRA_REVIEWED_SMALL_COMPANY_AUDIT'),
      'ACRA workstream verifies claims from ACRA_REVIEWED_SMALL_COMPANY_AUDIT');

    const acraRecord = UNIFIED_SOURCE_REGISTRY.ACRA_REVIEWED_SMALL_COMPANY_AUDIT;
    const synth = await tryGenerateGroundedSynthesis({
      query,
      standard: 'SFRS_I',
      provider: mockOpenAiProvider,
      history: [],
      response: {
        scenarioState: { directGroups: [] },
        evidenceQuality: { eligibleRecords: [acraRecord], missingFacts: [], targetDate: '2026-10-02' }
      },
      workstreams
    }, {
      call: async (prompt, system) => {
        const payload = JSON.parse(prompt);
        if (system.startsWith('EVIDENCE_GROUNDED_SUPPORT_VERIFICATION')) {
          return JSON.stringify({
            verdicts: payload.claims.map(claim => ({ claimId: claim.claimId, support: 'SUPPORTED', claimType: 'RULE' }))
          });
        }
        const packet = payload.packet || payload;
        const passage = packet.evidencePassages.find(p => /10 million/i.test(p.completeAdmittedPassage));
        assert.ok(passage, 'ACRA synthesis receives ACRA_REVIEWED_SMALL_COMPANY_AUDIT passage');
        return JSON.stringify({
          claims: [{
            id: 'acra-small-company-rule',
            kind: 'RULE',
            text: 'A private company qualifies for small-company audit exemption if it meets at least two of three quantitative criteria for the immediate past two consecutive financial years: total annual revenue of $10 million or less, total assets of $10 million or less, or 50 employees or fewer.',
            supportIds: [passage.id],
            factRefs: [],
            issueId: passage.issueId
          }]
        });
      }
    });
    assert.ok(synth && /10 million|50 employees/i.test(synth.messageText),
      'grounded synthesis over ACRA_REVIEWED_SMALL_COMPANY_AUDIT passes claim verification cleanly');
    markPassed('Test 4 (acra-small-company)');
  }

  // =========================================================================
  // Test 5: cpf-ceilings-2026
  // =========================================================================
  {
    const query = getPrompt('cpf-ceilings-2026').query;
    const classification = classifyQuestion(query);
    const understanding = {
      mode: 'SEMANTIC_INTERPRETATION',
      assessmentStatus: 'PASSED',
      interpretation: {
        schemaVersion: 2,
        jurisdiction: ['Singapore'],
        authorityCandidates: ['CPF'],
        contextualAuthorities: [],
        domain: 'CPF_PAYROLL',
        population: 'EMPLOYEE',
        primarySubject: '2026 CPF Ordinary Wage ceiling and monthly contribution rates by employee age',
        concepts: [
          { concept: '2026 CPF Ordinary Wage ceiling', role: 'PRIMARY' },
          { concept: 'monthly CPF contribution rates by employee age', role: 'PRIMARY' }
        ],
        requestedOperation: 'EXPLAIN_RULE',
        requiresUserSpecificFacts: false,
        factsExplicitlyProvided: [],
        confidence: 0.96,
        issues: [
          {
            subject: '2026 CPF Ordinary Wage ceiling',
            population: 'EMPLOYEE',
            domain: 'CPF_PAYROLL',
            governingAuthorities: ['CPF'],
            contextualAuthorities: [],
            operation: 'EXPLAIN_RULE',
            mappedTopicIds: ['cpf_wage_ceiling', 'cpf-ordinary-wages'],
            evidenceRequirement: 'AUTHORITATIVE_SOURCE',
            confidence: 0.96
          },
          {
            subject: 'Monthly CPF contribution rates by employee age',
            population: 'EMPLOYEE',
            domain: 'CPF_PAYROLL',
            governingAuthorities: ['CPF'],
            contextualAuthorities: [],
            operation: 'EXPLAIN_RULE',
            mappedTopicIds: ['cpf_contribution_rates'],
            evidenceRequirement: 'AUTHORITATIVE_SOURCE',
            confidence: 0.96
          }
        ]
      }
    };
    assert.ok(validateSemanticQuestionInterpretation(understanding.interpretation, query));
    const reconciled = reconcileQuestionUnderstanding(query, classification, understanding);

    const owText = readFileSync(new URL('../fixtures/statutoryKnowledge20261027b/cpf-ow-ceiling-extract.txt', import.meta.url), 'utf8');
    const compText = readFileSync(new URL('../fixtures/statutoryKnowledge20261027b/cpf-computation-guidance-extract.txt', import.meta.url), 'utf8');
    const ratePdfBytes = readFileSync(new URL('../fixtures/statutoryKnowledge20261027b/cpf-rates-native-2026.pdf', import.meta.url));
    const cpfOwUrl = 'https://www.cpf.gov.sg/service/article/what-is-the-ordinary-wage-ow-ceiling-mbr';
    const cpfCompUrl = 'https://www.cpf.gov.sg/employer/employer-obligations/how-much-cpf-contributions-to-pay';
    const cpfRatePdfUrl = 'https://www.cpf.gov.sg/content/dam/web/employer/employer-obligations/documents/CPFcontributionratesfrom1Jan2026.pdf';
    const htmlWrap = (title, body) =>
      `<!doctype html><html><head><title>${title} | CPF Board</title></head><body><main><h1>${title}</h1><p>${body.replace(/</g, '&lt;').replace(/\n/g, '</p><p>')}</p></main></body></html>`;

    const cpfFetch = async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === 'https://www.cpf.gov.sg/employer/sitemap' || url === 'https://www.cpf.gov.sg/member/sitemap') {
        return new Response(
          `<html><body><main><a href="${cpfOwUrl}">What is the Ordinary Wage (OW) ceiling?</a><a href="${cpfCompUrl}">How much CPF contributions to pay</a><a href="${cpfRatePdfUrl}">CPF Contribution Rate Table from 1 January 2026</a></main></body></html>`,
          { status: 200, headers: { 'content-type': 'text/html' } }
        );
      }
      if (url === cpfOwUrl) return new Response(htmlWrap('What is the Ordinary Wage (OW) ceiling?', owText), { status: 200, headers: { 'content-type': 'text/html' } });
      if (url === cpfCompUrl) return new Response(htmlWrap('How much CPF contributions to pay', compText), { status: 200, headers: { 'content-type': 'text/html' } });
      if (url === cpfRatePdfUrl) return new Response(ratePdfBytes, { status: 200, headers: { 'content-type': 'application/pdf' } });
      return new Response('Not found', { status: 404 });
    };

    const cpfWeb = new ControlledWebRetriever(undefined, new SourceCache());
    const workstreams = await buildAuthorityWorkstreams(query, reconciled.issuePlan, {
      questionUnderstanding: reconciled.understanding,
      referenceDate: '2026-10-02',
      groundingOptions: {
        authorityLevelDiscovery: true,
        referenceDate: '2026-10-02',
        webRetriever: cpfWeb,
        discoveryAdapter: new OfficialSitemapDiscoveryAdapter(cpfWeb, { customFetch: cpfFetch, timeoutMs: 2000 }),
        officialDomainSearchAdapter: new OfficialDomainSearchAdapter(cpfWeb, { customFetch: cpfFetch, timeoutMs: 2000 }),
        fetchOptions: { useCache: false, timeoutMs: 2000, customFetch: cpfFetch }
      }
    });

    assert.equal(workstreams.evidenceStatus, 'VERIFIED', 'CPF workstreams resolve VERIFIED with stubbed official content');
    assert.equal(workstreams.gaps.some(g => g.code === 'UNROUTED_MATERIAL_CONCEPT'), false,
      'OW ceiling and age-band contribution rate concepts route with zero UNROUTED_MATERIAL_CONCEPT gaps');
    assert.equal(workstreams.gaps.length, 0, 'CPF workstreams produce zero gaps');
    const cpfIssues = workstreams.workstreams.flatMap(w => w.issues);
    assert.equal(cpfIssues.length, 2, 'both OW ceiling and age-band contribution rate issues are evaluated separately');
    assert.ok(cpfIssues.every(i => i.evidenceStatus === 'VERIFIED' && i.verifiedClaims.length > 0),
      'each CPF issue has VERIFIED status and verifiedClaims');
    markPassed('Test 5 (cpf-ceilings-2026)');
  }

  // =========================================================================
  // Test 6: mom-leave-ot
  // =========================================================================
  {
    const query = getPrompt('mom-leave-ot').query;
    const annualText = readFileSync(new URL('../fixtures/statutoryKnowledge20261027b/mom-annual-leave.txt', import.meta.url), 'utf8');
    const sickText = readFileSync(new URL('../fixtures/statutoryKnowledge20261027b/mom-sick-leave.txt', import.meta.url), 'utf8');
    const otText = readFileSync(new URL('../fixtures/statutoryDevelopment20261027/mom-overtime.txt', import.meta.url), 'utf8');

    const hiddenKeywordTag = '<p id="popular-keyword-content" style="display: none;">PH pay, COMPASS, Primary Care Plan, myMOM Portal, paying salary, annual leave</p>';
    const momAnnualUrl = 'https://www.mom.gov.sg/employment-practices/leave/annual-leave/eligibility-and-entitlement';
    const momSickUrl = 'https://www.mom.gov.sg/employment-practices/leave/sick-leave/eligibility-and-entitlement';
    const momOtUrl = 'https://www.mom.gov.sg/employment-practices/hours-of-work-overtime-and-rest-days';
    const momWrap = (title, body) =>
      `<!doctype html><html><head><title>${title} | MOM</title></head><body><main><h1>${title}</h1>${hiddenKeywordTag}<p>Employment Act 1968 guidance.</p><p>${body.replace(/</g, '&lt;').replace(/\n/g, '</p><p>')}</p></main></body></html>`;

    const otHtmlWithHidden = momWrap('Hours of work, overtime and rest days', otText);

    // 6a. Hidden markup stripped cleanly by removeExplicitlyHiddenMarkup / extractVisiblePageText (via validateTopicContent)
    const malformedOuterMomHtml =
      `<!doctype html><html><head><title>Hours of work, overtime and rest days | MOM</title></head><body><div class="outer-unclosed"><p>Intro</p>${hiddenKeywordTag}<main><h1>Hours of work, overtime and rest days</h1><p>Employment Act 1968 guidance.</p><p>${otText.replace(/</g, '&lt;').replace(/\n/g, '</p><p>')}</p></main></body></html>`;
    const strippedMarkup = removeExplicitlyHiddenMarkup(otHtmlWithHidden, true);
    assert.equal(/Primary Care Plan|myMOM Portal|COMPASS|PH pay/i.test(strippedMarkup), false,
      'removeExplicitlyHiddenMarkup strips #popular-keyword-content display:none element');
    const strippedMalformed = removeExplicitlyHiddenMarkup(malformedOuterMomHtml, true);
    assert.equal(/Primary Care Plan|myMOM Portal|COMPASS|PH pay/i.test(strippedMalformed), false,
      'removeExplicitlyHiddenMarkup strips #popular-keyword-content even when outer HTML is malformed');
    const validatorResult = defaultExternalSourceValidator.validateTopicContent(malformedOuterMomHtml, {
      standardIdentifiers: ['Employment Act'],
      expectedTitles: ['Hours of work, overtime and rest days'],
      topicTerms: ['overtime', 'calculate']
    });
    assert.equal(validatorResult.isValid, true, 'validateTopicContent succeeds on MOM overtime HTML');
    assert.equal(/Primary Care Plan|myMOM Portal|COMPASS|PH pay/i.test(validatorResult.substantiveText || ''), false,
      'extractVisiblePageText (via validateTopicContent) never surfaces #popular-keyword-content hidden text');

    // 6b. Hidden markup stripped cleanly by officialDocumentExtractor
    const momFetch = async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === 'https://www.mom.gov.sg/sitemap.xml') {
        return new Response(
          `<urlset><url><loc>${momAnnualUrl}</loc></url><url><loc>${momSickUrl}</loc></url><url><loc>${momOtUrl}</loc></url></urlset>`,
          { status: 200, headers: { 'content-type': 'application/xml' } }
        );
      }
      if (url === momAnnualUrl) return new Response(momWrap('Annual leave eligibility and entitlement', annualText), { status: 200, headers: { 'content-type': 'text/html' } });
      if (url === momSickUrl) return new Response(momWrap('Sick leave eligibility and entitlement', sickText), { status: 200, headers: { 'content-type': 'text/html' } });
      if (url === momOtUrl) return new Response(otHtmlWithHidden, { status: 200, headers: { 'content-type': 'text/html' } });
      return new Response('Not found', { status: 404 });
    };
    const momWebForDoc = new ControlledWebRetriever(undefined, new SourceCache());
    const fetchedOt = await momWebForDoc.fetchOfficialDocument(momOtUrl, { customFetch: momFetch });
    const extractedOt = await extractOfficialDocument({
      url: momOtUrl,
      authority: 'MOM',
      domain: 'MOM_EMPLOYMENT',
      expectedTopic: {
        standardIdentifiers: ['Employment Act'],
        expectedTitles: ['Hours of work, overtime and rest days'],
        topicTerms: ['overtime', 'calculate']
      },
      standardOrActCode: 'EA1968',
      legalOrStandardInstrument: 'Employment Act 1968',
      documentKind: 'HTML',
      topicIds: ['mom_overtime']
    }, momWebForDoc, fetchedOt);
    assert.equal(extractedOt.status, 'SUCCESS', 'officialDocumentExtractor succeeds on MOM overtime HTML');
    assert.equal(/Primary Care Plan|myMOM Portal|COMPASS|PH pay/i.test(extractedOt.record.sourceText), false,
      'officialDocumentExtractor strips hidden #popular-keyword-content from extracted sourceText');

    // 6c. Full buildAuthorityWorkstreams routing for annual leave, sick leave, and overtime ("overtime calculation" matching "calculate")
    const classification = classifyQuestion(query);
    const understanding = {
      mode: 'SEMANTIC_INTERPRETATION',
      assessmentStatus: 'PASSED',
      interpretation: {
        schemaVersion: 2,
        jurisdiction: ['Singapore'],
        authorityCandidates: ['MOM'],
        contextualAuthorities: [],
        domain: 'MOM_EMPLOYMENT',
        population: 'EMPLOYEE',
        primarySubject: 'MOM annual leave, outpatient sick leave, and overtime calculation rules',
        concepts: [
          { concept: 'annual leave entitlement', role: 'PRIMARY' },
          { concept: 'outpatient sick leave entitlement', role: 'PRIMARY' },
          { concept: 'overtime calculation', role: 'PRIMARY' }
        ],
        requestedOperation: 'EXPLAIN_RULE',
        requiresUserSpecificFacts: false,
        factsExplicitlyProvided: [],
        confidence: 0.96,
        issues: [
          {
            subject: 'MOM paid annual leave entitlement',
            population: 'EMPLOYEE',
            domain: 'MOM_EMPLOYMENT',
            governingAuthorities: ['MOM'],
            contextualAuthorities: [],
            operation: 'EXPLAIN_RULE',
            mappedTopicIds: ['mom_annual_leave'],
            evidenceRequirement: 'AUTHORITATIVE_SOURCE',
            confidence: 0.96
          },
          {
            subject: 'MOM paid outpatient sick leave entitlement',
            population: 'EMPLOYEE',
            domain: 'MOM_EMPLOYMENT',
            governingAuthorities: ['MOM'],
            contextualAuthorities: [],
            operation: 'EXPLAIN_RULE',
            mappedTopicIds: ['mom_sick_leave'],
            evidenceRequirement: 'AUTHORITATIVE_SOURCE',
            confidence: 0.96
          },
          {
            subject: 'MOM overtime calculation rules under Part IV',
            population: 'EMPLOYEE',
            domain: 'MOM_EMPLOYMENT',
            governingAuthorities: ['MOM'],
            contextualAuthorities: [],
            operation: 'EXPLAIN_RULE',
            mappedTopicIds: ['mom_overtime'],
            evidenceRequirement: 'AUTHORITATIVE_SOURCE',
            confidence: 0.96
          }
        ]
      }
    };
    const reconciled = reconcileQuestionUnderstanding(query, classification, understanding);
    const momWeb = new ControlledWebRetriever(undefined, new SourceCache());
    const workstreams = await buildAuthorityWorkstreams(query, reconciled.issuePlan, {
      questionUnderstanding: reconciled.understanding,
      referenceDate: '2026-10-02',
      groundingOptions: {
        authorityLevelDiscovery: true,
        referenceDate: '2026-10-02',
        webRetriever: momWeb,
        discoveryAdapter: new OfficialSitemapDiscoveryAdapter(momWeb, { customFetch: momFetch, timeoutMs: 2000 }),
        officialDomainSearchAdapter: new OfficialDomainSearchAdapter(momWeb, { customFetch: momFetch, timeoutMs: 2000 }),
        fetchOptions: { useCache: false, timeoutMs: 2000, customFetch: momFetch }
      }
    });
    assert.equal(workstreams.evidenceStatus, 'VERIFIED', 'MOM leave and overtime workstreams resolve VERIFIED');
    assert.equal(workstreams.gaps.some(g => g.code === 'UNROUTED_MATERIAL_CONCEPT'), false,
      'annual leave / sick leave / overtime concepts route with zero UNROUTED_MATERIAL_CONCEPT gaps');
    assert.equal(workstreams.gaps.length, 0, 'MOM leave and overtime workstreams have zero gaps');
    const allMomClaims = workstreams.workstreams.flatMap(w => w.verifiedClaims);
    assert.equal(allMomClaims.some(c => /Primary Care Plan|myMOM Portal|COMPASS|PH pay/i.test(c.quote)), false,
      'hidden #popular-keyword-content never appears in verified claims');
    assert.ok(allMomClaims.some(c => /calculate/i.test(c.quote) && /overtime/i.test(c.quote)),
      'mom_overtime "overtime calculation" matches "calculate"/"calculated" in MOM overtime evidence');
    markPassed('Test 6 (mom-leave-ot)');
  }

  // =========================================================================
  // Test 7: car-purchase-blocked
  // =========================================================================
  {
    const query = getPrompt('car-purchase-blocked').query;
    const turn1 = await parseAccountingQuery(query);
    assert.equal(turn1.scenarioType, 'ASSET_PURCHASE_DISCOUNT',
      'car-purchase-blocked routes to ASSET_PURCHASE_DISCOUNT (NOT UNRECOGNIZED)');
    const turn1MissingKeys = (turn1.missingFields || []).map(field => field.fieldKey).sort();
    assert.deepEqual(turn1MissingKeys, ['gstPriceBasis', 'gstRecoverability'],
      'car-purchase-blocked recognizes "with bank" and requests only gstPriceBasis and gstRecoverability');
    assert.equal(turn1.amount, 120_000, 'extracts SGD 120,000 car purchase price');

    // Supply the missing transaction-basis clarifications (GST-exclusive, non-recoverable blocked input GST, full immediate bank settlement)
    const turn2 = await parseAccountingQuery(
      'The SGD 120k price is exclusive of 9% GST, input GST is non-recoverable, and paid in full immediately via bank.',
      turn1
    );
    assert.equal(turn2.scenarioType, 'ASSET_PURCHASE_DISCOUNT');
    assert.equal(turn2.isComplete, true, 'car-purchase-blocked completes cleanly once basis/recoverability/payment timing are confirmed');
    assert.equal(turn2.directGroups.length, 1);
    const grp = turn2.directGroups[0];
    assert.equal(grp.isBalanced, true);
    assert.equal(grp.totalDebit, 130_800, 'capitalises gross 130,800 (120,000 + 9% non-recoverable GST)');
    assert.equal(grp.totalCredit, 130_800);
    assert.equal(grp.lines.find(l => l.accountName === 'Motor Vehicles - Cost (Non-Current Asset)')?.debit, 130_800,
      'debits Motor Vehicles - Cost (Non-Current Asset) 130,800');
    assert.equal(grp.lines.find(l => l.accountName === 'Cash at Bank')?.credit, 130_800,
      'credits Cash at Bank 130,800');

    // Verify third-party "company car" statutory query does NOT trigger isExplicitOwnUsePassengerCarPurchase / CAR_PURCHASE_STATUTORY
    const thirdPartyCarQuery = 'Can we claim input GST? The company bought an S-plate passenger company car for an unrelated contractor to use. Please check Regulation 27.';
    const thirdPartyParsed = await parseAccountingQuery(thirdPartyCarQuery);
    assert.notEqual(thirdPartyParsed.scenarioType, 'CAR_PURCHASE_STATUTORY',
      'third-party "company car" statutory query does not trigger CAR_PURCHASE_STATUTORY');
    markPassed('Test 7 (car-purchase-blocked)');
  }

  // =========================================================================
  // Test 8: apple-shares-fx
  // =========================================================================
  {
    const query = getPrompt('apple-shares-fx').query;
    const savedFetch = globalThis.fetch;
    globalThis.fetch = async (input) => {
      const url = typeof input === 'string' ? input : input?.url || String(input);
      if (url.startsWith('https://api.frankfurter.dev/v1/2026-11-13')) {
        return Response.json({ amount: 1, base: 'USD', date: '2026-11-13', rates: { SGD: 1.2881 } });
      }
      if (url.startsWith('https://api.frankfurter.dev/v1/2026-12-15')) {
        return Response.json({ amount: 1, base: 'USD', date: '2026-12-15', rates: { SGD: 1.3009 } });
      }
      throw new Error(`Unexpected fetch in apple-shares-fx test: ${url}`);
    };
    try {
      const parsed = await parseAccountingQuery(query);
      assert.equal(parsed.scenarioType, 'EQUITY_INVESTMENT_FX');
      assert.equal(parsed.isComplete, true);
      const calc = calculateDoubleEntries(parsed, 'SFRS_I');
      assert.equal(calc.groups.length, 2, 'produces purchase and disposal journal groups');
      const [purchaseGroup, disposalGroup] = calc.groups;
      assert.equal(purchaseGroup.isBalanced, true);
      assert.equal(purchaseGroup.totalDebit, 386_430, 'purchase translates USD 300k @ 1.2881 = SGD 386,430');
      assert.equal(purchaseGroup.totalCredit, 386_430);
      assert.equal(disposalGroup.isBalanced, true);
      assert.equal(disposalGroup.totalDebit, 520_360, 'disposal translates USD 400k @ 1.3009 = SGD 520,360');
      assert.equal(disposalGroup.totalCredit, 520_360);
      markPassed('Test 8 (apple-shares-fx)');
    } finally {
      globalThis.fetch = savedFetch;
    }
  }

  // =========================================================================
  // Test 9: machinery-loan-tradein
  // =========================================================================
  {
    const query = getPrompt('machinery-loan-tradein').query;
    const parsed = await parseAccountingQuery(query);
    assert.equal(parsed.scenarioType, 'PPE_IAS16');
    assert.equal(parsed.isComplete, false, 'does not mark scenario complete when material disposal/loan facts are missing');
    assert.equal(parsed.amount, 100_000, 'extracts newCost = 100,000 cleanly');
    assert.deepEqual(parsed.directGroups, [], 'zero fabricated journal groups when facts are missing');

    const missingKeys = parsed.missingFields.map(f => f.fieldKey);
    assert.ok(missingKeys.includes('transactionDate'), 'transactionDate remains in missingFields');
    assert.ok(missingKeys.includes('oldCost'), 'oldCost remains in missingFields');
    assert.ok(missingKeys.includes('accumulatedDepreciation'), 'accumulatedDepreciation remains in missingFields');
    assert.ok(missingKeys.includes('flatInterestRate'), 'loan flatInterestRate remains in missingFields');
    assert.equal(missingKeys.includes('newCost'), false, 'newCost (100000) is NOT missing');
    assert.equal(missingKeys.includes('tradeInValue'), false, 'tradeInValue (20000) is NOT missing');
    assert.equal(missingKeys.includes('cashPaid'), false, 'cashPaid (30000) is NOT missing');

    const loanPrompt = parsed.missingFields.find(f => f.fieldKey === 'flatInterestRate')?.prompt || '';
    assert.match(loanPrompt, /SGD 50,000/, 'loanPrincipal = 50,000 (100k - 20k trade-in - 30k cash) is computed cleanly without fabrication');

    const foreignPurchase = await parseAccountingQuery('On 15/12/2025 I bought a new machine for 100k USD with no GST. I trade in old machine for SGD 20,000. Old machine original cost was SGD 25,000 with accumulated depreciation of SGD 5,000. Paid cash SGD 30,000, balance financed by 2-year equipment loan with 5% per annum flat interest. How to record double entries?');
    assert.equal(foreignPurchase.amount, undefined, 'foreign-currency shorthand is never read as an SGD amount');
    assert.equal(foreignPurchase.isComplete, false);
    assert.deepEqual(foreignPurchase.directGroups, [], 'mixed-currency trade-in waits for comparable monetary amounts');
    markPassed('Test 9 (machinery-loan-tradein)');
  }

  // =========================================================================
  // Test 10: App.tsx right-pane rule for advisoryFailureStatus AND providerStatus === 'FAILED'
  // =========================================================================
  {
    const appSource = await readFile(new URL('../../src/App.tsx', import.meta.url), 'utf8');
    const appJavaScript = ts.transpileModule(appSource, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true }
    }).outputText;
    const boundarySource = await readFile(new URL('../../src/services/conversationBoundary.ts', import.meta.url), 'utf8');
    const boundaryModule = { exports: {} };
    vm.runInNewContext(ts.transpileModule(boundarySource, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
    }).outputText, {
      module: boundaryModule,
      exports: boundaryModule.exports,
      require: id => id === './factAmendmentService' ? { resolveFactAmendment: () => ({ applied: false }), isSingleMonthlySalaryAmendment: () => false } : ({})[id]
    });

    const gstQuery = getPrompt('gst-compulsory-reg').query;
    const gstUnderstanding = {
      mode: 'SEMANTIC_INTERPRETATION',
      assessmentStatus: 'PASSED',
      interpretation: {
        schemaVersion: 2,
        jurisdiction: ['Singapore'],
        authorityCandidates: ['IRAS'],
        contextualAuthorities: [],
        domain: 'IRAS_GST',
        population: 'COMPANY',
        primarySubject: 'GST registration threshold',
        concepts: [{ concept: 'GST registration', role: 'PRIMARY' }],
        requestedOperation: 'CHECK_ELIGIBILITY',
        requiresUserSpecificFacts: true,
        factsExplicitlyProvided: [],
        confidence: 0.96,
        issues: [{
          subject: 'GST registration eligibility',
          population: 'COMPANY',
          domain: 'IRAS_GST',
          governingAuthorities: ['IRAS'],
          contextualAuthorities: [],
          operation: 'CHECK_ELIGIBILITY',
          mappedTopicIds: ['gst_compulsory_registration'],
          evidenceRequirement: 'AUTHORITATIVE_SOURCE_AND_CASE_FACTS',
          confidence: 0.96
        }]
      }
    };
    const gstReconciled = reconcileQuestionUnderstanding(gstQuery, classifyQuestion(gstQuery), gstUnderstanding);
    const gstWorkstreams = await buildAuthorityWorkstreams(gstQuery, gstReconciled.issuePlan, {
      questionUnderstanding: gstReconciled.understanding,
      referenceDate: '2026-10-02',
      groundingOptions: { localOnly: true, authorityLevelDiscovery: false, referenceDate: '2026-10-02' }
    });
    const validAuthorityPresentation = createAuthorityEvidencePresentation(gstWorkstreams);

    const unverifiedProposedGroup = {
      id: 'unverified-ai-proposed',
      eventDate: '2026-10-02',
      title: 'Unverified proposed entry',
      summary: 'Must never be promoted on fallback',
      lines: [
        { id: 'l1', accountCode: '6000', accountName: 'Expense', category: 'EXPENSE', debit: 100, credit: 0, lineExplanation: 'Debit' },
        { id: 'l2', accountCode: '1010', accountName: 'Cash', category: 'ASSET', debit: 0, credit: 100, lineExplanation: 'Credit' }
      ],
      totalDebit: 100,
      totalCredit: 100,
      isBalanced: true,
      citations: [],
      rationalePoints: [],
      authorityStatus: 'AI_PROPOSED'
    };

    async function runAppHarness(mockResponseFactory) {
      const stateSlots = [];
      let stateCursor = 0;
      let nextTimestamp = 1;
      let chatProps;
      let inputProps;
      let journalProps;
      let complianceProps;
      let renderedEmptyState = false;
      const complianceTabActiveButtons = [];

      const nextUserMessageIdTime = class extends Date { static now() { return nextTimestamp++; } };
      const chatPanelComponent = function ChatPanelStub() {};
      const inputPanelComponent = function InputHandlerPanelStub() {};
      const journalTableComponent = function JournalTableStub() {};
      const complianceRationaleComponent = function ComplianceRationaleStub() {};
      const workspaceEmptyStateComponent = function WorkspaceEmptyStateStub() {};

      const fakeReact = {
        createElement(type, props, ...children) {
          if (type === chatPanelComponent) chatProps = props;
          if (type === inputPanelComponent) inputProps = props;
          if (type === journalTableComponent) journalProps = props;
          if (type === complianceRationaleComponent) complianceProps = props;
          if (type === workspaceEmptyStateComponent) renderedEmptyState = true;
          if (type === 'button' && typeof props?.className === 'string' && children.some(c => String(c).includes('Statutory Citations'))) {
            complianceTabActiveButtons.push(props.className);
          }
          return { type, props, children };
        },
        useState(initial) {
          const index = stateCursor++;
          if (!(index in stateSlots)) stateSlots[index] = typeof initial === 'function' ? initial() : initial;
          return [stateSlots[index], value => {
            stateSlots[index] = typeof value === 'function' ? value(stateSlots[index]) : value;
          }];
        },
        useRef(initial) {
          const index = stateCursor++;
          if (!(index in stateSlots)) stateSlots[index] = { current: initial };
          return stateSlots[index];
        },
        useEffect() {}
      };
      const reactExports = {
        __esModule: true,
        default: fakeReact,
        useState: fakeReact.useState,
        useRef: fakeReact.useRef,
        useEffect: fakeReact.useEffect,
        lazy: () => complianceRationaleComponent,
        Suspense: ({ children }) => children
      };
      const componentStub = new Proxy({}, { get: (_, name) => function ComponentStub() { void name; } });
      const moduleStubs = {
        react: reactExports,
        './services/geminiService': { processAccountingQuery: mockResponseFactory },
        './services/conversationBoundary': boundaryModule.exports,
        './services/committedJournal': { getDisplayableUncommittedJournalGroups, selectAccountingScenarioForRequest, updateCommittedJournalScenario },
        './types/provider': { loadProviderSettings: () => ({ activeProvider: 'openai', openai: {}, azure: {}, gemini: { model: 'test' } }), saveProviderSettings() {} },
        './engine/accountingEngine': {
          calculateDoubleEntries: scenario => ({
            groups: scenario.directGroups || [],
            financialImpact: { totalAssetsDelta: 0, totalLiabilitiesDelta: 0, totalEquityDelta: 0, pnlImpact: 0, ociImpact: 0, functionalCurrency: scenario.functionalCurrency || 'SGD' }
          })
        },
        './utils/dateUtils': { getSingaporeTimestamp: () => '' },
        './utils/chatPresentation': { createChatPreview: text => text, extractOfficialAnswerLinks: () => [] },
        './utils/irasEvidencePresentation': { hasCurrentIrasEvidencePresentation },
        './utils/authorityEvidencePresentation': { hasCurrentAuthorityEvidencePresentation },
        './retrieval/regulatoryUpdateScheduler': { runDueRegulatoryChecks() {} },
        './components/ChatPanel': { ChatPanel: chatPanelComponent },
        './components/InputHandlerPanel': { InputHandlerPanel: inputPanelComponent },
        './components/JournalTable': { JournalTable: journalTableComponent },
        './components/WorkspaceEmptyState': { WorkspaceEmptyState: workspaceEmptyStateComponent },
        'lucide-react': componentStub
      };

      const appModule = { exports: {} };
      vm.runInNewContext(appJavaScript, {
        module: appModule,
        exports: appModule.exports,
        require: id => moduleStubs[id] || componentStub,
        localStorage: { getItem: () => null, setItem() {} },
        Date: nextUserMessageIdTime,
        AbortController,
        DOMException,
        setInterval() { return 0; },
        clearInterval() {},
        console
      });

      const render = () => {
        stateCursor = 0;
        journalProps = undefined;
        complianceProps = undefined;
        renderedEmptyState = false;
        complianceTabActiveButtons.length = 0;
        appModule.exports.App();
        return { chatProps, inputProps, journalProps, complianceProps, renderedEmptyState, complianceTabActiveButtons: [...complianceTabActiveButtons] };
      };

      let ui = render();
      assert.equal(ui.renderedEmptyState, true, 'starts with WorkspaceEmptyState');
      await ui.chatProps.onSendMessage(gstQuery);
      ui = render();
      return ui;
    }

    // 10a. advisoryFailureStatus + authorityEvidencePresentation
    const uiAdvisoryFailure = await runAppHarness(async () => ({
      messageText: 'Verified statutory evidence available.',
      advisoryFailureStatus: 'OTHER',
      scenarioState: {
        scenarioType: 'AUTHORITY_ADVISORY',
        rawQuery: gstQuery,
        transactionTitle: 'GST registration eligibility',
        functionalCurrency: 'SGD',
        transactionCurrency: 'SGD',
        directGroups: [unverifiedProposedGroup],
        committedDirectGroups: [unverifiedProposedGroup],
        projectedGroups: [unverifiedProposedGroup],
        missingFields: [],
        isComplete: true,
        queryIntent: 'STATUTORY_ADVISORY',
        primaryDomain: 'IRAS_GST',
        authorityEvidencePresentation: validAuthorityPresentation,
        officialAnswerLinks: [{ title: 'GST Act', url: UNIFIED_SOURCE_REGISTRY.GST_REGISTRATION_COMPULSORY_THRESHOLD.canonicalSourceUrl }]
      }
    }));
    assert.equal(uiAdvisoryFailure.renderedEmptyState, false, 'advisoryFailureStatus with authorityEvidencePresentation hides WorkspaceEmptyState');
    assert.ok(uiAdvisoryFailure.complianceProps, 'advisoryFailureStatus renders ComplianceRationale');
    assert.equal(uiAdvisoryFailure.journalProps, undefined);
    assert.deepEqual(Array.from(uiAdvisoryFailure.inputProps.scenario.directGroups), []);
    assert.equal(uiAdvisoryFailure.inputProps.scenario.committedDirectGroups, undefined);
    assert.equal(uiAdvisoryFailure.inputProps.scenario.projectedGroups, undefined);
    assert.ok(uiAdvisoryFailure.complianceTabActiveButtons.some(cls => cls.includes('border-workspace-accent')),
      'Compliance/Sources tab is active for advisoryFailureStatus');

    // 10b. providerStatus === 'FAILED' + authorityEvidencePresentation
    const uiProviderFailedAuthority = await runAppHarness(async () => ({
      messageText: 'Provider failed; showing verified statutory evidence.',
      providerStatus: 'FAILED',
      scenarioState: {
        scenarioType: 'AUTHORITY_ADVISORY',
        rawQuery: gstQuery,
        transactionTitle: 'GST registration eligibility',
        functionalCurrency: 'SGD',
        transactionCurrency: 'SGD',
        directGroups: [unverifiedProposedGroup],
        committedDirectGroups: [unverifiedProposedGroup],
        projectedGroups: [unverifiedProposedGroup],
        missingFields: [],
        isComplete: true,
        queryIntent: 'STATUTORY_ADVISORY',
        primaryDomain: 'IRAS_GST',
        authorityEvidencePresentation: validAuthorityPresentation,
        officialAnswerLinks: [{ title: 'GST Act', url: UNIFIED_SOURCE_REGISTRY.GST_REGISTRATION_COMPULSORY_THRESHOLD.canonicalSourceUrl }]
      }
    }));
    assert.equal(uiProviderFailedAuthority.renderedEmptyState, false, 'providerStatus FAILED with authorityEvidencePresentation hides WorkspaceEmptyState');
    assert.ok(uiProviderFailedAuthority.complianceProps, 'providerStatus FAILED with authorityEvidencePresentation renders ComplianceRationale');
    assert.equal(uiProviderFailedAuthority.journalProps, undefined);
    assert.deepEqual(Array.from(uiProviderFailedAuthority.inputProps.scenario.directGroups), []);
    assert.equal(uiProviderFailedAuthority.inputProps.scenario.committedDirectGroups, undefined);
    assert.equal(uiProviderFailedAuthority.inputProps.scenario.projectedGroups, undefined);
    assert.ok(uiProviderFailedAuthority.complianceTabActiveButtons.some(cls => cls.includes('border-workspace-accent')),
      'Compliance/Sources tab is active for providerStatus FAILED + authorityEvidencePresentation');

    // 10c. providerStatus === 'FAILED' + irasEvidencePresentation
    const uiProviderFailedIras = await runAppHarness(async () => ({
      messageText: 'Provider failed; showing verified IRAS evidence.',
      providerStatus: 'FAILED',
      scenarioState: {
        scenarioType: 'AUTHORITY_ADVISORY',
        rawQuery: gstQuery,
        transactionTitle: 'GST registration eligibility',
        functionalCurrency: 'SGD',
        transactionCurrency: 'SGD',
        directGroups: [unverifiedProposedGroup],
        committedDirectGroups: [unverifiedProposedGroup],
        projectedGroups: [unverifiedProposedGroup],
        missingFields: [],
        isComplete: true,
        queryIntent: 'STATUTORY_ADVISORY',
        primaryDomain: 'IRAS_GST',
        irasEvidencePresentation: {
          status: 'VERIFIED',
          query: gstQuery,
          domain: 'IRAS_GST',
          authority: 'IRAS',
          summary: 'Compulsory GST registration threshold is S$1 million.',
          citations: [{
            title: 'Goods and Services Tax Act 1993',
            url: UNIFIED_SOURCE_REGISTRY.GST_REGISTRATION_COMPULSORY_THRESHOLD.canonicalSourceUrl,
            quote: UNIFIED_SOURCE_REGISTRY.GST_REGISTRATION_COMPULSORY_THRESHOLD.sourceText
          }]
        }
      }
    }));
    assert.equal(uiProviderFailedIras.renderedEmptyState, false, 'providerStatus FAILED with irasEvidencePresentation renders right pane');
    assert.ok(uiProviderFailedIras.complianceProps, 'providerStatus FAILED with irasEvidencePresentation renders ComplianceRationale');
    assert.deepEqual(Array.from(uiProviderFailedIras.inputProps.scenario.directGroups), []);
    assert.equal(uiProviderFailedIras.inputProps.scenario.committedDirectGroups, undefined);
    assert.equal(uiProviderFailedIras.inputProps.scenario.projectedGroups, undefined);

    // 10d. providerStatus === 'FAILED' + statutoryAdvisory
    const uiProviderFailedStatutory = await runAppHarness(async () => ({
      messageText: 'Provider failed; showing statutory advisory.',
      providerStatus: 'FAILED',
      scenarioState: {
        scenarioType: 'AUTHORITY_ADVISORY',
        rawQuery: gstQuery,
        transactionTitle: 'GST registration eligibility',
        functionalCurrency: 'SGD',
        transactionCurrency: 'SGD',
        directGroups: [unverifiedProposedGroup],
        committedDirectGroups: [unverifiedProposedGroup],
        projectedGroups: [unverifiedProposedGroup],
        missingFields: [],
        isComplete: true,
        queryIntent: 'STATUTORY_ADVISORY',
        primaryDomain: 'IRAS_GST',
        statutoryAdvisory: [{
          authority: 'IRAS',
          title: 'GST Act 1993',
          summary: 'Taxable turnover exceeding $1 million triggers GST registration.',
          officialSourceUrl: UNIFIED_SOURCE_REGISTRY.GST_REGISTRATION_COMPULSORY_THRESHOLD.canonicalSourceUrl
        }]
      }
    }));
    assert.equal(uiProviderFailedStatutory.renderedEmptyState, false, 'providerStatus FAILED with statutoryAdvisory renders right pane');
    assert.ok(uiProviderFailedStatutory.complianceProps, 'providerStatus FAILED with statutoryAdvisory renders ComplianceRationale');
    assert.deepEqual(Array.from(uiProviderFailedStatutory.inputProps.scenario.directGroups), []);
    assert.equal(uiProviderFailedStatutory.inputProps.scenario.committedDirectGroups, undefined);
    assert.equal(uiProviderFailedStatutory.inputProps.scenario.projectedGroups, undefined);

    // 10e. Empty fallback when NO current statutory evidence exists
    const uiEmptyFallback = await runAppHarness(async () => ({
      messageText: 'Provider failed without statutory evidence.',
      providerStatus: 'FAILED',
      scenarioState: {
        scenarioType: 'UNRECOGNIZED',
        rawQuery: gstQuery,
        transactionTitle: 'Unresolved',
        functionalCurrency: 'SGD',
        transactionCurrency: 'SGD',
        directGroups: [unverifiedProposedGroup],
        missingFields: [],
        isComplete: false,
        statutoryAdvisory: []
      }
    }));
    assert.equal(uiEmptyFallback.renderedEmptyState, true, 'empty fallback keeps WorkspaceEmptyState when no current statutory evidence exists');
    assert.equal(uiEmptyFallback.complianceProps, undefined, 'empty fallback does not render ComplianceRationale');
    assert.equal(uiEmptyFallback.journalProps, undefined, 'empty fallback does not render JournalTable');

    markPassed('Test 10 (App.tsx right-pane rule)');
  }

  console.log(`All ${passedSuites}/10 sample query suggestion & right-pane regressions passed.`);
} finally {
  globalThis.fetch = originalGlobalFetch;
}
