import { economicPrompt, economicSources, interpretEconomicEvents } from '../engine/economicEvents';
import { requestsJournal } from './accountingRequestPlan';
import { paymentAccounts, paymentFacts } from '../engine/paymentDraft';
import { eventClauseSources, pricedEventSources } from '../engine/journalPlan';
import { enforceAccountingResponseGuardrails } from './accountingResponseGuardrails';
import { validateJournalGroups } from '../verification/journalIntegrity';
import { getDefaultOfficialSourceFetch } from '../retrieval/officialSourceTransport';
import { IRAS_WHT_CASE_FACTS, isIrasWhtTopic, selectIrasWhtDeadlineQuote } from '../retrieval/irasMasKnowledge20261027b';
import type {
  AccountingStandard,
  AccountingScenarioState,
  ExplicitAssumption,
  QueryDomain,
  StatutoryAuthority,
  JournalEntryGroup,
  StandardCitation,
  JournalAuthorityStatus
} from '../types/accounting';
import type { QuestionClassificationResult } from '../classification/questionClassifier';
import { classifyQuestion } from '../classification/questionClassifier';
import type { ProviderSettings } from '../types/provider';
import type { LlmStageUsageCallback } from './aiUsage';
import { defaultTransactionUnderstandingService, hasForeignCurrencyMention, hasUnresolvedMonetaryAmount, type TransactionUnderstanding } from './transactionUnderstandingService';
import type { AuthoritativeSourceRecord } from '../standards/unifiedSourceModel';
import { getCoverageTopicsByIds, SINGAPORE_COVERAGE_REGISTRY, SINGAPORE_DOMAIN_TAXONOMY, type SingaporeCoverageTopic } from '../standards/coverageRegistry';
import type { ISourceRetriever, SourceRetrievalQuery } from '../retrieval/sourceRetriever';
import { defaultAdvancedSourceRetriever } from '../retrieval/advancedSourceRetriever';
import { defaultControlledWebRetriever, type ControlledFetchOptions, type ControlledFetchResult, type ControlledWebRetriever } from '../retrieval/controlledWebRetriever';
import { getRequestTimeoutMs, throwIfRequestAborted } from './requestDeadline';
import { defaultCitationVerifier } from '../verification/citationVerifier';
import { appendStatutorySourceFooter, getSafeOfficialUrl } from '../utils/statutoryLinkResolver';
import { formatSingaporeDate } from '../utils/dateUtils';
import { assembleDeterministicResponse } from '../engine/responseAssembler';
import { createMealInputTaxGuard } from './mealInputTaxGuard';
import { extractAccountingContext } from './conversationAccountingState';
import { hasVerifiedSourceUrlProvenance, isApprovedSingaporeSourceUrl } from '../standards/approvedSourceRegistry';
import {
  getIrasTaxRouteArea,
  getOfficialSourceDiscoveryProviderConfig,
  isOfficialSourceCandidateMateriallyRelevant,
  isIrasSourceUrlAreaCompatible,
  isAcraCompanySourceUrlCompatible,
  OfficialDomainSearchAdapter as DefaultOfficialDomainSearchAdapter,
  OfficialSitemapDiscoveryAdapter
} from '../retrieval/officialSitemapDiscovery';
import { defaultTargetDateResolver, TargetDateResolver } from '../retrieval/targetDateResolver';
import { defaultExternalSourceValidator, extractCompleteHtmlBodyContext, matchesTopicContentTerm } from '../retrieval/externalSourceValidator';
import { isAcraAuditExemptionContextRequest } from '../retrieval/acraMomKnowledge20261027b';
import { supportsAcraSmallCompanyAuditFacts } from '../retrieval/momAcraMasCoverageRules';
import { cleanHtmlText } from '../retrieval/sourceAdapters';
import { evaluateEvidenceQuality, type EvidenceQualityAssessment } from '../retrieval/evidenceQualityGate';
import { supportGeneralIrasRuleConcept } from '../retrieval/irasRuleConceptSupport';
import { provesMomSalaryPaymentSource, selectMomSalaryPaymentRuleQuote } from '../retrieval/momSalaryPaymentRule';
import { provesIrasAcraPracticalRuleSource } from '../retrieval/irasAcraPracticalRules';
import { provesCpfMasPracticalRuleSource } from '../retrieval/cpfMasPracticalRules';
import { supportIrasCpfCoverageRule } from '../retrieval/irasCpfCoverageRules';
import {
  MAS_EXEMPTION_TERM, MAS_FUND_SCOPE_TERM, MAS_LICENSING_TERM, supportMomAcraMasCoverageRule
} from '../retrieval/momAcraMasCoverageRules';
import { hasPracticalExpansionContradiction, selectPracticalExpansionQuotes, supportPracticalExpansionRule,
  practicalExpansionPointers, practicalExpansionDiscoveryPointers } from '../retrieval/practicalStatutoryExpansion';
import { IRAS_CPF_MAS_PRACTICAL_RULES_20261027 } from '../retrieval/irasCpfMasPracticalRules20261027';
import { STATUTORY_KNOWLEDGE_POINTERS_20261027B, knowledgePointerCoversDate,
  supportStatutoryKnowledgeRule } from '../retrieval/statutoryKnowledge20261027b';
import { MAS_VCFM_TOOLKIT_URL, supportMomAcraMasExpansionRule } from '../retrieval/momAcraMasExpansionRules';
import { isVcfmBranchApprovalQuestion, selectStatutoryWorkflowQuotes,
  STATUTORY_WORKFLOW_RULES_20261029, supportStatutoryWorkflowRule } from '../retrieval/statutoryWorkflows20261029';
import { extractOfficialDocumentFromRetrieved } from '../retrieval/officialDocumentExtractor';
import { extractPdfDocumentText } from '../retrieval/pdfDocumentTextExtractor';
import {
  completeIrasCpfCashTopUpEligibilityQuote,
  completeIrasCpfCashTopUpLimitQuotes,
  completeIrasEciFilingDeadlineQuote
} from '../verification/claimEvidenceVerifier';
import {
  isBoundedStatutoryAdvisoryRequest,
  selectBoundedStatutoryAdvisoryPassage,
  supportBoundedStatutoryAdvisory
} from '../retrieval/statutoryAdvisorySupport';
import {
  getAcraAnnualReturnDeadlineTablePassage,
  isAcraAnnualReturnDeadlineQuestion,
  supportsAcraAnnualReturnDeadlineEvidence,
  supportsAcraAnnualReturnFilingRule
} from '../retrieval/acraAnnualReturnFilingRule';
import { formatIrasEvidencePrompt, renderIrasEvidenceResponse, usesIrasEvidencePolicy } from './irasEvidencePolicy';
import { computeVerifiedStandardGst } from '../engine/verifiedGstCalculation';
import { evaluateSingaporeTaxPractical, filterRedundantPracticalMissingFacts } from './singaporeTaxCalculator';
import type { AuthorityAdmittedDocumentContext, AuthorityEvidenceScope } from '../types/authorityEvidence';
import {
  buildSemanticDiscoveryQuery,
  getRequestedQuestionConcepts,
  getSemanticIrasDiscoveryContext,
  interpretSemanticQuestion,
  isMotorCarOnlyInputTaxRequest,
  isShortSemanticFollowUp,
  reconcileQuestionUnderstanding,
  type ReconciledSemanticQuestionIssue,
  type RequestedQuestionConcept,
  type SemanticQuestionUnderstanding
} from './semanticQuestionUnderstanding';
import {
  createRequestCompletenessContext,
  ensureRequestCompletenessContext,
  readRequestCompletenessObservation,
  type RequestCompletenessContext
} from './requestCompleteness';
import { completeVisibleEvidenceListSpan, splitEvidenceTextBlocks, visibleEvidenceListSpan } from '../utils/evidenceTextBoundaries';
import { hasExplicitPriorFactReference, startsNewAccountingScenario } from './conversationBoundary';

const APPROVED_ACCOUNTING_DISCOVERY_HOSTS = ['ifrs.org', 'www.ifrs.org', 'asc.acra.gov.sg', 'acra.gov.sg', 'www.acra.gov.sg'] as const;
const APPROVED_IRAS_DISCOVERY_HOSTS = ['www.iras.gov.sg', 'iras.gov.sg', 'sso.agc.gov.sg'] as const;
const IRAS_GST_BASICS_EXEMPT_RULE = IRAS_CPF_MAS_PRACTICAL_RULES_20261027.find(rule => rule.id === 'IRAS_GST_EXEMPT');

async function selectNativeVcfmBranchApprovalQuote(
  document: ControlledFetchResult,
  documentHash: string,
  query: string,
  subject: string,
  officialUrl: string
): Promise<{ quote: string; pageNumber: number; pageCount: number; tableStructure: 'PRESERVED' | 'AMBIGUOUS' | 'NONE' } | undefined> {
  if (document.status !== 'SUCCESS' || !document.contentBytes || !document.contentHash ||
      document.contentHash !== documentHash || document.finalUrl !== officialUrl ||
      officialUrl !== MAS_VCFM_TOOLKIT_URL ||
      document.contentType?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/pdf' ||
      !isVcfmBranchApprovalQuestion(query)) return undefined;

  try {
    const extracted = await extractPdfDocumentText(new Uint8Array(document.contentBytes));
    if (extracted.pageCount < 1 || extracted.pageCount > 150 || !extracted.text.trim()) return undefined;
    const rowStartPattern = /^\s*2\s*\|\s*To seek MAS[’'] approval to acquire or hold,/i;
    const rowEndPattern = /^\s*3\s*\|\s*To seek MAS[’'] approval to reduce\b/i;
    const rowStarts = extracted.lines.filter(line => rowStartPattern.test(line.text));
    const rowEnds = extracted.lines.filter(line => rowEndPattern.test(line.text));
    if (rowStarts.length !== 1 || rowEnds.length !== 1 ||
        rowStarts[0].pageNumber !== rowEnds[0].pageNumber) {
      console.log('VCFM row boundary failed', { starts: rowStarts.length, ends: rowEnds.length });
      return undefined;
    }
    const pageLines = extracted.lines.filter(line => line.pageNumber === rowStarts[0].pageNumber);
    const startIndex = pageLines.indexOf(rowStarts[0]);
    const endIndex = pageLines.indexOf(rowEnds[0]);
    if (startIndex < 0 || endIndex <= startIndex) return undefined;
    const rowLines = pageLines.slice(startIndex, endIndex);
    const rowNumber = rowStarts[0].cells.length === rowStarts[0].cellStarts.length
      ? rowStarts[0].cells[0]?.trim() : undefined;
    if (rowNumber !== '2' || rowLines.some(line => line.cells.length !== line.cellStarts.length)) return undefined;
    const columnStarts = [...new Set(rowLines.flatMap((line, lineIndex) => line.cellStarts.filter((_, cellIndex) =>
      !(lineIndex === 0 && cellIndex === 0))))].sort((left, right) => left - right);
    if (columnStarts.length !== 3) {
      console.log('VCFM column starts failed', columnStarts);
      return undefined;
    }
    const [activityStart, timingStart, categoryStart] = columnStarts;
    const columns = { activity: [] as string[], form: [] as string[], timing: [] as string[],
      condition: [] as string[], route: [] as string[], category: [] as string[] };
    const foundAnchors = new Set<string>();
    const markers = [
      { name: 'activity', column: 'activity' as const, pattern: /To seek MAS[’'] approval to acquire or hold,/i },
      { name: 'form', column: 'form' as const, pattern: /No prescribed form/i },
      { name: 'timing', column: 'timing' as const, pattern: /Prior to the acquisition/i },
      { name: 'condition', column: 'condition' as const, pattern: /Licence condition or/i },
      { name: 'route', column: 'route' as const, pattern: /MAS-Tx/i },
      { name: 'category', column: 'category' as const, pattern: /Entity Activities &/i }
    ];
    for (const line of rowLines) {
      for (const [cellIndex, rawCell] of line.cells.entries()) {
        const cell = rawCell.trim();
        if (!cell) continue;
        const x = line.cellStarts[cellIndex];
        if (line === rowStarts[0] && cellIndex === 0) continue;
        const anchorMatches = markers.flatMap(marker => {
          const match = marker.pattern.exec(cell);
          return match ? [{ ...marker, start: match.index, end: match.index + match[0].length }] : [];
        }).sort((left, right) => left.start - right.start);
        if (anchorMatches.length) {
          if (cell.slice(0, anchorMatches[0].start).trim() ||
              anchorMatches.some((match, index) => index > 0 && match.start < anchorMatches[index - 1].end)) return undefined;
          for (const [index, match] of anchorMatches.entries()) {
            if (foundAnchors.has(match.name)) return undefined;
            foundAnchors.add(match.name);
            const text = cell.slice(match.start, anchorMatches[index + 1]?.start ?? cell.length).trim();
            columns[match.column].push(text);
          }
          continue;
        }
        if (Math.abs(x - activityStart) < 1) {
          columns.activity.push(cell);
        } else if (Math.abs(x - timingStart) < 1) {
          const condition = /\bregistration condition\b/i.exec(cell);
          if (condition) {
            columns.timing.push(cell.slice(0, condition.index).trim());
            columns.condition.push(cell.slice(condition.index).trim());
          } else columns.timing.push(cell);
        } else if (Math.abs(x - categoryStart) < 1) {
          columns.category.push(cell);
        } else return undefined;
      }
    }
    if (['activity', 'form', 'timing', 'condition', 'route', 'category'].some(anchor => !foundAnchors.has(anchor)) ||
        columns.activity.length === 0 || columns.form.length === 0 || columns.timing.length === 0 ||
        columns.condition.length === 0 || columns.route.length === 0 || columns.category.length === 0) return undefined;
    const columnBoundedRow = [
      rowNumber,
      ...Object.values(columns).map(values => values.join(' ').replace(/\s+/g, ' ').trim())
    ].join(' | ');
    const boundedRowAndBoundary = `${columnBoundedRow}\n${rowEnds[0].text}`;
    if (boundedRowAndBoundary.length > 5_000) return undefined;
    const request = { authority: 'MAS', topicId: 'mas-vcfm-branch-approval', query, subject,
      sourceText: boundedRowAndBoundary, officialUrl };
    const supported = supportStatutoryWorkflowRule(request);
    const quotes = selectStatutoryWorkflowQuotes(request);
    if (supported !== true || quotes.length !== 1 ||
        supportStatutoryWorkflowRule({ ...request, sourceText: quotes[0] }) !== true) return undefined;
    return { quote: quotes[0], pageNumber: rowStarts[0].pageNumber,
      pageCount: extracted.pageCount, tableStructure: extracted.tableStructure };
  } catch {
    return undefined;
  }
}

const PRACTICAL_COVERAGE_CONTENT_ANCHORS: Readonly<Record<string, readonly string[]>> = {
  'MAS:mas-lfmc': ['not exhaustive', 'outside the SFA', 'fund-level requirements'],
  'IRAS:iras-gst-filing-deadlines': ['Your GST return and payment are due'],
  'ACRA:acra-annual-return-officer-particulars': ['Companies filing annual returns will need to confirm'],
  'IRAS:iras-wht-filing-payment-due-date': ['file and pay WHT', '15th of the second month'],
  'IRAS:iras-wht-deemed-payment-date': ['The date of payment is defined as the earliest'],
  'IRAS:iras-gst-motor-vehicles': ['Regulation 27', 'purchase and running expenses of motor cars'],
  'CPF:cpf-bonus-backpay': ['wages are defined as remuneration in money', 'cpf contribution is not required on the aw if it is payable while the employee was a foreigner'],
  'CPF:cpf-additional-wages': ['wages are defined as remuneration in money', 'for additional wages (aw), cpf contributions are required depending on when the aw is payable to your employee'],
  'CPF:cpf-employee-coverage': ['person who is employed in Singapore', 'Singapore Permanent Residents earning total wages', 'cpf contributions are payable once your foreign employee obtains his singapore permanent resident'],
  'CPF:cpf-contribution-computation': ['CPF contribution rates vary based on', 'pay the employer', 'round off the Total CPF contributions'],
  'CPF:cpf-pr-contribution-rates': ['Your CPF contribution rates as an SPR depend', 'Second-year rate: Applies from the month following', 'first-year rate: applies from the day your employee obtains his spr status', 'second-year rate: applies from the month following his first anniversary'],
  'CPF:cpf-ordinary-wages': ['wages are defined as remuneration in money', 'maximum amount of OW that attracts CPF contributions', 'for ordinary wages (ow), you will need to pay cpf contributions on the pro-rated ow'],
  'CPF:cpf-additional-wage-ceiling': ['the aw ceiling is computed on a per employer, per year basis', '$102,000 - total ordinary wages (ow) subject to cpf for the year', 'the applicable aw ceiling depends on the due and payable date of the aw'],
  'CPF:cpf_wage_ceiling': ['maximum amount of OW that attracts CPF contributions'],
  'MAS:mas-regulatory-reporting': ['To submit quarterly financial returns', 'To submit audited annual financial returns', 'To notify MAS of a change of name', 'CMS licence', 'misconduct', 'representatives'],
  'MAS:mas-fund-management-exemptions': ['existing class exemption']
};

function currentOwnedPracticalCoverageRequest(authority: string, topicId: string, query: string, subject: string): boolean {
  if (/\b(?:19|20)\d{2}\b|\b(?:historical|historic|previous|prior|former|old|superseded)\b/i.test(query) ||
      /\b(?:calculate|compute|estimate|how much|my company|our company|specific employee)\b/i.test(query)) return false;
  if (authority === 'IRAS' && topicId === 'iras-gst-filing-deadlines') {
    return /\b(?:gst|goods and services tax)\b/i.test(query) &&
      /\b(?:fil(?:e|ing)|return|nil|due|deadline|extension|extend|accounting period|quarter|f5)\b/i.test(query) &&
      /\b(?:gst|goods and services tax)\b/i.test(subject);
  }
  if (authority === 'MAS' && topicId === 'mas-fund-management-exemptions') {
    return /\b(?:class exemptions?|exemptions?|exempt(?:ed|ion)?|operate without)\b/i.test(query) &&
      /\b(?:fund|manager|management|managing|licen[cs]e)\b/i.test(query) &&
      (MAS_EXEMPTION_TERM.test(subject) || MAS_LICENSING_TERM.test(subject) || MAS_FUND_SCOPE_TERM.test(subject));
  }
  return false;
}

/**
 * Provider-neutral structured reasoning context.
 * Shared identically across Gemini, OpenAI, and Azure OpenAI adapters.
 */
export interface GroundedReasoningContext {
  economicSources?: string[];
  eventSources?: string[];
  singlePayment?: { instrument: string; flow: 'in' | 'out'; suggested?: string };
  evidenceQuality?: EvidenceQualityAssessment;
  classification: QuestionClassificationResult;
  userFacts: string[];
  missingFacts: string[];
  assumptions: ExplicitAssumption[];
  primaryEvidence: AuthoritativeSourceRecord[];
  officialGuidance: AuthoritativeSourceRecord[];
  curatedSummaries: AuthoritativeSourceRecord[];
  /** Complete fetched HTML bodies, consumed only after same-record source admission. */
  documentContexts?: AuthorityAdmittedDocumentContext[];
  applicationRules: string[];
  currentInformationRequired: boolean;
  semanticUnderstanding?: TransactionUnderstanding;
  questionUnderstanding?: SemanticQuestionUnderstanding;
  /** Validated issue-local IRAS rule intent; does not change whole-question completeness. */
  authorityIssue?: {
    authority: 'IRAS';
    issue: ReconciledSemanticQuestionIssue;
    requestedConcepts: RequestedQuestionConcept[];
  };
  /** Immutable exact-query representation diagnostics, separate from evidence scope. */
  requestCompletenessContext?: RequestCompletenessContext;
  sourceMapFallbackTrace?: SourceMapFallbackTrace;
}

export interface SourceMapFallbackAttempt {
  topicId: string;
  sourceMapId?: string;
  candidateUrl?: string;
  /** Official fetched page whose explicit anchor exposed a child candidate. */
  discoverySourceUrl?: string;
  fetchStatus: string;
  finalUrl?: string;
  pageTitle?: string;
  titleMatched: boolean;
  contentMatched: boolean;
  discoveryStage?: 'MAPPED_SOURCE' | 'SITEMAP_DISCOVERY' | 'OFFICIAL_DOMAIN_SEARCH';
  searchQueryVariant?: 'FULL_QUERY' | 'TOPIC_HINT_1' | 'TOPIC_HINT_2' | 'TOPIC_HINT_3';
  error?: string;
}

export interface SourceMapFallbackTrace {
  path: 'NOT_NEEDED' | 'MAPPED_SOURCE' | 'DISCOVERED_SOURCE' | 'MAPPED_SOURCE_REJECTED' | 'NO_VERIFIED_MAP';
  sourceMapIds: string[];
  selectedRecordIds: string[];
  finalVerifiedUrls: string[];
  candidateOnly: boolean;
  attempts: SourceMapFallbackAttempt[];
  /** Status-only sitemap/robots fetch metadata; never a fetched evidence candidate. */
  discoveryFetchAttempts?: Array<{ topicId: string; fetchStatus: string }>;
  /** Bounded snapshots explain which validated records were considered for each requested coverage scope. */
  coverageDecisions?: Array<{
    scope: 'TOPIC' | 'REGISTERED';
    targetTopicIds: string[];
    admissionTopicIds: string[];
    eligibleRecordIds: string[];
    rejectedRecords: Array<{ recordId: string; code: string; reason: string }>;
    uncoveredTopicIds: string[];
    uncoveredConcepts: string[];
  }>;
  stages?: Array<{ stage: 'LOCAL_VERIFIED' | 'MAPPED_SOURCE' | 'SITEMAP_DISCOVERY' | 'OFFICIAL_DOMAIN_SEARCH' | 'INSUFFICIENT'; status: 'SUFFICIENT' | 'ATTEMPTED' | 'EXHAUSTED' | 'SKIPPED'; reason: string }>;
}

export interface GroundingEvidenceTrace {
  recordId: string;
  lifecycleState?: string;
  groundingEligible: boolean;
  provenance: string;
  officialSourceUrl?: string;
  fetchStatus?: string;
  finalUrl?: string;
  topicMatched?: boolean;
  titleMatched?: boolean;
  contentMatched?: boolean;
  candidateOnly: boolean;
}

interface MappedCoverageTopic extends SingaporeCoverageTopic {
  effectiveFrom?: string;
  effectiveTo?: string;
  relatedTopicIds?: string[];
  paragraphHints?: string[];
  sectionHints?: string[];
  aliases?: string[];
  canonicalSourceId?: string;
  canonicalSourceUrl?: string;
  pageTitle?: string;
  /** Query-scoped evidence concepts; labels are discovery aids, never evidence. */
  requestedConcepts?: RequestedQuestionConcept[];
  mappedTopicIds?: string[];
}

const EMPLOYEE_BENEFIT_TAX_CONCEPT_IDS = new Set([
  'employee_benefit_tax_treatment',
  'employee_reimbursement_tax_treatment',
  'employee_housing_benefit_tax_treatment',
  'employee_personal_insurance_tax_treatment'
]);

function isEmployeeBenefitTaxTopic(topic: MappedCoverageTopic): boolean {
  return topic.id === 'iras-employment-benefits' ||
    topic.requestedConcepts?.some(concept => EMPLOYEE_BENEFIT_TAX_CONCEPT_IDS.has(concept.id)) === true;
}

function pageDiscussesEmployeeBenefitTaxTreatment(pageText: string): boolean {
  const normalized = normalizeEvidenceText(pageText);
  const subjects = /\b(?:benefits? in kind|perquisites?|employment benefits?|benefits?|reimbursements?|allowances?|insurance|housing|accommodation)\b/g;
  for (const match of normalized.matchAll(subjects)) {
    const index = match.index || 0;
    // IRAS tables often put the subject, employee context, and tax outcome in
    // adjacent cells or lines instead of a single sentence. Keep the window
    // tight enough that unrelated page sections cannot be combined.
    const start = Math.max(0, index - 180);
    const end = Math.min(normalized.length, index + match[0].length + 180);
    const context = normalized.slice(start, end);
    if (/\b(?:employee|employees|employment|staff|workers?)\b/.test(context) &&
        /\b(?:taxable|non taxable|not taxable|subject to tax|tax treatment|taxability|taxed)\b/.test(context)) return true;
  }
  return false;
}

interface SourceMapPointer extends AuthoritativeSourceRecord {
  recordRole?: 'EVIDENCE' | 'SOURCE_MAP_POINTER';
  groundingEligible?: boolean;
  sourceMapTopicIds?: string[];
  sourceMapScope?: 'STANDARD' | 'FRAMEWORK';
  retrievalHints?: string[];
  urlVerificationStatus?: 'VERIFIED' | 'CANDIDATE' | 'REJECTED';
}

export interface OfficialSourceDiscoveryRequest {
  query: string;
  authority?: string;
  topicId: string;
  topicDomainId?: string;
  scopeQuery?: string;
  topicTitle: string;
  standardOrAct: string;
  approvedHosts: readonly string[];
  /** Coverage-registry labels used only to rank discovery metadata. */
  topicHints?: readonly string[];
  /** Reviewed map titles help identify a moved page; they never establish evidence. */
  expectedTitles?: readonly string[];
  /** Explicitly mapped URLs may retain a cross-area declaration from the registry. */
  declaredSourceUrls?: readonly string[];
  /** Authority configuration for sitemap discovery; URLs remain metadata only. */
  sitemapUrls?: readonly string[];
  preferredHosts?: readonly string[];
  /** Exact approved hostname used to scope official-domain search. */
  searchSite?: string;
  searchEndpoint?: string;
  searchRedirectHost?: string;
  searchRedirectParameter?: string;
  lexicalDiscovery?: boolean;
  authorityLevelFallback?: boolean;
  maxCandidates?: number;
}

/** Trusted official-domain search adapter. Candidate URLs are always fetched and validated before use. */
export interface OfficialSourceDiscoveryAdapter {
  discoverOfficialSourceCandidates(request: OfficialSourceDiscoveryRequest, signal?: AbortSignal): Promise<string[]>;
  getCandidateTitle?(url: string): string | undefined;
  /** Status-only transport trace for sitemap/robots fetches; never evidence. */
  getLastFetchTrace?(): Array<{ topicId: string; status: string }>;
}

/** Search returns candidate URLs only; every candidate is independently fetched and validated. */
export interface OfficialDomainSearchAdapter {
  searchOfficialDomainCandidates(request: OfficialSourceDiscoveryRequest, signal?: AbortSignal): Promise<string[]>;
  getCandidateTitle?(url: string): string | undefined;
  getCandidateQueryVariant?(url: string): 'FULL_QUERY' | 'TOPIC_HINT_1' | 'TOPIC_HINT_2' | 'TOPIC_HINT_3' | undefined;
  getLastSearchTrace?(): Array<{ variant: 'FULL_QUERY' | 'TOPIC_HINT_1' | 'TOPIC_HINT_2' | 'TOPIC_HINT_3'; candidateUrls: string[]; status: 'RESULTS' | 'NO_CANDIDATES'; reason?: string }>;
}

export interface MappedFallbackOptions {
  /** Reuse the conversation-aware plan only for this exact top-level request. */
  resolvedRequest?: { query: string; plan: ReturnType<typeof reconcileQuestionUnderstanding> };
  onLlmUsage?: LlmStageUsageCallback;
  journalRequested?: boolean;
  hasImages?: boolean;
  webRetriever?: ControlledWebRetriever;
  /** Shared raw transport results. Topic validation runs separately for each issue. */
  officialPageRequests?: Map<string, Promise<ControlledFetchResult>>;
  discoveryFetch?: ControlledFetchOptions['customFetch'];
  fetchOptions?: Omit<ControlledFetchOptions, 'topicValidation'>;
  discoveryAdapter?: OfficialSourceDiscoveryAdapter;
  officialDomainSearchAdapter?: OfficialDomainSearchAdapter;
  /** Permit a transient authority-level query scope when no reviewed topic matches. */
  authorityLevelDiscovery?: boolean;
  /** Permit supplementary issue-scoped discovery only after same-request semantic validation. */
  allowTransientAuthorityIssueDiscovery?: boolean;
  /** Restrict this pass to reviewed local records; do not fetch mapped sources. */
  localOnly?: boolean;
  /** Stable date input used by target-date and freshness checks. */
  referenceDate?: string;
  /** The caller already found adequate reviewed local evidence. */
  localEvidenceAdequate?: boolean;
  /** Precomputed provider result; it is revalidated before it affects routing. */
  questionUnderstanding?: SemanticQuestionUnderstanding;
  /** Exact original query context; evidenceScope does not narrow its inventory. */
  requestCompletenessContext?: RequestCompletenessContext;
  /** Semantic intent terms used only for IRAS discovery/ranking, with original query retained. */
  semanticDiscoveryQuery?: string;
  /** Internal per-issue scope. Omitted callers retain the existing full-query behavior. */
  evidenceScope?: AuthorityEvidenceScope;
  /** Validated issue-local IRAS rule intent; the original user query remains unchanged. */
  authorityIssue?: GroundedReasoningContext['authorityIssue'];
  signal?: AbortSignal;
}

/** One discovery allowance and one page cache per advisory request. */
export function createOfficialSourceRequestOptions(options: MappedFallbackOptions = {}): MappedFallbackOptions {
  const transport = options.fetchOptions?.customFetch ?? getDefaultOfficialSourceFetch();
  if (!transport) return options;
  // Discovery is speculative and can fan out over many scopes. Limit its
  // outbound requests without taking away another issue's reviewed pointers.
  let remainingDiscoveryFetches = 5;
  return {
    ...options,
    officialPageRequests: new Map(),
    fetchOptions: { ...options.fetchOptions, customFetch: transport },
    discoveryFetch: (url, init) => {
      if (remainingDiscoveryFetches <= 0) return Promise.reject(new Error('Official-source discovery limit reached.'));
      remainingDiscoveryFetches--;
      return transport(url, init);
    }
  };
}

function topicMatchesEvidenceScope(topic: SingaporeCoverageTopic, scope?: AuthorityEvidenceScope): boolean {
  if (!scope) return true;
  if (!topic.authorities.includes(scope.authority)) return false;
  const expectedSourceDomain = scope.domain === 'IRAS_EMPLOYMENT_BENEFITS' || scope.domain === 'IRAS_EMPLOYER_REPORTING'
    ? 'IRAS_EMPLOYER_TAX'
    : scope.context.domainId;
  return topic.domainId === expectedSourceDomain;
}

const AUTHORITY_QUERY_STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'can', 'did', 'do', 'does', 'for', 'from', 'has', 'have',
  'how', 'i', 'if', 'in', 'is', 'it', 'me', 'my', 'of', 'on', 'or', 'our', 'should', 'the', 'their', 'there',
  'these', 'this', 'to', 'under', 'was', 'we', 'what', 'when', 'where', 'which', 'while', 'who', 'will', 'with'
]);

function provisionalIrasDiscoveryTopic(query: string, semanticContext?: ReturnType<typeof getSemanticIrasDiscoveryContext>): MappedCoverageTopic {
  const lower = query.toLowerCase();
  // Select the taxpayer from the requested income/tax subject, not from a
  // background mention of an employee or an employer. Corporate income must
  // be attributed to the entity by an explicit subject phrase or income verb.
  const companyIncomeTarget = /\b(?:branch profits?|company profits?|company income|business income)\b/.test(lower) ||
    /\b(?:company|companies|corporation|business)\b.{0,60}\b(?:remit\w*|derive\w*|receive\w*|earn\w*|generate\w*|source\w*)\b.{0,60}\b(?:income|profits?)\b|\b(?:income|profits?)\b.{0,60}\b(?:of|from|received by|derived by|remitted by)\s+(?:a\s+)?(?:company|corporation|business)\b/.test(lower);
  const corporateTaxTarget = /\b(?:corporate income tax|corporate tax|company tax|business income tax)\b/.test(lower) ||
    companyIncomeTarget &&
    /\b(?:tax|taxable|exempt|chargeable|remit|relief)\b/.test(lower);
  const employmentBenefits = /\b(?:employee|employees|staff|workers?)\b/.test(lower) &&
    /\b(?:benefits?\s+in\s+kind|perquisites?|employment\s+benefits?|housing\s+allowances?|personal\s+insurance|reimbursements?)\b/.test(lower) &&
    /\b(?:tax(?:able|ability|ed)?|income\s+tax|perquisites?|benefits?\s+in\s+kind)\b/.test(lower);
  const individual = semanticContext
    ? semanticContext.population === 'INDIVIDUAL' || semanticContext.population === 'EMPLOYEE'
    : !corporateTaxTarget &&
    (employmentBenefits || /\b(?:individual|employee|employment income|salary|wages|tax resident|secondment|overseas posting)\b/.test(lower));
  const domainId = employmentBenefits ? 'IRAS_EMPLOYER_TAX' : semanticContext?.domainId || (individual ? 'IRAS_INDIVIDUAL_TAX'
    : corporateTaxTarget ? 'IRAS_CORPORATE_TAX'
      : /\b(?:gst|goods and services tax)\b/.test(lower) ? 'IRAS_GST'
        : /\b(?:company|companies|corporate|business|withholding tax|wht)\b/.test(lower) ? 'IRAS_CORPORATE_TAX' : 'IRAS_OTHER');
  const populationContext = employmentBenefits ? 'employee'
    : semanticContext
    ? semanticContext.population.toLowerCase().replace(/_/g, ' ')
    : individual ? 'individual employee' : domainId === 'IRAS_CORPORATE_TAX' ? 'company' : 'taxpayer';
  const semanticTerms = semanticContext ? [semanticContext.primarySubject, ...semanticContext.concepts].join(' ') : '';
  const normalized = normalizeEvidenceText(`${query} ${semanticTerms}`);
  const queryWords = [...new Set(normalized.split(' ').filter(word => word.length >= 4 && !AUTHORITY_QUERY_STOPWORDS.has(word)))];
  const phrases = new Set<string>();
  for (let index = 0; index < queryWords.length; index++) {
    phrases.add(queryWords[index]);
    if (queryWords[index + 1]) phrases.add(`${queryWords[index]} ${queryWords[index + 1]}`);
  }
  const meaningful = [...phrases].filter(phrase => phrase.length >= 7).slice(0, 32);
  const idSuffix = normalized.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'question';
  const topic = {
    id: `iras-authority-query-${idSuffix}`,
    title: `IRAS ${populationContext} guidance for ${semanticContext?.primarySubject || query.slice(0, 140)}`,
    domainId,
    priority: 'P1',
    status: 'MISSING',
    authorities: ['IRAS'],
    legacyDomains: [domainId === 'IRAS_GST' ? 'IRAS_GST' : 'IRAS_TAX'],
    sourceRecordIds: [],
    requiredChecks: ['SOURCE_PROVENANCE', 'RETRIEVAL_EVALUATION', 'TEMPORAL_VALIDITY'],
    keywords: meaningful,
    exclusionKeywords: [],
    aliases: [],
    actOrStandard: 'IRAS official guidance',
    shortDescription: `Transient ${populationContext} routing context derived from the complete user query and validated intent labels; not reviewed knowledge.`
  } as unknown as MappedCoverageTopic;
  return topic;
}

/** Transient retrieval target for a validated, governed issue without a useful registry topic. */
export function provisionalAuthorityIssueTopic(scope: AuthorityEvidenceScope): MappedCoverageTopic | undefined {
  if (scope.authority === 'IRAS') return undefined;
  const sourceDomainByAuthority = {
    CPF: { topicDomain: 'CPF_CONTRIBUTIONS', sourceDomain: 'CPF_BOARD', authorityLabel: 'CPF Board' },
    MOM: { topicDomain: 'MOM_EMPLOYMENT', sourceDomain: 'MOM_EMPLOYMENT', authorityLabel: 'Ministry of Manpower' },
    ACRA: { topicDomain: 'ACRA_COMPANIES', sourceDomain: 'ACRA_CORP', authorityLabel: 'ACRA' },
    MAS: { topicDomain: 'MAS_FUND_MANAGEMENT', sourceDomain: 'MAS_FUNDS', authorityLabel: 'MAS' }
  } as const;
  const metadata = sourceDomainByAuthority[scope.authority];
  if (!metadata) return undefined;
  const concepts = scope.requestedConcepts;
  const phrases = [...new Set([
    scope.context.primarySubject,
    ...scope.context.concepts,
    ...concepts.flatMap(concept => [concept.label, ...concept.terms])
  ].map(value => value.trim()).filter(value => value && normalizeEvidenceText(value).split(' ').length >= 2))].slice(0, 16);
  const issueTerms = phrases.flatMap(phrase => normalizeEvidenceText(phrase).split(' ')
    .filter(term => term.length >= 4 && !AUTHORITY_QUERY_STOPWORDS.has(term)));
  const discoveryTerms = [...new Set([...phrases, ...issueTerms])].slice(0, 32);
  const slug = normalizeEvidenceText(scope.context.primarySubject).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 54);
  return {
    id: 'iras-authority-query-issue-' + scope.authority.toLowerCase() + '-' + (slug || 'request'),
    title: metadata.authorityLabel + ': ' + scope.context.primarySubject.slice(0, 140),
    domainId: metadata.topicDomain,
    priority: 'P1',
    status: 'MISSING',
    authorities: [scope.authority],
    legacyDomains: [metadata.sourceDomain],
    sourceRecordIds: [],
    requiredChecks: ['SOURCE_PROVENANCE', 'RETRIEVAL_EVALUATION', 'TEMPORAL_VALIDITY'],
    keywords: discoveryTerms,
    exclusionKeywords: [],
    aliases: phrases,
    actOrStandard: metadata.authorityLabel + ' official guidance',
    shortDescription: 'Transient issue-scoped retrieval terms from a validated interpretation; not reviewed knowledge.',
    requestedConcepts: concepts,
    mappedTopicIds: scope.topicIds
  } as unknown as MappedCoverageTopic;
}

function provisionalIrasConceptTopics(
  query: string,
  semanticContext?: ReturnType<typeof getSemanticIrasDiscoveryContext>,
  requestedConcepts = semanticContext?.requestedConcepts || getRequestedQuestionConcepts(query)
): MappedCoverageTopic[] {
  const concepts = requestedConcepts;
  if (concepts.length === 0) return [provisionalIrasDiscoveryTopic(query, semanticContext)];
  const base = provisionalIrasDiscoveryTopic(query, semanticContext);
  return concepts.map(concept => {
    const slug = concept.id.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50);
    const mappedTopics = getCoverageTopicsByIds(concept.topicIds);
    const preferredDomain = mappedTopics.find(topic => topic.domainId.startsWith('IRAS_'))?.domainId || base.domainId;
    const terms = [...new Set([concept.label, ...concept.terms].filter(Boolean))];
    return {
      ...base,
      id: `iras-authority-query-concept-${slug}`,
      title: String(preferredDomain) === 'IRAS_OTHER' && String(base.domainId) === 'IRAS_OTHER'
        ? `${base.title} — ${concept.label}`
        : `IRAS ${preferredDomain.replaceAll('_', ' ').replace(/^IRAS /, '')} — ${concept.label}`,
      domainId: preferredDomain,
      legacyDomains: ['IRAS_TAX'],
      keywords: terms,
      aliases: terms,
      requestedConcepts: [concept],
      mappedTopicIds: concept.topicIds
    } as MappedCoverageTopic;
  });
}

