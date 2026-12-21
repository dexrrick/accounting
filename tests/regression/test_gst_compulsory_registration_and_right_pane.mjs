import assert from 'node:assert/strict';
import React from 'react';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import { classifyQuestion } from '../../src/classification/questionClassifier.ts';
import { reconcileQuestionUnderstanding, validateSemanticQuestionInterpretation } from '../../src/services/semanticQuestionUnderstanding.ts';
import { buildAuthorityWorkstreams } from '../../src/services/authorityWorkstreams.ts';
import { buildGroundedReasoningContext, createOfficialSourceRequestOptions, resolveMappedOfficialSourceFallback } from '../../src/services/groundingContextBuilder.ts';
import { tryGenerateGroundedSynthesis } from '../../src/services/evidenceGroundedSynthesis.ts';
import { supportGeneralIrasRuleConcept } from '../../src/retrieval/irasRuleConceptSupport.ts';
import { evaluateEvidenceQuality } from '../../src/retrieval/evidenceQualityGate.ts';
import { UNIFIED_SOURCE_REGISTRY } from '../../src/standards/unifiedSourceModel.ts';
import { defaultAdvancedSourceRetriever } from '../../src/retrieval/advancedSourceRetriever.ts';
import { ControlledWebRetriever } from '../../src/retrieval/controlledWebRetriever.ts';
import { OfficialDomainSearchAdapter, OfficialSitemapDiscoveryAdapter } from '../../src/retrieval/officialSitemapDiscovery.ts';
import { SourceCache } from '../../src/retrieval/sourceCache.ts';
import { createAuthorityEvidencePresentation, hasCurrentAuthorityEvidencePresentation } from '../../src/utils/authorityEvidencePresentation.ts';
import { hasCurrentIrasEvidencePresentation } from '../../src/utils/irasEvidencePresentation.ts';
import { getDisplayableUncommittedJournalGroups, selectAccountingScenarioForRequest, updateCommittedJournalScenario } from '../../src/services/committedJournal.ts';

const query = 'Does our company need to register for GST if annual taxable turnover reaches SGD 1.2 million?';
const classification = classifyQuestion(query);