/**
 * The query-only evidence scope may be closed by the deterministic GST
 * calculator only when the sole requested outcome is the output GST and
 * invoice total. The calculator separately verifies the stated facts and the
 * admitted dated Section 16 rate record.
 */
export function isStandaloneOutputGstCalculationRequest(query: string): boolean {
  const text = query.normalize('NFC').trim();
  const requestStart = /\b(?:what|which|when|where|why|how|whether|if|can|could|should|do|does|did|will|would|explain|advise|assess|determine|confirm|calculate|compute|work\s+out)\b/i.exec(text);
  if (!requestStart || requestStart.index === undefined) return false;

  // Positively account for every clause before the request. This lets the
  // calculator facts pass without maintaining a growing list of forbidden
  // verbs or silently discarding arbitrary preceding text.
  const rawPrefix = text.slice(0, requestStart.index).trim();
  if (rawPrefix.includes('?')) return false;
  const prefix = rawPrefix.replace(/[.!]+$/g, '');
  // Keep decimal points in amounts such as SGD 1,000.50 intact.
  const factClauses = prefix.split(/[;]|(?<!\d)\.(?!\d)|[!\n]+/).map(clause => clause.trim()).filter(Boolean);
  if (factClauses.length !== 2 || !isSupportedStandardRatedSupplyFact(factClauses[0]) ||
      !isSupportedAlignedInvoicePaymentFact(factClauses[1])) return false;

  const request = text.slice(requestStart.index).trim().replace(/[?.!]+$/g, '').replace(/\s+/g, ' ').toLowerCase();
  const outputTax = '(?:output\\s+(?:gst|tax)(?:\\s+amount)?|gst\\s+amount)';
  const invoiceTotal = '(?:invoice\\s+total|total\\s+invoice\\s+amount)';
  const article = '(?:the\\s+)?';
  const calculationRequests = [
    new RegExp(`^what\\s+(?:is|are)\\s+${article}${outputTax}(?:\\s+and\\s+${article}${invoiceTotal})?$`, 'i'),
    new RegExp(`^what\\s+(?:is|are)\\s+${article}${invoiceTotal}(?:\\s+and\\s+${article}${outputTax})?$`, 'i'),
    new RegExp(`^(?:calculate|compute|work\\s+out|determine)\\s+${article}${outputTax}(?:\\s+and\\s+${article}${invoiceTotal})?$`, 'i'),
    new RegExp(`^how\\s+much\\s+(?:output\\s+)?(?:gst|tax)(?:\\s+amount)?(?:\\s+(?:should|must)\\s+(?:we|i|the\\s+supplier)\\s+(?:charge|collect))?(?:,?\\s+and\\s+what\\s+(?:is|are)\\s+${article}${invoiceTotal})?$`, 'i')
  ];
  // The whole request tail must consist of supported calculator outputs.
  // Additional requested concepts before or after them keep the full-query
  // provisional scope uncovered.
  return calculationRequests.some(pattern => pattern.test(request));
}

function isSupportedStandardRatedSupplyFact(clause: string): boolean {
  const amount = '(?:SGD\\s*|S\\$\\s*)(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d{1,2})?';
  const month = '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
  const date = `(?:\\d{4}-\\d{2}-\\d{2}|\\d{1,2}\\/\\d{1,2}\\/\\d{4}|\\d{1,2}\\s+${month}\\s+\\d{4}|${month}\\s+\\d{1,2},?\\s+\\d{4})`;
  return new RegExp(
    `^(?:a\\s+|the\\s+)?GST[ -]registered(?:\\s+Singapore)?\\s+supplier\\s+(?:made|makes|supplied|provided)\\s+(?:a\\s+)?(?:standard[ -]rated\\s+(?:domestic\\s+)?|domestic\\s+standard[ -]rated\\s+)(?:taxable\\s+)?supply\\s+(?:for|of)\\s+${amount}\\s+tax[ -]exclusive\\s+(?:on|dated)\\s+${date}$`,
    'i'
  ).test(clause);
}

function isSupportedAlignedInvoicePaymentFact(clause: string): boolean {
  const sameDate = '(?:that|this|same|the same)\\s+(?:date|day)';
  const invoiceAndPayment = new RegExp(
    `^(?:the\\s+)?invoice\\s+and\\s+(?:the\\s+)?payment\\s+(?:(?:both\\s+)?were(?:\\s+made)?|occurred|took\\s+place)\\s+(?:on\\s+)?${sameDate}$`,
    'i'
  );
  const issuedAndPaid = new RegExp(
    `^(?:the\\s+)?invoice\\s+(?:was\\s+)?(?:issued|dated)\\s+(?:on\\s+)?${sameDate}\\s+and\\s+(?:the\\s+)?payment\\s+(?:was\\s+)?(?:made|paid|received)\\s+(?:on\\s+)?${sameDate}$`,
    'i'
  );
  return invoiceAndPayment.test(clause) || issuedAndPaid.test(clause);
}

function applyStandaloneGstCalculationCoverage(
  query: string,
  assessment: EvidenceQualityAssessment,
  missingFacts: string[]
): EvidenceQualityAssessment {
  const uncoveredProvisionalIds = assessment.uncoveredTopicIds.filter(id => id.startsWith('iras-authority-query-'));
  if (uncoveredProvisionalIds.length !== 1 || !isStandaloneOutputGstCalculationRequest(query) ||
      !computeVerifiedStandardGst(query, assessment.eligibleRecords, assessment.targetDate, missingFacts)) {
    return assessment;
  }

  const covered = new Set(uncoveredProvisionalIds);
  const uncoveredTopicIds = assessment.uncoveredTopicIds.filter(id => !covered.has(id));
  const uncoveredConceptGroups = assessment.uncoveredConceptGroups
    ? Object.fromEntries(Object.entries(assessment.uncoveredConceptGroups).filter(([id]) => !covered.has(id)))
    : undefined;
  const status: EvidenceQualityAssessment['status'] = assessment.missingFacts.length > 0 || uncoveredTopicIds.length > 0
    ? 'LIMITED'
    : assessment.eligibleRecords.every(record => record.provenance === 'LOCAL_STATIC')
      ? 'LOCAL_SUFFICIENT'
      : 'RETRIEVED_SUFFICIENT';
  return {
    ...assessment,
    status,
    coveredTopicIds: [...assessment.coveredTopicIds, ...uncoveredProvisionalIds],
    uncoveredTopicIds,
    ...(uncoveredConceptGroups && Object.keys(uncoveredConceptGroups).length > 0
      ? { uncoveredConceptGroups }
      : { uncoveredConceptGroups: undefined })
  };
}

function applyPracticalTaxEvaluationCoverage(
  query: string,
  assessment: EvidenceQualityAssessment
): EvidenceQualityAssessment {
  const practicalResults = evaluateSingaporeTaxPractical(query, assessment.eligibleRecords, assessment.targetDate);
  const eligibleIds = new Set(assessment.eligibleRecords.map(record => record.id));
  const matchedPracticalResults = practicalResults.filter(result => eligibleIds.has(result.sourceRecordId));
  if (matchedPracticalResults.length === 0) {
    return assessment;
  }
  const filteredMissingFacts = filterRedundantPracticalMissingFacts(
    assessment.missingFacts,
    matchedPracticalResults.map(result => result.id)
  );
  const canCloseProvisionalTopics =
    assessment.uncoveredTopicIds.length > 0 &&
    assessment.uncoveredTopicIds.every(id => id.startsWith('iras-authority-query-'));
  if (!canCloseProvisionalTopics) {
    if (filteredMissingFacts.length === assessment.missingFacts.length) {
      return assessment;
    }
    const status: EvidenceQualityAssessment['status'] = assessment.status === 'INSUFFICIENT'
      ? 'INSUFFICIENT'
      : filteredMissingFacts.length > 0 || assessment.uncoveredTopicIds.length > 0
        ? 'LIMITED'
        : assessment.eligibleRecords.every(record => record.provenance === 'LOCAL_STATIC')
          ? 'LOCAL_SUFFICIENT'
          : 'RETRIEVED_SUFFICIENT';
    return {
      ...assessment,
      status,
      missingFacts: filteredMissingFacts
    };
  }
  const coveredProvisionalIds = [...assessment.uncoveredTopicIds];
  const covered = new Set(coveredProvisionalIds);
  const uncoveredTopicIds = assessment.uncoveredTopicIds.filter(id => !covered.has(id));
  const uncoveredConceptGroups = assessment.uncoveredConceptGroups
    ? Object.fromEntries(Object.entries(assessment.uncoveredConceptGroups).filter(([id]) => !covered.has(id)))
    : undefined;
  const status: EvidenceQualityAssessment['status'] = filteredMissingFacts.length > 0 || uncoveredTopicIds.length > 0
    ? 'LIMITED'
    : assessment.eligibleRecords.every(record => record.provenance === 'LOCAL_STATIC')
      ? 'LOCAL_SUFFICIENT'
      : 'RETRIEVED_SUFFICIENT';
  return {
    ...assessment,
    status,
    missingFacts: filteredMissingFacts,
    coveredTopicIds: [...assessment.coveredTopicIds, ...coveredProvisionalIds],
    uncoveredTopicIds,
    ...(assessment.uncoveredConcepts?.length
      ? {
          coveredConcepts: [...new Set([...(assessment.coveredConcepts || []), ...assessment.uncoveredConcepts])],
          uncoveredConcepts: []
        }
      : {}),
    ...(uncoveredConceptGroups && Object.keys(uncoveredConceptGroups).length > 0
      ? { uncoveredConceptGroups }
      : { uncoveredConceptGroups: undefined })
  };
}

interface CachedDiscoveryAdapters {
  defaultAdapter?: OfficialSourceDiscoveryAdapter;
  adaptersByCustomFetch: WeakMap<Function, Map<number | undefined, OfficialSourceDiscoveryAdapter>>;
}

const discoveryAdaptersByRetriever = new WeakMap<ControlledWebRetriever, CachedDiscoveryAdapters>();

function getDefaultDiscoveryAdapter(
  webRetriever: ControlledWebRetriever,
  fetchOptions?: MappedFallbackOptions['fetchOptions']
): OfficialSourceDiscoveryAdapter {
  let cached = discoveryAdaptersByRetriever.get(webRetriever);
  if (!cached) {
    cached = { adaptersByCustomFetch: new WeakMap() };
    discoveryAdaptersByRetriever.set(webRetriever, cached);
  }

  const customFetch = fetchOptions?.customFetch;
  if (customFetch) {
    let adaptersByTimeout = cached.adaptersByCustomFetch.get(customFetch);
    if (!adaptersByTimeout) {
      adaptersByTimeout = new Map();
      cached.adaptersByCustomFetch.set(customFetch, adaptersByTimeout);
    }
    const timeoutMs = fetchOptions.timeoutMs;
    let adapter = adaptersByTimeout.get(timeoutMs);
    if (!adapter) {
      adapter = new OfficialSitemapDiscoveryAdapter(webRetriever, fetchOptions);
      adaptersByTimeout.set(timeoutMs, adapter);
    }
    return adapter;
  }

  if (!cached.defaultAdapter) {
    cached.defaultAdapter = new OfficialSitemapDiscoveryAdapter(webRetriever, fetchOptions);
  }
  return cached.defaultAdapter;
}

function getDefaultOfficialDomainSearchAdapter(
  webRetriever: ControlledWebRetriever,
  fetchOptions?: MappedFallbackOptions['fetchOptions']
): OfficialDomainSearchAdapter {
  return new DefaultOfficialDomainSearchAdapter(webRetriever, fetchOptions);
}

/** Maximum number of source records requested by production grounding. */
export const GROUNDING_SOURCE_MAX_RESULTS = 6;

/**
 * Maps query canonical domain to source retriever domain
 */
function mapCanonicalDomainToQueryDomain(domain: string): QueryDomain {
  switch (domain) {
    case 'ACCOUNTING':
      return 'ACCOUNTING_SFRS';
    case 'TAX':
      return 'IRAS_TAX';
    case 'GST':
      return 'IRAS_GST';
    case 'CORPORATE_REGULATORY':
      return 'ACRA_CORP';
    case 'EMPLOYMENT':
      return 'MOM_EMPLOYMENT';
    case 'PAYROLL':
      return 'CPF_BOARD';
    case 'MAS_FUNDS':
      return 'MAS_FUNDS';
    default:
      return 'GENERAL';
  }
}

/** Build shared, conflict-safe retrieval hints for production and evaluation callers. */
export function buildClassificationRetrievalHints(
  classification: QuestionClassificationResult
): Pick<SourceRetrievalQuery, 'domain' | 'authorities' | 'topicIds'> {
  const matchedCoverageTopics = getCoverageTopicsByIds(classification.topicIds);
  const topicLegacyDomains = [...new Set(matchedCoverageTopics.flatMap(topic => topic.legacyDomains))];
  const legacyPrimaryDomain = mapCanonicalDomainToQueryDomain(classification.primaryDomain);
  const hasTopicDomainConflict = topicLegacyDomains.length === 1 &&
    classification.primaryDomain !== 'GENERAL' &&
    topicLegacyDomains[0] !== legacyPrimaryDomain;
  const targetDomain = classification.multiAuthority || hasTopicDomainConflict
    ? undefined
    : topicLegacyDomains.length === 1
      ? topicLegacyDomains[0]
      : topicLegacyDomains.length === 0
        ? legacyPrimaryDomain
        : undefined;
  const authorities = [...new Set(classification.authorities as StatutoryAuthority[])];

  return {
    domain: targetDomain && targetDomain !== 'GENERAL' ? targetDomain : undefined,
    authorities: authorities.length > 0 ? authorities : undefined,
    topicIds: classification.topicIds
  };
}