const understanding = {
  mode: 'SEMANTIC_INTERPRETATION',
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

assert.ok(validateSemanticQuestionInterpretation(understanding.interpretation, query),
  'test semantic interpretation satisfies the schema validation gate');

// 1. Reconcile question understanding: both companion topics bound, zero UNASSIGNED_QUERY_TOPIC residual
const reconciled = reconcileQuestionUnderstanding(query, classification, understanding);
assert.equal(reconciled.issuePlan.issues.some(issue => issue.unresolvedReason === 'UNASSIGNED_QUERY_TOPIC'), false,
  'companion iras-gst-turnover-tests topic is bound without UNASSIGNED_QUERY_TOPIC residual');
assert.equal(reconciled.issuePlan.coverageEstablished, true,
  'coverageEstablished is true when gst_compulsory_registration and iras-gst-turnover-tests are both bound');
const mappedIssue = reconciled.issuePlan.issues.find(issue => issue.status === 'MAPPED');
assert.ok(mappedIssue?.mappedTopicIds.includes('gst_compulsory_registration'));
assert.ok(mappedIssue?.mappedTopicIds.includes('iras-gst-turnover-tests'));

// Symmetrical check: when issue subject resolves to iras-gst-turnover-tests, gst_compulsory_registration is bound too
const reverseUnderstanding = {
  ...understanding,
  interpretation: {
    ...understanding.interpretation,
    issues: [{
      ...understanding.interpretation.issues[0],
      subject: 'Retrospective and prospective GST turnover tests',
      mappedTopicIds: ['iras-gst-turnover-tests']
    }]
  }
};
const reverseReconciled = reconcileQuestionUnderstanding(query, classification, reverseUnderstanding);
assert.equal(reverseReconciled.issuePlan.issues.some(issue => issue.unresolvedReason === 'UNASSIGNED_QUERY_TOPIC'), false,
  'symmetrical binding binds gst_compulsory_registration alongside iras-gst-turnover-tests');
assert.equal(reverseReconciled.issuePlan.coverageEstablished, true);

// 2. Live IRAS GST concept discovery domain & mappedTopicIds check (Change 1)
const gstLiveUrl = 'https://www.iras.gov.sg/taxes/goods-services-tax-(gst)/gst-registration-deregistration/do-i-need-to-register-for-gst';
const gstLiveHtml = `<!doctype html><html><head><title>Do I need to register for GST? | IRAS</title></head><body><main>
<h1>Do I need to register for GST?</h1>
<h2>Compulsory GST registration</h2>
<p>You must register for GST if your taxable turnover exceeds $1 million at the end of the calendar year (retrospective basis) or if you reasonably expect your taxable turnover in the next 12 months to exceed $1 million (prospective basis).</p>
</main></body></html>`;
const emptyLocalRetriever = {
  retrieveSources: async () => [],
  getSourceById: id => defaultAdvancedSourceRetriever.getSourceById(id),
  findSourcesByStandardOrAct: (...args) => defaultAdvancedSourceRetriever.findSourcesByStandardOrAct(...args)
};
const liveDiscoveryCustomFetch = async input => {
  const url = typeof input === 'string' ? input : input.url;
  if (url === 'https://www.iras.gov.sg/sitemap') {
    return new Response(`<html><body><main><a href="${gstLiveUrl}">Do I need to register for GST?</a></main></body></html>`, {
      status: 200, headers: { 'content-type': 'text/html' }
    });
  }
  if (url === 'https://www.iras.gov.sg/robots.txt') {
    return new Response('not found', { status: 404, headers: { 'content-type': 'text/plain' } });
  }
  if (url === gstLiveUrl) {
    return new Response(gstLiveHtml, { status: 200, headers: { 'content-type': 'text/html' } });
  }
  return new Response('Not found', { status: 404 });
};
const liveWebRetriever = new ControlledWebRetriever(undefined, new SourceCache());
const liveDiscoveryResult = await resolveMappedOfficialSourceFallback([], query, emptyLocalRetriever, createOfficialSourceRequestOptions({
  authorityLevelDiscovery: true,
  questionUnderstanding: understanding,
  webRetriever: liveWebRetriever,
  discoveryAdapter: new OfficialSitemapDiscoveryAdapter(liveWebRetriever, { customFetch: liveDiscoveryCustomFetch, timeoutMs: 2000 }),
  officialDomainSearchAdapter: new OfficialDomainSearchAdapter(liveWebRetriever, { customFetch: liveDiscoveryCustomFetch, timeoutMs: 2000 }),
  fetchOptions: { useCache: false, timeoutMs: 2000, customFetch: liveDiscoveryCustomFetch }
}));
const conceptDiscoveryRecord = liveDiscoveryResult.records.find(r => r.officialSourceUrl === gstLiveUrl);
assert.ok(conceptDiscoveryRecord, 'provisionalIrasConceptTopics discovers live IRAS GST page');
assert.equal(conceptDiscoveryRecord.domain, 'IRAS_GST', 'provisional IRAS GST concept record uses IRAS_GST domain');
assert.ok(
  conceptDiscoveryRecord.sourceMapTopicIds?.includes('gst_compulsory_registration') ||
  conceptDiscoveryRecord.relatedTopicIds?.includes('gst_compulsory_registration') ||
  conceptDiscoveryRecord.tags?.includes('gst_compulsory_registration'),
  'provisional IRAS GST concept record preserves mappedTopicIds'
);
const liveConceptQuality = evaluateEvidenceQuality({
  query,
  records: liveDiscoveryResult.records,
  referenceDate: '2026-10-02',
  missingFacts: [],
  topicIds: ['gst_compulsory_registration', 'iras-gst-turnover-tests'],
  provisionalTopics: liveDiscoveryResult.provisionalTopics,
  sourceMapFallbackTrace: liveDiscoveryResult.trace,
  scopedSubject: 'GST registration eligibility',
  scopedPopulation: 'COMPANY'
});
assert.equal(
  liveConceptQuality.rejectedRecords.some(r => r.code === 'LIVE_RETRIEVAL_TRACE_NOT_VERIFIED'),
  false,
  'verified live IRAS GST page is not rejected with LIVE_RETRIEVAL_TRACE_NOT_VERIFIED'
);
assert.ok(liveConceptQuality.eligibleRecords.some(r => r.officialSourceUrl === gstLiveUrl),
  'verified live IRAS GST page passes evidenceQualityGate');

// 3. Offline local-only buildAuthorityWorkstreams using GST_REGISTRATION_COMPULSORY_THRESHOLD
const workstreams = await buildAuthorityWorkstreams(query, reconciled.issuePlan, {
  questionUnderstanding: understanding,
  referenceDate: '2026-10-02',
  groundingOptions: {
    localOnly: true,
    authorityLevelDiscovery: false,
    referenceDate: '2026-10-02'
  }
});
assert.equal(workstreams.evidenceStatus, 'VERIFIED', 'offline workstream resolves VERIFIED with GST_REGISTRATION_COMPULSORY_THRESHOLD');
assert.equal(workstreams.gaps.length, 0, 'offline workstream produces zero gaps');
const allVerifiedClaims = workstreams.workstreams.flatMap(ws => ws.verifiedClaims);
assert.ok(allVerifiedClaims.length > 0, 'offline workstream produces non-empty verifiedClaims');
assert.ok(allVerifiedClaims.some(claim => claim.recordId === 'GST_REGISTRATION_COMPULSORY_THRESHOLD' && /1,000,000/.test(claim.quote)),
  'verifiedClaims include GST_REGISTRATION_COMPULSORY_THRESHOLD statutory text');

// 4. tryGenerateGroundedSynthesis with mocked provider via BOTH workstreams and AGC fallback claimVerification path
const statuteRecord = UNIFIED_SOURCE_REGISTRY.GST_REGISTRATION_COMPULSORY_THRESHOLD;
assert.equal(statuteRecord.authority, 'IRAS');
assert.equal(statuteRecord.sourceAuthority, 'AGC');
assert.ok(statuteRecord.officialSourceUrl.startsWith('https://sso.agc.gov.sg/'));

const mockProvider = {
  activeProvider: 'openai',
  openai: { apiKey: 'test-key-for-gst-synthesis', model: 'test-model' },
  gemini: {},
  azure: {}
};

// Path A: via workstreams (direct verifiedClaims)
let providerCallCountA = 0;
const synthA = await tryGenerateGroundedSynthesis({
  query,
  standard: 'SFRS_I',
  provider: mockProvider,
  history: [],
  response: {
    scenarioState: { directGroups: [] },
    evidenceQuality: { eligibleRecords: [statuteRecord], missingFacts: [], targetDate: '2026-10-02' }
  },
  workstreams
}, {
  call: async (prompt, system) => {
    providerCallCountA += 1;
    const parsed = JSON.parse(prompt);
    if (system.startsWith('EVIDENCE_GROUNDED_SUPPORT_VERIFICATION')) {
      return JSON.stringify({
        verdicts: parsed.claims.map(c => ({ claimId: c.claimId, support: 'SUPPORTED', claimType: 'CONDITIONAL_APPLICATION' }))
      });
    }
    const packet = parsed.packet || parsed;
    const passage = packet.evidencePassages.find(p => p.sourceRecordId === 'GST_REGISTRATION_COMPULSORY_THRESHOLD');
    assert.ok(passage, 'workstream synthesis packet includes admitted GST_REGISTRATION_COMPULSORY_THRESHOLD passage');
    assert.match(passage.completeAdmittedPassage, /\$1,000,000/);
    return JSON.stringify({
      claims: [{
        id: 'gst-threshold-rule',
        kind: 'RULE',
        text: passage.completeAdmittedPassage,
        supportIds: [passage.id],
        factRefs: [],
        issueId: passage.issueId
      }]
    });
  }
});
assert.ok(providerCallCountA >= 1, 'mocked provider was invoked for workstream synthesis');
assert.match(synthA.messageText, /\$1,000,000/, 'grounded synthesis answer cites the statutory $1,000,000 threshold');

// Path B: via claimVerification + authorityIssue fallback (tests buildClaimVerificationPassages AGC sourceAuthority match)
const momRecord = Object.values(UNIFIED_SOURCE_REGISTRY).find(record => record.authority === 'MOM');
assert.ok(momRecord && momRecord.authority === 'MOM', 'MOM record exists for cross-authority mismatch check');

let providerCallCountB = 0;
const synthB = await tryGenerateGroundedSynthesis({
  query,
  standard: 'SFRS_I',
  provider: mockProvider,
  history: [],
  response: {
    scenarioState: { directGroups: [] },
    claimVerification: {
      accepted: [
        {
          recordId: 'GST_REGISTRATION_COMPULSORY_THRESHOLD',
          quote: statuteRecord.sourceText,
          text: statuteRecord.sourceText,
          supportKind: 'EXACT_SOURCE_QUOTE',
          canonicalUrl: statuteRecord.canonicalSourceUrl
        },
        // Cross-authority record should be filtered out by buildClaimVerificationPassages
        {
          recordId: momRecord.id,
          quote: momRecord.sourceText.slice(0, 120),
          text: momRecord.sourceText.slice(0, 120),
          supportKind: 'EXACT_SOURCE_QUOTE',
          canonicalUrl: momRecord.canonicalSourceUrl
        }
      ],
      rejected: []
    },
    evidenceQuality: { eligibleRecords: [statuteRecord, momRecord], missingFacts: [], targetDate: '2026-10-02' }
  },
  context: {
    questionUnderstanding: understanding,
    classification,
    evidenceQuality: { eligibleRecords: [statuteRecord, momRecord], missingFacts: [], targetDate: '2026-10-02' },
    authorityIssue: {
      authority: 'IRAS',
      issue: mappedIssue,
      requestedConcepts: []
    }
  }
}, {
  call: async (prompt, system) => {
    providerCallCountB += 1;
    const parsed = JSON.parse(prompt);
    if (system.startsWith('EVIDENCE_GROUNDED_SUPPORT_VERIFICATION')) {
      return JSON.stringify({
        verdicts: parsed.claims.map(c => ({ claimId: c.claimId, support: 'SUPPORTED', claimType: 'RULE' }))
      });
    }
    const packet = parsed.packet || parsed;
    assert.ok(packet.evidencePassages.some(p => p.sourceRecordId === 'GST_REGISTRATION_COMPULSORY_THRESHOLD'),
      'buildClaimVerificationPassages admits AGC SSO record for IRAS issue');
    assert.equal(packet.evidencePassages.some(p => p.sourceRecordId === momRecord.id), false,
      'buildClaimVerificationPassages rejects MOM record for IRAS issue');
    const passage = packet.evidencePassages.find(p => p.sourceRecordId === 'GST_REGISTRATION_COMPULSORY_THRESHOLD');
    return JSON.stringify({
      claims: [{
        id: 'gst-threshold-agc-fallback',
        kind: 'RULE',
        text: passage.completeAdmittedPassage,
        supportIds: [passage.id],
        factRefs: [],
        issueId: passage.issueId
      }]
    });
  }
});
assert.ok(providerCallCountB >= 1, 'mocked provider was invoked for claimVerification AGC fallback path');
assert.match(synthB.messageText, /\$1,000,000/, 'grounded synthesis via AGC fallback cites $1,000,000');

// 5. Negative / guardrail tests for supportGeneralIrasRuleConcept
assert.equal(supportGeneralIrasRuleConcept({
  sourceText: 'The prevailing standard GST rate in Singapore is 9% with effect from 1 January 2024.',
  query,
  domainId: 'IRAS_GST',
  topicIds: ['gst_compulsory_registration'],
  subject: 'GST registration eligibility',
  population: 'COMPANY',
  concepts: [{ id: 'c1', label: 'GST registration', terms: ['GST registration'] }]
}), false, 'unrelated 9% GST rate text is rejected for gst_compulsory_registration');

assert.equal(supportGeneralIrasRuleConcept({
  sourceText: 'Input tax on the purchase and running expenses of a motor car is generally blocked under Regulation 27.',
  query,
  domainId: 'IRAS_GST',
  topicIds: ['gst_compulsory_registration'],
  subject: 'GST registration eligibility',
  population: 'COMPANY',
  concepts: [{ id: 'c2', label: 'GST registration', terms: ['GST registration'] }]
}), false, 'unrelated motor car input tax text is rejected for gst_compulsory_registration');

assert.equal(supportGeneralIrasRuleConcept({
  sourceText: 'A person is not liable to be registered for GST even if taxable supplies exceed $1,000,000 in a calendar year.',
  query,
  domainId: 'IRAS_GST',
  topicIds: ['gst_compulsory_registration'],
  subject: 'GST registration eligibility',
  population: 'COMPANY',
  concepts: [{ id: 'c3', label: 'GST registration', terms: ['GST registration'] }]
}), false, 'negated compulsory registration text is rejected');

const prospectiveRegistrationScope = {
  domainId: 'IRAS_GST',
  topicIds: ['gst_compulsory_registration', 'iras-gst-turnover-tests'],
  subject: 'Prospective GST registration test',
  population: 'COMPANY'
};
assert.equal(supportGeneralIrasRuleConcept({
  ...prospectiveRegistrationScope,
  sourceText: 'You must register for GST if your taxable turnover exceeds $1 million at the end of the calendar year.'
}), false, 'retrospective-only evidence cannot establish the prospective test');
assert.equal(supportGeneralIrasRuleConcept({
  ...prospectiveRegistrationScope,
  sourceText: 'If you expect taxable turnover of $1 million or less in the next 12 months, you can register for GST voluntarily.'
}), false, 'the registration threshold does not convert a voluntary option into a duty');

for (const excluded of [
  { query: 'What are the conditions for voluntary GST registration?', subject: 'Voluntary GST registration conditions', label: 'voluntary GST registration' },
  { query: 'Can our company apply for exemption from GST registration?', subject: 'Exemption from GST registration', label: 'exemption from registration' },
  { query: 'When must a company deregister from GST?', subject: 'GST deregistration criteria', label: 'GST deregistration' },
  { query: 'Does reverse charge trigger GST registration?', subject: 'Reverse charge GST registration', label: 'reverse charge' },
  { query: 'What is the overseas vendor registration threshold?', subject: 'Overseas vendor registration', label: 'overseas vendor registration' },
  { query: 'Can we claim bad debt relief for GST?', subject: 'GST bad debt relief', label: 'bad debt relief' },
  { query: 'Can we claim GST on a motor car?', subject: 'GST on motor cars', label: 'motor cars' }
]) {
  assert.equal(supportGeneralIrasRuleConcept({
    sourceText: statuteRecord.sourceText,
    query: excluded.query,
    domainId: 'IRAS_GST',
    topicIds: ['gst_compulsory_registration'],
    subject: excluded.subject,
    population: 'COMPANY',
    concepts: [{ id: 'c-excluded', label: excluded.label, terms: [excluded.label] }]
  }), undefined, `does not shortcut for excluded scope: ${excluded.label}`);
}

// Sanity check: evidenceQualityGate rejects unrelated text on gst_compulsory_registration
const unrelatedQuality = evaluateEvidenceQuality({
  query,
  records: [{
    id: 'UNRELATED_GST_RATE',
    authority: 'IRAS',
    authorityName: 'IRAS',
    documentTitle: 'GST Rate',
    legalOrStandardInstrument: 'IRAS',
    sourceText: 'The prevailing GST rate is 9% effective 1 January 2024.',
    officialSourceUrl: 'https://www.iras.gov.sg/taxes/goods-services-tax-(gst)/basics-of-gst/current-gst-rates',
    canonicalSourceUrl: 'https://www.iras.gov.sg/taxes/goods-services-tax-(gst)/basics-of-gst/current-gst-rates',
    domain: 'IRAS_GST',
    jurisdiction: 'Singapore',
    tags: ['gst_compulsory_registration'],
    sourceStatus: 'VERIFIED',
    sourceType: 'OFFICIAL_GUIDANCE',
    evidenceTier: 'OFFICIAL_GUIDANCE',
    isVerbatimText: false,
    provenance: 'LOCAL_STATIC',
    lifecycleState: 'ACTIVE',
    sourceAuthority: 'IRAS',
    effectiveDate: '2024-01-01',
    validFrom: '2024-01-01'
  }],
  referenceDate: '2026-10-02',
  missingFacts: [],
  topicIds: ['gst_compulsory_registration'],
  scopedSubject: 'GST registration eligibility',
  scopedPopulation: 'COMPANY'
});
assert.equal(unrelatedQuality.eligibleRecords.length, 0,
  'evidenceQualityGate rejects unrelated GST rate text when scoped to gst_compulsory_registration');

// 6. App.tsx right-hand pane test (VM harness pattern from test_ai_first_advisory_phase1.mjs)
const appSource = await readFile(new URL('../../src/App.tsx', import.meta.url), 'utf8');
const appJavaScript = ts.transpileModule(appSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true }
}).outputText;