function normalizeEvidenceText(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

const TOPIC_TERM_STOPWORDS = new Set(['a', 'an', 'and', 'of', 'the']);

function normalizeTopicTerm(text: string): string {
  return normalizeEvidenceText(text)
    .split(/\s+/)
    .filter(token => token && !TOPIC_TERM_STOPWORDS.has(token))
    .join(' ');
}

function containsTopicTerm(text: string, term: string): boolean {
  const normalizedText = normalizeTopicTerm(text);
  const normalizedTerm = normalizeTopicTerm(term);
  return Boolean(normalizedTerm && ` ${normalizedText} `.includes(` ${normalizedTerm} `));
}

function containsRequiredContentTermsInOneBlock(text: string, terms: string[]): boolean {
  if (terms.length === 0) return true;
  return text.split(/\n{2,}/).some(block => terms.every(term => containsTopicTerm(block, term)));
}

function isRelatedTopicRelevant(topic: MappedCoverageTopic, query: string): boolean {
  const q = normalizeEvidenceText(query);
  const phrases = [topic.title, ...(topic.aliases || []), ...topic.keywords]
    .map(normalizeEvidenceText)
    .filter(value => value.length > 3);
  if (phrases.some(phrase => q.includes(phrase))) return true;

  // Related-topic expansion is supplementary routing. Require a focused
  // topic pattern rather than a small token overlap: generic words such as
  // "control", "acquisition", or "interest" otherwise pull unrelated
  // standards into the source selection.
  return (topic.queryPatterns || []).some(pattern => {
    try {
      return new RegExp(pattern, 'i').test(query);
    } catch {
      return false;
    }
  });
}

function isSourceMapRelevantToQuery(pointer: SourceMapPointer, query: string): boolean {
  const title = normalizeEvidenceText(pointer.documentTitle);
  const asksAboutServices = /\bservices?\b/i.test(query);
  const asksAboutGoodsOrExports = /\b(?:goods?|exports?|exporting|shipments?)\b/i.test(query);
  const asksPaymentSpecificWht = /\b(?:interest|royalt(?:y|ies)|management fees?|service fees?|consultancy fees?)\b/i.test(query) &&
    /\b(?:wht|withholding tax)\b/i.test(query);
  if (title.includes('exporting of goods') && asksAboutServices && !asksAboutGoodsOrExports) return false;
  if (title.includes('providing international services') && asksAboutGoodsOrExports && !asksAboutServices) return false;
  if (title.includes('overview of withholding tax') && asksPaymentSpecificWht) return false;
  return true;
}

function irasCandidateDomainMismatch(query: string, topic: MappedCoverageTopic, candidateUrl: string): string | undefined {
  let approvedIrasUrl = false;
  try {
    const candidate = new URL(candidateUrl);
    approvedIrasUrl = candidate.protocol === 'https:' && isApprovedSingaporeSourceUrl(candidate.toString());
  } catch { /* an invalid URL is rejected by the surrounding URL/provenance gates */ }
  if (!approvedIrasUrl) return undefined;
  const routeArea = getIrasTaxRouteArea(candidateUrl);
  const pageIsIndividualIncomeTaxRoute = routeArea === 'INDIVIDUAL';
  const pageIsCorporateIncomeTaxRoute = routeArea === 'CORPORATE';
  const pageIsGstRoute = routeArea === 'GST';
  const pageIsWithholdingTaxRoute = routeArea === 'WITHHOLDING';
  const pageIsPropertyTaxRoute = routeArea === 'PROPERTY';
  const pageIsStampDutyRoute = routeArea === 'STAMP_DUTY';
  const queryExplicitlyConcernsWithholdingTax = /\b(?:withholding[-\s]+tax|wht|withhold(?:ing)? monies|payer)\b/i.test(query);
  if (isEmployeeBenefitTaxTopic(topic) && pageIsCorporateIncomeTaxRoute) {
    return 'The fetched IRAS page is in the corporate income-tax domain, which does not match employee benefit tax treatment.';
  }
  if (pageIsGstRoute && topic.domainId !== 'IRAS_GST') {
    return 'The fetched IRAS page is in the GST domain, which does not match the unresolved tax topic.';
  }
  if (topic.domainId === 'IRAS_CORPORATE_TAX' && pageIsIndividualIncomeTaxRoute) {
    return 'The fetched IRAS page is in the individual income-tax domain, which does not match the corporate-tax topic.';
  }
  if (topic.domainId === 'IRAS_INDIVIDUAL_TAX' && pageIsCorporateIncomeTaxRoute) {
    return 'The fetched IRAS page is in the corporate income-tax domain, which does not match the individual-tax topic.';
  }
  if (topic.domainId === 'IRAS_CORPORATE_TAX' && pageIsWithholdingTaxRoute && !queryExplicitlyConcernsWithholdingTax) {
    return 'The fetched IRAS page is in the withholding-tax domain, which does not match the corporate-income topic.';
  }
  if ((topic.domainId === 'IRAS_CORPORATE_TAX' || topic.domainId === 'IRAS_INDIVIDUAL_TAX') &&
      (pageIsPropertyTaxRoute || pageIsStampDutyRoute)) {
    return 'The fetched IRAS page is in a different tax domain from the unresolved income-tax topic.';
  }
  return undefined;
}

function candidateMatchesIrasPopulation(query: string, topic: MappedCoverageTopic, pageTitle: string, pageText: string, candidateUrl: string): boolean {
  const text = `${pageTitle}\n${pageText}`.toLowerCase();
  let path = '';
  try {
    const candidate = new URL(candidateUrl);
    if (candidate.protocol === 'https:' && isApprovedSingaporeSourceUrl(candidate.toString())) {
      path = decodeURIComponent(candidate.pathname).toLowerCase();
    }
  } catch { /* an invalid URL is rejected by the surrounding URL/provenance gates */ }
  const queryIsEmployee = /\b(?:employee|employment income|salary|wages|secondment|overseas posting)\b/i.test(query);
  const queryIsEmployer = /\b(?:employer|payroll|ir8a|ir21|withhold monies)\b/i.test(query);
  const queryIsNonResidentRecipient = /\bnon[ -]resident\b/i.test(query) && /\b(?:recipient|consultant|professional|royalt(?:y|ies)|interest payment|service fee)\b/i.test(query);
  const pageIsIndividualIncomeTaxRoute = /^\/taxes\/individual-income-tax(?:\/|$)/.test(path);
  const pageIsEmployerRoute = /\/employers(?:\/|$)/.test(path);
  const pageIsWithholdingTaxRoute = /^\/taxes\/withholding-tax(?:\/|$)/.test(path);
  const pageHasEmployeeContext = /\b(?:employee|employees|employment|employment income|salary|wages)\b/i.test(text);
  const pageHasIndividualContext = /\b(?:individual|personal income|individual income tax|tax resident|resident individual|taxpayer)\b/i.test(text) ||
    (pageIsIndividualIncomeTaxRoute && !pageIsEmployerRoute);
  const pageHasEmployerContext = /\b(?:employer|payroll|ir8a|ir21|employee)\b/i.test(text);
  const pageHasRecipientContext = /\b(?:non[ -]resident|consultant|professional|recipient|royalt(?:y|ies)|interest payment|service fee)\b/i.test(text);
  const pageTitleIsCorporate = /\b(?:companies receiving|corporate income tax|company tax|corporate tax|business income)\b/i.test(pageTitle);
  const pageIsCorporateTaxRoute = /^\/taxes\/corporate-income-tax(?:\/|$)/.test(path);
  const topicRequiresEmploymentPage = topic.id === 'iras-individual-overseas-employment' ||
    topic.id === 'iras-individual-foreign-employment-income';
  const queryExplicitlyConcernsWithholdingTax = /\b(?:withholding[-\s]+tax|wht|withhold(?:ing)? monies|payer)\b/i.test(query);
  // Individual residence and foreign-tax-credit guidance can apply to an
  // employment query without repeating employee wording on every page. Require
  // employment-specific page content only for the employment topics themselves.
  if (topic.domainId === 'IRAS_INDIVIDUAL_TAX' && queryIsEmployee && topicRequiresEmploymentPage &&
      (!pageHasEmployeeContext || pageIsEmployerRoute)) return false;
  if (topic.domainId === 'IRAS_INDIVIDUAL_TAX' && !queryIsEmployee && !pageHasIndividualContext) return false;
  if (topic.domainId === 'IRAS_INDIVIDUAL_TAX' && queryIsEmployer && !pageHasEmployerContext) return false;
  if (topic.domainId === 'IRAS_INDIVIDUAL_TAX' && !queryIsEmployer && pageIsEmployerRoute) return false;
  if (topic.domainId === 'IRAS_INDIVIDUAL_TAX' && pageIsCorporateTaxRoute) return false;
  if (topic.domainId === 'IRAS_INDIVIDUAL_TAX' && pageIsWithholdingTaxRoute && !queryExplicitlyConcernsWithholdingTax) return false;
  if (topic.domainId === 'IRAS_INDIVIDUAL_TAX' && pageTitleIsCorporate && !pageHasIndividualContext && !pageHasEmployeeContext) return false;
  if (topic.domainId === 'IRAS_EMPLOYER_TAX' && queryIsEmployer && !pageHasEmployerContext) return false;
  if (isEmployeeBenefitTaxTopic(topic) && !pageDiscussesEmployeeBenefitTaxTreatment(pageText)) return false;
  if (topic.domainId === 'IRAS_CORPORATE_TAX' && queryIsNonResidentRecipient && !pageHasRecipientContext) return false;
  return true;
}

function isLocalGstRateRecord(record: AuthoritativeSourceRecord): boolean {
  return record.authority === 'IRAS' &&
    record.domain === 'IRAS_GST' &&
    record.standardOrActCode === 'GSTA1993' &&
    /\bsection\s*16\b/i.test(record.paragraphOrSection) &&
    record.provenance === 'LOCAL_STATIC' &&
    record.lifecycleState === 'ACTIVE' &&
    (record.sourceStatus === 'VERIFIED' || record.sourceStatus === 'HISTORICAL') &&
    Boolean(record.validFrom);
}

/**
 * A cross-year invoice/payment question can require both sides of an explicit
 * GST rate boundary. Follow only a local statutory predecessor/successor link
 * when the query names the two adjacent validity years; never infer a rate or
 * add neighboring versions for a single-date/current-rate question.
 */
function getExplicitlyLinkedGstRateRecords(
  query: string,
  retrieved: AuthoritativeSourceRecord[],
  retriever: ISourceRetriever
): AuthoritativeSourceRecord[] {
  if (!/\b(?:gst|goods\s+and\s+services\s+tax)\b/i.test(query) ||
      !/\b(?:invoice|invoiced|payment|paid|time\s+of\s+supply)\b/i.test(query)) return [];

  const years = [...new Set((query.match(/\b20\d{2}\b/g) || []).map(Number))].sort((a, b) => a - b);
  if (years.length !== 2 || years[1] !== years[0] + 1) return [];
  const [earlierYear, laterYear] = years;
  const rateRecords = retrieved.filter(isLocalGstRateRecord);
  const additions = new Map<string, AuthoritativeSourceRecord>();

  for (const base of rateRecords) {
    const linkedIds = [base.supersededByRecordId, base.historicalPredecessorRecordId].filter((id): id is string => Boolean(id));
    for (const linkedId of linkedIds) {
      const linked = retriever.getSourceById(linkedId);
      if (!linked || !isLocalGstRateRecord(linked) || rateRecords.some(record => record.id === linked.id)) continue;

      const earlier = base.validTo && base.validTo.slice(0, 4) === String(earlierYear) ? base
        : linked.validTo && linked.validTo.slice(0, 4) === String(earlierYear) ? linked
          : undefined;
      const later = base.validFrom && base.validFrom.slice(0, 4) === String(laterYear) ? base
        : linked.validFrom && linked.validFrom.slice(0, 4) === String(laterYear) ? linked
          : undefined;
      const linkedBoundaryCrossesYears = Boolean(
        earlier?.validTo?.slice(0, 4) === String(earlierYear) &&
        later?.validFrom?.slice(0, 4) === String(laterYear) &&
        (earlier.supersededByRecordId === later.id || earlier.historicalPredecessorRecordId === later.id ||
          later.supersededByRecordId === earlier.id || later.historicalPredecessorRecordId === earlier.id)
      );
      if (linkedBoundaryCrossesYears) additions.set(linked.id, linked);
    }
  }

  return [...additions.values()];
}

function isAssociateToSubsidiaryTransitionQuestion(query: string): boolean {
  const hasAssociateContext = /\b(?:associate|equity[\s-]*accounted|previously held|existing investment)\b/i.test(query);
  const hasAdditionalAcquisition = /\b(?:acquir\w*|purchas\w*|additional|further|increas\w*)\b/i.test(query);
  const hasControlTransition = /\b(?:control|subsidiar\w*)\b/i.test(query);
  return hasAssociateContext && hasAdditionalAcquisition && hasControlTransition;
}

function getTopicStandardIdentifiers(topic: MappedCoverageTopic, pointer?: SourceMapPointer): string[] {
  const instruments = [pointer?.standardOrActCode, pointer?.documentTitle, topic.pageTitle, topic.actOrStandard]
    .filter((value): value is string => Boolean(value));
  const identifiers = new Set<string>();
  for (const instrument of instruments) {
    for (const match of instrument.matchAll(/\b(?:SFRS\s*\(\s*I\s*\)|IFRS|IAS)\s*\d+(?:\s*[-/]\s*\d+)?/gi)) {
      identifiers.add(match[0].replace(/\s+/g, ' ').trim());
    }
  }
  if (pointer?.standardOrActCode) identifiers.add(pointer.standardOrActCode);
  // An exact reviewed IRAS page title identifies the mapped guidance when its
  // article text does not spell out the full GST or Income Tax Act name.
  if (topic.domainId.startsWith('IRAS_') && pointer?.documentTitle) identifiers.add(pointer.documentTitle);
  return [...identifiers];
}

// CPF indexes use umbrella article titles rather than registry topic labels.
// These aliases rank discovery metadata and identify page titles; fetched text must still contain
// the original topic's specific content terms before it can become evidence.
const CPF_DISCOVERY_TITLE_HINTS: Readonly<Record<string, readonly string[]>> = {
  'cpf-ordinary-wages': ['What constitutes wages for CPF contributions', 'Do I need to pay CPF contributions for my foreign employee who has recently obtained Singapore Permanent Residence status?'],
  'cpf-additional-wages': ['What constitutes wages for CPF contributions', 'Do I need to pay CPF contributions for my foreign employee who has recently obtained Singapore Permanent Residence status?'],
  'cpf-bonus-backpay': ['What constitutes wages for CPF contributions', 'Do I need to pay CPF contributions for my foreign employee who has recently obtained Singapore Permanent Residence status?'],
  'cpf-employee-coverage': ['Who should receive CPF contributions', 'Do I need to pay CPF contributions for my foreign employee who has recently obtained Singapore Permanent Residence status?'],
  'cpf-notice-pay-leave-encashment': ['What constitutes wages for CPF contributions'],
  'cpf-allowances': ['What constitutes wages for CPF contributions'],
  'cpf_wage_ceiling': ['How much CPF contributions to pay'],
  'cpf_contribution_rates': ['How much CPF contributions to pay'],
  'cpf-pr-contribution-rates': ['How much CPF contributions to pay', 'Do I need to pay CPF contributions for my foreign employee who has recently obtained Singapore Permanent Residence status?'],
  'cpf-additional-wage-ceiling': ['How much CPF contributions to pay', 'Examples for computation of Additional Wage (AW) Ceiling'],
  'cpf-contribution-due-dates': ['Enforcement and penalties for non-compliance'],
  'cpf-cash-top-up-tax-relief': ['Top up to enjoy higher retirement payouts', 'Top up your MediSave savings']
};

const ACRA_DISCOVERY_TITLE_HINTS: Readonly<Record<string, readonly string[]>> = {
  'acra_annual-returns': ['Filing annual returns', 'Deadline & requirements for annual returns'],
  acra_financial_statements: ['Preparing financial statements', 'Financial reporting duties for directors'],
  acra_xbrl: ['Filing financial statements in XBRL format', 'Financial statements: Filing requirements & exemptions'],
  acra_small_company: ['Audit exemptions: Small company concept'],
  'acra_audit-requirements': ['Audit exemptions: Small company concept'],
  acra_directors: ['Company directors’ duties & key obligations'],
  'acra_share-allotments': ['Allotment of shares', 'Filing a return of allotment of shares'],
  'acra_company-secretary': ['Choosing company directors & other key officers'],
  acra_rorc: ['Register of registrable controllers'],
  'acra_nominee-arrangements': ['Registers of nominee directors and nominee shareholders'],
  'acra_accounting-records': ['Company directors’ duties & key obligations'],
  acra_record_retention: ['Company directors’ duties & key obligations']
};

const MOM_DISCOVERY_TITLE_HINTS: Readonly<Record<string, readonly string[]>> = {
  'mom-salary-payment': ['Paying salary']
};

function getTopicDiscoveryHints(topic: MappedCoverageTopic): string[] {
  return [...(topic.aliases || []), ...topic.keywords, ...(CPF_DISCOVERY_TITLE_HINTS[topic.id] || []),
    ...(ACRA_DISCOVERY_TITLE_HINTS[topic.id] || []), ...(MOM_DISCOVERY_TITLE_HINTS[topic.id] || [])];
}

function getTopicContentTerms(topic: MappedCoverageTopic): string[] {
  const allTerms = [...new Set([
    topic.title,
    ...(topic.aliases || []),
    ...topic.keywords,
    // CPF's enforcement article states the due date with this official wording.
    ...(topic.id === 'cpf-contribution-due-dates' ? ['due date for CPF contributions', 'late payment interest'] : []),
    // The member retirement article calls these cash top-ups without a CPF prefix.
    ...(topic.id === 'cpf-cash-top-up-tax-relief' ? ['cash top-up', 'cash top-ups'] : []),
    ...(topic.id === 'acra_annual-returns' ? ['annual returns', 'annual return'] : []),
    ...(topic.id === 'acra_xbrl' ? ['XBRL financial statements', 'Full XBRL', 'Simplified XBRL'] : []),
    ...(topic.id === 'acra_directors' ? ['directors duties', 'duties and obligations', 'company directors'] : []),
    ...(topic.id === 'acra_share-allotments' ? ['return of share allotment', 'return of allotment'] : []),
    ...(topic.requiredContentTerms || []),
    ...(topic.paragraphHints || []),
    ...(topic.sectionHints || [])
  ].filter(term => term.trim().length > 2))];
  // A generic one-word title such as "control" or "goodwill" is not enough
  // to validate a live overview for a specific subtopic. Require a focused
  // topic phrase whenever one is available.
  const focusedTerms = allTerms.filter(term => normalizeEvidenceText(term).split(/\s+/).filter(Boolean).length >= 2);
  // Authority-level scopes are built from the complete user query, not from
  // reviewed topic labels. Keep distinctive single query terms as well as
  // phrases so a valid official page is not rejected just because its wording
  // does not preserve the query's adjacent word order.
  if (topic.id.startsWith('iras-authority-query-')) return allTerms;
  return focusedTerms.length > 0 ? focusedTerms : allTerms;
}

interface LinkedOfficialCandidate {
  url: string;
  title?: string;
  discoverySourceUrl: string;
}

function rankRelevantOfficialPageLinks(
  links: readonly { href: string; text: string }[],
  parentUrl: string,
  topic: MappedCoverageTopic,
  query: string,
  approvedHosts: readonly string[]
): LinkedOfficialCandidate[] {
  let parent: URL;
  try { parent = new URL(parentUrl); } catch { return []; }
  if (parent.protocol !== 'https:' || !approvedHosts.includes(parent.hostname.toLowerCase())) return [];
  const stopWords = new Set(['iras', 'singapore', 'tax', 'taxes', 'income', 'individual', 'employee', 'employment', 'official', 'guidance', 'the', 'and', 'for', 'from', 'with', 'under', 'what', 'when', 'how']);
  const hints = [topic.title, ...(topic.aliases || []), ...topic.keywords, ...(topic.requiredContentTerms || [])];
  const hintWords = new Set(normalizeEvidenceText(`${hints.join(' ')} ${query}`).split(' ')
    .filter(word => word.length >= 4 && !stopWords.has(word)));
  const candidates = new Map<string, { title?: string; score: number }>();
  for (const link of links) {
    let candidate: URL;
    try { candidate = new URL(link.href, parent); } catch { continue; }
    if (candidate.protocol !== 'https:' || candidate.username || candidate.password ||
        !approvedHosts.includes(candidate.hostname.toLowerCase()) ||
        !isAcraCompanySourceUrlCompatible(topic.domainId, candidate.toString())) continue;
    candidate.hash = '';
    if (candidate.toString() === parent.toString()) continue;
    const searchable = normalizeEvidenceText(`${candidate.pathname} ${link.text}`);
    const phraseMatch = hints.some(hint => {
      const phrase = normalizeEvidenceText(hint);
      return phrase.split(' ').length >= 2 && phrase.length >= 9 && searchable.includes(phrase);
    });
    const overlap = [...hintWords].filter(word => searchable.split(' ').includes(word)).length;
    if (!phraseMatch && overlap < 2) continue;
    const score = (phraseMatch ? 100 : 0) + overlap;
    const url = candidate.toString();
    const current = candidates.get(url);
    if (!current || score > current.score) candidates.set(url, { title: link.text.trim() || undefined, score });
  }
  return [...candidates.entries()]
    .sort((a, b) => b[1].score - a[1].score || a[0].localeCompare(b[0]))
    .slice(0, 4)
    .map(([url, candidate]) => ({ url, title: candidate.title, discoverySourceUrl: parent.toString() }));
}

function candidateTitlePhrases(title: string | undefined): string[] {
  if (!title) return [];
  const stopwords = new Set(['iras', 'tax', 'the', 'and', 'for', 'from', 'my', 'want', 'know', 'to', 'on', 'of']);
  const words = normalizeEvidenceText(title).split(' ').filter(word => word && !stopwords.has(word));
  const phrases = new Set<string>();
  for (let index = 0; index < words.length; index++) {
    if (words[index + 1]) phrases.add(`${words[index]} ${words[index + 1]}`);
    if (words[index + 1] && words[index + 2]) phrases.add(`${words[index]} ${words[index + 1]} ${words[index + 2]}`);
  }
  return [...phrases].slice(-12);
}

function completeScopedRulePassage(
  pageText: string,
  topic: MappedCoverageTopic,
  subject: string | undefined,
  population: string | undefined,
  concepts: RequestedQuestionConcept[],
  maxChars: number
): string | undefined {
  if (!subject || population !== 'COMPANY' || topic.id !== 'iras-foreign-sourced-income' ||
      !concepts.some(concept => concept.id === 'foreign_dividend_receipt_tax_treatment')) return undefined;
  const conceptScope = concepts.filter(concept => concept.topicIds.includes(topic.id));
  const paragraphs = pageText.split(/\r?\n[\t ]*\r?\n+/).map(value => value.trim()).filter(Boolean);
  return paragraphs.find(paragraph => paragraph.length <= maxChars &&
    supportGeneralIrasRuleConcept({
      sourceText: paragraph,
      domainId: topic.domainId,
      topicIds: [topic.id],
      subject,
      population,
      concepts: conceptScope
    }) === true);
}

const IRAS_CONCEPT_PASSAGE_LIMIT_CHARS = 12_000;
const IRAS_CONCEPT_PASSAGE_MAX_BLOCKS = 256;
const IRAS_CONCEPT_PASSAGE_MAX_ANCHORS_PER_CONCEPT = 8;
const IRAS_CONCEPT_PASSAGE_MAX_WINDOW_CHECKS = 160;

function findExactSourceBlockSpan(sourceText: string, quote: string): { start: number; end: number } | undefined {
  const normalizeBlock = (value: string): string => value.normalize('NFC').replace(/\u00a0/g, ' ').trim();
  const sourceBlocks: Array<{ text: string; start: number; end: number }> = [];
  let searchFrom = 0;
  for (const rawBlock of sourceText.split(/\r?\n[\t ]*\r?\n+/)) {
    const text = rawBlock.trim();
    if (!text) continue;
    const start = sourceText.indexOf(text, searchFrom);
    if (start < 0) continue;
    sourceBlocks.push({ text: normalizeBlock(text), start, end: start + text.length });
    searchFrom = start + text.length;
  }
  const quoteBlocks = quote.split(/\r?\n[\t ]*\r?\n+/).map(normalizeBlock).filter(Boolean);
  if (quoteBlocks.length === 0) return undefined;
  const matches: Array<{ start: number; end: number }> = [];
  for (let start = 0; start + quoteBlocks.length <= sourceBlocks.length; start += 1) {
    if (quoteBlocks.every((block, offset) => sourceBlocks[start + offset].text === block)) {
      matches.push({ start: sourceBlocks[start].start, end: sourceBlocks[start + quoteBlocks.length - 1].end });
    }
  }
  return matches.length === 1 ? matches[0] : undefined;
}

const IRAS_CONCEPT_PASSAGE_PROFILES = new Map<string, {
  domainId: string;
  population: string;
  conceptIds: ReadonlySet<string>;
  anchorPhrases: ReadonlyMap<string, readonly string[]>;
}>([
  ['iras-corporate-tax-residency', {
    domainId: 'IRAS_CORPORATE_TAX', population: 'COMPANY',
    conceptIds: new Set(['company_tax_residency_rule', 'company_tax_residency_incorporation']),
    anchorPhrases: new Map([
      ['company_tax_residency_rule', ['control and management']],
      ['company_tax_residency_incorporation', ['place of incorporation']]
    ])
  }],
  ['iras-individual-cpf-cash-top-up-relief', {
    domainId: 'IRAS_INDIVIDUAL_TAX', population: 'INDIVIDUAL',
    conceptIds: new Set(['cpf_cash_top_up_relief', 'cpf_cash_top_up_relief_eligibility', 'cpf_cash_top_up_relief_limits']),
    anchorPhrases: new Map([
      ['cpf_cash_top_up_relief', ['cpf cash top-up relief is given to encourage']],
      ['cpf_cash_top_up_relief_eligibility', ['to qualify for the tax relief']],
      ['cpf_cash_top_up_relief_limits', ['individuals may continue to enjoy tax relief']]
    ])
  }],
  ['iras-gst-blocked-input-tax', {
    domainId: 'IRAS_GST', population: 'COMPANY',
    conceptIds: new Set(['gst_blocked_motor_car_input_tax', 'gst_motor_car_input_tax_exceptions']),
    anchorPhrases: new Map([
      ['gst_blocked_motor_car_input_tax', ['generally cannot claim']],
      ['gst_motor_car_input_tax_exceptions', ['motor car used by a third party']]
    ])
  }],
  ['iras-gst-motor-vehicles', {
    domainId: 'IRAS_GST', population: 'COMPANY',
    conceptIds: new Set(['gst_blocked_motor_car_input_tax', 'gst_motor_car_input_tax_exceptions']),
    anchorPhrases: new Map([
      ['gst_blocked_motor_car_input_tax', ['generally cannot claim']],
      ['gst_motor_car_input_tax_exceptions', ['motor car used by a third party']]
    ])
  }]
]);

/** Retain one exact contiguous source span that supports every requested concept in a known profile. */
export function completeScopedIrasConceptPassage(
  pageText: string,
  topic: MappedCoverageTopic,
  subject: string | undefined,
  population: string | undefined,
  concepts: RequestedQuestionConcept[],
  maxChars = IRAS_CONCEPT_PASSAGE_LIMIT_CHARS
): string | undefined {
  if (topic.id === 'iras-cit-eci') {
    if (topic.domainId !== 'IRAS_CORPORATE_TAX' || !subject || population !== 'COMPANY' ||
        !/\b(?:eci|estimated chargeable income)\b/i.test(subject) ||
        !/\b(?:filing|file|deadline|due|period)\b/i.test(subject)) return undefined;
    const filingDeadlineQuote = completeIrasEciFilingDeadlineQuote(pageText);
    return filingDeadlineQuote && filingDeadlineQuote.length <= maxChars ? filingDeadlineQuote : undefined;
  }
  const profile = IRAS_CONCEPT_PASSAGE_PROFILES.get(topic.id);
  if (!profile || topic.domainId !== profile.domainId || !subject || population !== profile.population) return undefined;
  const scopedConcepts = concepts.filter(item => item.topicIds.includes(topic.id));
  if (scopedConcepts.length === 0 || scopedConcepts.some(item => !profile.conceptIds.has(item.id))) return undefined;
  const requiredConcepts = scopedConcepts;

  const blocks: Array<{ start: number; end: number }> = [];
  let searchFrom = 0;
  for (const block of pageText.split(/\r?\n[\t ]*\r?\n+/)) {
    const text = block.trim();
    if (!text) continue;
    const start = pageText.indexOf(text, searchFrom);
    if (start < 0) continue;
    const end = start + text.length;
    blocks.push({ start, end });
    searchFrom = end;
  }
  if (blocks.length > IRAS_CONCEPT_PASSAGE_MAX_BLOCKS) return undefined;

  if (!requiredConcepts.every(concept => supportGeneralIrasRuleConcept({
    sourceText: pageText,
    domainId: topic.domainId,
    topicIds: [topic.id],
    subject,
    population,
    concepts: [concept]
  }) === true)) return undefined;

  if (topic.id === 'iras-individual-cpf-cash-top-up-relief') {
    const exactSupportingQuotes = [
      completeIrasCpfCashTopUpEligibilityQuote(pageText),
      ...completeIrasCpfCashTopUpLimitQuotes(pageText)
    ];
    if (exactSupportingQuotes.length !== 3 || exactSupportingQuotes.some(quote => !quote)) return undefined;
    const spans = exactSupportingQuotes.map(quote => findExactSourceBlockSpan(pageText, quote!));
    if (spans.some(span => !span)) return undefined;
    const tableQuoteSpan = spans[2]!;
    const markerMatches = [...pageText.matchAll(/\bto check your top[ -]?up limit\b/gi)];
    if (markerMatches.length !== 1) return undefined;
    const marker = markerMatches[0];
    const markerStart = marker.index;
    const markerEnd = markerStart + marker[0].length;
    const markerBlockIndex = blocks.findIndex(block => block.start <= markerStart && markerEnd <= block.end);
    if (markerBlockIndex < 0) return undefined;
    const markerBlock = blocks[markerBlockIndex];

    if (markerBlock.start >= tableQuoteSpan.end &&
        /^\s*to check your top[ -]?up limit\b/i.test(pageText.slice(markerBlock.start, markerBlock.end))) {
      // The page extractor may preserve the table end instruction as its own
      // paragraph. Keep that paragraph in the contiguous preferred passage.
      spans[2] = { ...tableQuoteSpan, end: markerBlock.end };
    } else {
      const tableBlocks = blocks
        .map((block, index) => ({ block, index }))
        .filter(({ block }) => block.start >= tableQuoteSpan.start && block.end <= tableQuoteSpan.end);
      const finalTableBlock = tableBlocks.at(-1);
      // Some extractors append the instruction to the final table row. Accept
      // it only when that exact quoted row is the final table block.
      if (markerStart < tableQuoteSpan.start || markerEnd > tableQuoteSpan.end ||
          finalTableBlock?.index !== markerBlockIndex) return undefined;
      // Validate the source as it existed at the boundary. This prevents a
      // marker in an otherwise complete final block from preceding conditions
      // or qualifications that occur later in that same block.
      if (completeIrasCpfCashTopUpLimitQuotes(pageText.slice(0, markerEnd)).length !== 2) return undefined;
    }
    const start = Math.min(...spans.map(span => span!.start));
    const end = Math.max(...spans.map(span => span!.end));
    if (end - start > maxChars) return undefined;
    const completePassage = pageText.slice(start, end);
    return requiredConcepts.every(concept => supportGeneralIrasRuleConcept({
      sourceText: completePassage,
      domainId: topic.domainId,
      topicIds: [topic.id],
      subject,
      population,
      concepts: [concept]
    }) === true) ? completePassage : undefined;
  }

  const conceptSpans: Array<{ start: number; end: number }> = [];
  let windowChecks = 0;
  for (const concept of requiredConcepts) {
    let bestSpan: { start: number; end: number } | undefined;
    let bestLength = Infinity;
    const anchors = profile.anchorPhrases.get(concept.id) || [];
    const matchingBlocks = blocks.map((block, index) => ({ block, index }))
      .filter(({ block }) => anchors.some(anchor => pageText.slice(block.start, block.end).toLowerCase().includes(anchor)));
    if (matchingBlocks.length === 0 || matchingBlocks.length > IRAS_CONCEPT_PASSAGE_MAX_ANCHORS_PER_CONCEPT) return undefined;
    for (const { index: anchorIndex } of matchingBlocks) {
      for (const start of [...new Set([Math.max(0, anchorIndex - 1), anchorIndex])]) {
        for (let end = start; end < blocks.length; end += 1) {
        const candidate = pageText.slice(blocks[start].start, blocks[end].end);
          if (candidate.length > maxChars || candidate.length >= bestLength) break;
          windowChecks += 1;
          if (windowChecks > IRAS_CONCEPT_PASSAGE_MAX_WINDOW_CHECKS) return undefined;
        if (supportGeneralIrasRuleConcept({
          sourceText: candidate,
          domainId: topic.domainId,
          topicIds: [topic.id],
          subject,
          population,
          concepts: [concept]
        }) === true) {
            bestLength = candidate.length;
            bestSpan = { start: blocks[start].start, end: blocks[end].end };
          break;
        }
      }
      }
    }
    if (!bestSpan) return undefined;
    conceptSpans.push(bestSpan);
  }
  const start = Math.min(...conceptSpans.map(span => span.start));
  const end = Math.max(...conceptSpans.map(span => span.end));
  if (end - start > maxChars) return undefined;
  const completePassage = pageText.slice(start, end);
  return requiredConcepts.every(concept => supportGeneralIrasRuleConcept({
    sourceText: completePassage,
    domainId: topic.domainId,
    topicIds: [topic.id],
    subject,
    population,
    concepts: [concept]
  }) === true) ? completePassage : undefined;
}

export function selectRelevantFetchedText(pageText: string, terms: string[], maxChars = 5_000, query = '', preferredPassages: string[] = []): string {
  const text = pageText.trim();
  if (text.length <= maxChars) return text;
  const pageBlocks = splitEvidenceTextBlocks(text);
  const visibleLists: Array<{
    start: number;
    end: number;
    contextStart?: number;
    complete: ReturnType<typeof completeVisibleEvidenceListSpan>;
    quote: string;
    contextQuote?: string;
  }> = [];
  for (let index = 0; index < pageBlocks.length;) {
    const span = visibleEvidenceListSpan(pageBlocks, index);
    if (!span) {
      index += 1;
      continue;
    }
    visibleLists.push({
      start: span.startIndex,
      end: span.endIndex,
      contextStart: span.contextStartIndex,
      complete: completeVisibleEvidenceListSpan(pageBlocks, index),
      quote: span.quote,
      contextQuote: span.contextQuote
    });
    // Nested list introductions can also look like list items to an enclosing
    // bullet list. Keep only the maximal source span so its children cannot be
    // selected separately if the complete parent does not fit.
    index = span.endIndex + 1;
  }
  let preferred = '';
  let preferredStart = -1;
  let preferredEnd = -1;
  for (const passage of preferredPassages) {
    const candidate = passage.trim();
    if (!candidate || candidate.length > maxChars) continue;
    const blocks = splitEvidenceTextBlocks(candidate);
    const start = pageBlocks.findIndex((_, index) =>
      pageBlocks.slice(index, index + blocks.length).join('\n\n') === blocks.join('\n\n'));
    if (start < 0) continue;
    const end = start + blocks.length - 1;
    const overlapsList = visibleLists.some(list => start <= list.end && end >= list.start);
    const preservesLists = visibleLists.every(list => start > list.end || end < list.start ||
      Boolean(list.complete && start <= (list.contextStart ?? list.start) && end >= list.end));
    if (overlapsList && !preservesLists) continue;
    preferred = candidate;
    preferredStart = start;
    preferredEnd = end;
    break;
  }

  const sentences: Array<{ text: string; paragraphIndex: number }> = [];
  for (let index = 0; index < pageBlocks.length; index += 1) {
    const block = pageBlocks[index];
    for (const part of block.split(/((?<=[.!?])\s+|\n+)/)) {
      const sentence = part.trim();
      if (sentence) sentences.push({ text: sentence, paragraphIndex: index });
    }
  }
  const sentenceRanges = new Map<number, { start: number; end: number }>();
  sentences.forEach((sentence, index) => {
    const range = sentenceRanges.get(sentence.paragraphIndex);
    if (range) range.end = index;
    else sentenceRanges.set(sentence.paragraphIndex, { start: index, end: index });
  });
  type SelectionUnit = {
    id: number;
    startIndex: number;
    endIndex: number;
    startParagraph: number;
    endParagraph: number;
    text: string;
    atomic: boolean;
    contextParagraph?: number;
    topicMatches: number;
    queryMatches: number;
  };
  const normalizedTerms = terms.map(normalizeTopicTerm).filter(term => term.length > 2);
  const genericTerms = new Set(['the', 'and', 'for', 'can', 'with', 'from', 'what', 'which', 'under', 'this', 'that', 'are', 'our', 'claim', 'claimed', 'tax', 'gst', 'input', 'company', 'singapore']);
  const queryTerms = [...new Set(normalizeTopicTerm(query).split(/\s+/).filter(term => term.length >= 3 && !genericTerms.has(term)))];
  const units: SelectionUnit[] = [];
  const consumedParagraphs = new Set<number>();
  for (const list of visibleLists) {
    for (let paragraph = list.start; paragraph <= list.end; paragraph += 1) consumedParagraphs.add(paragraph);
    if (!list.complete) continue;
    const textStart = list.contextStart ?? list.start;
    const first = sentenceRanges.get(textStart);
    const last = sentenceRanges.get(list.end);
    if (!first || !last) continue;
    const listText = list.contextQuote || list.quote;
    units.push({
      id: units.length,
      startIndex: first.start,
      endIndex: last.end,
      startParagraph: textStart,
      endParagraph: list.end,
      text: listText,
      atomic: true,
      contextParagraph: list.contextStart,
      topicMatches: normalizedTerms.reduce((score, term) => score + (containsTopicTerm(listText, term) ? 1 : 0), 0),
      queryMatches: queryTerms.reduce((score, term) => score + (containsTopicTerm(listText, term) ? 1 : 0), 0)
    });
  }
  sentences.forEach((sentence, index) => {
    if (consumedParagraphs.has(sentence.paragraphIndex)) return;
    units.push({
      id: units.length,
      startIndex: index,
      endIndex: index,
      startParagraph: sentence.paragraphIndex,
      endParagraph: sentence.paragraphIndex,
      text: sentence.text,
      atomic: false,
      topicMatches: normalizedTerms.reduce((score, term) => score + (containsTopicTerm(sentence.text, term) ? 1 : 0), 0),
      queryMatches: queryTerms.reduce((score, term) => score + (containsTopicTerm(sentence.text, term) ? 1 : 0), 0)
    });
  });
  units.sort((a, b) => a.startIndex - b.startIndex);
  units.forEach((unit, index) => { unit.id = index; });
  const matches = units.filter(item => item.topicMatches > 0 || item.queryMatches > 0)
    // Keep at least one exact topic phrase in the excerpt even when generic
    // query terms occur more often elsewhere on a long page.
    .sort((a, b) => b.topicMatches - a.topicMatches || b.queryMatches - a.queryMatches || a.startIndex - b.startIndex);
  const prefixLength = preferred ? preferred.length + 2 : 0;
  const chosen = new Map<number, SelectionUnit>();
  const isCoveredByPreferred = (unit: SelectionUnit): boolean => Boolean(unit.atomic && preferred &&
    preferredStart <= unit.startParagraph && preferredEnd >= unit.endParagraph);
  const renderChosen = (segments: Map<number, SelectionUnit>): string => {
    let output = '';
    let previous: SelectionUnit | undefined;
    const atomicContextParagraphs = new Set([...segments.values()]
      .filter(unit => unit.atomic && unit.contextParagraph !== undefined)
      .map(unit => unit.contextParagraph));
    for (const unit of [...segments.values()]
      .filter(unit => unit.atomic || !atomicContextParagraphs.has(unit.startParagraph))
      .sort((a, b) => a.startIndex - b.startIndex)) {
      const separator = !output ? '' : previous && !unit.atomic && !previous.atomic &&
        unit.startIndex === previous.endIndex + 1 && unit.startParagraph === previous.endParagraph ? ' ' : '\n\n';
      output += separator + unit.text;
      previous = unit;
    }
    return output;
  };
  for (const match of matches) {
    const matchIndex = units.findIndex(unit => unit.id === match.id);
    for (const index of [matchIndex, matchIndex - 1, matchIndex + 1]) {
      const unit = units[index];
      if (!unit || chosen.has(unit.id) || isCoveredByPreferred(unit)) continue;
      const proposed = new Map(chosen);
      proposed.set(unit.id, unit);
      if (prefixLength + renderChosen(proposed).length <= maxChars) chosen.set(unit.id, unit);
    }
  }
  const relevant = renderChosen(chosen);
  return preferred ? preferred + (relevant ? '\n\n' + relevant : '') : relevant;
}
function approvedHostsForTopic(topic: MappedCoverageTopic): string[] {
  if (topic.domainId === 'ACCOUNTING_SFRS') return [...APPROVED_ACCOUNTING_DISCOVERY_HOSTS];
  if (topic.domainId.startsWith('IRAS_')) return [...APPROVED_IRAS_DISCOVERY_HOSTS];
  // Keep discovery scoped: ACRA routes only company guidance, while its accounting and VCC topics retain their own sources.
  const provider = discoveryProviderForTopic(topic);
  return provider ? [...provider.approvedHosts] : [];
}

function discoveryProviderForTopic(topic: MappedCoverageTopic) {
  // ACRA also publishes accounting standards; preserve their existing ASC/IFRS routes.
  if (topic.authorities[0] === 'ACRA' && topic.domainId !== 'ACRA_COMPANIES') return undefined;
  return getOfficialSourceDiscoveryProviderConfig(topic.authorities[0]);
}

function discoveryHostsForTopic(topic: MappedCoverageTopic): string[] {
  const providerConfig = discoveryProviderForTopic(topic);
  if (providerConfig) return [...providerConfig.approvedHosts];
  return approvedHostsForTopic(topic);
}

function isExactMomPayingSalaryUrl(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === 'www.mom.gov.sg' && !url.username && !url.password && !url.port &&
      !url.search && !url.hash && url.pathname.replace(/\/$/, '') === '/employment-practices/salary/paying-salary';
  } catch {
    return false;
  }
}

function isApprovedDiscoveryCandidateUrl(candidateUrl: string, approvedHosts: readonly string[]): boolean {
  try {
    const parsed = new URL(candidateUrl);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password && approvedHosts.includes(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function cloneOfficialSourceDiscoveryRequest(request: OfficialSourceDiscoveryRequest): OfficialSourceDiscoveryRequest {
  return {
    ...request,
    approvedHosts: [...request.approvedHosts],
    topicHints: request.topicHints ? [...request.topicHints] : undefined,
    expectedTitles: request.expectedTitles ? [...request.expectedTitles] : undefined,
    declaredSourceUrls: request.declaredSourceUrls ? [...request.declaredSourceUrls] : undefined,
    sitemapUrls: request.sitemapUrls ? [...request.sitemapUrls] : undefined,
    preferredHosts: request.preferredHosts ? [...request.preferredHosts] : undefined
  };
}

const UNRESOLVED_RELATIVE_HISTORICAL_PERIOD = /\b(?:last|previous|prior|preceding)[\s-]+(?:(?:calendar|financial|basis|tax|assessment)\s+)*(?:year|ya|period)\b|\b(?:year|ya|period)\s+before\s+last\b|\b(?:one|two|three|\d+)\s+years?\s+ago\b|\b(?:old(?:er)?|previous|former|superseded)\s+(?:(?:corporate|income|withholding|wht|tax|gst)\s+){0,3}rates?\b|\b(?:historical|historic)\s+(?:(?:corporate|income|withholding|wht|tax|gst)\s+){0,3}rates?\b|\bprior to (?:the )?(?:(?:ya|year of assessment)\s*)?20\d{2}\b/i;
const MOM_MAS_HISTORICAL_MODIFIERS = new Set(['old', 'older', 'previous', 'prior', 'preceding', 'former', 'superseded', 'historical', 'historic']);
const MOM_MAS_NORMATIVE_RULE_TERMS = new Set([
  'act', 'acts', 'code', 'codes', 'condition', 'conditions', 'criterion', 'criteria', 'ceiling', 'ceilings',
  'directive', 'directives', 'duty', 'duties', 'eligibility', 'entitlement', 'entitlements', 'guidance',
  'guideline', 'guidelines', 'law', 'laws', 'legislation', 'limit', 'limits', 'notice', 'notices',
  'obligation', 'obligations', 'policy', 'policies', 'provision', 'provisions', 'rate', 'rates',
  'regulation', 'regulations', 'requirement', 'requirements', 'rule', 'rules', 'standard', 'standards',
  'threshold', 'thresholds', 'version'
]);
const MOM_MAS_HISTORICAL_CONNECTORS = new Set([
  'a', 'an', 'and', 'about', 'for', 'in', 'of', 'on', 'the', 'to', 'under', 'with',
  'her', 'his', 'its', 'my', 'our', 'their', 'your', 's'
]);
const HISTORICAL_PERSON_OR_EMPLOYER_FACTS = new Set([
  'business', 'businesses', 'company', 'companies', 'employee', 'employees', 'employer', 'employers',
  'individual', 'individuals', 'job', 'jobs', 'person', 'people', 'staff', 'worker', 'workers'
]);

function normalizeHistoricalRuleToken(token: string): string {
  // MOM/MAS topic labels use both UK and US licence spellings, while queries
  // commonly use the related word “licensing”. Treat those registry terms as
  // one bounded topic token without broad stemming of unrelated words.
  return /^(?:licen[cs](?:e|es|ed|ing))$/.test(token) ? 'licens' : token;
}

function isUndatedHistoricalMomMasRuleRequest(topic: MappedCoverageTopic, query: string): boolean {
  const authorityLabels = topic.authorities.flatMap(authority => authority === 'MOM'
    ? ['MOM', 'Ministry of Manpower']
    : authority === 'MAS' ? ['MAS', 'Monetary Authority of Singapore'] : [authority]);
  const topicWords = new Set([
    ...getTopicContentTerms(topic), topic.title, ...authorityLabels
  ].flatMap(term => normalizeEvidenceText(term).split(/\s+/).filter(Boolean).map(normalizeHistoricalRuleToken)));
  const queryWords = normalizeEvidenceText(query).split(/\s+/).filter(Boolean);

  for (let modifierIndex = 0; modifierIndex < queryWords.length; modifierIndex += 1) {
    if (!MOM_MAS_HISTORICAL_MODIFIERS.has(queryWords[modifierIndex])) continue;

    // An adjective describing a person, job, or organization is a factual
    // descriptor, not a request for a superseded statutory requirement.
    let firstDescribedWord = modifierIndex + 1;
    while (firstDescribedWord < queryWords.length && MOM_MAS_HISTORICAL_CONNECTORS.has(queryWords[firstDescribedWord])) {
      firstDescribedWord += 1;
    }
    if (HISTORICAL_PERSON_OR_EMPLOYER_FACTS.has(queryWords[firstDescribedWord])) continue;

    const lastCandidateIndex = Math.min(queryWords.length - 1, modifierIndex + 9);
    for (let ruleIndex = modifierIndex + 1; ruleIndex <= lastCandidateIndex; ruleIndex += 1) {
      if (!MOM_MAS_NORMATIVE_RULE_TERMS.has(queryWords[ruleIndex])) continue;
      const interveningWords = queryWords.slice(modifierIndex + 1, ruleIndex);
      if (interveningWords.every(word => topicWords.has(normalizeHistoricalRuleToken(word)) || MOM_MAS_HISTORICAL_CONNECTORS.has(word))) {
        return true;
      }
    }
  }
  return false;
}

/** Present-day statutory guidance cannot establish a prior period without reviewed validity dates. */
function hasVerifiedHistoricalStatutoryScope(
  topic: MappedCoverageTopic,
  pointer: SourceMapPointer | undefined,
  targetDate: string | undefined,
  targetIsHistorical: boolean,
  query: string
): boolean {
  if (!discoveryProviderForTopic(topic)) return true;
  if (isUndatedHistoricalStatutoryRequest(topic, query)) return false;
  if (!targetIsHistorical || !targetDate) return true;
  return Boolean(pointer?.validFrom && pointer.validTo && targetDate >= pointer.validFrom && targetDate <= pointer.validTo);
}

function isUndatedHistoricalStatutoryRequest(topic: MappedCoverageTopic, query: string): boolean {
  // A current nil-return rule refers to the preceding reporting year as a
  // condition. That period is not itself a request for superseded guidance.
  if (topic.id === 'mas-regulatory-reporting' && topic.domainId.startsWith('MAS_') &&
      /\b(?:vcfm|venture capital fund manager)\b/i.test(query) && /\bnil return\b/i.test(query) &&
      /\b(?:if|where)\b[^?]{0,140}\b(?:no misconduct|not submitted any misconduct)\b[^?]{0,100}\b(?:preceding|previous|last) calendar year\b/i.test(query) &&
      !/\b(?:19|20)\d{2}\b|\b(?:historical|historic|former|superseded|as of|before|old rules?)\b|\bwhat (?:was|were)\b/i.test(query)) return false;
  const momOrMasHistoricalRule = (topic.domainId.startsWith('MOM_') || topic.domainId.startsWith('MAS_')) &&
    isUndatedHistoricalMomMasRuleRequest(topic, query);
  if (!UNRESOLVED_RELATIVE_HISTORICAL_PERIOD.test(query) &&
      !(topic.domainId.startsWith('CPF_') && /\b(?:historical|historic|old|previous|former|superseded)\s+(?:cpf\s+)?(?:contribution\s+|wage\s+)?(?:rates?|ceilings?|rules?)\b/i.test(query)) &&
      !(topic.domainId === 'ACRA_COMPANIES' && /\b(?:historical|historic|old|older|previous|former|superseded)\b(?:[\s-]+[a-z]+){0,6}[\s-]+(?:rules?|requirements?|deadlines?|exemptions?|filings?|obligations?)\b/i.test(query)) &&
      !momOrMasHistoricalRule) return false;
  // “Prior-year losses” identifies the vintage of a loss balance, not a
  // request for a superseded rule. Current carry-forward guidance may be
  // retrieved, while eligibility still waits on the YA and continuity facts.
  const lossCarryForwardTopic = topic.id === 'iras-cit-loss-carry-forward' || topic.id === 'iras-substantial-shareholding-test';
  const describesPriorYearLosses = /\b(?:prior|previous|preceding|last)[\s-]+(?:financial\s+|basis\s+|tax\s+)?(?:year|ya)\s+(?:trade\s+)?losses?\b|\b(?:trade\s+)?losses?\b[\s\S]{0,80}\b(?:from|of)\s+(?:the\s+)?(?:prior|previous|preceding|last)[\s-]+(?:financial\s+|basis\s+|tax\s+)?(?:year|ya)\b/i.test(query);
  return !(lossCarryForwardTopic && describesPriorYearLosses);
}

function makeLiveCandidateEvidence(
  topic: MappedCoverageTopic,
  pointer: SourceMapPointer | undefined,
  pageTitle: string,
  url: string,
  excerpt: string,
  contentHash: string | undefined,
  retrievedAt: string
): AuthoritativeSourceRecord {
  const currentDate = new Date().toISOString().slice(0, 10);
  const host = new URL(url).hostname.toLowerCase();
  const discoveredPublisher = host === 'ifrs.org' || host === 'www.ifrs.org'
    ? 'IFRS Foundation'
    : host === 'iras.gov.sg' || host === 'www.iras.gov.sg'
      ? 'Inland Revenue Authority of Singapore (IRAS)'
      : host === 'sso.agc.gov.sg'
        ? 'Singapore Statutes Online / AGC'
    : host === 'asc.acra.gov.sg'
      ? 'Accounting Standards Committee / ACRA'
      : host === 'acra.gov.sg' || host === 'www.acra.gov.sg'
        ? 'ACRA'
        : host === 'cpf.gov.sg' || host === 'www.cpf.gov.sg'
          ? 'Central Provident Fund Board (CPF Board)'
          : host === 'mom.gov.sg' || host === 'www.mom.gov.sg'
            ? 'Ministry of Manpower (MOM)'
            : host === 'mas.gov.sg' || host === 'www.mas.gov.sg'
              ? 'Monetary Authority of Singapore (MAS)'
              : 'Official source';
  const record = {
    id: `LIVE_TOPIC_${topic.id}_${contentHash?.slice(0, 12) || Date.now()}`,
    authority: (pointer?.authority || topic.authorities[0] || 'ACRA') as StatutoryAuthority,
    // The final URL may belong to a different approved publisher than the
    // mapped pointer. Keep the framework authority in `authority`, and use the
    // final page publisher for names presented to the answer/citation paths.
    authorityName: discoveredPublisher,
    // A verified redirect can cross approved first-party hosts. Attribute the
    // citation to the publisher of the final fetched URL, never the original
    // source-map pointer's host.
    sourcePublisher: discoveredPublisher,
    legalOrStandardInstrument: pointer?.legalOrStandardInstrument || topic.actOrStandard || topic.title,
    documentTitle: pageTitle,
    standardOrActCode: pointer?.standardOrActCode || topic.actOrStandard || topic.title,
    paragraphOrSection: topic.paragraphHints?.[0] || topic.sectionHints?.[0] || topic.title,
    sourceText: excerpt,
    principleSummary: topic.shortDescription || topic.title,
    effectiveDate: pointer
      ? pointer.effectiveDate || pointer.validFrom
      : topic.effectiveFrom,
    validFrom: pointer ? pointer.validFrom : topic.effectiveFrom,
    validTo: pointer ? pointer.validTo : topic.effectiveTo,
    officialSourceUrl: url,
    domain: (pointer?.domain || topic.legacyDomains[0] || 'ACCOUNTING_SFRS') as QueryDomain,
    jurisdiction: 'Singapore',
    // A discovered record is associated only with topics whose own page and
    // excerpt checks passed. Registry keywords remain routing metadata.
    tags: [topic.id, ...(topic.mappedTopicIds || [])],
    sourceStatus: 'NEEDS_REVIEW' as const,
    sourceType: 'OFFICIAL_GUIDANCE' as const,
    evidenceTier: 'OFFICIAL_GUIDANCE' as const,
    isVerbatimText: false,
    lastVerifiedDate: currentDate,
    provenance: 'LIVE_EXTERNAL' as const,
    canonicalSourceUrl: url,
    sourceAuthority: host === 'sso.agc.gov.sg' ? 'AGC' : topic.domainId.startsWith('IRAS_') ? 'IRAS' :
      topic.domainId.startsWith('CPF_') ? 'CPF' : topic.domainId.startsWith('MOM_') ? 'MOM' :
      topic.domainId.startsWith('MAS_') ? 'MAS' : 'ACRA',
    retrievedAt,
    verificationMethod: 'LIVE_OFFICIAL_TOPIC_VERIFIED',
    extractionStatus: 'PARTIAL' as const,
    documentHash: contentHash,
    contentHash,
    lifecycleState: 'CANDIDATE' as const,
    recordRole: 'DISCOVERED_EVIDENCE' as const,
    groundingEligible: true,
    urlVerificationStatus: 'VERIFIED' as const,
    urlVerifiedDate: currentDate,
    sourceLocator: { heading: pageTitle, document: pageTitle, sourceType: 'HTML' as const }
  } as unknown as AuthoritativeSourceRecord;
  return record;
}

/**
 * Resolves partial/missing coverage through verified source-map pointers, then
 * optionally through a trusted official-domain discovery adapter. It never
 * registers or promotes fetched records: successful fetches remain CANDIDATE.
 */
export async function resolveMappedOfficialSourceFallback(
  topicIds: readonly string[],
  query: string,
  retriever: ISourceRetriever,
  options: MappedFallbackOptions = {}
): Promise<{ records: AuthoritativeSourceRecord[]; trace: SourceMapFallbackTrace; provisionalTopics: MappedCoverageTopic[]; documentContexts?: AuthorityAdmittedDocumentContext[] }> {
  throwIfRequestAborted(options.signal);
  const webRetriever = options.webRetriever || defaultControlledWebRetriever;
  const pageRequests = options.officialPageRequests || new Map<string, Promise<ControlledFetchResult>>();
  const fetchOptions = options.fetchOptions;
  const fetchPage = (url: string, mode: 'text' | 'document' = 'text'): Promise<ControlledFetchResult> => {
    const key = `${mode}:${url}`;
    let pending = pageRequests.get(key);
    if (!pending) {
      pending = mode === 'document' ? webRetriever.fetchOfficialDocument(url, fetchOptions)
        : webRetriever.fetchOfficialSource(url, fetchOptions);
      pageRequests.set(key, pending);
    }
    return pending;
  };
  const discoveryFetchOptions = options.discoveryFetch
    ? { ...fetchOptions, customFetch: options.discoveryFetch } : fetchOptions;
  const discoveryAdapter = options.discoveryAdapter || getDefaultDiscoveryAdapter(webRetriever, discoveryFetchOptions);
  const scopedTopicIds = options.evidenceScope
    ? topicIds.filter(id => options.evidenceScope!.topicIds.includes(id))
    : topicIds;
  const expectedSourceDomains = options.evidenceScope?.domain === 'IRAS_EMPLOYMENT_BENEFITS' ||
      options.evidenceScope?.domain === 'IRAS_EMPLOYER_REPORTING'
    ? new Set(['IRAS_EMPLOYER_TAX'])
    : options.evidenceScope?.domain && options.evidenceScope.domain.startsWith('IRAS_')
      ? new Set([options.evidenceScope.context.domainId])
      : undefined;
  const directTopics = getCoverageTopicsByIds(scopedTopicIds)
    .filter(topic => topicMatchesEvidenceScope(topic, options.evidenceScope))
    .filter(topic => !expectedSourceDomains || expectedSourceDomains.has(topic.domainId))
    .map(topic => topic as MappedCoverageTopic);
  const expandedTopics = new Map(directTopics.map(topic => [topic.id, topic]));
  for (const directTopic of directTopics) {
    for (const relatedId of directTopic.relatedTopicIds || []) {
      const related = getCoverageTopicsByIds([relatedId])[0] as MappedCoverageTopic | undefined;
      if (related && topicMatchesEvidenceScope(related, options.evidenceScope) && isRelatedTopicRelevant(related, query)) expandedTopics.set(related.id, related);
    }
  }
  if (!options.evidenceScope && isAssociateToSubsidiaryTransitionQuestion(query)) {
    // Cross-standard transition routing is deliberately gated on all three
    // signals: an associate/equity-accounted holding, a further acquisition,
    // and control/subsidiary wording. Resolve the IDs through the coverage
    // registry so source IDs remain explicit data, never URL-derived guesses.
    for (const transitionTopicId of [
      'sfrsi-associate-to-subsidiary',
      'sfrsi128-to-subsidiary',
      'sfrsi3-step-acquisition',
      'sfrsi10-acquisition-control-date'
    ]) {
      const transitionTopic = getCoverageTopicsByIds([transitionTopicId])[0] as MappedCoverageTopic | undefined;
      if (transitionTopic) expandedTopics.set(transitionTopic.id, transitionTopic);
    }
  }

  const referenceDate = options.referenceDate || TargetDateResolver.CURRENT_SYSTEM_DATE;
  const targetDateResolution = defaultTargetDateResolver.resolveAuthorityEvidenceDate(query, referenceDate);
  const targetDate = targetDateResolution.targetDate;
  // For an undated request, bind supplemental same-document context to the
  // request's evidence-as-of date without inventing a transaction/effective date.
  const documentContextDate = targetDate || referenceDate;
  const currentSingaporeYear = referenceDate.slice(0, 4);
  const currentYearYaProxy = targetDateResolution.source === 'INFERRED' &&
    /\b(?:ya|year of assessment)\s*20\d{2}\b/i.test(targetDateResolution.rawMatchedText || '') &&
    targetDate?.slice(0, 4) === currentSingaporeYear;
  const targetIsHistorical = targetDateResolution.isHistorical === true && !currentYearYaProxy;
  const registeredIrasTopics = [...expandedTopics.values()].filter(topic => topic.domainId.startsWith('IRAS_'));
  const historicalIrasScopeRequested = targetIsHistorical || registeredIrasTopics.some(topic =>
    topic.status === 'HISTORICAL' || isUndatedHistoricalStatutoryRequest(topic, query)
  ) || (registeredIrasTopics.length === 0 && targetDateResolution.dateRole !== 'CURRENT_WORKFLOW_FACT' &&
    UNRESOLVED_RELATIVE_HISTORICAL_PERIOD.test(query));

  // Determine historical scope before constructing a provisional topic. An
  // unmatched historical question cannot use a query-only context to bypass
  // the period-vetted source-map requirement.
  const authorityFallbackPermitted = options.authorityLevelDiscovery === true &&
    !options.localEvidenceAdequate && !historicalIrasScopeRequested;
  const scopedAuthorityTopic = authorityFallbackPermitted && options.allowTransientAuthorityIssueDiscovery === true && options.evidenceScope
    ? provisionalAuthorityIssueTopic(options.evidenceScope) : undefined;
  const topicsRequiringFallback = [...expandedTopics.values()].filter(topic => topic.status !== 'HISTORICAL');
  const semanticIrasContext = options.evidenceScope ? {
    domainId: options.evidenceScope.context.domainId,
    population: options.evidenceScope.context.population,
    primarySubject: options.evidenceScope.context.primarySubject,
    concepts: options.evidenceScope.context.concepts,
    requestedConcepts: options.evidenceScope.requestedConcepts,
    mappedTopicIds: options.evidenceScope.topicIds,
    requestedOperation: options.evidenceScope.context.requestedOperation
  } : getSemanticIrasDiscoveryContext(options.questionUnderstanding, query);
  const scopedEvidenceRuleInput = {
    ...(options.evidenceScope?.context.primarySubject.trim()
      ? { scopedSubject: options.evidenceScope.context.primarySubject }
      : semanticIrasContext?.primarySubject?.trim() ? { scopedSubject: semanticIrasContext.primarySubject } : {}),
    ...(options.evidenceScope?.context.population
      ? { scopedPopulation: options.evidenceScope.context.population }
      : semanticIrasContext?.population ? { scopedPopulation: semanticIrasContext.population } : {})
  };
  const requestedConcepts = options.evidenceScope?.requestedConcepts ||
    semanticIrasContext?.requestedConcepts || getRequestedQuestionConcepts(query, options.questionUnderstanding);
  const scopedDiscoveryQuery = options.evidenceScope && options.evidenceScope.authority !== 'IRAS'
    ? [options.evidenceScope.context.primarySubject, ...options.evidenceScope.context.concepts,
      ...options.evidenceScope.requestedConcepts.flatMap(concept => [concept.label, ...concept.terms]),
      options.evidenceScope.context.population].filter(Boolean).join(' ')
    : options.semanticDiscoveryQuery || query;
  const authorityDiscoveryTopics = authorityFallbackPermitted &&
      (!options.evidenceScope || options.evidenceScope.authority === 'IRAS')
    ? provisionalIrasConceptTopics(query, semanticIrasContext, requestedConcepts)
    : [];
  const provisionalTopics: MappedCoverageTopic[] = [...authorityDiscoveryTopics];

  if (topicsRequiringFallback.length === 0 && authorityDiscoveryTopics.length === 0 && !scopedAuthorityTopic) {
    const historicalBlocked = options.authorityLevelDiscovery === true && !options.localEvidenceAdequate && historicalIrasScopeRequested;
    if (historicalBlocked) {
      return { records: [], provisionalTopics: [], trace: {
        path: 'NO_VERIFIED_MAP', sourceMapIds: [], selectedRecordIds: [], finalVerifiedUrls: [], candidateOnly: false,
        attempts: [{ topicId: 'iras-authority-query-historical-unresolved', fetchStatus: 'HISTORICAL_SCOPE_UNVERIFIED', titleMatched: false, contentMatched: false,
          error: 'No registered topic or period-vetted source-map pointer establishes the requested historical IRAS scope; live discovery is not permitted.' }],
        stages: [
          { stage: 'LOCAL_VERIFIED', status: 'EXHAUSTED', reason: 'Local reviewed evidence was insufficient for this unmatched historical request.' },
          { stage: 'MAPPED_SOURCE', status: 'SKIPPED', reason: 'No matched topic provides an applicable period-vetted source-map pointer.' },
          { stage: 'SITEMAP_DISCOVERY', status: 'SKIPPED', reason: 'Sitemap discovery cannot establish historical scope without a vetted period-specific pointer.' },
          { stage: 'OFFICIAL_DOMAIN_SEARCH', status: 'SKIPPED', reason: 'Online discovery cannot establish historical scope without a vetted period-specific pointer.' },
          { stage: 'INSUFFICIENT', status: 'EXHAUSTED', reason: 'Permitted historical IRAS evidence routes were exhausted without an applicable vetted source.' }
        ]
      } };
    }
    return { records: [], provisionalTopics, trace: { path: 'NOT_NEEDED', sourceMapIds: [], selectedRecordIds: [], finalVerifiedUrls: [], candidateOnly: false, attempts: [], stages: [
      { stage: 'LOCAL_VERIFIED', status: options.localEvidenceAdequate ? 'SUFFICIENT' : 'SKIPPED', reason: options.localEvidenceAdequate ? 'Reviewed local evidence covers the matched topics.' : 'No fallback was requested for a routed topic.' },
      { stage: 'MAPPED_SOURCE', status: 'SKIPPED', reason: 'A source-map fetch was not needed.' },
      { stage: 'SITEMAP_DISCOVERY', status: 'SKIPPED', reason: 'Sitemap discovery was not needed.' },
      { stage: 'OFFICIAL_DOMAIN_SEARCH', status: 'SKIPPED', reason: 'Official-domain search was not needed.' }
    ] } };
  }

  const records: AuthoritativeSourceRecord[] = [];
  const attempts: SourceMapFallbackAttempt[] = [];
  const discoveryFetchAttempts: NonNullable<SourceMapFallbackTrace['discoveryFetchAttempts']> = [];
  const coverageDecisions: NonNullable<SourceMapFallbackTrace['coverageDecisions']> = [];
  const sourceMapIds = new Set<string>();
  const finalVerifiedUrls = new Set<string>();
  const discoveredEvidenceIds = new Set<string>();
  const sitemapLinkedCandidates = new Map<string, LinkedOfficialCandidate[]>();
  const successfulPageFetches = new Map<string, Awaited<ReturnType<ControlledWebRetriever['fetchOfficialSource']>>>();
  const extractedDocuments = new Map<string, AuthoritativeSourceRecord>();
  const fetchedHtmlContexts = new Map<string, { documentHash: string; canonicalUrl: string; sourceText: string }>();
  const admittedDocumentContexts = new Map<string, AuthorityAdmittedDocumentContext>();
  const retainFetchedHtmlContext = (candidateUrl: string, fetched: ControlledFetchResult): void => {
    fetchedHtmlContexts.delete(candidateUrl);
    const mediaType = fetched.contentType?.split(';', 1)[0]?.trim().toLowerCase();
    if (fetched.status !== 'SUCCESS' || !fetched.content || !fetched.contentHash || !fetched.finalUrl ||
        !['text/html', 'application/xhtml+xml'].includes(mediaType || '')) return;
    try {
      if (new URL(fetched.finalUrl).hostname.toLowerCase() === 'sso.agc.gov.sg') return;
    } catch {
      return;
    }
    const sourceText = extractCompleteHtmlBodyContext(fetched.content);
    if (sourceText) fetchedHtmlContexts.set(candidateUrl, {
      documentHash: fetched.contentHash,
      canonicalUrl: fetched.finalUrl,
      sourceText
    });
  };
  let mappedStageAttempted = false;
  let sitemapStageAttempted = false;
  let onlineSearchStageAttempted = false;
  let discoveryPageFetches = 0;
  const discoveryPageCap = (): number => (records.length > 0 || options.localEvidenceAdequate ? 6 : 8);
  const discoveryCapReached = (): boolean => discoveryPageFetches >= discoveryPageCap();
  const isCachedDiscoveryTarget = (candidateUrl: string, mode?: 'text' | 'document'): boolean =>
    successfulPageFetches.has(candidateUrl) || (mode
      ? pageRequests.has(`${mode}:${candidateUrl}`)
      : (pageRequests.has(`text:${candidateUrl}`) || pageRequests.has(`document:${candidateUrl}`)));

  const tryFetch = async (
    topic: MappedCoverageTopic,
    candidateUrl: string,
    pointer?: SourceMapPointer,
    discoveryStage: SourceMapFallbackAttempt['discoveryStage'] = 'SITEMAP_DISCOVERY',
    discoveredPageTitle?: string,
    discoverySourceUrl?: string,
    discoveryMetadata?: ReturnType<typeof practicalExpansionDiscoveryPointers>[number]
  ): Promise<AuthoritativeSourceRecord | undefined> => {
    throwIfRequestAborted(options.signal);
    const trustedDiscoveryMetadata = discoveryMetadata &&
      practicalExpansionDiscoveryPointers().some(pointer => pointer === discoveryMetadata &&
        pointer.url === candidateUrl && pointer.authority === topic.authorities[0])
      ? discoveryMetadata : undefined;
    const irasDiscovery = topic.domainId.startsWith('IRAS_') && !pointer;
    const cpfDiscovery = topic.domainId.startsWith('CPF_') && !pointer;
    const acraDiscovery = topic.domainId === 'ACRA_COMPANIES' && !pointer;
    const momDiscovery = topic.domainId.startsWith('MOM_') && !pointer;
    const masDiscovery = topic.domainId.startsWith('MAS_') && !pointer;
    const focusedStatutoryTitles = irasDiscovery || cpfDiscovery || acraDiscovery || momDiscovery || masDiscovery
      ? [topic.title, ...getTopicDiscoveryHints(topic)]
        .filter(value => normalizeEvidenceText(value).split(' ').filter(Boolean).length >= 2)
      : [];
    const statutoryIdentifiers = irasDiscovery ? ['IRAS', 'Singapore Statutes Online']
      : cpfDiscovery ? ['CPF', 'Central Provident Fund']
        : acraDiscovery ? ['ACRA', 'Accounting and Corporate Regulatory Authority']
          : momDiscovery ? ['Ministry of Manpower', 'MOM']
            : masDiscovery ? ['Monetary Authority of Singapore', 'MAS'] : [];
    const boundedAdvisoryRequest = {
      authority: topic.authorities[0],
      topicId: topic.id,
      subject: topic.title,
      originalQuery: query
    };
    const cpfOrdinaryWageDefinitionRequest = topic.domainId.startsWith('CPF_') &&
      topic.id === 'cpf-ordinary-wages' && isBoundedStatutoryAdvisoryRequest(boundedAdvisoryRequest)
      ? boundedAdvisoryRequest
      : undefined;
    const cpfAdditionalWageDefinitionRequest = topic.domainId.startsWith('CPF_') &&
      topic.id === 'cpf-additional-wages' && isBoundedStatutoryAdvisoryRequest(boundedAdvisoryRequest)
      ? boundedAdvisoryRequest
      : undefined;
    const scopedCoverageSubject = options.evidenceScope?.context.primarySubject ||
      semanticIrasContext?.primarySubject || topic.title;
    const acraAuditContextCandidate = {
      authority: topic.authorities[0] || '', topicId: topic.id, query,
      subject: scopedCoverageSubject, officialUrl: candidateUrl
    };
    const acraAuditExemptionContextRequest = isAcraAuditExemptionContextRequest(acraAuditContextCandidate)
      ? acraAuditContextCandidate : undefined;
    const expansionRequest = { authority: topic.authorities[0] || '', topicId: topic.id,
      query, subject: scopedCoverageSubject, sourceText: '', officialUrl: candidateUrl };
    const expansionOwned = (supportPracticalExpansionRule(expansionRequest)) !== undefined;
    const coverageContentAnchors = (expansionOwned || currentOwnedPracticalCoverageRequest(
      topic.authorities[0] || '', topic.id, query, scopedCoverageSubject
    )) ? PRACTICAL_COVERAGE_CONTENT_ANCHORS[`${topic.authorities[0]}:${topic.id}`] || [] : [];
    const expectation = {
      preferMainContent: topic.domainId === 'ACRA_COMPANIES',
      standardIdentifiers: [...getTopicStandardIdentifiers(topic, pointer), ...statutoryIdentifiers],
      expectedTitles: [pointer?.documentTitle, topic.pageTitle, ...(topic.actOrStandard || '').split(';').map(s => s.trim()), ...focusedStatutoryTitles,
        ...(trustedDiscoveryMetadata?.expectedTitles || []), discoveredPageTitle, ...candidateTitlePhrases(discoveredPageTitle)]
        .filter((value): value is string => Boolean(value)),
      topicTerms: [...getTopicContentTerms(topic), ...coverageContentAnchors, ...(trustedDiscoveryMetadata?.contentTerms || []),
        ...(topic.id === 'mas-regulatory-reporting' && candidateUrl === MAS_VCFM_TOOLKIT_URL
          ? ['annual declaration', 'Form 25A', 'misconduct'] : [])],
      minimumTopicTermMatches: topic.id.startsWith('iras-authority-query-issue-') ||
        topic.id.startsWith('iras-authority-query-') && !topic.requestedConcepts?.length ||
        topic.id === 'iras-individual-foreign-tax-credit' ? 2 : 1,
      allowIrasTopicTokenEquivalence: topic.domainId.startsWith('IRAS_'),
      requireAcraAnnualReturnDeadlineTable: topic.id === 'acra_annual-returns' && isAcraAnnualReturnDeadlineQuestion(query),
      requireSubstantiveBody: topic.domainId.startsWith('CPF_') || topic.domainId === 'ACRA_COMPANIES' ||
        topic.domainId.startsWith('MOM_') || topic.domainId.startsWith('MAS_'),
      cpfOrdinaryWageDefinitionRequest,
      cpfAdditionalWageDefinitionRequest,
      preserveNativeDisclosureProse: trustedDiscoveryMetadata?.preserveNativeDisclosureProse === true,
      acraAuditExemptionContextRequest
    };
    let result = successfulPageFetches.get(candidateUrl);
    if (!result) {
      // These native pages place required premises in table/card labels that
      // generic paragraph extraction omits. The existing complete-rule proof
      // selects exact visible passages before ordinary identity validation.
      const nativeWorkflow = STATUTORY_WORKFLOW_RULES_20261029.find(rule =>
        ['IRAS_COMPANY_APPROVED_DONATIONS', 'CPF_CONTRIBUTION_RECORD_RECTIFICATIONS', 'ACRA_REGISTERED_OFFICE_REQUIREMENTS'].includes(rule.id)
        && rule.officialUrl === candidateUrl && rule.topicIds.includes(topic.id)
        && rule.queryPattern.test(query) && rule.subjectPattern.test(scopedCoverageSubject));
      const lfmcToolkitUrl = 'https://www.mas.gov.sg/-/media/mas-media-library/regulation/guidance/cmi/compliance-toolkits-for-fund-management-companies/sfa-compliance-toolkit-lfmcs29-may-2026-clean.pdf';
      const knowledgePdf = STATUTORY_KNOWLEDGE_POINTERS_20261027B.find(item => item.authority === topic.authorities[0]
        && item.topicIds.includes(topic.id) && item.url === candidateUrl && item.documentKind === 'PDF');
      const isPdfBranch = (topic.id === 'mas-regulatory-reporting' && [MAS_VCFM_TOOLKIT_URL, lfmcToolkitUrl].includes(candidateUrl)) || Boolean(knowledgePdf);
      const isExemptBranch = Boolean(expansionOwned && IRAS_GST_BASICS_EXEMPT_RULE &&
        IRAS_GST_BASICS_EXEMPT_RULE.topicIds.includes(topic.id) &&
        topic.authorities.includes('IRAS') && candidateUrl === IRAS_GST_BASICS_EXEMPT_RULE.officialUrl);
      const isNativeCardBranch = Boolean(expansionOwned && (nativeWorkflow || (topic.id === 'cpf-employee-coverage' &&
        candidateUrl === 'https://www.cpf.gov.sg/employer/employer-obligations/who-should-receive-cpf-contributions') ||
        (topic.id === 'cpf-contribution-computation' && candidateUrl === 'https://www.cpf.gov.sg/employer/employer-obligations/how-much-cpf-contributions-to-pay') ||
        (topic.id === 'cpf-adjustments-refunds' && candidateUrl === 'https://www.cpf.gov.sg/employer/compliance-and-rectifications/applying-for-refund-of-cpf-contributions')));
      const fetchMode: 'text' | 'document' = (isPdfBranch || isExemptBranch || isNativeCardBranch) ? 'document' : 'text';
      const isDiscoveryStage = !pointer && (discoveryStage === 'SITEMAP_DISCOVERY' || discoveryStage === 'OFFICIAL_DOMAIN_SEARCH');
      if (isDiscoveryStage && !isCachedDiscoveryTarget(candidateUrl, fetchMode)) {
        if (discoveryCapReached()) return undefined;
        discoveryPageFetches++;
      }
      if (isPdfBranch) {
        const isLfmc = candidateUrl === lfmcToolkitUrl;
        const document = await fetchPage(candidateUrl, 'document');
        throwIfRequestAborted(options.signal);
        retainFetchedHtmlContext(candidateUrl, document);
        if (document.status === 'SUCCESS') {
          const extraction = await extractOfficialDocumentFromRetrieved({
            url: candidateUrl, authority: knowledgePdf?.authority || 'MAS', domain: topic.legacyDomains[0] || 'MAS_FUNDS', documentKind: 'PDF',
            standardOrActCode: knowledgePdf?.authority || 'MAS', legalOrStandardInstrument: knowledgePdf?.title || (isLfmc ? 'LFMC Compliance Toolkit' : 'VCFM Compliance Toolkit'),
            expectedTopic: {
              standardIdentifiers: knowledgePdf?.standardIdentifiers || ['MAS'],
              expectedTitles: knowledgePdf ? knowledgePdf.expectedTitles : isLfmc ? ['Compliance Toolkit for Licensed Fund Management Companies', 'Licensed Fund Management Companies']
                : ['Compliance Toolkit for Venture Capital Fund Managers', 'Venture Capital Fund Managers'],
              topicTerms: knowledgePdf ? knowledgePdf.contentTerms || getTopicContentTerms(topic) : isLfmc ? ['quarterly financial returns', 'principal place of business'] : ['annual declaration', 'Form 25A'], minimumTopicTermMatches: 1
            }
          }, document);
          throwIfRequestAborted(options.signal);
          if (extraction.status === 'SUCCESS') {
            const vcfmBranchApprovalTopic = topic.id === 'mas-vcfm-branch-approval' && candidateUrl === MAS_VCFM_TOOLKIT_URL;
            const vcfmBranchApprovalQuote = vcfmBranchApprovalTopic && scopedCoverageSubject && extraction.record.documentHash
              ? await selectNativeVcfmBranchApprovalQuote(document, extraction.record.documentHash,
                query, scopedCoverageSubject, candidateUrl)
              : undefined;
            throwIfRequestAborted(options.signal);
            if (vcfmBranchApprovalTopic && !vcfmBranchApprovalQuote) {
              result = { ...document, status: 'TOPIC_MISMATCH', topicMatched: false, titleMatched: false,
                contentMatched: false, error: 'The retained VCFM PDF did not yield complete, exact row 2 branch-approval evidence.' };
            } else {
              expectation.expectedTitles.push(extraction.record.documentTitle);
              const escapeDocumentText = (value: string): string => value
                .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
              // Keep the verified document title and use the exact complete
              // row only for the VCFM branch topic; its source hash remains
              // the hash of the fetched PDF bytes.
              const validatedSourceText = vcfmBranchApprovalQuote?.quote || extraction.record.sourceText;
              const validatedDocumentHtml = `<html><head><title>${escapeDocumentText(extraction.record.documentTitle)}</title></head><body><main><h1>${escapeDocumentText(extraction.record.documentTitle)}</h1><p>${escapeDocumentText(validatedSourceText).replace(/\n/g, '<br>')}</p></main></body></html>`;
              const checked = vcfmBranchApprovalTopic
                ? defaultExternalSourceValidator.validateTopicContent(validatedDocumentHtml, expectation)
                : undefined;
              if (checked && !checked.isValid) {
                result = { ...document, status: 'TOPIC_MISMATCH', topicMatched: false, titleMatched: false,
                  contentMatched: false, error: checked.reason };
              } else {
                const sourceLocator = vcfmBranchApprovalQuote ? {
                  sourceType: 'PDF' as const,
                  mediaType: 'application/pdf',
                  pageNumber: vcfmBranchApprovalQuote.pageNumber,
                  pageCount: vcfmBranchApprovalQuote.pageCount,
                  documentHash: extraction.record.documentHash,
                  tableStructure: vcfmBranchApprovalQuote.tableStructure,
                  canonicalLocator: `PDF page ${vcfmBranchApprovalQuote.pageNumber}, row 2`
                } : extraction.record.sourceLocator;
                extractedDocuments.set(candidateUrl, { ...extraction.record, sourceLocator });
                result = { ...document, content: validatedDocumentHtml,
                  contentHash: extraction.record.documentHash,
                  pageTitle: checked?.pageTitle || extraction.record.documentTitle,
                  status: checked ? 'SUCCESS' : document.status,
                  topicMatched: checked ? checked.isValid : true,
                  titleMatched: checked ? checked.isValid : true,
                  contentMatched: checked ? checked.isValid : true,
                  error: checked?.isValid ? undefined : checked?.reason };
              }
            }
          } else {
            result = { ...document, status: 'INVALID_CONTENT', error: extraction.reason };
          }
        } else result = document;
      } else if (expansionOwned && IRAS_GST_BASICS_EXEMPT_RULE &&
          IRAS_GST_BASICS_EXEMPT_RULE.topicIds.includes(topic.id) &&
          topic.authorities.includes('IRAS') && candidateUrl === IRAS_GST_BASICS_EXEMPT_RULE.officialUrl) {
        // The native GST overview places the exempt-category examples in
        // link-only cells inside its substantive comparison table. The
        // generic visible-text extractor correctly removes link-only chrome,
        // but that also drops these four rule-bearing cells. Fetch and verify
        // the exact page, require the complete eight-part native proof, then
        // pass only its exact selected visible passages through the ordinary
        // topic validator. The raw response hash, final URL, and retrieval
        // metadata remain attached to the fetched document.
        const document = await fetchPage(candidateUrl, 'document');
        throwIfRequestAborted(options.signal);
        retainFetchedHtmlContext(candidateUrl, document);
        const rawTitle = document.content?.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1];
        const nativeTitle = rawTitle ? cleanHtmlText(rawTitle).replace(/\s+/g, ' ').trim() : '';
        const nativeTitleIdentityMatches = normalizeEvidenceText(nativeTitle) ===
          normalizeEvidenceText(IRAS_GST_BASICS_EXEMPT_RULE.title);
        const nativeMain = document.content?.match(/<main\b[^>]*>([\s\S]*?)<\/main\s*>/i)?.[1] || '';
        const sourceIdentityQuote = [...nativeMain.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p\s*>/gi)]
          .map(match => cleanHtmlText(match[1]).replace(/\s+/g, ' ').trim())
          .find(text => /\bGST-registered businesses\b/i.test(text) && /\bIRAS\b/i.test(text));
        const exactNativeIdentity = document.status === 'SUCCESS' && document.content &&
          document.finalUrl === IRAS_GST_BASICS_EXEMPT_RULE.officialUrl &&
          nativeTitleIdentityMatches && Boolean(sourceIdentityQuote);
        const nativeRequest = { ...expansionRequest,
          sourceText: exactNativeIdentity ? document.content! : '',
          officialUrl: IRAS_GST_BASICS_EXEMPT_RULE.officialUrl };
        const nativeProof = exactNativeIdentity ? supportPracticalExpansionRule(nativeRequest) : undefined;
        const quotes = nativeProof === true ? selectPracticalExpansionQuotes(nativeRequest) : [];
        if (nativeProof === true && quotes.length === 8) {
          expectation.expectedTitles.push(IRAS_GST_BASICS_EXEMPT_RULE.title);
          const escape = (value: string): string => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
          const content = `<html><head><title>${escape(nativeTitle)}</title></head><body><main><h1>${escape(nativeTitle)}</h1><p>${escape(sourceIdentityQuote!)}</p>${quotes
            .map(quote => `<p>${escape(quote).replace(/\n/g, '<br>')}</p>`).join('')}</main></body></html>`;
          const checked = defaultExternalSourceValidator.validateTopicContent(content, expectation);
          result = { ...document, content, pageTitle: checked.pageTitle,
            status: checked.isValid ? 'SUCCESS' : 'TOPIC_MISMATCH',
            topicMatched: checked.isValid, titleMatched: checked.isValid, contentMatched: checked.isValid,
            error: checked.isValid ? undefined : checked.reason };
        } else {
          result = { ...document, status: 'TOPIC_MISMATCH',
            error: !exactNativeIdentity
              ? 'The IRAS GST basics source did not match its exact native URL and title identity.'
              : nativeProof !== true
                ? 'The IRAS GST basics source does not establish every required exempt and zero-rated category premise.'
                : `The IRAS GST basics source yielded ${quotes.length} of 8 required category passages.` };
        }
      } else if (expansionOwned && (nativeWorkflow || (topic.id === 'cpf-employee-coverage' &&
          candidateUrl === 'https://www.cpf.gov.sg/employer/employer-obligations/who-should-receive-cpf-contributions') ||
          (topic.id === 'cpf-contribution-computation' && candidateUrl === 'https://www.cpf.gov.sg/employer/employer-obligations/how-much-cpf-contributions-to-pay') ||
          (topic.id === 'cpf-adjustments-refunds' && candidateUrl === 'https://www.cpf.gov.sg/employer/compliance-and-rectifications/applying-for-refund-of-cpf-contributions'))) {
        // CPF's employee definitions/exemptions are native action cards. The
        // generic paragraph extractor excludes their containers. Select only
        // a complete, contradiction-checked rule from visible native markup;
        // then run the usual identity/body validation on those exact passages.
        const document = await fetchPage(candidateUrl, 'document');
        throwIfRequestAborted(options.signal);
        retainFetchedHtmlContext(candidateUrl, document);
        const quotes = document.status === 'SUCCESS' && document.content
          ? selectPracticalExpansionQuotes({ ...expansionRequest, sourceText: document.content }) : [];
        const nativeTitle = document.content?.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1];
        if (quotes.length > 0 && nativeTitle && document.finalUrl === candidateUrl && (nativeWorkflow
          ? normalizeEvidenceText(cleanHtmlText(nativeTitle)).includes(normalizeEvidenceText(nativeWorkflow.title))
          : topic.id === 'cpf-employee-coverage'
          ? /who should receive cpf contributions/i.test(nativeTitle)
          : topic.id === 'cpf-adjustments-refunds' ? /applying for refund of cpf contributions/i.test(nativeTitle)
            : /how much cpf contributions to pay/i.test(nativeTitle))) {
          const escape = (value: string): string => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
          const content = `<html><head><title>${escape(nativeTitle)}</title></head><body><main>${quotes
            .map(quote => `<p>${escape(quote).replace(/\n/g, '<br>')}</p>`).join('')}</main></body></html>`;
          const checked = defaultExternalSourceValidator.validateTopicContent(content, expectation);
          result = { ...document, content, pageTitle: checked.pageTitle,
            status: checked.isValid ? 'SUCCESS' : 'TOPIC_MISMATCH',
            topicMatched: checked.isValid, titleMatched: checked.isValid, contentMatched: checked.isValid,
            error: checked.isValid ? undefined : checked.reason };
        } else result = { ...document, status: 'TOPIC_MISMATCH', error: 'Native source cards do not establish the complete requested rule and publisher identity.' };
      } else {
        if (options.webRetriever) {
          result = await webRetriever.fetchOfficialSource(candidateUrl, {
            ...fetchOptions,
            topicValidation: expectation
          });
        } else {
          const raw = await fetchPage(candidateUrl);
          const contentType = raw.contentType?.toLowerCase() || '';
          const isTextPage = contentType.includes('text/html') || contentType.includes('text/plain');
          const checked = raw.status === 'SUCCESS' && raw.content && isTextPage
            ? defaultExternalSourceValidator.validateTopicContent(raw.content, expectation) : undefined;
          result = checked ? { ...raw, pageTitle: checked.pageTitle,
            status: checked.isValid ? 'SUCCESS' : 'TOPIC_MISMATCH',
            topicMatched: checked.isValid, titleMatched: checked.isValid, contentMatched: checked.isValid,
            error: checked.reason }
            : raw.status === 'SUCCESS' && !isTextPage
              ? { ...raw, status: 'INVALID_CONTENT', error: 'Topic-verified source must return HTML or plain text.' }
              : raw;
        }
        throwIfRequestAborted(options.signal);
        retainFetchedHtmlContext(candidateUrl, result);
      }
      if (result.status === 'SUCCESS' && result.content) successfulPageFetches.set(candidateUrl, result);
    }
    const attempt: SourceMapFallbackAttempt = {
      topicId: topic.id,
      sourceMapId: pointer?.id,
      candidateUrl,
      discoverySourceUrl,
      fetchStatus: result.status,
      finalUrl: result.finalUrl,
      pageTitle: result.pageTitle,
      titleMatched: result.titleMatched === true,
      contentMatched: result.contentMatched === true,
      discoveryStage: pointer ? 'MAPPED_SOURCE' : discoveryStage,
      error: result.error
    };
    attempts.push(attempt);
    if (discoveryStage === 'SITEMAP_DISCOVERY' && !pointer && result.finalUrl && result.discoveredLinks?.length) {
      const linked = rankRelevantOfficialPageLinks(result.discoveredLinks, result.finalUrl, topic, query, approvedHostsForTopic(topic));
      if (linked.length > 0) sitemapLinkedCandidates.set(`${topic.id}|${candidateUrl}`, linked);
    }
    let finalHost = '';
    try { finalHost = new URL(result.finalUrl || '').hostname.toLowerCase(); } catch { /* rejected below */ }
    if (result.status !== 'SUCCESS' || !result.content || !result.finalUrl || !result.topicMatched ||
        !isApprovedSingaporeSourceUrl(result.finalUrl) || !approvedHostsForTopic(topic).includes(finalHost)) return undefined;

    const exactCompanyCommencementNotice = topic.id === 'acra-annual-return-officer-particulars'
      && STATUTORY_KNOWLEDGE_POINTERS_20261027B.some(item => item.authority === 'ACRA'
        && item.topicIds.includes(topic.id) && item.url === result.finalUrl)
      && supportPracticalExpansionRule({ ...expansionRequest, officialUrl: result.finalUrl,
        sourceText: result.content }) === true;
    const exactCompanyEntityInformationRule = topic.id === 'acra-entity-information-changes'
      && STATUTORY_KNOWLEDGE_POINTERS_20261027B.some(item => item.authority === 'ACRA'
        && item.topicIds.includes(topic.id) && item.url === result.finalUrl)
      && supportStatutoryKnowledgeRule({ authority: 'ACRA', topicId: topic.id,
        query, subject: scopedCoverageSubject, sourceText: result.content, officialUrl: result.finalUrl }) === true;
    if (!isAcraCompanySourceUrlCompatible(topic.domainId, result.finalUrl) &&
        !exactCompanyCommencementNotice && !exactCompanyEntityInformationRule) {
      attempt.fetchStatus = 'DOMAIN_MISMATCH';
      attempt.contentMatched = false;
      attempt.error = 'Fetched ACRA page addresses a different entity type or accounting-standard authority scope.';
      return undefined;
    }
    if (topic.domainId === 'ACRA_COMPANIES' && /^\/manage\/companies(?:\/legal-requirements-common-offences)?\/?$/i.test(new URL(result.finalUrl).pathname)) {
      attempt.fetchStatus = 'TOPIC_MISMATCH';
      attempt.contentMatched = false;
      attempt.error = 'ACRA navigation index is discovery metadata, not topic-specific rule evidence.';
      return undefined;
    }

    // Recheck the raw HTML at this boundary as well as in ControlledWebRetriever.
    // Injected adapters and cached/custom retrievers must not make navigation
    // labels or a generic shell sufficient topic evidence.
    // Isomer's breadcrumbs and related-page cards sit inside main. Exclude
    // headings and standalone/card links for company guidance. Inline-linked
    // legal wording remains intact in rule prose, lists and tables.
    const ruleDocument = topic.domainId === 'ACRA_COMPANIES'
      ? (acraAuditExemptionContextRequest ? result.content
        : result.content.replace(/<h[1-6]\b[^>]*>[\s\S]*?<\/h[1-6]\s*>/gi, ' '))
        .replace(/<(p|div|li)\b[^>]*>\s*<a\b[^>]*>(?:(?!<\/a\s*>)[\s\S])*<\/a\s*>\s*<\/\1\s*>/gi, ' ')
        .replace(/<a\b[^>]*>([\s\S]*?)<\/a\s*>/gi, (anchor, contents: string) =>
          /<(?:div|section|p)\b/i.test(contents) ? ' ' : anchor)
      : result.content;
    let contentValidation = defaultExternalSourceValidator.validateTopicContent(ruleDocument, expectation);
    if (!contentValidation.isValid) {
      attempt.fetchStatus = 'TOPIC_MISMATCH';
      attempt.titleMatched = false;
      attempt.contentMatched = false;
      attempt.error = contentValidation.reason || 'Fetched page lacks visible topic-specific body content.';
      return undefined;
    }

    const momSalarySourceProof = topic.id === 'mom-salary-payment'
      ? provesMomSalaryPaymentSource(query, contentValidation.substantiveText || '')
      : undefined;
    const completeFinalSalaryProof = topic.id === 'mom-salary-payment'
      ? supportMomAcraMasCoverageRule({
        authority: topic.authorities[0], topicId: topic.id, subject: topic.title,
        query, sourceText: contentValidation.substantiveText || ''
      })
      : undefined;
    if (momSalarySourceProof === false && completeFinalSalaryProof !== true) {
      attempt.fetchStatus = 'TOPIC_MISMATCH';
      attempt.contentMatched = false;
      attempt.error = 'Fetched MOM salary guidance contains negated, contradictory, or incomplete evidence for the requested payment deadline.';
      return undefined;
    }
    const momSalaryPaymentRuleQuote = topic.id === 'mom-salary-payment' && topic.domainId === 'MOM_EMPLOYMENT' &&
      topic.authorities.includes('MOM') && momSalarySourceProof === true &&
      isExactMomPayingSalaryUrl(candidateUrl) && isExactMomPayingSalaryUrl(result.finalUrl)
      ? selectMomSalaryPaymentRuleQuote(query, contentValidation.substantiveText || '')
      : undefined;

    const coverageRequest = {
      authority: topic.authorities[0], topicId: topic.id, subject: scopedCoverageSubject,
      query, sourceText: contentValidation.substantiveText || '', officialUrl: candidateUrl
    };
    if (acraAuditExemptionContextRequest && !supportsAcraSmallCompanyAuditFacts(coverageRequest.sourceText)) {
      attempt.fetchStatus = 'TOPIC_MISMATCH';
      attempt.contentMatched = false;
      attempt.error = 'Fetched ACRA audit guidance does not preserve the exact company and group section criteria in its retained source record.';
      return undefined;
    }
    const irasCpfCoverageProof = supportIrasCpfCoverageRule(coverageRequest);
    const momAcraMasCoverageProof = acraAuditExemptionContextRequest
      ? undefined : supportMomAcraMasCoverageRule(coverageRequest);
    const expansionCoverageProof = supportPracticalExpansionRule(coverageRequest);
    const completeCoverageProof = expansionCoverageProof ?? irasCpfCoverageProof ?? momAcraMasCoverageProof;
    const practicalSourceProofs = [
      completeCoverageProof === true ? undefined :
        provesIrasAcraPracticalRuleSource(query, topic.authorities[0], topic.id, contentValidation.substantiveText || ''),
      completeCoverageProof === true ? undefined : provesCpfMasPracticalRuleSource(coverageRequest),
      hasPracticalExpansionContradiction(coverageRequest)
        ? false : undefined,
      completeCoverageProof === true ? undefined : irasCpfCoverageProof,
      completeCoverageProof === true ? undefined : momAcraMasCoverageProof
    ];
    if (practicalSourceProofs.includes(false)) {
      attempt.fetchStatus = 'TOPIC_MISMATCH';
      attempt.contentMatched = false;
      attempt.error = 'Fetched guidance does not establish complete, consistent premises for the requested statutory rule.';
      return undefined;
    }

    const domainMismatch = topic.domainId.startsWith('IRAS_')
      ? irasCandidateDomainMismatch(query, topic, result.finalUrl)
      : undefined;
    if (domainMismatch) {
      attempt.fetchStatus = 'DOMAIN_MISMATCH';
      attempt.titleMatched = false;
      attempt.contentMatched = false;
      attempt.error = domainMismatch;
      return undefined;
    }
    if (topic.domainId.startsWith('IRAS_') && !candidateMatchesIrasPopulation(query, topic, result.pageTitle || '', contentValidation.substantiveText || '', result.finalUrl)) {
      attempt.fetchStatus = 'POPULATION_MISMATCH';
      attempt.titleMatched = false;
      attempt.contentMatched = false;
      attempt.error = 'Fetched IRAS guidance addresses a different taxpayer or recipient population than the query.';
      return undefined;
    }

    const requiredContentTerms = topic.requiredContentTerms || [];
    const boundedAdvisoryRecognized = isBoundedStatutoryAdvisoryRequest(boundedAdvisoryRequest);
    const boundedAdvisorySupported = boundedAdvisoryRecognized
      ? supportBoundedStatutoryAdvisory({
        ...boundedAdvisoryRequest,
        sourceText: contentValidation.substantiveText || ''
      })
      : undefined;
    const preferredStatutoryAdvisoryPassage = boundedAdvisoryRecognized && boundedAdvisorySupported === true
      ? selectBoundedStatutoryAdvisoryPassage({
        ...boundedAdvisoryRequest,
        sourceText: contentValidation.substantiveText || ''
      }, 5_000)
      : undefined;
    if (boundedAdvisoryRecognized && boundedAdvisorySupported === true && !preferredStatutoryAdvisoryPassage) {
      attempt.fetchStatus = 'TOPIC_MISMATCH';
      attempt.contentMatched = false;
      attempt.error = 'Complete bounded statutory guidance and its attached qualifications cannot be retained within the grounding excerpt limit.';
      return undefined;
    }
    const scopedSubject = options.evidenceScope?.context.primarySubject || semanticIrasContext?.primarySubject;
    const scopedPopulation = options.evidenceScope?.context.population || semanticIrasContext?.population;
    const preferredRulePassage = completeScopedRulePassage(
      contentValidation.substantiveText || '', topic, scopedSubject, scopedPopulation, requestedConcepts, 5_000
    );
    const preferredIrasConceptPassage = completeScopedIrasConceptPassage(
      contentValidation.substantiveText || '', topic, scopedSubject, scopedPopulation, requestedConcepts
    );
    const acraDeadlineTablePassage = topic.id === 'acra_annual-returns' && isAcraAnnualReturnDeadlineQuestion(query)
      ? getAcraAnnualReturnDeadlineTablePassage(contentValidation.substantiveText || '')
      : undefined;
    const acraDeadlineDutyPassage = acraDeadlineTablePassage
      ? (contentValidation.substantiveText || '').split(/\r?\n[\t ]*\r?\n+/).map(block => block.trim())
        .find(block => block !== acraDeadlineTablePassage && supportsAcraAnnualReturnFilingRule(block))
      : undefined;
    const preferredAcraDeadlinePassages = acraDeadlineTablePassage
      ? [acraDeadlineDutyPassage ? `${acraDeadlineDutyPassage}\n\n${acraDeadlineTablePassage}` : '', acraDeadlineTablePassage]
      : [];
    const expansionQuotes = [
      ...selectPracticalExpansionQuotes(coverageRequest)
    ];
    const legacyExcerpt = preferredStatutoryAdvisoryPassage || preferredIrasConceptPassage ||
      selectRelevantFetchedText(contentValidation.substantiveText || '',
      [...expectation.topicTerms, ...requiredContentTerms], 5_000, query,
      [...(momSalaryPaymentRuleQuote ? [momSalaryPaymentRuleQuote] : []), ...preferredAcraDeadlinePassages,
        ...(preferredRulePassage ? [preferredRulePassage] : [])]);
    const completeExpansionPassage = expansionQuotes.length > 0
      ? [...new Set([expansionQuotes.join('\n\n'),
        topic.id === 'iras-gst-input-tax' ? legacyExcerpt : undefined].filter(Boolean))].join('\n\n')
      : '';
    // Preserve prior concept context alongside complete same-document premises.
    const whtDeadline = selectIrasWhtDeadlineQuote(contentValidation.substantiveText || '', result.finalUrl);
    const reservedLength = whtDeadline ? whtDeadline.length + 2 : 0;
    const selectedExcerpt = (completeExpansionPassage.length <= 12_000 - reservedLength ? completeExpansionPassage : '') || legacyExcerpt;
    const excerpt = whtDeadline && !selectedExcerpt.includes(whtDeadline)
      ? `${whtDeadline}\n\n${selectedExcerpt}`
      : selectedExcerpt;
    const requiredContentPresent = containsRequiredContentTermsInOneBlock(contentValidation.substantiveText || '', requiredContentTerms) &&
      containsRequiredContentTermsInOneBlock(excerpt, requiredContentTerms);
    const excerptTopicMatches = expectation.topicTerms.filter(term => matchesTopicContentTerm(
      excerpt,
      term,
      expectation.allowIrasTopicTokenEquivalence === true
    )).length;
    const completeKnowledgeExcerpt = supportPracticalExpansionRule({ ...coverageRequest, sourceText: excerpt }) === true;
    if (!excerpt || (!completeKnowledgeExcerpt && excerptTopicMatches < (expectation.minimumTopicTermMatches ?? 1)) || !requiredContentPresent) {
      attempt.fetchStatus = 'TOPIC_MISMATCH';
      attempt.contentMatched = false;
      attempt.error = requiredContentPresent
        ? 'Validated page did not yield a relevant topic section for grounding.'
        : 'Fetched page does not contain all required topic-specific section phrases for grounding.';
      return undefined;
    }
    if (topic.id === 'acra_annual-returns' && isAcraAnnualReturnDeadlineQuestion(query) &&
        !supportsAcraAnnualReturnDeadlineEvidence(excerpt)) {
      attempt.fetchStatus = 'TOPIC_MISMATCH';
      attempt.contentMatched = false;
      attempt.error = 'Fetched ACRA annual-return page lacks the filing context and complete company-category deadline table requested.';
      return undefined;
    }
    if (topic.id === 'acra_annual-returns' && !isAcraAnnualReturnDeadlineQuestion(query) &&
        !supportsAcraAnnualReturnFilingRule(excerpt) &&
        supportPracticalExpansionRule({ ...coverageRequest, sourceText: excerpt }) !== true) {
      attempt.fetchStatus = 'TOPIC_MISMATCH';
      attempt.contentMatched = false;
      attempt.error = 'Fetched ACRA annual-return page lacks an operative company filing rule.';
      return undefined;
    }
    const fetchedRecord = makeLiveCandidateEvidence(topic, pointer, result.pageTitle || pointer?.documentTitle || topic.title, result.finalUrl, excerpt, result.contentHash, result.retrievedAt);
    const extractedDocument = extractedDocuments.get(candidateUrl);
    if (extractedDocument) fetchedRecord.sourceLocator = extractedDocument.sourceLocator;
    const record = fetchedRecord;
    records.push(record);
    const fetchedBodyContext = fetchedHtmlContexts.get(candidateUrl);
    const recordHash = record.documentHash || record.contentHash;
    if (fetchedBodyContext && recordHash && recordHash === fetchedBodyContext.documentHash &&
        record.canonicalSourceUrl === fetchedBodyContext.canonicalUrl && documentContextDate) {
      admittedDocumentContexts.set(record.id, {
        recordId: record.id,
        documentHash: recordHash,
        canonicalUrl: record.canonicalSourceUrl,
        targetDate: documentContextDate,
        completeness: 'COMPLETE',
        sourceText: fetchedBodyContext.sourceText
      });
    }
    if (!pointer) discoveredEvidenceIds.add(record.id);
    finalVerifiedUrls.add(result.finalUrl);
    return record;
  };

  const topicWork = topicsRequiringFallback.map(topic => {
    const pointers = [...new Set(topic.sourceRecordIds)]
      .map(id => retriever.getSourceById(id) as SourceMapPointer | undefined)
      .filter((record): record is SourceMapPointer => Boolean(
        record && record.recordRole === 'SOURCE_MAP_POINTER' && record.groundingEligible === false &&
        record.lifecycleState === 'ACTIVE' && record.urlVerificationStatus === 'VERIFIED' &&
        hasVerifiedSourceUrlProvenance(record) &&
        record.sourceMapTopicIds?.includes(topic.id) &&
        isSourceMapRelevantToQuery(record, query) &&
        // A framework overview can route framework-level questions only. It
        // cannot be used as a substitute for one of this registry's narrow
        // mapped standard topics.
        record.sourceMapScope !== 'FRAMEWORK'
      ));
    const historicalStatutoryQuery = Boolean(discoveryProviderForTopic(topic)) &&
      targetDateResolution.dateRole !== 'CURRENT_WORKFLOW_FACT' && Boolean(
        isUndatedHistoricalStatutoryRequest(topic, query) || targetIsHistorical
      );
    const applicablePointers = pointers.filter(pointer => hasVerifiedHistoricalStatutoryScope(topic, pointer, targetDate, targetIsHistorical, query));
    return { topic, pointers, applicablePointers, historicalStatutoryQuery };
  });

  const currentTrace = (): SourceMapFallbackTrace => ({
    path: records.length ? (discoveredEvidenceIds.size ? 'DISCOVERED_SOURCE' : 'MAPPED_SOURCE') : sourceMapIds.size ? 'MAPPED_SOURCE_REJECTED' : 'NO_VERIFIED_MAP',
    sourceMapIds: [...sourceMapIds],
    selectedRecordIds: records.map(record => record.id),
    finalVerifiedUrls: [...finalVerifiedUrls],
    candidateOnly: records.length > 0,
    attempts,
    discoveryFetchAttempts,
    coverageDecisions
  });
  const captureCoverageDecision = (
    scope: 'TOPIC' | 'REGISTERED',
    targetTopics: readonly MappedCoverageTopic[],
    admissionTopics: readonly MappedCoverageTopic[],
    assessment: EvidenceQualityAssessment
  ): void => {
    coverageDecisions.push({
      scope,
      targetTopicIds: targetTopics.map(topic => topic.id).slice(0, 20),
      admissionTopicIds: admissionTopics.map(topic => topic.id).slice(0, 20),
      eligibleRecordIds: assessment.eligibleRecords.map(record => record.id).slice(0, 20),
      rejectedRecords: assessment.rejectedRecords.slice(0, 12).map(rejection => ({
        recordId: rejection.recordId,
        code: rejection.code,
        reason: rejection.reason.slice(0, 240)
      })),
      uncoveredTopicIds: assessment.uncoveredTopicIds.slice(0, 20),
      uncoveredConcepts: (assessment.uncoveredConcepts || []).slice(0, 20)
    });
    if (coverageDecisions.length > 24) coverageDecisions.shift();
  };
  const hasAdequateCoverage = (topics: readonly MappedCoverageTopic[]): boolean => {
    if (topics.length === 0) return false;
    const registeredTopics = topics.filter(topic => !topic.id.startsWith('iras-authority-query-'));
    const provisional = topics.filter(topic => topic.id.startsWith('iras-authority-query-'));
    const irasTopics = registeredTopics.filter(topic => topic.domainId.startsWith('IRAS_'));
    const nonIrasTopics = [
      ...registeredTopics.filter(topic => !topic.domainId.startsWith('IRAS_')),
      ...provisional.filter(topic => !topic.domainId.startsWith('IRAS_'))
    ];
    const nonIrasCovered = nonIrasTopics.every(topic => records.some(record => record.tags.includes(topic.id) &&
        (topic.id !== 'acra_annual-returns' || !isAcraAnnualReturnDeadlineQuestion(query) ||
          supportsAcraAnnualReturnDeadlineEvidence(record.sourceText)) &&
        attempts.some(attempt => attempt.topicId === topic.id && attempt.fetchStatus === 'SUCCESS' &&
          attempt.titleMatched && attempt.contentMatched && attempt.finalUrl === record.canonicalSourceUrl)));
    if (!nonIrasCovered) return false;
    const irasProvisional = provisional.filter(topic => topic.domainId.startsWith('IRAS_'));
    if (irasTopics.length === 0 && irasProvisional.length === 0) return registeredTopics.length > 0 || nonIrasTopics.length > 0;
    // A concept-only provisional target can be supported by a fetched record
    // admitted through its registered topic in the same already-routed IRAS
    // domain. Include those registered topics for evidence admission, while
    // retaining `topics` as the only requested target for this decision.
    const provisionalAdmissionTopics = irasProvisional.length > 0
      ? topicsRequiringFallback.filter(topic => topic.domainId === irasProvisional[0].domainId && topic.domainId.startsWith('IRAS_'))
      : [];
    const admissionTopics = [...new Map([...irasTopics, ...provisionalAdmissionTopics].map(topic => [topic.id, topic])).values()];
    const assessment = evaluateEvidenceQuality({
      query,
      topicIds: admissionTopics.map(topic => topic.id),
      provisionalTopics: provisional,
      records,
      missingFacts: [],
      requestedConcepts,
      ...scopedEvidenceRuleInput,
      authorities: ['IRAS'],
      referenceDate: options.referenceDate || TargetDateResolver.CURRENT_SYSTEM_DATE,
      sourceMapFallbackTrace: currentTrace()
    });
    captureCoverageDecision('TOPIC', topics, admissionTopics, assessment);
    const requestedTargetsCovered = topics.every(topic =>
      !topic.domainId.startsWith('IRAS_') || assessment.coveredTopicIds.includes(topic.id)
    );
    return requestedTargetsCovered && assessment.eligibleRecords.length > 0;
  };
  const topicCovered = (topic: MappedCoverageTopic): boolean => hasAdequateCoverage([topic]);
  const registeredCoverageAssessment = (): EvidenceQualityAssessment => {
    const registeredTopics = topicsRequiringFallback.filter(topic => topic.domainId.startsWith('IRAS_'));
    const assessment = evaluateEvidenceQuality({
      query,
      topicIds: registeredTopics.map(topic => topic.id),
      provisionalTopics,
      records,
      missingFacts: [],
      requestedConcepts,
      ...scopedEvidenceRuleInput,
      authorities: ['IRAS'],
      referenceDate: options.referenceDate || TargetDateResolver.CURRENT_SYSTEM_DATE,
      sourceMapFallbackTrace: currentTrace()
    });
    captureCoverageDecision('REGISTERED', [...registeredTopics, ...provisionalTopics], registeredTopics, assessment);
    return assessment;
  };
  const unresolvedRegisteredTopics = (): MappedCoverageTopic[] => {
    if (topicsRequiringFallback.length === 0) return [];
    const uncovered = new Set(registeredCoverageAssessment().uncoveredTopicIds);
    return topicsRequiringFallback.filter(topic => topic.domainId.startsWith('IRAS_')
      ? uncovered.has(topic.id)
      : !hasAdequateCoverage([topic]));
  };
  // Stage 1: try every applicable reviewed map before beginning any discovery.
  for (const { topic, applicablePointers, historicalStatutoryQuery } of topicWork) {
    mappedStageAttempted ||= applicablePointers.length > 0;
    if (historicalStatutoryQuery && applicablePointers.length === 0) {
      attempts.push({ topicId: topic.id, fetchStatus: 'HISTORICAL_SCOPE_UNVERIFIED', titleMatched: false, contentMatched: false,
        error: 'No reviewed source-map pointer validity window covers the requested historical statutory period.' });
      // Try only a known, explicitly dated rule pointer. Its actual body must
      // separately prove the date and every rule premise before admission.
      const request = { authority: topic.authorities[0] || '', topicId: topic.id, query,
        subject: options.evidenceScope?.context.primarySubject || topic.title, sourceText: '' };
      for (const pointer of practicalExpansionPointers(request)) {
        if (knowledgePointerCoversDate({ ...request, officialUrl: pointer.url }, targetDate)) {
          await tryFetch(topic, pointer.url, undefined, 'MAPPED_SOURCE', pointer.title);
        }
      }
      continue;
    }
    for (const pointer of applicablePointers) {
      sourceMapIds.add(pointer.id);
      if (!isApprovedSingaporeSourceUrl(pointer.officialSourceUrl)) {
        attempts.push({ topicId: topic.id, sourceMapId: pointer.id, fetchStatus: 'UNAUTHORIZED_DOMAIN_ACCESS', titleMatched: false, contentMatched: false, error: 'Mapped URL is outside approved official sources.' });
        continue;
      }
      await tryFetch(topic, pointer.officialSourceUrl, pointer, 'MAPPED_SOURCE');
    }
    // The toolkit is a current retrieval pointer; it does not activate a source
    // or establish historical applicability. Its body must still prove the rule.
    if (topic.id === 'mas-regulatory-reporting' && !historicalStatutoryQuery &&
        supportMomAcraMasExpansionRule({ authority: 'MAS', topicId: topic.id, query,
          subject: options.evidenceScope?.context.primarySubject || topic.title,
          sourceText: '', officialUrl: MAS_VCFM_TOOLKIT_URL }) !== undefined) {
      mappedStageAttempted = true;
      sourceMapIds.add('MAS_VCFM_COMPLIANCE_TOOLKIT_CURRENT');
      await tryFetch(topic, MAS_VCFM_TOOLKIT_URL, undefined, 'MAPPED_SOURCE',
        'Compliance Toolkit for Venture Capital Fund Managers');
    }
    if (!historicalStatutoryQuery) {
      const expansionRequest = { authority: topic.authorities[0] || '', topicId: topic.id, query,
        subject: options.evidenceScope?.context.primarySubject || topic.title, sourceText: '' };
      const mappedUrls = new Set(applicablePointers.map(pointer => pointer.officialSourceUrl));
      for (const pointer of practicalExpansionPointers(expansionRequest)) {
        // A current rule pointer may repeat a URL already represented by a
        // reviewed source-map pointer. Keep that page on the mapped path so a
        // duplicate fetch cannot relabel mapped evidence as discovered.
        if (mappedUrls.has(pointer.url)) continue;
        mappedStageAttempted = true;
        await tryFetch(topic, pointer.url, undefined, 'MAPPED_SOURCE', pointer.title);
      }
    }
  }
  const unresolvedAfterMapped = unresolvedRegisteredTopics();
  const mappedCoverageAdequate = topicsRequiringFallback.length > 0 && unresolvedAfterMapped.length === 0;

  const discoverSitemapForTopic = async (topic: MappedCoverageTopic, isAuthorityQuery: boolean): Promise<void> => {
    throwIfRequestAborted(options.signal);
    if (discoveryCapReached()) return;
    const work = topicWork.find(item => item.topic.id === topic.id);
    // Discovered pages have no reviewed period-specific validity metadata.
    if (work?.historicalStatutoryQuery) return;
    const approvedHosts = discoveryHostsForTopic(topic);
    if (approvedHosts.length === 0) return;
    const expectedPointers = work?.pointers || [];
    const declaredSourceUrls = expectedPointers.map(pointer => pointer.officialSourceUrl)
      .filter((url): url is string => Boolean(url));
    const providerConfig = discoveryProviderForTopic(topic);
    const discoveryRequest: OfficialSourceDiscoveryRequest = {
      query: scopedDiscoveryQuery,
      scopeQuery: query,
      authority: topic.authorities[0],
      topicId: topic.id,
      topicDomainId: topic.domainId,
      topicTitle: topic.title,
      standardOrAct: topic.actOrStandard || topic.title,
      approvedHosts,
      topicHints: getTopicDiscoveryHints(topic),
      expectedTitles: expectedPointers.map(pointer => pointer.documentTitle),
      declaredSourceUrls,
      sitemapUrls: providerConfig?.sitemapUrls,
      preferredHosts: providerConfig?.preferredHosts,
      searchSite: providerConfig?.searchSite,
      searchEndpoint: providerConfig?.searchEndpoint,
      searchRedirectHost: providerConfig?.searchRedirectHost,
      searchRedirectParameter: providerConfig?.searchRedirectParameter,
      lexicalDiscovery: providerConfig?.lexicalDiscovery,
      authorityLevelFallback: isAuthorityQuery,
      maxCandidates: 4
    };
    let discoveredCandidates: string[] = [];
    try {
      sitemapStageAttempted = true;
      discoveredCandidates = await discoveryAdapter.discoverOfficialSourceCandidates(
        cloneOfficialSourceDiscoveryRequest(discoveryRequest), options.signal
      );
      throwIfRequestAborted(options.signal);
    } catch {
      throwIfRequestAborted(options.signal);
      // First-party discovery is optional and fail-closed. Mapped retrieval
      // results already collected remain available if the sitemap is down.
      discoveredCandidates = [];
    }
    for (const candidateUrl of discoveredCandidates) {
      throwIfRequestAborted(options.signal);
      if (!isApprovedDiscoveryCandidateUrl(candidateUrl, approvedHosts)) {
        attempts.push({ topicId: topic.id, candidateUrl, fetchStatus: 'UNAUTHORIZED_DOMAIN_ACCESS', titleMatched: false, contentMatched: false,
          discoveryStage: 'SITEMAP_DISCOVERY', error: 'Discovery candidate was not an HTTPS URL on an approved authority hostname.' });
      } else if (!isIrasSourceUrlAreaCompatible(topic.domainId, candidateUrl, declaredSourceUrls, query)) {
        attempts.push({ topicId: topic.id, candidateUrl, fetchStatus: 'DOMAIN_MISMATCH', titleMatched: false, contentMatched: false,
          discoveryStage: 'SITEMAP_DISCOVERY', error: 'Discovered IRAS URL tax area conflicts with the requested topic domain.' });
      } else if (!isOfficialSourceCandidateMateriallyRelevant(candidateUrl, discoveryRequest, discoveryAdapter.getCandidateTitle?.(candidateUrl))) {
        attempts.push({ topicId: topic.id, candidateUrl, fetchStatus: 'METADATA_IRRELEVANT', titleMatched: false, contentMatched: false,
          discoveryStage: 'SITEMAP_DISCOVERY', error: 'Candidate URL metadata does not materially match the requested topic.' });
      }
    }
    discoveredCandidates = discoveredCandidates.filter(candidateUrl =>
      isApprovedDiscoveryCandidateUrl(candidateUrl, approvedHosts) &&
      isIrasSourceUrlAreaCompatible(topic.domainId, candidateUrl, declaredSourceUrls, query) &&
      isOfficialSourceCandidateMateriallyRelevant(candidateUrl, discoveryRequest, discoveryAdapter.getCandidateTitle?.(candidateUrl))
    );
    for (const fetchAttempt of discoveryAdapter.getLastFetchTrace?.() || []) {
      discoveryFetchAttempts.push({
        topicId: fetchAttempt.topicId || topic.id,
        fetchStatus: fetchAttempt.status
      });
    }
    const candidateQueue: Array<LinkedOfficialCandidate & { depth: number }> = discoveredCandidates.slice(0, 4)
      .map(url => ({ url, title: discoveryAdapter.getCandidateTitle?.(url), discoverySourceUrl: '', depth: 0 }));
    const queuedUrls = new Set(candidateQueue.map(candidate => candidate.url));
    let linkedCandidateFetches = 0;
    let candidateFetches = 0;
    while (candidateQueue.length > 0 && candidateFetches < 6) {
      const candidate = candidateQueue.shift()!;
      const candidateUrl = candidate.url;
      let host = '';
      let protocol = '';
      try { const parsed = new URL(candidateUrl); host = parsed.hostname.toLowerCase(); protocol = parsed.protocol; } catch { /* reject below */ }
      if (protocol !== 'https:' || !approvedHosts.includes(host as typeof approvedHosts[number])) {
        attempts.push({ topicId: topic.id, fetchStatus: 'UNAUTHORIZED_DOMAIN_ACCESS', titleMatched: false, contentMatched: false, error: 'Discovery candidate was not from the restricted official-domain set.' });
        continue;
      }
      if (!isCachedDiscoveryTarget(candidateUrl) && discoveryCapReached()) break;
      candidateFetches++;
      const candidateRecord = await tryFetch(topic, candidateUrl, undefined, 'SITEMAP_DISCOVERY', candidate.title, candidate.discoverySourceUrl || undefined);
      // Stop as soon as this independently fetched page satisfies the routed
      // evidence scope. Related links are discovery aids, not a reason to
      // continue fetching after the request is already adequately covered.
      if (candidateRecord && topicCovered(topic)) break;
      // This is one bounded parent-to-leaf expansion. A fetched child that
      // supplies adequate topical evidence ends this route without crawling
      // that leaf's own related-content links.
      const children = candidate.depth >= 1 || linkedCandidateFetches >= 4 || discoveryCapReached()
        ? []
        : sitemapLinkedCandidates.get(`${topic.id}|${candidateUrl}`) || [];
      for (const child of children) {
        if (linkedCandidateFetches >= 4 || queuedUrls.has(child.url)) continue;
        queuedUrls.add(child.url);
        candidateQueue.unshift({ ...child, depth: candidate.depth + 1 });
        linkedCandidateFetches++;
      }
      // A fetched index page that lacks adequate content has already queued
      // its bounded explicit first-party leaves above.
    }
  };

  // Stage 2: discover from official indexes for each topic that remains
  // uncovered after the complete mapped-source pass.
  for (const topic of unresolvedAfterMapped) await discoverSitemapForTopic(topic, false);
  throwIfRequestAborted(options.signal);

  // Keep the validated issue-local discovery scope independent of registered
  // topic matches. Topic evidence still passes through the ordinary admission
  // and semantic-support checks before it can answer this issue.
  if (scopedAuthorityTopic) provisionalTopics.push(scopedAuthorityTopic);
  if (scopedAuthorityTopic && options.evidenceScope && options.evidenceScope.authority !== 'IRAS' &&
      provisionalTopics.includes(scopedAuthorityTopic)) {
    const scope = options.evidenceScope;
    const scopeLegacyDomains = new Set(scopedAuthorityTopic.legacyDomains);
    const contextDomain = Object.values(SINGAPORE_DOMAIN_TAXONOMY).find(domain => domain.id === scope.context.domainId);
    const contextDomainMatchesScope = contextDomain
      ? contextDomain.authorities.some(authority => authority === scope.authority) &&
        contextDomain.legacyDomains.some(domainId => scopeLegacyDomains.has(domainId))
      : [...scopeLegacyDomains].some(domainId => domainId === scope.context.domainId);
    const compatibleTopicDomainIds = new Set(Object.values(SINGAPORE_DOMAIN_TAXONOMY)
      .filter(domain => domain.authorities.some(authority => authority === scope.authority) &&
        domain.legacyDomains.some(domainId => scopeLegacyDomains.has(domainId)))
      .map(domain => domain.id));
    const sourceTopicsById = new Map(SINGAPORE_COVERAGE_REGISTRY.map(topic => [topic.id, topic]));
    const alreadyFetchedOrAttemptedUrls = new Set([
      ...attempts.map(attempt => attempt.candidateUrl).filter((url): url is string => Boolean(url)),
      ...successfulPageFetches.keys(),
      ...records.map(record => record.canonicalSourceUrl).filter((url): url is string => Boolean(url))
    ]);
    const primaryTerms = new Set(normalizeEvidenceText([scope.context.primarySubject, ...scope.context.concepts].join(' '))
      .split(' ').filter(term => term.length >= 3 && !AUTHORITY_QUERY_STOPWORDS.has(term)));
    const conceptTerms = new Set(normalizeEvidenceText(scope.requestedConcepts.flatMap(concept =>
      [concept.label, ...concept.terms]).join(' ')).split(' ')
      .filter(term => term.length >= 3 && !AUTHORITY_QUERY_STOPWORDS.has(term)));
    const populationTerms = new Set(normalizeEvidenceText(scope.context.population).split(' ')
      .filter(term => term.length >= 3 && !AUTHORITY_QUERY_STOPWORDS.has(term)));
    const expandTerm = (term: string): string[] => term.endsWith('ies') && term.length > 4
      ? [term, term.slice(0, -3) + 'y']
      : term.endsWith('s') && term.length > 4 && !/(ss|us|is)$/.test(term)
        ? [term, term.slice(0, -1)] : [term];
    const matchingTerms = (requested: Set<string>, metadata: readonly string[] | undefined): number => {
      const available = new Set((metadata || []).flatMap(value => normalizeEvidenceText(value).split(' ')));
      const expanded = new Set([...available].flatMap(expandTerm));
      return [...requested].filter(term => expandTerm(term).some(candidate => expanded.has(candidate))).length;
    };
    const candidatesByUrl = new Map<string, {
      pointer: ReturnType<typeof practicalExpansionDiscoveryPointers>[number];
      score: number;
      populationMatch: boolean;
    }>();
    if (contextDomainMatchesScope && scopeLegacyDomains.size > 0) for (const pointer of practicalExpansionDiscoveryPointers()) {
      if (pointer.authority !== scope.authority || !isApprovedSingaporeSourceUrl(pointer.url) ||
          alreadyFetchedOrAttemptedUrls.has(pointer.url)) continue;
      const compatibleTopicIds = pointer.topicIds.filter(topicId => {
        const sourceTopic = sourceTopicsById.get(topicId);
        return Boolean(sourceTopic && !sourceTopic.routingOnly && sourceTopic.status !== 'HISTORICAL' &&
          sourceTopic.authorities.some(authority => authority === scope.authority) &&
          compatibleTopicDomainIds.has(sourceTopic.domainId) &&
          sourceTopic.legacyDomains.some(domain => scopeLegacyDomains.has(domain)));
      });
      if (compatibleTopicIds.length === 0) continue;
      const titleTerms = [...(pointer.expectedTitles || []), pointer.title];
      const contentTerms = pointer.contentTerms || [];
      const populationMatch = Boolean(pointer.population &&
        normalizeEvidenceText(pointer.population) === normalizeEvidenceText(scope.context.population));
      const score = matchingTerms(conceptTerms, titleTerms) * 5 + matchingTerms(primaryTerms, titleTerms) * 3 +
        matchingTerms(conceptTerms, contentTerms) * 2 + matchingTerms(primaryTerms, contentTerms) +
        (pointer.population && matchingTerms(populationTerms, [pointer.population]) > 0 ? 1 : 0);
      if (score === 0 && !populationMatch) continue;
      const existing = candidatesByUrl.get(pointer.url);
      if (!existing || populationMatch && !existing.populationMatch ||
          populationMatch === existing.populationMatch && score > existing.score) {
        candidatesByUrl.set(pointer.url, { pointer, score, populationMatch });
      }
    }
    const seedCandidates = [...candidatesByUrl.values()].sort((left, right) =>
      Number(right.populationMatch) - Number(left.populationMatch) || right.score - left.score ||
      Number(left.pointer.documentKind === 'PDF' || (!left.pointer.documentKind && /\.pdf(?:$|[?#])/i.test(left.pointer.url))) -
        Number(right.pointer.documentKind === 'PDF' || (!right.pointer.documentKind && /\.pdf(?:$|[?#])/i.test(right.pointer.url))) ||
      left.pointer.url.localeCompare(right.pointer.url)).slice(0, 2);
    for (const candidate of seedCandidates) {
      await tryFetch(scopedAuthorityTopic, candidate.pointer.url, undefined, 'MAPPED_SOURCE', candidate.pointer.title,
        undefined, candidate.pointer);
    }
  }
  for (const topic of provisionalTopics.filter(candidate => !topicCovered(candidate))) {
    await discoverSitemapForTopic(topic, true);
  }
  const unresolvedAfterSitemap = [
    ...unresolvedRegisteredTopics(),
    ...provisionalTopics.filter(topic => !topicCovered(topic))
  ];
  const sitemapCoverageAdequate = unresolvedAfterSitemap.length === 0;

  const discoverOnlineForTopic = async (topic: MappedCoverageTopic, isAuthorityQuery: boolean): Promise<void> => {
    throwIfRequestAborted(options.signal);
    if (discoveryCapReached()) return;
    const work = topicWork.find(item => item.topic.id === topic.id);
    if (work?.historicalStatutoryQuery || topicCovered(topic)) return;
    const approvedHosts = discoveryHostsForTopic(topic);
    const providerConfig = discoveryProviderForTopic(topic);
    if (!providerConfig?.searchSite || !approvedHosts.includes(providerConfig.searchSite)) return;
    const expectedPointers = work?.pointers || [];
    const declaredSourceUrls = expectedPointers.map(pointer => pointer.officialSourceUrl)
      .filter((url): url is string => Boolean(url));
    const officialDomainSearchAdapter = options.officialDomainSearchAdapter || getDefaultOfficialDomainSearchAdapter(webRetriever, discoveryFetchOptions);
    const searchRequest: OfficialSourceDiscoveryRequest = {
      query: scopedDiscoveryQuery,
      scopeQuery: query,
      authority: topic.authorities[0],
      topicId: topic.id,
      topicDomainId: topic.domainId,
      topicTitle: topic.title,
      standardOrAct: topic.actOrStandard || topic.title,
      approvedHosts,
      topicHints: getTopicDiscoveryHints(topic),
      expectedTitles: expectedPointers.map(pointer => pointer.documentTitle),
      declaredSourceUrls,
      searchSite: providerConfig.searchSite,
      searchEndpoint: providerConfig.searchEndpoint,
      searchRedirectHost: providerConfig.searchRedirectHost,
      searchRedirectParameter: providerConfig.searchRedirectParameter,
      lexicalDiscovery: providerConfig.lexicalDiscovery,
      authorityLevelFallback: isAuthorityQuery,
      maxCandidates: 4
    };
    let searchCandidates: string[] = [];
    try {
      onlineSearchStageAttempted = true;
      searchCandidates = await officialDomainSearchAdapter.searchOfficialDomainCandidates(
        cloneOfficialSourceDiscoveryRequest(searchRequest), options.signal
      );
      throwIfRequestAborted(options.signal);
    } catch {
      throwIfRequestAborted(options.signal);
      searchCandidates = [];
    }
    for (const searchTrace of officialDomainSearchAdapter.getLastSearchTrace?.() || []) {
      if (searchTrace.status === 'NO_CANDIDATES') {
        attempts.push({ topicId: topic.id, fetchStatus: 'NO_CANDIDATES', titleMatched: false, contentMatched: false,
          discoveryStage: 'OFFICIAL_DOMAIN_SEARCH', searchQueryVariant: searchTrace.variant,
          error: searchTrace.reason || 'The restricted query variant produced no approved official URL candidates.' });
      }
    }
    for (const candidateUrl of searchCandidates) {
      throwIfRequestAborted(options.signal);
      if (!isApprovedDiscoveryCandidateUrl(candidateUrl, approvedHosts)) {
        attempts.push({ topicId: topic.id, candidateUrl, fetchStatus: 'UNAUTHORIZED_DOMAIN_ACCESS', titleMatched: false, contentMatched: false,
          discoveryStage: 'OFFICIAL_DOMAIN_SEARCH', searchQueryVariant: officialDomainSearchAdapter.getCandidateQueryVariant?.(candidateUrl),
          error: 'Online search candidate was not an HTTPS URL on an approved authority hostname.' });
      } else if (!isIrasSourceUrlAreaCompatible(topic.domainId, candidateUrl, declaredSourceUrls, query)) {
        attempts.push({ topicId: topic.id, candidateUrl, fetchStatus: 'DOMAIN_MISMATCH', titleMatched: false, contentMatched: false,
          discoveryStage: 'OFFICIAL_DOMAIN_SEARCH', searchQueryVariant: officialDomainSearchAdapter.getCandidateQueryVariant?.(candidateUrl),
          error: 'Discovered IRAS URL tax area conflicts with the requested topic domain.' });
      } else if (!isOfficialSourceCandidateMateriallyRelevant(candidateUrl, searchRequest, officialDomainSearchAdapter.getCandidateTitle?.(candidateUrl))) {
        attempts.push({ topicId: topic.id, candidateUrl, fetchStatus: 'METADATA_IRRELEVANT', titleMatched: false, contentMatched: false,
          discoveryStage: 'OFFICIAL_DOMAIN_SEARCH', searchQueryVariant: officialDomainSearchAdapter.getCandidateQueryVariant?.(candidateUrl),
          error: 'Candidate URL metadata does not materially match the requested topic.' });
      }
    }
    for (const candidateUrl of searchCandidates.filter(candidateUrl =>
      isApprovedDiscoveryCandidateUrl(candidateUrl, approvedHosts) &&
      isIrasSourceUrlAreaCompatible(topic.domainId, candidateUrl, declaredSourceUrls, query) &&
      isOfficialSourceCandidateMateriallyRelevant(candidateUrl, searchRequest, officialDomainSearchAdapter.getCandidateTitle?.(candidateUrl))
    ).slice(0, 4)) {
      throwIfRequestAborted(options.signal);
      let host = '';
      let protocol = '';
      try {
        const parsed = new URL(candidateUrl);
        host = parsed.hostname.toLowerCase();
        protocol = parsed.protocol;
      } catch { /* reject below */ }
      if (protocol !== 'https:' || !approvedHosts.includes(host as typeof approvedHosts[number])) {
        attempts.push({ topicId: topic.id, fetchStatus: 'UNAUTHORIZED_DOMAIN_ACCESS', titleMatched: false, contentMatched: false,
          discoveryStage: 'OFFICIAL_DOMAIN_SEARCH', searchQueryVariant: officialDomainSearchAdapter.getCandidateQueryVariant?.(candidateUrl),
          error: 'Online search candidate was not an HTTPS URL on an approved authority hostname.' });
        continue;
      }
      if (!isCachedDiscoveryTarget(candidateUrl) && discoveryCapReached()) break;
      const candidateRecord = await tryFetch(topic, candidateUrl, undefined, 'OFFICIAL_DOMAIN_SEARCH', officialDomainSearchAdapter.getCandidateTitle?.(candidateUrl));
      const candidateAttempt = attempts[attempts.length - 1];
      if (candidateAttempt?.candidateUrl === candidateUrl && candidateAttempt.discoveryStage === 'OFFICIAL_DOMAIN_SEARCH') {
        candidateAttempt.searchQueryVariant = officialDomainSearchAdapter.getCandidateQueryVariant?.(candidateUrl);
      }
      if (candidateRecord && topicCovered(topic)) break;
    }
  };

  // Stage 3 is reached only after all applicable sitemap candidates have been
  // attempted and at least one required scope remains uncovered.
  for (const topic of unresolvedAfterSitemap) {
    throwIfRequestAborted(options.signal);
    await discoverOnlineForTopic(topic, topic.id.startsWith('iras-authority-query-'));
  }
  throwIfRequestAborted(options.signal);

  const anyMappedAttempt = sourceMapIds.size > 0;
  const path: SourceMapFallbackTrace['path'] = records.length > 0
    ? (discoveredEvidenceIds.size > 0 ? 'DISCOVERED_SOURCE' : 'MAPPED_SOURCE')
    : anyMappedAttempt
      ? 'MAPPED_SOURCE_REJECTED'
      : 'NO_VERIFIED_MAP';
  const finalCoverageAdequate = sitemapCoverageAdequate ||
    (unresolvedRegisteredTopics().length === 0 && provisionalTopics.every(topicCovered));
  const stages: NonNullable<SourceMapFallbackTrace['stages']> = [
    { stage: 'LOCAL_VERIFIED', status: options.localEvidenceAdequate ? 'SUFFICIENT' : 'EXHAUSTED', reason: options.localEvidenceAdequate ? 'Reviewed local evidence covered the routed request; live discovery was not needed.' : 'Local retrieval was insufficient for at least one routed topic.' },
    { stage: 'MAPPED_SOURCE', status: mappedCoverageAdequate ? 'SUFFICIENT' : mappedStageAttempted ? 'EXHAUSTED' : 'SKIPPED', reason: mappedStageAttempted ? 'Every applicable reviewed source-map pointer was attempted before discovery; adequacy was checked against each routed topic.' : 'No applicable reviewed source-map pointer was available.' },
    { stage: 'SITEMAP_DISCOVERY', status: sitemapCoverageAdequate && sitemapStageAttempted ? 'SUFFICIENT' : sitemapStageAttempted ? 'EXHAUSTED' : 'SKIPPED', reason: sitemapStageAttempted ? 'Official sitemap candidates were separately fetched and evidence-gated for each still-uncovered scope.' : 'Sitemap discovery was not attempted for this request.' },
    { stage: 'OFFICIAL_DOMAIN_SEARCH', status: finalCoverageAdequate && onlineSearchStageAttempted ? 'SUFFICIENT' : onlineSearchStageAttempted ? 'EXHAUSTED' : 'SKIPPED', reason: onlineSearchStageAttempted ? 'Official-domain search candidates were separately fetched and evidence-gated after sitemap discovery.' : 'Official-domain search was not attempted for this request.' },
    ...(!finalCoverageAdequate ? [{ stage: 'INSUFFICIENT' as const, status: 'EXHAUSTED' as const, reason: 'Permitted official-source routes were exhausted without evidence covering every required topic scope.' }] : [])
  ];
  return {
    records,
    provisionalTopics,
    ...(admittedDocumentContexts.size > 0
      ? { documentContexts: [...admittedDocumentContexts.values()] }
      : {}),
    trace: {
      path,
      sourceMapIds: [...sourceMapIds],
      selectedRecordIds: records.map(record => record.id),
      finalVerifiedUrls: [...finalVerifiedUrls],
      candidateOnly: records.length > 0,
      attempts,
      discoveryFetchAttempts,
      coverageDecisions,
      stages
    }
  };
}

export function buildGroundingEvidenceTrace(context: GroundedReasoningContext): GroundingEvidenceTrace[] {
  const records = [...context.primaryEvidence, ...context.officialGuidance, ...context.curatedSummaries];
  return records.map(record => {
    const metadata = record as unknown as { groundingEligible?: boolean; recordRole?: string };
    const isCandidate = record.lifecycleState === 'CANDIDATE';
    return {
      recordId: record.id,
      lifecycleState: record.lifecycleState,
      groundingEligible: metadata.groundingEligible !== false && metadata.recordRole !== 'SOURCE_MAP_POINTER',
      provenance: record.provenance,
      officialSourceUrl: record.officialSourceUrl,
      ...(isCandidate ? { fetchStatus: 'SUCCESS', finalUrl: record.officialSourceUrl, topicMatched: true, titleMatched: true, contentMatched: true } : {}),
      candidateOnly: isCandidate
    };
  });
}

/**
 * Extracts facts explicitly stated in user input.
 */
export function extractUserFacts(
  query: string,
  scenario?: AccountingScenarioState | null,
  semanticUnderstanding?: TransactionUnderstanding | null
): string[] {
  const facts: string[] = [];
  const q = query.trim();

  // Currencies and amounts
  const amountMatches = q.match(/(?:sgd|\$|usd|eur|gbp)?\s*\d[\d,]*(?:\.\d+)?\s*(?:k|m|thousand|million|billion)?\b/gi);
  if (amountMatches && amountMatches.length > 0) {
    facts.push(`Numerical quantities stated: ${amountMatches.map(m => m.trim()).join(', ')}`);
  }

  // Dates
  const dateMatches = q.match(/\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/g);
  if (dateMatches && dateMatches.length > 0) {
    facts.push(`Transaction dates specified: ${dateMatches.join(', ')}`);
  }

  // Resolve semantic understanding: explicit parameter > scenario attached > synchronous deterministic parse
  const understanding = semanticUnderstanding || scenario?.semanticUnderstanding || defaultTransactionUnderstandingService.understandTransactionSync(query, scenario?.functionalCurrency || 'SGD');

  // Currency from structured understanding
  if (understanding?.currency?.value) {
    if (understanding.currency.value === 'USD') {
      facts.push('Foreign currency involved: USD');
    } else if (understanding.currency.value === 'SGD') {
      facts.push('Singapore Dollar (SGD) referenced');
    } else {
      facts.push(`Currency involved: ${understanding.currency.value}`);
    }
  }

  // Structured facts from understanding
  if (understanding) {
    if (understanding.transactionType && understanding.transactionType !== 'unclassified_transaction') {
      facts.push(`Transaction type: ${understanding.transactionType}`);
    }
    if (understanding.ownershipContext && understanding.ownershipContext !== 'unknown') {
      facts.push(`Ownership context: ${understanding.ownershipContext}`);
    }
    if (understanding.counterparty?.role && understanding.counterparty.role !== 'unknown') {
      facts.push(`Counterparty role: ${understanding.counterparty.role}`);
    }
    if (understanding.subject) {
      facts.push(`Transaction subject: ${understanding.subject}`);
    }
    if (understanding.amount !== undefined) {
      facts.push(`Stated transaction amount: ${understanding.amount}`);
    }
    if (understanding.paymentStatus && understanding.paymentStatus !== 'unknown') {
      facts.push(`Payment status: ${understanding.paymentStatus}`);
    }
  }

  if (scenario?.keyParameters) {
    for (const p of scenario.keyParameters) {
      if (p.badge !== 'Assumed Parameter' && !facts.some(f => f.includes(p.label))) {
        facts.push(`${p.label}: ${p.value}`);
      }
    }
  }

  return facts;
}

/**
 * Formulates deterministic application and calculation rules relevant to query.
 * Eliminates domain cross-contamination (e.g. no FX or lease rules in tax/employment queries).
 */
export function formulateApplicationRules(
  classification: QuestionClassificationResult,
  query: string
): string[] {
  const rules: string[] = [];
  const q = query.toLowerCase();

  // Computational double-entry balancing convention (strictly for transactions / journal requests)
  if (
    (q.includes('journal') || q.includes('entry') || q.includes('debit') || q.includes('credit') || classification.journalEntryRequired) &&
    (classification.intent === 'TRANSACTION' || classification.intent === 'HYBRID' || classification.journalEntryRequired)
  ) {
    rules.push('Calculation Rule: Sum of Debits must equal Sum of Credits exactly. Double-entry journals must balance to 2 decimal places.');
  }

  // Acquisition consideration arithmetic convention (strictly for trade discount purchase queries)
  if (q.includes('trade discount') || (q.includes('discount') && (q.includes('supplier') || q.includes('purchase') || q.includes('equipment') || q.includes('goods') || q.includes('invoice')))) {
    rules.push('Calculation Convention: Supplier trade discounts are deducted directly from the gross purchase price to derive initial cost consideration; trade discounts are not recorded as operating expenses.');
  }

  // Foreign currency transaction bifurcation arithmetic convention (strictly for forex / foreign currency queries)
  if (
    (q.includes('fx') || q.includes('forex') || q.includes('exchange rate') || (q.includes('foreign') && q.includes('currency')) || (q.includes('usd') && (q.includes('share') || q.includes('stock') || q.includes('gain')))) &&
    (classification.intent === 'TRANSACTION' || classification.accountingAnalysisRequired)
  ) {
    rules.push('Calculation Convention: Currency variance on monetary settlement is calculated as Foreign Amount * (Spot_disposal - Spot_acquisition); asset valuation variance is calculated as (Disposal_price - Cost_price) * Spot_disposal.');
  }

  // Cost allocation calculation convention (strictly for depreciation/amortization queries)
  if (
    (q.includes('depreciation') || q.includes('amortis') || q.includes('amortiz')) &&
    (classification.intent === 'TRANSACTION' || classification.accountingAnalysisRequired)
  ) {
    rules.push('Calculation Convention: Straight-line cost allocation formula is (Initial Cost - Residual Value) / Useful Life.');
  }

  return rules;
}

/**
 * Builds the provider-neutral GroundedReasoningContext.
 */
export async function buildGroundedReasoningContext(
  userInput: string,
  currentScenario?: AccountingScenarioState | null,
  retriever: ISourceRetriever = defaultAdvancedSourceRetriever,
  providerOrApiKey?: ProviderSettings | string,
  retrievalOptions: MappedFallbackOptions = {}
): Promise<GroundedReasoningContext> {
  const onLlmUsage = retrievalOptions.onLlmUsage;
  // 1. Inventory the exact original query before the existing interpretation
  // call. A supplied context/observation is reused without another call.
  let requestCompletenessContext = retrievalOptions.requestCompletenessContext;
  let initialQuestionUnderstanding = retrievalOptions.questionUnderstanding;
  if (!initialQuestionUnderstanding && requestCompletenessContext) {
    initialQuestionUnderstanding = readRequestCompletenessObservation(requestCompletenessContext, userInput) as SemanticQuestionUnderstanding | undefined;
    if (!initialQuestionUnderstanding) initialQuestionUnderstanding = { mode: 'DETERMINISTIC_FALLBACK' };
  }
  if (!initialQuestionUnderstanding) {
    if (requestCompletenessContext) {
      initialQuestionUnderstanding = { mode: 'DETERMINISTIC_FALLBACK' };
    } else {
      requestCompletenessContext = createRequestCompletenessContext(userInput);
      initialQuestionUnderstanding = await interpretSemanticQuestion(userInput, providerOrApiKey,
        undefined, undefined, retrievalOptions.signal,
        onLlmUsage && (usage => onLlmUsage('question_understanding', usage)));
    }
  }
  requestCompletenessContext = ensureRequestCompletenessContext(userInput, requestCompletenessContext, initialQuestionUnderstanding);
  const shared = retrievalOptions.resolvedRequest;
  const reconciledQuestion = shared?.query === userInput && !retrievalOptions.evidenceScope &&
    shared.plan.requestCompletenessContext === requestCompletenessContext
    ? shared.plan
    : reconcileQuestionUnderstanding(userInput, classifyQuestion(userInput), initialQuestionUnderstanding, requestCompletenessContext);
  requestCompletenessContext = reconciledQuestion.requestCompletenessContext;
  const classification = retrievalOptions.evidenceScope
    ? {
      ...reconciledQuestion.classification,
      primaryDomain: retrievalOptions.evidenceScope.domain === 'IRAS_GST' ? 'GST' as const : 'TAX' as const,
      domains: [...new Set(getCoverageTopicsByIds(retrievalOptions.evidenceScope.topicIds)
        .filter(topic => topicMatchesEvidenceScope(topic, retrievalOptions.evidenceScope))
        .map(topic => topic.domainId))],
      topicIds: [...retrievalOptions.evidenceScope.topicIds],
      authorities: ['IRAS' as const],
      multiAuthority: false,
      accountingAnalysisRequired: false,
      taxAnalysisRequired: true,
      regulatoryAnalysisRequired: false,
      calculationRequired: false,
      journalEntryRequired: false,
      intent: 'STATUTORY_ADVISORY' as const,
      missingFacts: [],
      missingFactDomains: []
    }
    : reconciledQuestion.classification;
  const questionUnderstanding = reconciledQuestion.understanding;
  const irasPolicy = usesIrasEvidencePolicy(classification, userInput);
  const hasContextualPriorReference = !startsNewAccountingScenario(userInput, currentScenario) &&
    (isShortSemanticFollowUp(userInput, currentScenario) || hasExplicitPriorFactReference(userInput, currentScenario));
  const ignorePriorAccountingContext = Boolean(irasPolicy &&
    !classification.accountingAnalysisRequired && !classification.journalEntryRequired &&
    (!questionUnderstanding.interpretation || questionUnderstanding.interpretation.requestedOperation !== 'PREPARE_JOURNAL') &&
    !hasContextualPriorReference);
  const relevantScenario = ignorePriorAccountingContext ? null : currentScenario;
  const conversationContext = extractAccountingContext(relevantScenario);
  const interpretation = questionUnderstanding.interpretation;
  const pureStatutoryAdvisory = classification.intent === 'STATUTORY_ADVISORY' &&
    classification.primaryDomain !== 'GENERAL' && classification.regulatoryAnalysisRequired &&
    !classification.accountingAnalysisRequired && !classification.journalEntryRequired &&
    !retrievalOptions.journalRequested && !retrievalOptions.hasImages &&
    (!relevantScenario || relevantScenario.scenarioType === 'AUTHORITY_ADVISORY') &&
    interpretation !== undefined && interpretation.requestedOperation !== 'PREPARE_JOURNAL' &&
    interpretation.domain !== 'UNKNOWN' && interpretation.domain !== 'ACCOUNTING' &&
    !interpretation.issues?.some(issue => issue.domain === 'ACCOUNTING' || issue.domain === 'UNKNOWN' ||
      issue.operation === 'PREPARE_JOURNAL') &&
    classification.authorities.some(authority => ['CPF', 'MOM', 'ACRA', 'MAS'].includes(authority));
  const imageOnly = retrievalOptions.hasImages && !userInput.trim();
  // In a fresh, accounting-only sequence, a scalar transaction extraction
  // loses event ownership. Let the journal decision classify each event.
  const accountingOnly = !interpretation || (interpretation.domain === 'ACCOUNTING' &&
    interpretation.issues?.every(issue => issue.domain === 'ACCOUNTING'));
  const freshJournal = !imageOnly && !retrievalOptions.hasImages && !relevantScenario && !irasPolicy &&
    retrievalOptions.journalRequested && accountingOnly &&
    !classification.taxAnalysisRequired && !classification.regulatoryAnalysisRequired;
  const eventSources = freshJournal ? (eventClauseSources(userInput) ?? pricedEventSources(userInput)) : undefined;
  const movement = freshJournal && !eventSources ? paymentFacts(userInput) : undefined;
  // The provider chooses the counter-account. Only the direction and
  // payment method are supplied, never the offline account suggestion.
  const singlePayment = movement ? { instrument: movement.instrument, flow: movement.flow, suggested: movement.suggested } : undefined;
  // Reuse a single explicit local price when the request and the semantic
  // interpretation agree on journal preparation. The model chooses accounts.
  const statedPrice = freshJournal && !eventSources && !singlePayment && requestsJournal(userInput) &&
    // A card payment needs the cardholder and liability identified separately.
    !/\bcards?\b/i.test(userInput) &&
    interpretation?.issues?.length === 1 && interpretation.issues[0].operation === 'PREPARE_JOURNAL' &&
    !hasForeignCurrencyMention(userInput) && !hasUnresolvedMonetaryAmount(userInput)
    ? defaultTransactionUnderstandingService.extractExplicitMonetaryMentionsSync(userInput) : [];
  const singleLocalPrice = statedPrice.length === 1 && statedPrice[0].currency === 'SGD' &&
    statedPrice[0].start >= 0 && statedPrice[0].valueCents > 0;
  const numberedSources = freshJournal && !singlePayment && (eventSources || singleLocalPrice)
    ? economicSources(userInput) : undefined;
  const semanticUnderstanding = await defaultTransactionUnderstandingService.understandTransaction(
    userInput,
    relevantScenario?.functionalCurrency || 'SGD',
    'SG',
    irasPolicy || pureStatutoryAdvisory || imageOnly || eventSources || singlePayment || singleLocalPrice ? undefined : providerOrApiKey,
    conversationContext,
    retrievalOptions.signal,
    onLlmUsage && (usage => onLlmUsage('transaction_understanding', usage))
  );

  // 2. Share the conflict-safe canonical routing hints with evaluation tooling.
  const retrievalHints = buildClassificationRetrievalHints(classification);
  // The governed response covers IRAS evidence only. Keep mixed-domain
  // classification for the answer, but rank local candidates inside the IRAS
  // topic/authority scope before the retriever applies its result limit.
  // Keep a transient full-query scope beside any registered routing topics.
  // The registry is a routing aid: a lexical topic hit can cover one concept
  // while the rest of the user's IRAS question still needs discovery.
  const semanticIrasContext = irasPolicy ? retrievalOptions.evidenceScope ? {
    domainId: retrievalOptions.evidenceScope.context.domainId,
    population: retrievalOptions.evidenceScope.context.population,
    primarySubject: retrievalOptions.evidenceScope.context.primarySubject,
    concepts: retrievalOptions.evidenceScope.context.concepts,
    requestedConcepts: retrievalOptions.evidenceScope.requestedConcepts,
    mappedTopicIds: retrievalOptions.evidenceScope.topicIds,
    requestedOperation: retrievalOptions.evidenceScope.context.requestedOperation
  } : getSemanticIrasDiscoveryContext(questionUnderstanding, userInput) : undefined;
  const scopedEvidenceRuleInput = {
    ...(retrievalOptions.evidenceScope?.context.primarySubject.trim()
      ? { scopedSubject: retrievalOptions.evidenceScope.context.primarySubject }
      : semanticIrasContext?.primarySubject?.trim() ? { scopedSubject: semanticIrasContext.primarySubject } : {}),
    ...(retrievalOptions.evidenceScope?.context.population
      ? { scopedPopulation: retrievalOptions.evidenceScope.context.population }
      : semanticIrasContext?.population ? { scopedPopulation: semanticIrasContext.population } : {})
  };
  const requestedConcepts = retrievalOptions.evidenceScope?.requestedConcepts ||
    semanticIrasContext?.requestedConcepts || getRequestedQuestionConcepts(userInput, questionUnderstanding);
  // In a motor-car-only request, the general input-tax hit is contextual.
  const motorCarOnlyRecovery = !retrievalOptions.evidenceScope && semanticIrasContext?.domainId === 'IRAS_GST' &&
    isMotorCarOnlyInputTaxRequest(userInput, questionUnderstanding.interpretation, requestedConcepts);
  // A calculation provides a candidate reference, never evidence. Resolve
  // through the existing topic map and normal admission path. Do not expand
  // scoped workstreams or mix tax domains.
  const topics = retrievalOptions.evidenceScope?.topicIds || retrievalHints.topicIds || [];
  const candidateTopics: string[] = [];
  if (irasPolicy && !retrievalOptions.evidenceScope && !topics.length &&
      !classification.multiAuthority && !classification.journalEntryRequired) {
    const candidates = evaluateSingaporeTaxPractical(userInput);
    if (candidates.length === 1) {
      const sourceId = candidates[0].sourceRecordId;
      const mapped = SINGAPORE_COVERAGE_REGISTRY.filter(topic => !topic.routingOnly &&
        topic.domainId.startsWith('IRAS_') && topic.sourceRecordIds.includes(sourceId) &&
        (topic.domainId === 'IRAS_GST') === (classification.primaryDomain === 'GST'));
      if (mapped.length === 1) candidateTopics.push(mapped[0].id);
    }
  }
  const evidenceTopics = getCoverageTopicsByIds([...topics, ...candidateTopics])
    .filter(topic => topicMatchesEvidenceScope(topic, retrievalOptions.evidenceScope) && !topic.routingOnly &&
      (!motorCarOnlyRecovery || topic.id !== 'iras-gst-input-tax'));
  const evidenceTopicIds = evidenceTopics.map(topic => topic.id);
  const irasTopicIds = evidenceTopics.filter(topic => topic.domainId.startsWith('IRAS_')).map(topic => topic.id);
  const semanticDiscoveryQuery = retrievalOptions.semanticDiscoveryQuery || (retrievalOptions.evidenceScope
    ? [userInput, retrievalOptions.evidenceScope.context.primarySubject, ...retrievalOptions.evidenceScope.context.concepts,
      ...requestedConcepts.map(concept => concept.label)].filter(Boolean).join(' ')
    : buildSemanticDiscoveryQuery(userInput, questionUnderstanding.interpretation));
  const authorityDiscoveryContexts = irasPolicy
    ? provisionalIrasConceptTopics(userInput, semanticIrasContext, requestedConcepts)
    : [];
  const localRetrievalHints = irasPolicy
    ? { ...retrievalHints, domain: undefined, authorities: ['IRAS' as const], topicIds: irasTopicIds }
    : retrievalHints;
  // Use the model's accounting concepts to rank candidates. Dates, authority
  // restrictions and evidence admission still use the original user text.
  const accountingTerms = questionUnderstanding.assessmentStatus === 'PASSED' &&
    interpretation?.domain === 'ACCOUNTING' && !irasPolicy && !retrievalOptions.evidenceScope
    ? [interpretation.primarySubject, ...interpretation.concepts.filter(c => c.role !== 'CONTEXT_ONLY').map(c => c.concept)]
      .join(' ').slice(0, 500) : '';
  const localRetrieved = await retriever.retrieveSources({
    query: userInput,
    ...(semanticIrasContext ? { semanticQuery: semanticDiscoveryQuery } : accountingTerms ? { semanticQuery: accountingTerms } : {}),
    ...(irasPolicy ? { requestedConcepts } : {}),
    ...localRetrievalHints,
    maxResults: GROUNDING_SOURCE_MAX_RESULTS,
    semanticContext: semanticUnderstanding
  });
  const contextualLocalRetrieved = [
    ...localRetrieved,
    ...getExplicitlyLinkedGstRateRecords(userInput, localRetrieved, retriever)
  ];
  const initiallyMatchedCoverage = evidenceTopics as MappedCoverageTopic[];
  const qualityScope = {
    query: userInput, topicIds: evidenceTopicIds,
    missingFacts: classification.missingFacts,
    requestedConcepts,
    ...scopedEvidenceRuleInput,
    authorities: ['IRAS' as const],
    referenceDate: retrievalOptions.referenceDate || TargetDateResolver.CURRENT_SYSTEM_DATE
  };
  const localQuality = irasPolicy ? applyPracticalTaxEvaluationCoverage(userInput, applyStandaloneGstCalculationCoverage(userInput, evaluateEvidenceQuality({
    ...qualityScope, records: contextualLocalRetrieved, provisionalTopics: authorityDiscoveryContexts
  }), classification.missingFacts)) : undefined;
  const localRetrievedIds = new Set(contextualLocalRetrieved.map(record => record.id));
  const locallyUncoveredConcepts = new Set(localQuality?.uncoveredConcepts || []);
  const uncoveredProvisionalDomains = new Set(authorityDiscoveryContexts
    .filter(topic => localQuality?.uncoveredTopicIds.includes(topic.id))
    .map(topic => topic.domainId));
  const normalFallbackTopicIds = [...new Set(retrievalOptions.localOnly ? [] : initiallyMatchedCoverage
    .filter(topic => !irasPolicy || topic.id.startsWith('iras-'))
    .filter(topic => localQuality && topic.id.startsWith('iras-')
      ? localQuality.uncoveredTopicIds.includes(topic.id) ||
        requestedConcepts.some(concept => locallyUncoveredConcepts.has(concept.label) &&
          evidenceTopicIds.includes(topic.id) &&
          (concept.topicIds.length === 0 || concept.topicIds.includes(topic.id)))
      : topic.status !== 'VALIDATED' || !topic.sourceRecordIds.some(id => localRetrievedIds.has(id)))
    .map(topic => topic.id))];
  const selectedFallbackDomains = new Set(getCoverageTopicsByIds(normalFallbackTopicIds)
    .filter(topic => topic.id.startsWith('iras-'))
    .map(topic => topic.domainId));
  const registeredTopicsForUncoveredProvisionalScope = retrievalOptions.localOnly ? [] : initiallyMatchedCoverage
    .filter(topic => topic.id.startsWith('iras-') && uncoveredProvisionalDomains.has(topic.domainId) &&
      !selectedFallbackDomains.has(topic.domainId))
    .map(topic => topic.id);
  const fallbackTopicIds = [...new Set([...normalFallbackTopicIds, ...registeredTopicsForUncoveredProvisionalScope])];
  const needsAuthorityFallback = Boolean(irasPolicy && localQuality &&
    (localQuality.status === 'INSUFFICIENT' || localQuality.uncoveredTopicIds.length > 0));
  const requestRetrieval = retrievalOptions.officialPageRequests
    ? retrievalOptions : createOfficialSourceRequestOptions(retrievalOptions);
  const mappedFallback = await resolveMappedOfficialSourceFallback(fallbackTopicIds, userInput, retriever, {
    ...requestRetrieval,
    ...(retrievalOptions.signal ? {
      fetchOptions: {
        ...requestRetrieval.fetchOptions,
        signal: retrievalOptions.fetchOptions?.signal && retrievalOptions.fetchOptions.signal !== retrievalOptions.signal
          ? AbortSignal.any([retrievalOptions.signal, retrievalOptions.fetchOptions.signal]) : retrievalOptions.signal,
        timeoutMs: getRequestTimeoutMs(retrievalOptions.signal, retrievalOptions.fetchOptions?.timeoutMs ?? 3000)
      }
    } : {}),
    questionUnderstanding,
    semanticDiscoveryQuery: semanticIrasContext ? semanticDiscoveryQuery : undefined,
    authorityLevelDiscovery: retrievalOptions.localOnly ? false : retrievalOptions.authorityLevelDiscovery ?? needsAuthorityFallback,
    localEvidenceAdequate: localQuality
      ? localQuality.uncoveredTopicIds.length === 0 && (localQuality.uncoveredConcepts?.length || 0) === 0 &&
        localQuality.eligibleRecords.length > 0
      : false
  }).catch(() => {
    throwIfRequestAborted(retrievalOptions.signal);
    return { records: [], provisionalTopics: [], documentContexts: undefined, trace: {
      path: 'MAPPED_SOURCE_REJECTED' as const, sourceMapIds: [], selectedRecordIds: [], finalVerifiedUrls: [],
      candidateOnly: false, attempts: [], stages: [
        { stage: 'MAPPED_SOURCE' as const, status: 'EXHAUSTED' as const, reason: 'Live official-source retrieval was unavailable.' }
      ]
    } };
  });
  throwIfRequestAborted(retrievalOptions.signal);
  const allRetrieved = [...contextualLocalRetrieved, ...mappedFallback.records];
  // The no-work path has no new records, scopes or live admission proof.
  // Reassess after attempted retrieval, including when it finds no records.
  const evidenceQuality = mappedFallback.trace.path === 'NOT_NEEDED' &&
      mappedFallback.records.length === 0 && mappedFallback.provisionalTopics.length === 0
    ? localQuality
    : irasPolicy ? applyPracticalTaxEvaluationCoverage(userInput, applyStandaloneGstCalculationCoverage(userInput, evaluateEvidenceQuality({
      ...qualityScope, records: allRetrieved, sourceMapFallbackTrace: mappedFallback.trace,
      provisionalTopics: mappedFallback.provisionalTopics.length ? mappedFallback.provisionalTopics : authorityDiscoveryContexts
    }), classification.missingFacts)) : undefined;
  const retrieved = evidenceQuality ? evidenceQuality.eligibleRecords : allRetrieved;

  // 3. Four-Tier Evidence Sorting based explicitly on evidenceTier
  const primaryEvidence: AuthoritativeSourceRecord[] = [];
  const officialGuidance: AuthoritativeSourceRecord[] = [];
  const curatedSummaries: AuthoritativeSourceRecord[] = [];

  for (const record of retrieved) {
    if (
      record.evidenceTier === 'PRIMARY_SOURCE' &&
      (record.sourceStatus === 'VERIFIED' || record.sourceStatus === 'HISTORICAL') &&
      record.isVerbatimText === true
    ) {
      primaryEvidence.push(record);
    } else if (record.evidenceTier === 'OFFICIAL_GUIDANCE') {
      officialGuidance.push(record);
    } else {
      curatedSummaries.push(record);
    }
  }

  // 4. Facts, Missing Facts, and Assumptions
  const userFacts = extractUserFacts(userInput, relevantScenario, semanticUnderstanding);
  const missingFacts = [...classification.missingFacts];
  if (!retrievalOptions.evidenceScope && evidenceTopicIds.some(isIrasWhtTopic) &&
      evidenceTopicIds.some(id => id.startsWith('iras-withholding-tax') || id === 'iras-wht-treaty-relief')) {
    missingFacts.push(IRAS_WHT_CASE_FACTS);
  }

  const isTransactionQuery =
    classification.intent === 'TRANSACTION' ||
    classification.intent === 'HYBRID' ||
    classification.journalEntryRequired;

  if (isTransactionQuery && semanticUnderstanding.factsMissing) {
    for (const mf of semanticUnderstanding.factsMissing) {
      // The scalar fallback has no perspective of its own. Preserve other
      // missing facts, including any raised by the journal decision itself.
      if (freshJournal && questionUnderstanding.assessmentStatus === 'PASSED' &&
          (interpretation?.population === 'COMPANY' ||
            ((singlePayment || numberedSources) && interpretation?.requestedOperation === 'PREPARE_JOURNAL' &&
             (interpretation.population === 'UNKNOWN' || !interpretation.population) &&
             (/^(?:we|our company|the company)\b/i.test(userInput.trim()) ||
              (singlePayment && /^(?:paid|received|collected|remitted|spent)\b/i.test(userInput.trim()))))) && semanticUnderstanding.extractionSource === 'deterministic_fallback' &&
          mf === 'Reporting entity perspective is unspecified') continue;
      // A scalar extraction cannot decide settlement timing for separate
      // events. Only suppress this generic gap on independently evidenced terms.
      if (mf === 'Settlement/payment timing is unspecified' && numberedSources &&
          semanticUnderstanding.extractionSource === 'deterministic_fallback' &&
          numberedSources.every(source => /\b(?:on (?:supplier )?credit|on \d+[- ]day terms|unpaid|invoiced|billed|petty cash|paid|received|collected|deposited|contract liabilities)\b/i.test(source))) continue;
      if (!missingFacts.includes(mf)) {
        missingFacts.push(mf);
      }
    }
  }

  // Assumptions: only when genuinely needed for an illustrative calculation/scenario
  const assumptions: ExplicitAssumption[] = [];
  if (relevantScenario?.assumptions) {
    assumptions.push(...relevantScenario.assumptions);
  }

  if (semanticUnderstanding.assumptions) {
    for (const asm of semanticUnderstanding.assumptions) {
      if (!assumptions.some(a => a.field === 'currency_assumption' || a.basisOrRationale === asm)) {
        assumptions.push({
          id: `sem-asm-${assumptions.length + 1}`,
          field: 'currency_or_transaction_parameter',
          assumedValue: asm,
          basisOrRationale: asm,
          materiality: 'LOW',
          userClarificationPrompt: 'Please confirm currency or transaction parameters if different.'
        });
      }
    }
  }

  // 5. Application and Calculation Rules
  const applicationRules = formulateApplicationRules(classification, userInput);

  return {
    classification,
    economicSources: !missingFacts.length &&
      !semanticUnderstanding.isHypothetical && !semanticUnderstanding.followUpAnalysis?.isFollowUp &&
      numberedSources ? numberedSources : undefined,
    eventSources,
    singlePayment,
    userFacts,
    missingFacts,
    assumptions,
    primaryEvidence,
    officialGuidance,
    curatedSummaries,
    ...(mappedFallback.documentContexts
      ? { documentContexts: mappedFallback.documentContexts }
      : {}),
    applicationRules,
    currentInformationRequired: classification.currentInformationRequired,
    semanticUnderstanding,
    questionUnderstanding,
    authorityIssue: retrievalOptions.authorityIssue,
    requestCompletenessContext,
    evidenceQuality,
    sourceMapFallbackTrace: mappedFallback.trace
  };
}

/**
 * Formats the GroundedReasoningContext into a comprehensive, evidence-first system prompt
 * shared identically by Gemini, OpenAI, and Azure OpenAI adapters.
 */
export function formatGroundedSystemPrompt(
  context: GroundedReasoningContext,
  standard: AccountingStandard
): string {
  if (context.evidenceQuality) return formatIrasEvidencePrompt(context);
  if (context.economicSources && !context.missingFacts.length &&
      context.classification.intent === 'TRANSACTION') return economicPrompt(context.economicSources);
  const stdLabel = standard === 'SFRS_I'
    ? 'Singapore Financial Reporting Standards (International) [SFRS(I)]'
    : 'International Financial Reporting Standards [IFRS]';

  let prompt = `You are an authoritative Senior Singapore Accounting & Statutory Research Assistant for professional accountants.
Your primary directive is to provide correct, authoritative, and traceable information under ${stdLabel} and Singapore statutory law.

================================================================================
EVIDENCE-FIRST REASONING PRINCIPLES (MANDATORY SAFEGUARDS)
================================================================================
1. EVIDENCE GROUNDING: Use the supplied evidence for authoritative legal and accounting claims.
2. ANSWER PRIORITY: Apply validated local rules and evidence first. Use live-fetched candidate pages only to fill an identified local coverage gap; they may supplement but must not override validated local knowledge.
3. LIVE CANDIDATE LIMIT: A live-fetched candidate page supports only what its fetched, topic-matched text actually says. An overview page does not establish paragraph-level requirements, detailed calculations, or other facts absent from that page.
4. ANTI-FABRICATION: You must NEVER invent standards, paragraph numbers, statutory sections, rates, thresholds, deadlines, or citations.
5. CURATED SUMMARY STATUS: Never treat a curated summary as verified primary-source text.
6. APPLICATION RULES: Never treat an application/calculation rule as statutory authority.
7. STRICT SEPARATION: Clearly distinguish in your reasoning and output:
   - User Facts: Stated explicitly by the user.
   - Missing Facts: Required to confirm accounting treatment but omitted by user.
   - Assumptions: Introduced SOLELY for illustrative calculations; never silently convert a missing fact into an established fact.
   - Evidence: Grounded in retrieved primary sources or curated standards.
   - Professional Analysis: Applying the evidence to facts.
   - Conclusion: Recommended accounting or tax treatment.
   - Illustrative Journal Entry: Presented ONLY if facts and recognition criteria support it (or marked strictly conditional).
8. TIME-SENSITIVITY & UNCERTAINTY HANDLING:
   When current information is required but available evidence is insufficient or unverified, state:
   "I couldn't verify the applicable current source from the available evidence."
   Do not silently answer from unverified model memory.
9. CITATION INTEGRITY: Do not invent a citation merely because the user asks for one. Tie citations strictly to verified records.
10. INCOMPLETE EVIDENCE: If evidence conflicts or is incomplete, state the limitation instead of guessing.
11. CONCEPTUAL EXPLANATIONS: General model knowledge may be used for explanatory context, but must NOT be presented as verified authoritative evidence or given fabricated citations.
12. SIMPLE-QUESTION DEFAULT: For a short request to define or explain a term, answer the question directly even when no repository record is retrieved. Give a concise general explanation, explicitly label it as general explanatory context, and do not invent a statute, regulator, section, rate, threshold, deadline, eligibility condition, or source link. Do NOT respond only with "I couldn't verify the applicable current source from the available evidence." That wording is reserved for a request that actually requires a current legal, regulatory, tax, rate, threshold, deadline, or eligibility conclusion.
`;

  // Keep the selected schema in the static prefix for provider prompt caching.
  if (context.classification.intent === 'STATUTORY_ADVISORY') {
    prompt += `
================================================================================
RESPONSE FORMAT SPECIFICATION (COMPACT STATUTORY DECISION SCHEMA)
================================================================================
CRITICAL FOR LATENCY & ACCURACY:
Do NOT write verbose markdown essays or redundant nested structures in JSON.
Deterministic application code automatically renders the markdown headers, citation badges, and UI cards.
Return ONLY this concise, compact JSON payload:
{
  "directAnswer": "Clear, direct answer. If no supplied evidence supports a legal claim, provide a general explanation clearly labelled as non-authoritative explanatory context rather than inventing a citation or returning only a verification disclaimer.",
  "keyRules": [
    "Specific statutory rule 1 with statutory numbers/thresholds/formula",
    "Specific statutory rule 2..."
  ],
  "caveats": [
    "Qualifying condition or exception 1..."
  ],
  "statuteReferences": [
    {
      "standard": "Act Name (e.g. Employment Act 1968)",
      "paragraph": "Section or Part (e.g. Part IV §38)",
      "authority": "MOM" | "CPF" | "IRAS" | "ACRA",
      "officialSourceUrl": "https://sso.agc.gov.sg/..."
    }
  ]
}
Return pure JSON only.
`;
  } else if (context.classification.intent === 'TRANSACTION' || context.classification.journalEntryRequired) {
    prompt += `
================================================================================
RESPONSE FORMAT SPECIFICATION (COMPACT TRANSACTION & JOURNAL DECISION SCHEMA)
================================================================================
CRITICAL FOR LATENCY & ACCURACY:
Omit monetary amounts from calculated fields. Verbatim source excerpts must retain original numbers. Do not add markdown.
The deterministic accounting engine automatically computes debit/credit balancing, monetary amounts, foreign exchange rates, and UI parameters.
Gemini must NOT calculate amounts, balances, or invent placeholder numbers ($1,000, $50,000, etc.). Focus strictly on accounting classification, applicable standard, required account names, categories, debit/credit orientation, and missing valuation facts.
${context.singlePayment
  ? `One completed payment. ${context.singlePayment.suggested ? 'Check the stated purpose against the engine suggestion "' + context.singlePayment.suggested + '". If supported, return that exact counterAccount only. Otherwise ask for clarification.' : ''} A bank payment identifies the instrument, not the expense. Choose Bank Charges only for the bank's own fees. Choose Prepayments for future coverage and Equipment for capitalised machinery. The engine knows the ${context.singlePayment.flow === 'in' ? 'DEBIT' : 'CREDIT'} to ASSET "${context.singlePayment.instrument}". Select only the opposite account using "counterAccount" with one exact name from ${JSON.stringify(paymentAccounts.filter(a => a.flow === context.singlePayment!.flow).map(a => a.name))}. Omit requiredAccounts for this choice. If none fits, omit counterAccount and use requiredAccounts for BOTH sides instead (each with accountName, category, debitCredit and rationale). If uncertain, omit both and ask for the missing fact.`
  : context.eventSources
  ? 'Use journalEvents only for distinct economic events. Omit requiredAccounts. A first entry records the gross obligation. A later payment clears it. An unpaid supplier invoice debits the expense or asset and credits Trade Payables. A billed service debits Trade Receivables and credits revenue. If the clauses describe just one posting, instead use requiredAccounts with accountName, category and debitCredit for each side.'
  : 'Choose exactly ONE array. Use requiredAccounts for a single simple posting (one debit and one credit). Use journalEvents for multiple events, split payments or an allocation. Omit the other array. When facts support an entry, include the accounts, not just prose. An invoice for completed work recognises revenue once. Later collection clears the receivable. A refundable deposit paid by the tenant creates a recoverable asset for that tenant.'}
For an amount-only correction to a clearly identified transaction, return the complete replacement posting with the same accounts. Never create a second event or post only the difference. Ask if the prior transaction is unclear.
Only request a date or counterparty name if it changes recognition, measurement or account selection.
Return ONLY this concise, compact JSON payload:
{
  "transactionNature": "Brief title/nature of the transaction",
  "treatment": "Explain the initial entry under ${stdLabel} and give debit and credit directions for any requested future recognition or reimbursement separately. Keep future events out of requiredAccounts.",
${context.singlePayment ? '  "counterAccount": "exact name from the list",' :
  context.eventSources ? '' : '  "requiredAccounts": [{"accountName":"account","category":"ASSET|LIABILITY|EQUITY|REVENUE|EXPENSE","debitCredit":"DEBIT|CREDIT","rationale":"why"}],'}
${context.eventSources ? '  "journalEvents": [{"sourceId":1,"title":"event","debit":{"name":"account","category":"ASSET"},"credit":{"name":"account","category":"LIABILITY"}}],' : ""}
  "bifurcateFx": true | false,
  "tradeDiscountHandling": "string",
  "missingFacts": ["Ask one short direct question per material gap preventing this entry. Exclude optional details. Return [] if ready. When asking, omit all posting arrays"],
  "assumptions": [
    { "field": "string", "assumedValue": "string", "basis": "string", "materiality": "HIGH" | "MEDIUM" | "LOW" }
  ],
  "citations": [
    {
      "standard": "SFRS(I) Standard or Act Name",
      "paragraph": "§Paragraph or Section",
      "authority": "ASC" | "ACRA" | "IRAS" | "MOM" | "CPF",
      "officialSourceUrl": "string"
    }
  ]
}
Return pure JSON only.
`;
  } else {
    prompt += `
================================================================================
RESPONSE FORMAT SPECIFICATION (COMPACT ACCOUNTING REASONING SCHEMA)
================================================================================
CRITICAL FOR LATENCY & ACCURACY:
Do NOT write verbose markdown essays or duplicate boilerplate. Focus strictly on professional reasoning and technical treatment.
Return ONLY this concise, compact JSON payload:
{
  "decision": "Core conclusion on recognition, measurement, or compliance",
  "treatment": "Detailed financial reporting treatment under ${stdLabel}",
  "reasoning": "Technical rationale applying the standard or statutory provision to user facts",
  "singaporeTaxImpact": "Tax deductibility under Income Tax Act, capital allowances, or GST impact",
  "missingFacts": ["Any missing material facts required before reaching final conclusion"],
  "assumptions": [
    { "field": "string", "assumedValue": "string", "basis": "string", "materiality": "HIGH" | "MEDIUM" | "LOW" }
  ],
  "citations": [
    {
      "standard": "Standard or Act Name",
      "paragraph": "§Paragraph or Section",
      "authority": "ASC" | "ACRA" | "IRAS" | "MOM" | "CPF",
      "officialSourceUrl": "string"
    }
  ]
}
Return pure JSON only.
`;
  }

  prompt += `
================================================================================
GROUNDED REASONING CONTEXT SUPPLIED TO YOU
================================================================================
`;

  // Section 1: User-Provided Facts
  prompt += `\n[1. USER-PROVIDED FACTS]\n`;
  if (context.userFacts.length > 0) {
    for (const fact of context.userFacts) {
      prompt += `• ${fact}\n`;
    }
  } else {
    prompt += `• None explicitly extracted from query.\n`;
  }

  if (context.singlePayment || context.classification.journalEntryRequired || context.classification.intent === 'TRANSACTION') {
    prompt += `\nClassify from the reporting entity's perspective. First identify the payer, beneficiary and performance date. A payment against a booked invoice clears the existing payable or receivable. A customer's payment before performance creates a liability. Subsequent performance releases it to revenue without another receipt. A current-period price concession reduces revenue unless a refund liability already exists. Distinguish a bank credit for new interest from collection of accrued interest. Do not assume a payment method from a transfer alone.\n`;
  }
  if (!context.singlePayment && (context.classification.journalEntryRequired || context.classification.intent === 'TRANSACTION')) {
    prompt += `\nFor multiple postings replace requiredAccounts with journalEvents, each with title, debit and credit (each side has name and category). For journalEvents ${context.eventSources ? 'use one integer sourceId per event, in order, exactly once. Omit source text.' : 'partition the entire current user query into consecutive verbatim source strings, including instructions.'} One stated SGD amount per event (or explicit fx:{currency,spotRate,fxGainAccount?,fxLossAccount?} when foreign currency and rate are stated). Optional paidVia (asset account) for a gross/payment split; or compound debits/credits arrays (at most one derivedRemainder:true or amountIndex). Use the same account name and category when clearing an obligation. For a simple SGD bank settlement of an earlier event you can set reuseClearedAccount:true with clears and omit only the linked account. Supply the bank credit for payment or bank debit for collection. For a purchase funded personally by a director, credit the liability to that director. Expense recognition draws on the original asset via allocation.basisEvent, whereas reimbursement clears the original liability. For immediate part payment use paidVia with the gross asset and payable, then clear only the unpaid portion. Later settlements MUST link via "clears" (1-based event index) or "clearsPrior" (prior open balance key/name), with optional settlementBasis:"EXPLICIT"|"FULL_REMAINING"|"FRACTION" and fraction:{numerator,denominator}. Optional gst:{ratePercent,basis:"EXCLUSIVE"|"INCLUSIVE",taxAccount}, allocation:{basis:"STRAIGHT_LINE",totalPeriods,elapsedPeriods,periodUnit:"MONTH"|"YEAR"|"DAY",basisEvent?,residualAmountIndex?}, or reverses (1-based event index). Use allowed account categories; do not invent dates, rates, periods, or amounts; omit unused arrays.\n`;
    if (context.eventSources) prompt += 'For separate events use journalEvents with the source IDs below. If an event spans multiple clauses or several events share one clause, use consecutive verbatim source strings covering the entire request instead of sourceId. Keep both the total and immediate part payment together for paidVia. Link later settlement to its original entry. Use settlementBasis:"EXPLICIT" for a stated partial payment or "FULL_REMAINING" only for full settlement without an amount. Keep sourceId and clears as integers. Never flatten separate entries into requiredAccounts.\n' + JSON.stringify(context.eventSources.map((text, i) => ({ sourceId: i + 1, text }))) + '\n';
  }

  // Section 1.1: Semantic Transaction Facts & Mandatory Guardrails
  if (context.semanticUnderstanding) {
    const sem = context.semanticUnderstanding;
    prompt += `\n[1.1 UNDERSTOOD TRANSACTION FACTS & MANDATORY ACCOUNTING GUARDRAILS]\n`;
    prompt += `• Reporting Entity: ${sem.reportingEntity.type.toUpperCase()}${sem.reportingEntity.description ? ` (${sem.reportingEntity.description})` : ''}\n`;
    if (sem.counterparty) {
      prompt += `• Counterparty Role: ${sem.counterparty.role.toUpperCase()}${sem.counterparty.description ? ` (${sem.counterparty.description})` : ''}\n`;
    }
    prompt += `• Ownership Context: ${(sem.ownershipContext || 'unknown').toUpperCase()}\n`;
    prompt += `• Payment Status: ${(sem.paymentStatus || 'unknown').toUpperCase()}\n`;
    prompt += `• Currency Fact: ${sem.currency.value || 'UNSPECIFIED'} (Source: ${sem.currency.source}, Confidence: ${sem.currency.confidence})\n`;
    if (sem.ownershipContext === 'own_equity') {
      prompt += `⚠️ MANDATORY GUARDRAIL (SFRS(I) 1-32 §33): The reporting entity is issuing its own equity. An entity's own shares can NEVER be recognized as a Financial Asset at FVTPL/FVTOCI. Credit Share Capital under Equity.\n`;
    }
    if (sem.currency.value === null || sem.currency.source === 'unknown') {
      prompt += `⚠️ MANDATORY GUARDRAIL: Currency is unspecified. Do NOT invent USD or execute foreign exchange translation.\n`;
    }
  }

  // Section 2: Missing Facts
  prompt += `\n[2. MISSING FACTS (FACTS REQUIRED BEFORE REACHING FINAL CONCLUSION)]\n`;
  if (context.missingFacts.length > 0) {
    for (const mf of context.missingFacts) {
      prompt += `⚠️ Missing Fact: ${mf}\n`;
    }
  } else {
    prompt += `• No material facts currently missing for general evaluation.\n`;
  }

  // Section 3: Explicit Assumptions
  prompt += `\n[3. EXPLICIT ASSUMPTIONS (ILLUSTRATIVE SCENARIO USE ONLY)]\n`;
  if (context.assumptions.length > 0) {
    for (const a of context.assumptions) {
      prompt += `• [${a.materiality} Materiality] ${a.field}: Assumed '${String(a.assumedValue)}' (${a.basisOrRationale})\n`;
    }
  } else {
    prompt += `• None assumed. Do not assume missing criteria are satisfied without explicitly marking them.\n`;
  }

  // Section 4: Authoritative Primary Source Evidence
  prompt += `\n[4. AUTHORITATIVE PRIMARY SOURCE EVIDENCE (VERBATIM STATUTES)]\n`;
  if (context.primaryEvidence.length > 0) {
    for (const p of context.primaryEvidence) {
      const freshnessLabel = p.freshnessStatus === 'HISTORICAL_SUPERSEDED'
        ? '[HISTORICAL / SUPERSEDED PROVISION]'
        : p.freshnessStatus === 'PENDING_EFFECTIVE'
        ? '[PENDING EFFECTIVE]'
        : p.freshnessStatus === 'AUDIT_OVERDUE'
        ? '[VERIFICATION REVIEW DUE]'
        : '[CURRENT PROVISION]';
      prompt += `### Primary Source: ${p.documentTitle} (${p.paragraphOrSection}) ${freshnessLabel}\n`;
      if (p.validFrom || p.validTo) {
        prompt += `Temporal Validity: ${p.validFrom || 'Initial'} to ${p.validTo || 'Present (In Force)'}\n`;
      }
      prompt += `Authority: ${p.authorityName} | Publisher: ${p.sourcePublisher}\n`;
      prompt += `Official URL: ${p.officialSourceUrl}\n`;
      prompt += `Verbatim Statutory Text:\n"${p.sourceText}"\n\n`;
    }
  } else {
    prompt += `• No verbatim primary statutory provision retrieved for this specific query.\n`;
  }

  // Section 5: Official Guidance
  prompt += `\n[5. OFFICIAL / CURATED GUIDANCE]\n`;
  if (context.officialGuidance.length > 0) {
    for (const g of context.officialGuidance) {
      const gMetadata = g as unknown as { recordRole?: string; lifecycleState?: string; sourceText?: string };
      const isLiveCandidate = gMetadata.recordRole === 'DISCOVERED_EVIDENCE' && gMetadata.lifecycleState === 'CANDIDATE';
      prompt += `### Guidance: ${g.documentTitle} (${g.paragraphOrSection})${isLiveCandidate ? ' [LIVE-FETCHED CANDIDATE — NOT LOCALLY VALIDATED]' : ''}\n`;
      prompt += `Authority: ${g.authorityName} | Publisher: ${g.sourcePublisher}\n`;
      prompt += `Summary: ${g.principleSummary}\n`;
      prompt += isLiveCandidate
        ? `Fetched page text (topic-matched overview only; do not infer detailed paragraph requirements or calculations absent from this text): ${g.sourceText}\n\n`
        : `Guidance Text: ${g.sourceText}\n\n`;
    }
  } else {
    prompt += `• No specific administrative guidance documents retrieved.\n`;
  }

  // Section 6: Curated Summaries (Needs Review)
  prompt += `\n[6. CURATED SUMMARIES (SFRS(I) STANDARDS & ACT SUMMARIES - NEEDS REVIEW)]\n`;
  if (context.curatedSummaries.length > 0) {
    for (const c of context.curatedSummaries) {
      const freshnessLabel = c.freshnessStatus === 'HISTORICAL_SUPERSEDED'
        ? '[HISTORICAL / SUPERSEDED PROVISION]'
        : c.freshnessStatus === 'PENDING_EFFECTIVE'
        ? '[PENDING EFFECTIVE]'
        : c.freshnessStatus === 'AUDIT_OVERDUE'
        ? '[VERIFICATION REVIEW DUE]'
        : '[CURRENT PROVISION]';
      prompt += `### Curated Standard/Statute Summary: ${c.documentTitle} (${c.paragraphOrSection}) ${freshnessLabel}\n`;
      if (c.validFrom || c.validTo) {
        prompt += `Temporal Validity: ${c.validFrom || 'Initial'} to ${c.validTo || 'Present (In Force)'}\n`;
      }
      prompt += `Authority: ${c.authorityName} | Instrument: ${c.legalOrStandardInstrument}\n`;
      prompt += `Official Source Portal: ${c.officialSourceUrl}\n`;
      prompt += `Status: ${c.sourceStatus} (${c.sourceType})\n`;
      prompt += `Principle / Summary: ${c.sourceText}\n\n`;
    }
  } else {
    prompt += `• No curated standard summaries retrieved.\n`;
  }

  // Section 7: Application & Calculation Rules
  prompt += `\n[7. APPLICATION & CALCULATION RULES (DETERMINISTIC LOGIC)]\n`;
  if (context.applicationRules.length > 0) {
    for (const r of context.applicationRules) {
      prompt += `• ${r}\n`;
    }
  } else {
    prompt += `• Standard accounting accrual and math balancing conventions apply.\n`;
  }

  return prompt;
}

/**
 * Post-processes an AI-generated accounting response:
 * 1. Executes post-generation citation verification on all returned citations.
 * 2. Applies deterministic accounting engine guardrails (balancing, FX bifurcation, trade discounts).
 * 3. Enforces uncertainty disclaimers when time-sensitive information is missing.
 * 4. Ensures strict separation of user facts, missing facts, and assumptions.
 */
export function postProcessAIResponse(
  parsed: any,
  currentScenario: AccountingScenarioState | null,
  userInput: string,
  groundedContext: GroundedReasoningContext,
  deterministicScenario?: AccountingScenarioState | null,
  standard: AccountingStandard = 'SFRS_I'
): {
  messageText: string;
  clarifications?: AccountingScenarioState["missingFields"];
  scenarioState: AccountingScenarioState;
  sourceMapFallbackTrace?: SourceMapFallbackTrace;
  groundingEvidence?: GroundingEvidenceTrace[];
} {
  const originalDecision = parsed;
  if (parsed && typeof parsed === 'object') {
    parsed = { ...parsed, effectiveDateOrTiming: undefined, uncertaintyDisclaimer: undefined };
  }
  if (currentScenario) {
    currentScenario = { ...currentScenario, effectiveDateOrTiming: undefined, uncertaintyDisclaimer: undefined };
  }
  if (groundedContext.evidenceQuality) {
    const taxClaimsWereOmitted = parsed?.taxClaims === undefined ||
      (Array.isArray(parsed.taxClaims) && parsed.taxClaims.length === 0);
    const canShowVerifiedSourceParagraphs = taxClaimsWereOmitted && groundedContext.evidenceQuality.eligibleRecords.length > 0;
    return renderIrasEvidenceResponse(parsed, groundedContext, userInput, deterministicScenario || null, standard,
      canShowVerifiedSourceParagraphs ? 'PROVIDER_NO_CLAIMS' : 'PROVIDER');
  }
  // Structured event choices are valid only for this turn's numbered sources.
  // Never accept a monetary payload alongside a classification.
  if (parsed?.economicEvents !== undefined || parsed?.missingFact !== undefined ||
      (groundedContext.economicSources && parsed?.directGroups !== undefined)) {
    const sources = groundedContext.economicSources;
    const allowed = sources && !currentScenario && !groundedContext.missingFacts.length &&
      groundedContext.classification.intent === 'TRANSACTION' &&
      (!deterministicScenario || (deterministicScenario.scenarioType === 'UNRECOGNIZED' &&
        !deterministicScenario.directGroups?.length && !deterministicScenario.missingFields?.length)) &&
      JSON.stringify(sources) === JSON.stringify(economicSources(userInput));
    return interpretEconomicEvents(allowed ? originalDecision : null, userInput);
  }
  // A provider may return only the non-cash side of a single payment.
  // Restore the known rail only for an exact catalogue match and direction.
  if (!currentScenario && groundedContext.singlePayment && parsed?.counterAccount === undefined &&
      Array.isArray(parsed?.requiredAccounts) && parsed.requiredAccounts.length === 1) {
    const account = parsed.requiredAccounts[0];
    const selected = paymentAccounts.find(item => item.name === account?.accountName);
    if (selected && account.category === selected.category &&
        account.debitCredit === (selected.flow === 'in' ? 'CREDIT' : 'DEBIT') &&
        account.amount === undefined && account.debit === undefined && account.credit === undefined) {
      parsed = { ...parsed, counterAccount: selected.name, requiredAccounts: [] };
    }
  }
  // Expand a single semantic choice only when the original evidence still
  // establishes exactly the movement presented to the provider.
  if (parsed?.counterAccount !== undefined) {
    const movement = groundedContext.singlePayment;
    const facts = movement && paymentFacts(userInput);
    const selected = paymentAccounts.find(a => a.name === parsed.counterAccount);
    const onlyChoice = [parsed.requiredAccounts, parsed.directGroups, parsed.journalEvents, parsed.missingFacts]
      .every(value => value === undefined || (Array.isArray(value) && !value.length));
    if (!currentScenario && onlyChoice && movement && facts && selected && selected.flow === facts.flow &&
        (selected.name !== 'Bank Charges' || facts.suggested === 'Bank Charges') &&
        (!facts.suggested || selected.name === facts.suggested) &&
        movement.flow === facts.flow && movement.instrument === facts.instrument) {
      const funds = { accountName: facts.instrument, category: 'ASSET' };
      const other = { accountName: selected.name, category: selected.category };
      const pair = facts.flow === 'in' ? [funds, other] : [other, funds];
      parsed = { ...parsed, requiredAccounts: pair.map((account, index) => ({
        ...account, debitCredit: index === 0 ? 'DEBIT' : 'CREDIT'
      })) };
    } else {
      parsed = { missingFacts: ['Confirm the account and payment direction before posting.'] };
    }
  }
  // If parsed is a compact decision (has directAnswer, treatment, decision, requiredAccounts, or lacks directGroups and messageText),
  // delegate to assembleDeterministicResponse which compiles the complete verified markdown, journal entries, and scenario state.
  const isCompactPayload = Boolean(
    parsed &&
    (parsed.directAnswer !== undefined ||
     parsed.journalEvents !== undefined ||
     parsed.requiredAccounts !== undefined ||
     (parsed.treatment !== undefined && (!parsed.directGroups || parsed.directGroups.length === 0)) ||
     (parsed.decision !== undefined && (!parsed.directGroups || parsed.directGroups.length === 0)) ||
     (!parsed.messageText && (!parsed.directGroups || parsed.directGroups.length === 0)))
  );

  // A settlement is a state transition, not an invitation for the model to
  // propose a fresh journal.  In particular, an AI payload may use the right
  // title while supplying unrelated lines (for example an entertainment
  // expense).  Route *all* settlement payload shapes through the deterministic
  // assembler, which resolves the target against committed balances first.
  const isSettlementFollowUp =
    groundedContext.semanticUnderstanding?.followUpAnalysis?.eventType === 'settlement' ||
    groundedContext.semanticUnderstanding?.followUpAnalysis?.eventType === 'partial_settlement';

  if (isCompactPayload || isSettlementFollowUp) {
    return assembleDeterministicResponse(
      parsed,
      userInput,
      currentScenario,
      groundedContext,
      deterministicScenario || null,
      standard
    );
  }

  const retrievedEvidenceScope: AuthoritativeSourceRecord[] = [
    ...groundedContext.primaryEvidence,
    ...groundedContext.officialGuidance,
    ...groundedContext.curatedSummaries
  ];

  // 1. Deterministic Accounting Engine Governance:
  // If the deterministic accounting engine recognized this transaction and calculated authoritative entries,
  // the deterministic engine's directGroups and calculations govern the journal output.
  // Gemini is responsible for accounting interpretation, tax summaries, and narrative advisory.
  const engineGroups = deterministicScenario?.directGroups?.length
    ? deterministicScenario.directGroups
    : deterministicScenario?.committedDirectGroups ?? [];
  const hasAuthoritativeDeterministicEntries = deterministicScenario &&
    deterministicScenario.scenarioType !== 'UNRECOGNIZED' &&
    (engineGroups.length > 0 || !!deterministicScenario.projectedGroups?.length);

  // Enforce Phase 2.2 Hardening: Authority status triad
  // Deterministic engine recognized transaction -> DETERMINISTIC (or CONDITIONAL if missing facts exist)
  // Unrecognized transaction (AI proposed entries) -> strictly AI_PROPOSED (or CONDITIONAL if missing facts exist)
  // Missing facts ALWAYS trigger CONDITIONAL status.
  const hasMissingFacts = Boolean(groundedContext.missingFacts && groundedContext.missingFacts.length > 0);
  const computedAuthorityStatus: JournalAuthorityStatus = hasMissingFacts
    ? 'CONDITIONAL'
    : (hasAuthoritativeDeterministicEntries
        ? (deterministicScenario.authorityStatus || 'DETERMINISTIC')
        : 'AI_PROPOSED');

  let directGroups: JournalEntryGroup[];

  if (hasAuthoritativeDeterministicEntries) {
    directGroups = engineGroups.map((grp) => ({
      ...grp,
      authorityStatus: grp.authorityStatus || computedAuthorityStatus
    }));
  } else {
    // Validate and compute totals on AI-supplied directGroups
    directGroups = (Array.isArray(parsed.directGroups) ? parsed.directGroups : []).map((grp: any, gIdx: number) => {
      grp ??= {};
      const lines = (Array.isArray(grp?.lines) ? grp.lines : []).map((line: any, lIdx: number) => {
        const l = line ?? {};
        return {
          id: l.id || `line-${gIdx}-${lIdx}`,
          accountCode: l.accountCode || '1000',
          accountName: typeof l.accountName === 'string' ? l.accountName : '',
          category: l.category,
          debit: l.debit === undefined ? 0 : typeof l.debit === 'number' ? l.debit : NaN,
          credit: l.credit === undefined ? 0 : typeof l.credit === 'number' ? l.credit : NaN,
          foreignCurrency: l.foreignCurrency,
          foreignDebit: l.foreignDebit,
          foreignCredit: l.foreignCredit,
          exchangeRate: l.exchangeRate,
          lineExplanation: l.lineExplanation || ''
        };
      });

      // Trade discount guardrail: Deducted directly from asset purchase cost (SFRS(I) 1-16 §16(a))
      // If an expense line was mistakenly generated for a trade discount, remove it
      const tradeDiscountExpenseIdx = lines.findIndex(
        (l: any) => l.accountName.toLowerCase().includes('trade discount') && l.category === 'EXPENSE'
      );
      if (tradeDiscountExpenseIdx !== -1) {
        lines.splice(tradeDiscountExpenseIdx, 1);
      }

      const totalDebit = Math.round(lines.reduce((s: number, l: any) => s + l.debit, 0) * 100) / 100;
      const totalCredit = Math.round(lines.reduce((s: number, l: any) => s + l.credit, 0) * 100) / 100;
      const isBalanced = Math.abs(totalDebit - totalCredit) < 0.01;

      // Post-generation citation verification on all citations in this group
      const verifiedCitations: StandardCitation[] = (grp.citations || []).flatMap((cite: any) => {
        const verification = defaultCitationVerifier.verifyCitation(cite, cite.authority, retrievedEvidenceScope);
        if (!verification.isValid || !verification.matchedRecord?.officialSourceUrl) return [];
        const safeUrl = verification.matchedRecord.officialSourceUrl;

        return [{
          standard: cite.standard || '',
          paragraph: cite.paragraph || '',
          title: cite.title || '',
          text: cite.text || '',
          authority: verification.matchedRecord.authority,
          sourcePublisher: verification.matchedRecord.sourcePublisher,
          officialSourceUrl: safeUrl,
          verificationStatus: verification.status,
          isAuthoritativePrimarySource: verification.isAuthoritativePrimarySource,
          isStructurallyValid: verification.isStructurallyValid,
          verificationReason: verification.reason,
          structuralVerificationOnly: true,
          ...(verification.sourceBinding ? { sourceBinding: verification.sourceBinding } : {})
        }];
      });

      return {
        isHypothetical: Boolean(grp.isHypothetical),
        id: grp.id || `grp-${gIdx + 1}`,
        eventDate: formatSingaporeDate(grp.eventDate || new Date()),
        title: grp.title || `Entry Group ${gIdx + 1}`,
        summary: grp.summary || '',
        lines,
        totalDebit,
        totalCredit,
        isBalanced,
        citations: verifiedCitations,
        rationalePoints: grp.rationalePoints || [],
        authorityStatus: computedAuthorityStatus
      };
    });
  }

  const hypothetical = Boolean(groundedContext.semanticUnderstanding?.isHypothetical ||
    groundedContext.semanticUnderstanding?.followUpAnalysis?.isHypothetical ||
    deterministicScenario?.isHypothetical || parsed.isHypothetical);
  const prior = (deterministicScenario?.committedDirectGroups ?? currentScenario?.committedDirectGroups ??
    (currentScenario?.isHypothetical ? [] : currentScenario?.directGroups) ?? [])
    .filter(group => !group.isHypothetical && group.authorityStatus !== 'AI_PROPOSED' && group.authorityStatus !== 'CONDITIONAL');
  const priorCommitted = prior.length && validateJournalGroups(prior).isValid ? prior : [];
  const projections = hasAuthoritativeDeterministicEntries && deterministicScenario.projectedGroups?.length
    ? deterministicScenario.projectedGroups
    : directGroups.filter(group => hypothetical || group.isHypothetical);
  const actual = directGroups.filter(group => !hypothetical && !group.isHypothetical &&
    !projections.some(projection => projection.id === group.id));
  const invalidJournal = (actual.length > 0 && !validateJournalGroups(actual).isValid) ||
    (projections.length > 0 && !validateJournalGroups(projections).isValid);
  const rejectedProposal = invalidJournal && !hasAuthoritativeDeterministicEntries ? directGroups : undefined;
  const projectedGroups = invalidJournal ? [] : projections.map(group => ({ ...group, isHypothetical: true }));
  directGroups = invalidJournal ? [] : actual;
  const committedDirectGroups = !deterministicScenario?.committedDirectGroups &&
    hasAuthoritativeDeterministicEntries && directGroups.length &&
    computedAuthorityStatus === 'DETERMINISTIC'
    ? directGroups.filter(group => group.authorityStatus === 'DETERMINISTIC')
    : priorCommitted;

  // If deterministic scenario provided keyParameters, prioritize them
  const keyParameters = (hasAuthoritativeDeterministicEntries && deterministicScenario.keyParameters && deterministicScenario.keyParameters.length > 0)
    ? deterministicScenario.keyParameters
    : ((parsed.keyParameters && Array.isArray(parsed.keyParameters) && parsed.keyParameters.length > 0)
      ? parsed.keyParameters
      : (currentScenario?.keyParameters || []));

  const finalTitle = (parsed.transactionTitle && parsed.transactionTitle !== 'Accounting Transaction')
    ? parsed.transactionTitle
    : (deterministicScenario?.transactionTitle || currentScenario?.transactionTitle || 'Accounting Transaction');

  // Verify and normalize statutory advisories
  const mealInputTaxGuard = createMealInputTaxGuard(userInput, groundedContext, groundedContext.missingFacts);
  const statutoryAdvisory = (parsed.statutoryAdvisory || deterministicScenario?.statutoryAdvisory || currentScenario?.statutoryAdvisory || []).map((adv: any) => ({
    ...mealInputTaxGuard.advisory(adv),
    officialUrl: getSafeOfficialUrl(adv.officialUrl, adv.statuteOrAct, adv.sectionOrSchedule, adv.authority, retrievedEvidenceScope) || undefined
  }));

  const selectedAccountingTreatmentSummary = parsed.accountingTreatmentSummary ||
    deterministicScenario?.accountingTreatmentSummary || currentScenario?.accountingTreatmentSummary;
  const selectedSingaporeTaxTreatmentSummary = parsed.singaporeTaxTreatmentSummary ||
    (deterministicScenario?.scenarioType === 'UNRECOGNIZED' ? undefined : deterministicScenario?.singaporeTaxTreatmentSummary) ||
    (currentScenario?.scenarioType === 'UNRECOGNIZED' ? undefined : currentScenario?.singaporeTaxTreatmentSummary);
  const selectedRegulatoryMandatesSummary = parsed.regulatoryMandatesSummary ||
    deterministicScenario?.regulatoryMandatesSummary || currentScenario?.regulatoryMandatesSummary;

  // Uncertainty handling & conditional conclusions
  let uncertaintyDisclaimer = '';

  // 1. Missing material facts produce conditional conclusions
  if (groundedContext.missingFacts && groundedContext.missingFacts.length > 0) {
    const missingConditionNotice = `Conclusion is conditional upon establishing: ${groundedContext.missingFacts.join('; ')}.`;
    if (!uncertaintyDisclaimer.includes('conditional upon establishing') && !uncertaintyDisclaimer.includes(missingConditionNotice)) {
      uncertaintyDisclaimer = uncertaintyDisclaimer ? `${missingConditionNotice} ${uncertaintyDisclaimer}` : missingConditionNotice;
    }
  }

  // 2. No retrieved evidence -> no claim presented as authoritative
  if (retrievedEvidenceScope.length === 0) {
    const noEvidenceNotice = "No authoritative evidence was retrieved from the verified repository to support this claim.";
    if (!uncertaintyDisclaimer.includes(noEvidenceNotice) && !(parsed.messageText || '').includes(noEvidenceNotice)) {
      uncertaintyDisclaimer = uncertaintyDisclaimer ? `${noEvidenceNotice} ${uncertaintyDisclaimer}` : noEvidenceNotice;
    }
  }

  // 3. Time-sensitivity fallback
  if (groundedContext.currentInformationRequired && groundedContext.primaryEvidence.length === 0) {
    const fallbackNotice = "I couldn't verify the applicable current source from the available evidence.";
    if (!uncertaintyDisclaimer.includes(fallbackNotice) && !(parsed.messageText || '').includes(fallbackNotice)) {
      uncertaintyDisclaimer = uncertaintyDisclaimer ? `${fallbackNotice} ${uncertaintyDisclaimer}` : fallbackNotice;
    }
  }

  uncertaintyDisclaimer = mealInputTaxGuard.text(uncertaintyDisclaimer);

  // Ensure assumptions are explicit and separated from missing facts
  const assumptions: ExplicitAssumption[] = [
    ...(parsed.assumptions || []),
    ...(deterministicScenario?.assumptions || []),
    ...groundedContext.assumptions.filter(
      (ga) => !(parsed.assumptions || []).some((pa: any) => pa.field === ga.field)
    )
  ];

  const scenarioState: AccountingScenarioState = {
    scenarioType: parsed.scenarioType || deterministicScenario?.scenarioType || currentScenario?.scenarioType || 'UNIVERSAL',
    queryIntent: parsed.queryIntent || (statutoryAdvisory.length > 0 ? 'STATUTORY_ADVISORY' : currentScenario?.queryIntent || 'TRANSACTION'),
    primaryDomain: parsed.primaryDomain || deterministicScenario?.primaryDomain || currentScenario?.primaryDomain || (statutoryAdvisory.length > 0 ? (statutoryAdvisory[0].authority === 'ACRA' ? 'ACRA_CORP' : statutoryAdvisory[0].authority === 'CPF' ? 'CPF_BOARD' : statutoryAdvisory[0].authority === 'MOM' ? 'MOM_EMPLOYMENT' : statutoryAdvisory[0].authority === 'MAS' ? 'MAS_FUNDS' : 'IRAS_TAX') : 'ACCOUNTING_SFRS'),
    rawQuery: userInput,
    transactionTitle: finalTitle,
    functionalCurrency: parsed.functionalCurrency || deterministicScenario?.functionalCurrency || currentScenario?.functionalCurrency || 'SGD',
    transactionCurrency: parsed.transactionCurrency || deterministicScenario?.transactionCurrency || currentScenario?.transactionCurrency || 'SGD',
    accountingTreatmentSummary: mealInputTaxGuard.optionalText(selectedAccountingTreatmentSummary),
    singaporeTaxTreatmentSummary: mealInputTaxGuard.optionalText(selectedSingaporeTaxTreatmentSummary),
    regulatoryMandatesSummary: mealInputTaxGuard.optionalText(selectedRegulatoryMandatesSummary),
    effectiveDateOrTiming: parsed.effectiveDateOrTiming || deterministicScenario?.effectiveDateOrTiming || currentScenario?.effectiveDateOrTiming,
    uncertaintyDisclaimer: uncertaintyDisclaimer || undefined,
    authorityStatus: invalidJournal ? 'CONDITIONAL' : computedAuthorityStatus,
    keyParameters,
    directGroups,
    committedDirectGroups,
    projectedGroups,
    isHypothetical: hypothetical || projectedGroups.length > 0,
    statutoryAdvisory: statutoryAdvisory.length > 0 ? statutoryAdvisory : undefined,
    assumptions: assumptions.length > 0 ? assumptions : undefined,
    missingFacts: groundedContext.missingFacts.length > 0 ? groundedContext.missingFacts : undefined,
    ownershipContext: deterministicScenario?.ownershipContext || groundedContext.semanticUnderstanding?.ownershipContext || currentScenario?.ownershipContext,
    semanticUnderstanding: groundedContext.semanticUnderstanding || currentScenario?.semanticUnderstanding,
    ...(deterministicScenario?.scenarioType === 'LEASE_IFRS16' ? {
      purchaseDate: deterministicScenario.purchaseDate,
      leaseTermYears: deterministicScenario.leaseTermYears,
      leaseTermMonths: deterministicScenario.leaseTermMonths,
      leasePaymentMonthly: deterministicScenario.leasePaymentMonthly,
      leaseDiscountRateAnnual: deterministicScenario.leaseDiscountRateAnnual,
      leaseCommencementDate: deterministicScenario.leaseCommencementDate
    } : {}),
    isComplete: !invalidJournal && groundedContext.missingFacts.length === 0 && retrievedEvidenceScope.length > 0,
    missingFields: []
  };

  const response = {
    messageText: appendStatutorySourceFooter(
      invalidJournal ? 'Journal withheld because it failed accounting validation.' : mealInputTaxGuard.text(parsed.messageText || ''),
      scenarioState,
      retrievedEvidenceScope
    ),
    scenarioState,
    sourceMapFallbackTrace: groundedContext.sourceMapFallbackTrace,
    groundingEvidence: buildGroundingEvidenceTrace(groundedContext)
  };
  if (rejectedProposal) {
    // Keep the standard rejection and amount clarification without exposing rejected entries.
    scenarioState.directGroups = rejectedProposal;
    enforceAccountingResponseGuardrails(response, undefined, currentScenario);
  }
  return response;
}