const stateSlots = [];
let stateCursor = 0;
let nextTimestamp = 1;
let chatProps;
let inputProps;
let journalProps;
let complianceProps;
let renderedEmptyState = false;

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

const unverifiedProposedGroup = {
  id: 'unverified-ai-proposed',
  eventDate: '2026-10-02',
  title: 'Unverified proposed entry',
  summary: 'Should never be promoted on fallback',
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

const statutoryFallbackScenario = {
  scenarioType: 'AUTHORITY_ADVISORY',
  rawQuery: query,
  transactionTitle: 'GST registration eligibility',
  functionalCurrency: 'SGD',
  transactionCurrency: 'SGD',
  directGroups: [unverifiedProposedGroup],
  missingFields: [],
  isComplete: true,
  queryIntent: 'STATUTORY_ADVISORY',
  primaryDomain: 'IRAS_GST',
  authorityEvidencePresentation: createAuthorityEvidencePresentation(workstreams),
  officialAnswerLinks: [{ title: 'Goods and Services Tax Act 1993', url: statuteRecord.canonicalUrl }]
};

const serviceStub = {
  processAccountingQuery: async () => ({
    messageText: 'Verified statutory evidence is available in the compliance panel.',
    scenarioState: statutoryFallbackScenario,
    advisoryFailureStatus: 'OTHER',
    officialAnswerLinks: statutoryFallbackScenario.officialAnswerLinks
  })
};

const boundarySource = await readFile(new URL('../../src/services/conversationBoundary.ts', import.meta.url), 'utf8');
const boundaryModule = { exports: {} };
vm.runInNewContext(ts.transpileModule(boundarySource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText, {
  module: boundaryModule,
  exports: boundaryModule.exports,
  require: id => id === './factAmendmentService' ? { resolveFactAmendment: () => ({ applied: false }), isSingleMonthlySalaryAmendment: () => false } : ({})[id]
});

const componentStub = new Proxy({}, { get: (_, name) => function ComponentStub() { void name; } });
const moduleStubs = {
  react: reactExports,
  './services/geminiService': serviceStub,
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

const renderApp = () => {
  stateCursor = 0;
  journalProps = undefined;
  complianceProps = undefined;
  renderedEmptyState = false;
  appModule.exports.App();
  return { chatProps, inputProps, journalProps, complianceProps, renderedEmptyState };
};

let appUi = renderApp();
assert.equal(appUi.renderedEmptyState, true, 'initial empty workspace renders WorkspaceEmptyState');

await appUi.chatProps.onSendMessage(query);
appUi = renderApp();

assert.equal(appUi.renderedEmptyState, false, 'right-hand side does NOT render WorkspaceEmptyState when statutory fallback carries admitted evidence');
assert.ok(appUi.complianceProps, 'right-hand side renders ComplianceRationale for statutory fallback');
assert.equal(appUi.complianceProps.authorityEvidencePresentation?.evidenceStatus, 'VERIFIED');
assert.equal(appUi.complianceProps.authorityEvidencePresentation?.status, 'CONDITIONAL');
assert.equal(appUi.journalProps, undefined, 'JournalTable is NOT rendered for statutory fallback');
assert.deepEqual(Array.from(appUi.inputProps.scenario.directGroups), [], 'unverified journal groups are stripped and never promoted on statutory fallback');
assert.equal(appUi.inputProps.scenario.committedDirectGroups, undefined);
assert.equal(appUi.inputProps.scenario.projectedGroups, undefined);

console.log('GST compulsory registration and right-hand pane regressions passed.');
