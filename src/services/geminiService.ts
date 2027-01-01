import { geminiAttemptObservers } from './aiTransport';
import { addMixedRuleContext, supplementOutputGst, serviceRevenueNote, accountingReference, supplementAdvisoryFallback } from './advisoryReferences';
import { buildLocalJournalDraft } from '../engine/localJournalDraft';
import { measureAsset } from '../engine/assetMeasurement';
import { bankStatementSide, inferExpectedCashSide, paymentAction } from '../engine/paymentDirection';
import { buildPaymentDraft, paymentFacts, paymentAccounts, repairFundingChoices } from '../engine/paymentDraft';
import { formatAccountingHistory } from './conversationAccountingState';
import type { AccountingEventSequence, AccountingStandard, AdvisoryFailureStatus, AccountingScenarioState, ChatImageAttachment, ExtractedEvidence, ExtractedImageEvidence, ExtractedJournalLine, MissingFieldInfo, ChatMessage, JournalEntryGroup } from '../types/accounting';
import type { AccountingEvent } from '../types/conversationState';
import { getOpenAICompatibleConfig, type ProviderSettings } from '../types/provider';
import { defaultTransactionUnderstandingService, hasAffirmativeCompletedSettlement, hasForeignCurrencyMention, type ExplicitMonetaryMention } from './transactionUnderstandingService';
import type { AuthorityWorkstreamsResult } from '../types/authorityEvidence';
import type { SemanticIssueReconciliation } from './semanticQuestionUnderstanding';
import { parseAccountingQuery, isDeterministicFixture } from '../engine/scenarioParser';
import {
  extractAllExplicitTransactionDates,
  extractExplicitTransactionDate,
  isOutgoingRentPaymentTransaction,
  isPendingRentPayment,
  unresolvedPostingFacts,
  matchBasicTransaction,
  withoutExcludedGst,
  RENT_PAYMENT_TREATMENT_FIELD,
  resolveBasicOwnerDrawingsFollowUp,
  resolveCashOrBankAccount,
  resolveConfirmedRentExpense
} from '../engine/basicTransactions';
import { describeJournalPlan, journalEventProvenance, journalEventSource } from '../engine/journalPlan';
import { calculateDoubleEntries, formatFinancialStatementImpact } from '../engine/accountingEngine';
import {
  buildGuardrailValidationMessage,
  enforceAccountingResponseGuardrails,
  getGuardrailErrorViolations,
  missingJournalAmountClarification
} from './accountingResponseGuardrails';
import { hasMonetaryEvidence, stripReferenceIdsAndNegatedAmounts, validateJournalGroups } from '../verification/journalIntegrity';
import { appendStatutorySourceFooter } from '../utils/statutoryLinkResolver';
import { repairAndParseAIJson } from '../utils/jsonRepair';
import { condenseAccountingHistory } from './accountingPromptHistory';
import { callAzureOpenAI, callStandardOpenAI } from './azureOpenAiService';
import { toSafeProviderError } from './aiTransport';
import { fetchGemini } from './geminiProxyTransport';
import {
  buildGroundedReasoningContext,
  formatGroundedSystemPrompt,
  isStandaloneOutputGstCalculationRequest,
  postProcessAIResponse,
  type GroundedReasoningContext,
  type SourceMapFallbackTrace
} from './groundingContextBuilder';
import { RequestProfiler } from './telemetry';
import { emitLlmUsage, readLlmUsage, type LlmUsage, type LlmUsageCallback } from './aiUsage';
import { defaultSourceFreshnessManager } from '../standards/sourceFreshnessManager';
import { formatSingaporeDate, getSingaporeDateString } from '../utils/dateUtils';
import { isSingleMonthlySalaryAmendment, resolveFactAmendment } from './factAmendmentService';
import {
  hasAffirmativeResetDirective,
  hasConflictingPriorSubject,
  hasExplicitPriorFactReference,
  hasExplicitSeparateTopicLead,
  isFinancialStatementImpactRequest,
  isJournalDisplayRequest,
  startsNewAccountingScenario
} from './conversationBoundary';
import {
  reviseProposedAmount,
  getDisplayableUncommittedJournalGroups,
  updateCommittedJournalScenario,
  hasSameTransactionPriorMonetaryEvidence,
  hasVerifiedImageMonetaryEvidence
} from './committedJournal';
import { answerShareStructureQuery } from '../engine/shareTransferQuery';
import { extractAccountingContext } from './conversationAccountingState';
import { createRequestDeadline, getRequestTimeoutMs, raceRequestWithAbort, throwIfRequestAborted } from './requestDeadline';
import { mentionsCommercialGoods, normaliseAiEventSequence, resolveEventSequence } from '../engine/eventSequence';
import { getCitation } from '../standards/standardsKnowledge';
import { UNIFIED_SOURCE_REGISTRY, type AuthoritativeSourceRecord } from '../standards/unifiedSourceModel';
import { answerSfrsi9KnowledgeQuery } from './sfrsi9AnswerService';
import { answerConsolidationKnowledgeQuery } from './consolidationKnowledgeService';
import { renderIrasEvidenceResponse, usesIrasEvidencePolicy } from './irasEvidencePolicy';
import { computeVerifiedStandardGst } from '../engine/verifiedGstCalculation';
import { planAccountingRequest, hasTaxCue } from './accountingRequestPlan';
import { classifyQuestion, type QuestionClassificationResult } from '../classification/questionClassifier';
import {
  getSemanticQueryClauses,
  interpretSemanticQuestion,
  isShortSemanticFollowUp,
  projectQuestionUnderstandingDiagnostics,
  reconcileQuestionUnderstanding,
  validateSemanticQuestionInterpretation,
  type SemanticQuestionIssue,
  type SemanticQuestionUnderstanding
} from './semanticQuestionUnderstanding';
import { isSemanticUnderstandingDisjointFromScenario } from './semanticScenarioResolver';
import { buildAuthorityWorkstreams } from './authorityWorkstreams';
import { createAuthorityEvidencePresentation, type AuthorityEvidencePresentation } from '../utils/authorityEvidencePresentation';
import {
  hasMomRulesAndUnresolvedAccountingJournal,
  shouldUseAuthorityEvidenceRuntime,
  shouldUseUnmappedAccountingRuleExplanationRuntime
} from '../utils/authorityEvidenceRouting';
import { renderAuthorityEvidenceResponseText } from './authorityEvidenceResponse';
import { removeNegatedJournalDirectives } from '../utils/journalRequestIntent';
import { createRequestCompletenessContext, isCurrentRequestCompletenessContext, type RequestCompletenessContext } from './requestCompleteness';
import { buildAdvisoryConversation, classifyAdvisoryFailure, generateAiFirstAdvisory, hasConfiguredProvider, isAiFirstAdvisoryEligible,
  isHighRiskStatutoryClaim } from './aiFirstAdvisory';
import { admittedTaxCalculation, hasCompleteGroundedSynthesisResponseEvidence, tryGenerateGroundedSynthesis, type GroundedSynthesisVerification } from './evidenceGroundedSynthesis';
import { generateOptionAPracticalGuidance, isEligibleForOptionAGeneralGuidance } from './practicalAdvisorySynthesis';
import type { VerifiedStandardGstCalculation } from '../engine/verifiedGstCalculation';
import type { IrasApplicationConclusion } from './irasApplicationEvaluator';
import { defaultQueryTopicResolver } from '../retrieval/queryTopicResolver';

export interface GeminiResponse {
  messageText: string;
  scenarioState: AccountingScenarioState;
  /** Current engine journal kept available when a separate advisory check fails. */
  deterministicJournalScenario?: AccountingScenarioState;
  /** User turn selected by the service when it narrows unrelated chat history. */
  conversationBoundaryMessageId?: string;
  /** The advisory response is already structured and safe to show in full in chat. */
  displayFullAnswer?: boolean;
  /** Sanitized explanation category when AI-first generation falls back offline. */
  advisoryFailureStatus?: AdvisoryFailureStatus;
  clarifications?: MissingFieldInfo[];
  imageAnalysisFailed?: boolean;
  /** Provider completion is separate from the independent IRAS evidence gate. */
  providerStatus?: 'SUCCEEDED' | 'FAILED' | 'NOT_ATTEMPTED';
  answerPath?: string;
  evidenceQuality?: GroundedReasoningContext['evidenceQuality'];
  claimVerification?: { accepted: unknown[]; rejected: unknown[] };
  calculation?: VerifiedStandardGstCalculation;
  applicationConclusions?: IrasApplicationConclusion[];
  /** Source and response checks, separate from journal validation and model reasoning. */
  synthesisVerification?: GroundedSynthesisVerification;
  sourceFormattingVerification?: GroundedSynthesisVerification;
  /** Routing/retrieval trace only; this does not itself establish answer grounding. */
  sourceMapFallbackTrace?: SourceMapFallbackTrace;
}

export interface OutputPreference {
  journal: boolean;
  statutory: boolean;
  shareStructure?: boolean;
}

/** Optional read-only observer used by the live validation harness. */
export interface AccountingQueryDiagnostics {
  onGroundedContext?: (context: GroundedReasoningContext) => void;
  onAuthorityWorkstreams?: (result: AuthorityWorkstreamsResult) => void;
}

function hasCommercialGoodsSequenceCues(query: string): boolean {
  if (!mentionsCommercialGoods(query)) return false;
  if (/\b(?:transactions?|events?)\s*#?\s*(?:[2-9]|\d{2,})\b|\b(?:sale[ -]and[ -]leaseback|sequence of (?:events|transactions))\b/i.test(query) ||
      (/^\s*1[.)]\s+/m.test(query) && /^\s*2[.)]\s+/m.test(query))) return true;
  // A common leap year lets us compare yearless dates for routing only.
  const { dates } = extractAllExplicitTransactionDates(query, 2000);
  if (new Set(dates.filter(date => date.clauseRole !== 'ADMIN').map(date => date.ymd)).size > 1) return true;
  if (/\b(?:before|after|then|later|subsequently|followed by)\b/i.test(query) &&
      defaultTransactionUnderstandingService.extractExplicitMonetaryMentionsSync(query, true).length > 1) return true;
  if (/\b(?:bought|purchased|acquired|sourced|sold)\b[\s\S]*?(?:[.!?;\n]|\band\b)\s+[^.!?;\n]*?\b(?:paid|settled|remitted|returned|credit note|allowance)\b/i.test(query)) return true;
  return /\b(?:bought|purchased|acquired|sold|signed)\b[\s\S]*\b(?:then|later|subsequently|followed by)\b[\s\S]*\b(?:paid|settled|sold|disposed|returned|modified|terminated)\b/i.test(query);
}

/** AI may identify factual events only; strict normalization blocks journals and invented schema. */
export async function extractEventSequenceWithGemini(
  text: string, apiKey: string, modelName: string, signal?: AbortSignal, onUsage?: LlmUsageCallback
): Promise<AccountingEventSequence | undefined> {
  throwIfRequestAborted(signal);
  const timeoutMs = signal ? getRequestTimeoutMs(signal, 45_000) : 45_000;
  const headers = new Headers({ 'Content-Type': 'application/json', 'x-goog-api-key': apiKey });
  const response = await fetchGemini(`https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`, apiKey, {
    method: 'POST', headers,
    body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: `Extract chronological accounting EVENT FACTS from the text below. Do not calculate, recommend accounts, create journal entries, infer omitted facts, or cite standards. Return JSON only: {"events":[{"id":"event-1","date":"DD Mon YYYY","type":"purchase|purchase_return|supplier_settlement|purchase_discount|sale|sales_return|customer_settlement|credit_note|lease_commencement|lease_payment|lease_modification|sale_and_leaseback|depreciation|correction|reversal|reclassification|asset_disposal|foreign_currency_purchase|treasury_share_reissue|sale_with_right_of_return|fx_remeasurement|fvoci_equity_acquisition|fvtpl_portfolio_valuation|fvoci_equity_valuation|investment_distribution|other","description":"verbatim concise fact","currency":"SGD","amount":number,"quantity":number,"unitPrice":number,"tax":{"rate":number},"relatesTo":["event-1"],"confidence":0.0}]}. Omit unavailable numeric fields.\n\n${text}` }] }], generationConfig: { temperature: 0, responseMimeType: 'application/json' } }),
    signal
  }, timeoutMs);
  if (!response.ok) throw new Error(`Gemini event extraction returned HTTP ${response.status}.`);
  const data = await response.json();
  throwIfRequestAborted(signal);
  if (onUsage) emitLlmUsage(readLlmUsage('gemini', data?.usageMetadata), onUsage);
  const responseText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  return responseText ? normaliseAiEventSequence(repairAndParseAIJson(responseText)) : undefined;
}

export function supportsGeminiVision(modelName: string): boolean {
  return /^gemini-/i.test(modelName.trim());
}

export function createGeminiImageParts(attachments: ChatImageAttachment[]): Array<{ inlineData: { mimeType: string; data: string } }> {
  return attachments.map((image) => ({
    inlineData: { mimeType: image.mimeType, data: image.dataUrl.slice(image.dataUrl.indexOf(',') + 1) }
  }));
}

function findCurrentUserTurn(chatHistory: ChatMessage[], userInput: string): ChatMessage | undefined {
  const lastUserTurn = [...chatHistory].reverse().find(message => message.sender === 'user');
  return lastUserTurn?.text.trim() === userInput.trim() ? lastUserTurn : undefined;
}

function normaliseImageEvidence(rawEvidence: unknown, attachments: ChatImageAttachment[]): ExtractedImageEvidence[] {
  if (!Array.isArray(rawEvidence)) return [];
  return rawEvidence.flatMap((item, imageIndex) => {
    if (!item || typeof item !== 'object') return [];
    const record = item as Record<string, unknown>;
    const attachmentIndex = typeof record.imageIndex === 'number' && record.imageIndex >= 1 && record.imageIndex <= attachments.length
      ? record.imageIndex - 1
      : imageIndex;
    const fieldsSource = record.fields && typeof record.fields === 'object' ? record.fields as Record<string, unknown> : {};
    const fields: ExtractedEvidence[] = Object.entries(fieldsSource).flatMap(([field, value]) => {
      if (typeof value !== 'string' && typeof value !== 'number') return [];
      return [{ source: 'image' as const, imageId: attachments[attachmentIndex]?.id, field, value, confidence: typeof record.confidence === 'number' ? record.confidence : undefined }];
    });
    const journalLines = Array.isArray(record.journalLines) ? record.journalLines.flatMap((line): ExtractedJournalLine[] => {
      if (!line || typeof line !== 'object') return [];
      const journalLine = line as Record<string, unknown>;
      if (typeof journalLine.accountName !== 'string') return [];
      const asAmount = (value: unknown): number | undefined => {
        if (typeof value === 'number' && value >= 0) return value;
        if (typeof value === 'string' && /^\d[\d,]*(?:\.\d+)?$/.test(value.trim())) return Number(value.replace(/,/g, ''));
        return undefined;
      };
      return [{ accountName: journalLine.accountName, accountCode: typeof journalLine.accountCode === 'string' ? journalLine.accountCode : undefined, debit: asAmount(journalLine.debit), credit: asAmount(journalLine.credit) }];
    }) : [];
    return (fields.length || journalLines.length) ? [{ imageId: attachments[attachmentIndex]?.id || `image-${attachmentIndex + 1}`, documentType: typeof record.documentType === 'string' ? record.documentType : undefined, fields, journalLines, confidence: typeof record.confidence === 'number' ? record.confidence : undefined }] : [];
  });
}

export function buildJournalGroupsFromImageEvidence(imageEvidence: ExtractedImageEvidence[]): JournalEntryGroup[] {
  return imageEvidence.flatMap((image, imageIndex) => {
    const extractedLines = image.journalLines || [];
    if (extractedLines.length < 2) return [];
    const lines = extractedLines.map((line, lineIndex) => {
      const lowerName = line.accountName.toLowerCase();
      const category = /payable|liability|loan/.test(lowerName) ? 'LIABILITY' as const : /revenue|sales/.test(lowerName) ? 'REVENUE' as const : /expense|cost/.test(lowerName) ? 'EXPENSE' as const : 'ASSET' as const;
      return { id: `image-${imageIndex + 1}-line-${lineIndex + 1}`, accountCode: line.accountCode || 'IMAGE', accountName: line.accountName, category, debit: line.debit || 0, credit: line.credit || 0, lineExplanation: 'Visible journal line extracted from the screenshot.' };
    });
    const totalDebit = Math.round(lines.reduce((sum, line) => sum + line.debit, 0) * 100) / 100;
    const totalCredit = Math.round(lines.reduce((sum, line) => sum + line.credit, 0) * 100) / 100;
    if (totalDebit <= 0 || totalCredit <= 0 || Math.abs(totalDebit - totalCredit) >= 0.01) return [];
    return [{ id: `image-journal-${image.imageId}`, eventDate: formatSingaporeDate(new Date()), title: `Journal extracted from image ${imageIndex + 1}`, summary: 'Visible journal lines from the supplied screenshot; confirm the transaction date and context before posting.', lines, totalDebit, totalCredit, isBalanced: true, citations: [], rationalePoints: ['Amounts and accounts were extracted from the screenshot.'], authorityStatus: 'AI_PROPOSED' as const }];
  });
}

export function buildTransactionGroupsFromImageEvidence(imageEvidence: ExtractedImageEvidence[]): JournalEntryGroup[] {
  return imageEvidence.flatMap((image, imageIndex) => {
    const values = new Map(image.fields.map((field) => [field.field.toLowerCase(), field.value]));
    const amount = (key: string) => typeof values.get(key) === 'number' ? values.get(key) as number : undefined;
    const totalAmount = amount('totalamount') ?? amount('purchaseprice') ?? amount('amount');
    const immediatePayment = amount('immediatepayment') ?? amount('cashpaid') ?? amount('bankpayment');
    const remainingPayable = amount('remainingpayable') ?? amount('creditbalance') ?? amount('amountpayable');
    const transactionType = String(values.get('transactiontype') || '').toLowerCase();
    const assetName = typeof values.get('assetname') === 'string' ? values.get('assetname') as string : undefined;
    if (!totalAmount || !immediatePayment || !remainingPayable || Math.abs(totalAmount - immediatePayment - remainingPayable) >= 0.01 || !/(asset_purchase|equipment_purchase|inventory_purchase)/.test(transactionType)) return [];
    const accountName = assetName || (transactionType.includes('inventory') ? 'Inventory' : 'Office Equipment');
    const lines = [
      { id: `image-${imageIndex + 1}-asset`, accountCode: 'IMAGE', accountName, category: 'ASSET' as const, debit: totalAmount, credit: 0, lineExplanation: 'Asset cost extracted from the screenshot.' },
      { id: `image-${imageIndex + 1}-bank`, accountCode: 'IMAGE', accountName: 'Cash / Bank', category: 'ASSET' as const, debit: 0, credit: immediatePayment, lineExplanation: 'Immediate payment extracted from the screenshot.' },
      { id: `image-${imageIndex + 1}-payable`, accountCode: 'IMAGE', accountName: 'Accounts Payable', category: 'LIABILITY' as const, debit: 0, credit: remainingPayable, lineExplanation: 'Remaining supplier balance extracted from the screenshot.' }
    ];
    return [{ id: `image-transaction-${image.imageId}`, eventDate: formatSingaporeDate(new Date()), title: `Transaction extracted from image ${imageIndex + 1}`, summary: 'Journal deterministically built from visible transaction facts; confirm GST treatment separately.', lines, totalDebit: totalAmount, totalCredit: immediatePayment + remainingPayable, isBalanced: true, citations: [], rationalePoints: ['Amounts and settlement split were extracted from the screenshot.'], authorityStatus: 'AI_PROPOSED' as const }];
  });
}

export function flattenImageEvidence(imageEvidence: ExtractedImageEvidence[]): ExtractedEvidence[] {
  return imageEvidence.flatMap((image) => image.fields.map((field) => ({
    ...field,
    source: 'image' as const,
    imageId: field.imageId || image.imageId
  })));
}

const MATERIAL_IMAGE_FIELDS = /amount|subtotal|total|gst|tax|date|rate|percent|percentage|quantity|principal|interest|value/i;

export function getMaterialImageUncertainties(imageEvidence: ExtractedImageEvidence[]): ExtractedEvidence[] {
  return flattenImageEvidence(imageEvidence).filter((field) =>
    MATERIAL_IMAGE_FIELDS.test(field.field) && field.confidence !== undefined && field.confidence < 0.9
  );
}

export async function extractImageEvidenceWithGemini(
  apiKey: string,
  modelName: string,
  attachments: ChatImageAttachment[],
  signal?: AbortSignal,
  onUsage?: LlmUsageCallback
): Promise<ExtractedImageEvidence[]> {
  if (!attachments.length) return [];
  if (!supportsGeminiVision(modelName)) throw new Error('The selected Gemini model cannot analyse images.');

  const controller = new AbortController();
  const timeoutMs = signal ? getRequestTimeoutMs(signal, 30000) : 30000;
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener('abort', onExternalAbort, { once: true });
  try {
    throwIfRequestAborted(signal);
    const headers = new Headers({ 'Content-Type': 'application/json', 'x-goog-api-key': apiKey });
    const response = await fetchGemini(`https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`, apiKey, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        contents: [{
          role: 'user',
          parts: [
            { text: 'Extract only visible document evidence from these images. Do not recommend accounting treatment, infer missing values, or cite standards. Return JSON only. For journals use {"imageEvidence":[{"imageIndex":1,"documentType":"journal","confidence":0.0,"fields":{},"journalLines":[{"accountName":"Inventory","accountCode":"GL 130","debit":1000},{"accountName":"Cash","accountCode":"GL 100","credit":200}]}]}. For transaction-task screenshots use {"imageEvidence":[{"imageIndex":1,"documentType":"accounting_transaction","confidence":0.0,"fields":{"transactionType":"equipment_purchase","assetName":"Office Equipment","totalAmount":1200,"immediatePayment":400,"remainingPayable":800,"paymentMethod":"bank_transfer","currency":"SGD"}}]}. When a screenshot contains a journal, include every visible line in journalLines with its debit or credit amount. Set imageIndex to the supplied one-based image number. Keep evidence from separate documents separate. Omit unreadable fields.' },
            ...createGeminiImageParts(attachments)
          ]
        }],
        generationConfig: { temperature: 0, responseMimeType: 'application/json' }
      }),
      signal: controller.signal
    }, timeoutMs);
    if (!response.ok) throw new Error(`Gemini image extraction failed with HTTP ${response.status}.`);
    const data = await response.json();
    if (onUsage && !controller.signal.aborted) emitLlmUsage(readLlmUsage('gemini', data?.usageMetadata), onUsage);
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) throw new Error('Gemini could not read the attached image.');
    return normaliseImageEvidence(repairAndParseAIJson(text)?.imageEvidence, attachments);
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener('abort', onExternalAbort);
  }
}

function formatImageEvidenceForAccounting(evidence: ExtractedImageEvidence[]): string {
  if (!evidence.length) return 'No reliable fields were extracted from the image.';
  return evidence.map((image, index) => `Image ${index + 1} (${image.documentType || 'document'}): ${image.fields.map((field) => `${field.field}=${field.value}${field.confidence !== undefined ? ` (confidence ${field.confidence})` : ''}`).join('; ')}${image.journalLines?.length ? `; journal lines: ${image.journalLines.map((line) => `${line.accountName} Dr ${line.debit || 0} Cr ${line.credit || 0}`).join(' | ')}` : ''}`).join('\n');
}

export interface FastPathEvaluation {
  canBypass: boolean;
  reason: string;
}

/**
 * Strict 6-Condition Test for Fast-Path Zero-LLM Execution.
 * Core Principle: Deterministic != Authoritative.
 * The zero-Gemini fast path should ONLY be used when ALL of the following are true:
 * 1. The deterministic engine can fully answer the question.
 * 2. The required supporting source/evidence is verified.
 * 3. The source is authoritative for the question (verbatim primary law).
 * 4. The source is current/effective for the relevant period.
 * 5. No professional interpretation or judgment is required (not an accounting transaction/journal).
 * 6. No material facts are missing.
 */
export function evaluateFastPathEligibility(
  userInput: string,
  deterministicScenario: AccountingScenarioState | null,
  groundedContext: GroundedReasoningContext
): FastPathEvaluation {
  // Condition 1: The deterministic engine can fully answer the question
  if (!deterministicScenario) {
    return { canBypass: false, reason: 'Deterministic scenario is missing' };
  }
  if (!deterministicScenario.isComplete) {
    return { canBypass: false, reason: 'Deterministic scenario is incomplete' };
  }
  if (deterministicScenario.scenarioType === 'UNRECOGNIZED') {
    return { canBypass: false, reason: 'Scenario is unrecognized by deterministic engine' };
  }
  if (deterministicScenario.missingFields && deterministicScenario.missingFields.length > 0) {
    return { canBypass: false, reason: 'Deterministic scenario has missing fields' };
  }

  // Condition 5: No professional interpretation or judgment is required
  // Transactions requiring account determination, standard selection, or journal synthesis must route to Gemini.
  const classification = groundedContext.classification;
  if (
    classification.accountingAnalysisRequired ||
    classification.journalEntryRequired ||
    classification.intent === 'TRANSACTION' ||
    classification.intent === 'HYBRID'
  ) {
    return { canBypass: false, reason: 'Professional accounting interpretation, transaction analysis, or journal entry required' };
  }

  // Condition 6: No material facts are missing
  if (
    (groundedContext.missingFacts && groundedContext.missingFacts.length > 0) ||
    (deterministicScenario.missingFacts && deterministicScenario.missingFacts.length > 0)
  ) {
    return { canBypass: false, reason: 'Material facts are missing from query' };
  }

  // Condition 2 & 3: The required supporting source/evidence is verified and authoritative at section level
  const supportingCitations = deterministicScenario.directGroups?.[0]?.citations || [];
  const supportingAdvisories = deterministicScenario.statutoryAdvisory || [];

  if (supportingCitations.length === 0 && supportingAdvisories.length === 0) {
    return { canBypass: false, reason: 'No supporting citations or statutory advisories found' };
  }

  const allRetrieved = [
    ...groundedContext.primaryEvidence,
    ...groundedContext.officialGuidance,
    ...groundedContext.curatedSummaries
  ];

  // Claim Completeness: Identify distinct statutory topics in user query
  // and ensure every queried claim has a section-level verified primary source.
  const qLower = userInput.toLowerCase();
  const claimRules: Array<{ topic: string; test: boolean; sectionMatch: string }> = [
    { topic: 'Annual Leave', test: qLower.includes('annual leave'), sectionMatch: '88a' },
    { topic: 'Sick / Hospitalisation Leave', test: qLower.includes('sick leave') || qLower.includes('hospitalisation') || qLower.includes('medical leave'), sectionMatch: '89' },
    { topic: 'Part IV Overtime', test: qLower.includes('overtime') || qLower.includes('part iv') || qLower.includes('working hours'), sectionMatch: '38' },
    { topic: 'CPF Wage Ceilings', test: qLower.includes('cpf ceiling') || qLower.includes('ordinary wage') || qLower.includes('aw ceiling'), sectionMatch: 'first schedule' },
    { topic: 'Compulsory GST Registration', test: qLower.includes('gst registration') || qLower.includes('compulsory gst') || (qLower.includes('gst') && qLower.includes('threshold')), sectionMatch: 'first schedule' },
    { topic: 'Section 14 Tax Deductibility', test: qLower.includes('section 14') || qLower.includes('wholly and exclusively'), sectionMatch: '14' },
    { topic: 'Section 205C Audit Exemption', test: qLower.includes('audit exemption') || qLower.includes('small company'), sectionMatch: '205c' },
    // Phase 3 Expanded Statutory Claims:
    { topic: 'Loss Carry-Back Relief', test: qLower.includes('carry back') || qLower.includes('carry-back'), sectionMatch: '37e' },
    { topic: 'Loss Carry-Forward Relief', test: qLower.includes('carry forward') || qLower.includes('carry-forward'), sectionMatch: '37' },
    { topic: 'Safe Harbour Share Disposal', test: qLower.includes('safe harbour') || qLower.includes('safe harbor') || (qLower.includes('disposal') && qLower.includes('shares')), sectionMatch: '13w' },
    { topic: 'Withholding Tax', test: qLower.includes('withholding tax') || qLower.includes('section 45'), sectionMatch: '45' },
    { topic: 'Renovation & Refurbishment S14N', test: qLower.includes('renovation') || qLower.includes('refurbishment') || qLower.includes('14n'), sectionMatch: '14n' },
    { topic: 'GST De Minimis Rule', test: qLower.includes('de minimis') || (qLower.includes('regulation 28') && qLower.includes('gst')), sectionMatch: '28' },
    { topic: 'GST Reverse Charge', test: qLower.includes('reverse charge') || (qLower.includes('imported services') && qLower.includes('gst')), sectionMatch: '14' },
    { topic: 'GST Bad Debt Relief', test: qLower.includes('bad debt relief') || (qLower.includes('bad debt') && qLower.includes('gst')), sectionMatch: '82' },
    { topic: 'GST Time of Supply', test: qLower.includes('time of supply'), sectionMatch: '11' },
    { topic: 'Director Conflict Disclosure', test: (qLower.includes('director') && (qLower.includes('conflict') || qLower.includes('interest'))) || qLower.includes('section 156'), sectionMatch: '156' },
    { topic: 'Company Secretary Mandate', test: qLower.includes('company secretary') || qLower.includes('section 171'), sectionMatch: '171' },
    { topic: 'Registrable Controllers (RORC)', test: qLower.includes('registrable controllers') || qLower.includes('rorc'), sectionMatch: '142' },
    { topic: 'Abolition of Par Value', test: qLower.includes('par value') || qLower.includes('nominal value'), sectionMatch: '68' },
    { topic: 'Capital Reduction Solvency', test: qLower.includes('capital reduction') || qLower.includes('reduction of share capital'), sectionMatch: '78b' },
    { topic: 'CPF Account Allocation Rates', test: qLower.includes('ordinary account') || qLower.includes('special account') || qLower.includes('medisave') || qLower.includes('allocation rate'), sectionMatch: 'allocation' },
    { topic: 'MOM Rest Day Pay', test: qLower.includes('rest day'), sectionMatch: '36' },
    { topic: 'Mandatory Retrenchment Notification', test: qLower.includes('retrenchment notification') || qLower.includes('mandatory retrenchment'), sectionMatch: 'retrenchment' },
    { topic: 'CDCA Parental Leave Entitlement', test: qLower.includes('paternity leave') || qLower.includes('parental leave') || qLower.includes('cdca'), sectionMatch: 'cdca' }
  ];

  const activeClaims = claimRules.filter(c => c.test);

  for (const claim of activeClaims) {
    const claimEvidence = allRetrieved.find(r => {
      const sec = (r.paragraphOrSection || '').toLowerCase().replace(/[\s\-_()]/g, '');
      const reqSec = claim.sectionMatch.toLowerCase().replace(/[\s\-_()]/g, '');
      return sec.includes(reqSec);
    });

    if (!claimEvidence) {
      return { canBypass: false, reason: `Query claim '${claim.topic}' lacks section-level evidence in retrieved sources` };
    }
    if (claimEvidence.sourceStatus !== 'VERIFIED') {
      return { canBypass: false, reason: `Evidence for '${claim.topic}' (${claimEvidence.documentTitle}) has status '${claimEvidence.sourceStatus}', not VERIFIED` };
    }
    if (claimEvidence.evidenceTier !== 'PRIMARY_SOURCE') {
      return { canBypass: false, reason: `Evidence for '${claim.topic}' (${claimEvidence.documentTitle}) is tier '${claimEvidence.evidenceTier}', not PRIMARY_SOURCE` };
    }
    if (!claimEvidence.isVerbatimText) {
      return { canBypass: false, reason: `Evidence for '${claim.topic}' (${claimEvidence.documentTitle}) is not authentic verbatim text` };
    }
    if (!claimEvidence.effectiveDate || claimEvidence.effectiveDate.toLowerCase().includes('unknown')) {
      return { canBypass: false, reason: `Evidence for '${claim.topic}' lacks a verified effective date` };
    }
    if (claimEvidence.sourceAuthority === 'REFERENCE_API') {
      return { canBypass: false, reason: `Evidence for '${claim.topic}' is from a reference API, not an approved statutory authority` };
    }

    // Temporal freshness validation: AUDIT_OVERDUE or HISTORICAL provisions cannot satisfy current fast path
    const claimFreshness = claimEvidence.freshnessStatus || defaultSourceFreshnessManager.evaluateSourceFreshness(claimEvidence);
    if (claimFreshness === 'AUDIT_OVERDUE') {
      return { canBypass: false, reason: `Evidence for '${claim.topic}' (${claimEvidence.documentTitle}) is overdue for audit verification` };
    }
    if (claimFreshness === 'HISTORICAL_SUPERSEDED') {
      const mentionsHistorical = qLower.includes('historical') || qLower.includes('prior') || qLower.includes('past') || qLower.includes('former') || qLower.includes('superseded');
      if (!mentionsHistorical) {
        return { canBypass: false, reason: `Evidence for '${claim.topic}' (${claimEvidence.documentTitle}) is historical/superseded and cannot satisfy current deterministic fast path` };
      }
    }
  }

  // Verify all supporting citations match at the section level to verified primary sources
  for (const cite of supportingCitations) {
    const rawStd = (cite.standard || '').toLowerCase().replace(/[\s\-_()]/g, '');
    const rawPara = (cite.paragraph || '').toLowerCase().replace(/[\s\-_()]/g, '');

    const matched = allRetrieved.find(r => {
      const rCode = (r.standardOrActCode || '').toLowerCase().replace(/[\s\-_()]/g, '');
      const rTitle = (r.documentTitle || '').toLowerCase().replace(/[\s\-_()]/g, '');
      const rSec = (r.paragraphOrSection || '').toLowerCase().replace(/[\s\-_()]/g, '');

      const actMatches = rawStd.includes(rCode) || rCode.includes(rawStd) || rawStd.includes(rTitle) || rTitle.includes(rawStd);
      // Section-level verification: must match section/provision, not just the general Act
      const secMatches = !rawPara || rSec.includes(rawPara) || rawPara.includes(rSec) ||
        Boolean(rawPara.match(/\d+[a-z]?/i) && rSec.includes(rawPara.match(/\d+[a-z]?/i)![0]));

      return actMatches && secMatches;
    });

    if (!matched) {
      return { canBypass: false, reason: `Supporting citation '${cite.standard} ${cite.paragraph}' not found at section level in retrieved sources` };
    }
    if (matched.sourceStatus !== 'VERIFIED') {
      return { canBypass: false, reason: `Supporting source '${matched.documentTitle} ${matched.paragraphOrSection}' has status '${matched.sourceStatus}', not VERIFIED` };
    }
    if (matched.sourceType !== 'AUTHORITATIVE_SOURCE' && matched.evidenceTier !== 'PRIMARY_SOURCE') {
      return { canBypass: false, reason: `Supporting source '${matched.documentTitle}' is tier '${matched.evidenceTier}', not PRIMARY_SOURCE` };
    }
    if (!matched.isVerbatimText) {
      return { canBypass: false, reason: `Supporting source '${matched.documentTitle} ${matched.paragraphOrSection}' is not authentic verbatim text` };
    }

    // Condition 4: The source is current/effective for the relevant period
    if (!matched.effectiveDate || matched.effectiveDate.toLowerCase().includes('unknown')) {
      return { canBypass: false, reason: `Supporting source '${matched.documentTitle}' lacks a verified effective date` };
    }
    if (matched.sourceAuthority === 'REFERENCE_API') {
      return { canBypass: false, reason: `Supporting source '${matched.documentTitle}' is from a reference API and cannot satisfy statutory authority requirements` };
    }

    const matchedFreshness = matched.freshnessStatus || defaultSourceFreshnessManager.evaluateSourceFreshness(matched);
    if (matchedFreshness === 'AUDIT_OVERDUE') {
      return { canBypass: false, reason: `Supporting source '${matched.documentTitle}' is overdue for audit verification` };
    }
    if (matchedFreshness === 'HISTORICAL_SUPERSEDED') {
      const mentionsHistorical = qLower.includes('historical') || qLower.includes('prior') || qLower.includes('past') || qLower.includes('former') || qLower.includes('superseded');
      if (!mentionsHistorical) {
        return { canBypass: false, reason: `Supporting source '${matched.documentTitle}' is historical/superseded and cannot satisfy current deterministic fast path` };
      }
    }
  }

  return { canBypass: true, reason: 'All 6 authoritative deterministic conditions satisfied with claim-complete section-level verified primary sources' };
}

export async function processAccountingQuery(
  userInput: string,
  currentScenario: AccountingScenarioState | null,
  standard: AccountingStandard,
  providerOrApiKey?: ProviderSettings | string,
  modelName: string = 'gemini-3.5-flash-lite',
  chatHistory: ChatMessage[] = [],
  outputPreference?: OutputPreference,
  diagnostics?: AccountingQueryDiagnostics,
  journalRecallProposal?: AccountingScenarioState,
  callerSignal?: AbortSignal
): Promise<GeminiResponse> {
  const deadline = createRequestDeadline(callerSignal);
  try {
    let profiledModel = modelName;
    if (providerOrApiKey && typeof providerOrApiKey === 'object') {
      if (providerOrApiKey.activeProvider === 'azure') {
        const deployment = providerOrApiKey.azure?.deploymentName;
        profiledModel = typeof deployment === 'string' && deployment.trim() ? `azure-${deployment.trim()}` : 'azure';
      } else if (providerOrApiKey.activeProvider === 'gemini') {
        const model = providerOrApiKey.gemini?.model;
        if (typeof model === 'string' && model) profiledModel = model;
      } else {
        const compatible = getOpenAICompatibleConfig(providerOrApiKey);
        if (compatible) profiledModel = `${compatible.id}-${compatible.model || 'gpt-4o'}`;
      }
    }
    const profiler = new RequestProfiler(userInput, profiledModel);
    geminiAttemptObservers.set(deadline.signal, (durationMs, retry) => {
      profiler.recordGeminiCall({ durationMs });
      if (retry) profiler.recordRetry();
    });
    let capturedDeterministicScenario: AccountingScenarioState | undefined;
    const plan = planAccountingRequest(userInput, chatHistory, Boolean(currentScenario || journalRecallProposal), outputPreference);
    const operation = () => processAccountingQueryWithinDeadline(
      profiler, plan, currentScenario, standard, providerOrApiKey, modelName, plan.history,
      outputPreference, diagnostics, journalRecallProposal, deadline.signal,
      scenario => { capturedDeterministicScenario = structuredClone(scenario); }
    );
    const response = await raceRequestWithAbort(operation, deadline).catch(async error => {
      if (callerSignal?.aborted) throw error;
      if (deadline.timedOut()) {
        profiler.recordTimeout();
        const currentUserTurn = findCurrentUserTurn(chatHistory, userInput);
        const journalSignalText = removeNegatedJournalDirectives(userInput);
        const asksForJournal =
          outputPreference?.journal === true ||
          /\b(?:double[ -]+entr(?:y|ies)|journal[ -]+entr(?:y|ies)|debits? and credits?)\b/i.test(journalSignalText) ||
          /\b(?:record|book|post|prepare|show)\b[^.!?;]{0,40}\b(?:journal|double[ -]+entr(?:y|ies)|entries)\b/i.test(journalSignalText);
        const survivalEligible =
          outputPreference?.journal !== false &&
          !currentUserTurn?.images?.length &&
          asksForJournal;
        if (survivalEligible) {
          const scopedPrior = (
            hasExplicitSeparateTopicLead(userInput) ||
            hasAffirmativeResetDirective(userInput) ||
            hasConflictingPriorSubject(userInput, currentScenario)
          ) ? null : currentScenario;
          let candidateScenario =
            capturedDeterministicScenario?.isComplete && (capturedDeterministicScenario.directGroups?.length ?? 0) > 0
              ? capturedDeterministicScenario
              : undefined;
          if (!candidateScenario && !hasForeignCurrencyMention(userInput)) {
            try {
              candidateScenario = await parseAccountingQuery(userInput, scopedPrior, undefined, undefined, standard);
            } catch {
              candidateScenario = undefined;
            }
          }
          const candidateGroups = candidateScenario?.directGroups ?? [];
          const hasValidCompleteBalancedJournal = Boolean(
            candidateScenario?.isComplete === true &&
            candidateGroups.length > 0 &&
            candidateGroups.every(g =>
              g.isBalanced &&
              g.totalDebit > 0 &&
              Math.round(g.totalDebit * 100) === Math.round(g.totalCredit * 100)
            ) &&
            validateJournalGroups(candidateGroups, {
              rawQuery: userInput,
              hasPriorContextAmount: hasSameTransactionPriorMonetaryEvidence(scopedPrior, candidateScenario, userInput)
            }).isValid
          );
          if (hasValidCompleteBalancedJournal && candidateScenario) {
            const allDirectDeterministic = candidateGroups.every(g => g.authorityStatus === 'DETERMINISTIC');
            const sanitizedDirectGroups = candidateGroups.map(g => ({
              ...g,
              citations: (g.citations || []).filter(c => !c.authority || c.authority === 'ASC' || /IAS|IFRS|SFRS/i.test(c.standard || c.title || ''))
            }));
            const sanitizedScenario: AccountingScenarioState = {
              ...candidateScenario,
              directGroups: sanitizedDirectGroups,
              ...(allDirectDeterministic ? {} : { committedDirectGroups: undefined }),
              singaporeTaxTreatmentSummary: undefined,
              regulatoryMandatesSummary: undefined,
              statutoryAdvisory: undefined,
              authorityEvidencePresentation: undefined,
              irasEvidencePresentation: undefined,
              officialAnswerLinks: undefined
            };
            const committableTimeoutJournal = allDirectDeterministic
              ? createCurrentDeterministicJournalScenario(
                  userInput,
                  sanitizedScenario,
                  standard,
                  scopedPrior,
                  chatHistory.filter(m => m.sender === 'user').map(m => m.text)
                )
              : undefined;
            const rendered = renderStructuredOfflineResponse(sanitizedScenario, standard);
            const messageText = `${rendered.messageText}\n\n### Statutory Advisory Unavailable\n\nOfficial statutory evidence retrieval timed out before the statutory analysis could be verified. The validated double-entry journal above is presented independently from the accounting engine; please retry the statutory question separately if official-source guidance is needed.`;
            profiler.logSummary();
            return {
              ...rendered,
              ...(committableTimeoutJournal ? { deterministicJournalScenario: committableTimeoutJournal } : {}),
              messageText,
              displayFullAnswer: true,
              answerPath: 'AI_GROUNDED_SYNTHESIS_FALLBACK' as const,
              advisoryFailureStatus: 'TIMEOUT' as const,
              scenarioState: sanitizedScenario
            };
          }
        }
        profiler.logSummary();
      }
      throw error;
    });
    // Only recover a source-bound draft when the live path produced no ledger.
    // A clarification or validation rejection always takes precedence.
    const state = response.scenarioState;
    const standalone = !currentScenario && !journalRecallProposal && !outputPreference?.shareStructure &&
      !response.imageAnalysisFailed && !response.deterministicJournalScenario &&
      (!chatHistory.length || (chatHistory.length === 1 && chatHistory[0].sender === 'user' &&
        chatHistory[0].text.trim() === userInput.trim() && !chatHistory[0].images?.length));
    if (standalone && plan.journal && outputPreference?.journal !== false && !outputPreference?.statutory &&
        hasConfiguredProvider(providerOrApiKey) && !deadline.timedOut() && !callerSignal?.aborted &&
        plan.classification.intent === 'TRANSACTION' && plan.classification.primaryDomain === 'ACCOUNTING' &&
        !plan.classification.multiAuthority && !plan.classification.taxAnalysisRequired &&
        !plan.classification.regulatoryAnalysisRequired && !response.clarifications?.length &&
        response.answerPath !== 'ACCOUNTING_JOURNAL_VALIDATION_REJECTION' &&
        ['UNIVERSAL', 'UNRECOGNIZED'].includes(state.scenarioType) &&
        !state.directGroups?.length && !state.committedDirectGroups?.length && !state.projectedGroups?.length &&
        !calculateDoubleEntries(state, standard).groups.length) {
      // A returned model decision that failed validation is not a transport outage.
      const unavailable = response.providerStatus === 'FAILED' || response.advisoryFailureStatus === 'RATE_LIMIT' || response.advisoryFailureStatus === 'TIMEOUT';
      const draft = unavailable ? (buildLocalJournalDraft(plan.query) ?? buildPaymentDraft(plan.query)) : undefined;
      if (draft && validateJournalGroups(draft.scenarioState.directGroups || []).isValid) {
        profiler.logSummary();
        return { ...draft, providerStatus: response.providerStatus, advisoryFailureStatus: response.advisoryFailureStatus };
      }
    }
    // A standalone mixed explanation can include a tax calculation without
    // authorising a draft posting. Keep actual and explicitly requested journals.
    const datedTransaction = state.queryIntent === 'TRANSACTION' && state.isComplete &&
      outputPreference?.journal !== false && !outputPreference?.statutory &&
      state.scenarioType === 'ASSET_PURCHASE_DISCOUNT' && extractExplicitTransactionDate(plan.query).date &&
      !/\?|\b(?:explain|advise|clarify|describe|guidance|whether|treatment|no journal|do not post)\b/i.test(plan.query) &&
      state.directGroups?.length && state.directGroups.every(g => g.authorityStatus === 'CONDITIONAL') &&
      validateJournalGroups(state.directGroups).isValid;
    if (standalone && !datedTransaction && !plan.journal && !plan.classification.journalEntryRequired &&
        plan.classification.intent === 'STATUTORY_ADVISORY' &&
        plan.classification.accountingAnalysisRequired && plan.classification.taxAnalysisRequired &&
        (response.answerPath === 'AI_GROUNDED_SYNTHESIS' ||
          response.answerPath === 'AI_GROUNDED_SYNTHESIS_FALLBACK') &&
        !state.committedDirectGroups?.length && !state.projectedGroups?.length &&
        !state.actualEvents?.length && !state.accountingEvents?.length &&
        state.directGroups?.length && state.directGroups.every(group =>
          group.authorityStatus === 'AI_PROPOSED' || group.authorityStatus === 'CONDITIONAL')) {
      state.directGroups = [];
      state.scenarioType = 'AUTHORITY_ADVISORY';
    }
    if (standalone && !plan.journal && !outputPreference?.statutory && !response.clarifications?.length &&
        !state.directGroups?.length && !state.projectedGroups?.length && !state.committedDirectGroups?.length) {
      const note = serviceRevenueNote(plan.query, standard, response.messageText,
        response.answerPath === 'AI_GROUNDED_SYNTHESIS_FALLBACK' && !state.isComplete);
      if (note) response.messageText += '\n\n' + note;
    }
    // Recover independently supported background on incomplete single-turn
    // answers. Keep all original limitations and never upgrade issue coverage.
    if (!currentScenario && !journalRecallProposal && !outputPreference?.journal &&
        !outputPreference?.shareStructure && !response.imageAnalysisFailed &&
        !chatHistory.some(turn => turn.images?.length || turn.sender === 'assistant') &&
        !response.scenarioState.directGroups?.length && !response.deterministicJournalScenario &&
        !isJournalDisplayRequest(userInput) && !response.clarifications?.length &&
        (response.answerPath === 'AI_GROUNDED_SYNTHESIS_FALLBACK' || response.advisoryFailureStatus ||
         response.answerPath === 'BLOCKED' || response.answerPath === 'LOCAL_ACCOUNTING_REFERENCE' ||
         (standalone && !state.isComplete && state.scenarioType === 'AUTHORITY_ADVISORY'))) {
      if (standalone && !plan.journal && !plan.classification.journalEntryRequired &&
          response.answerPath === "AI_GROUNDED_SYNTHESIS_FALLBACK" && !state.committedDirectGroups?.length &&
          !state.projectedGroups?.length) supplementOutputGst(response, userInput);
      if (!hasMonetaryEvidence(userInput) || (standalone && /\bmedical\b/i.test(userInput))) {
        supplementAdvisoryFallback(response, userInput, standard, Boolean(outputPreference?.statutory));
      }
    }
    if (plan.query !== plan.original) {
      for (const scenario of [response.scenarioState, response.deterministicJournalScenario]) {
        if (scenario?.rawQuery === plan.query) scenario.rawQuery = plan.original;
      }
    }
    profiler.logSummary();
    return response;
  } finally {
    deadline.dispose();
  }
}

async function processAccountingQueryWithinDeadline(
  profiler: RequestProfiler,
  plan: ReturnType<typeof planAccountingRequest>,
  currentScenario: AccountingScenarioState | null,
  standard: AccountingStandard,
  providerOrApiKey?: ProviderSettings | string,
  modelName: string = 'gemini-3.5-flash-lite',
  chatHistory: ChatMessage[] = [],
  outputPreference?: OutputPreference,
  diagnostics?: AccountingQueryDiagnostics,
  journalRecallProposal?: AccountingScenarioState,
  signal?: AbortSignal,
  onDeterministicScenarioCapture?: (scenario: AccountingScenarioState) => void
): Promise<GeminiResponse> {
  const userInput = plan.query;
  throwIfRequestAborted(signal);
  let groundedContext: GroundedReasoningContext | undefined;
  let authorityWorkstreams: AuthorityWorkstreamsResult | undefined;
  let authorityEvidencePresentation: AuthorityEvidencePresentation | undefined;
  let deterministicScenario: AccountingScenarioState | undefined;
  let synthesisHistory = chatHistory;
  let conversationBoundaryMessageId: string | undefined;
  let scenarioResetByCore = false;
  const response = await processAccountingQueryCore(
    profiler, plan, currentScenario, standard, providerOrApiKey, modelName, chatHistory, outputPreference, journalRecallProposal,
    {
      onGroundedContext: context => {
        groundedContext = context;
        diagnostics?.onGroundedContext?.(context);
      },
      onAuthorityWorkstreams: (result, presentation) => {
        authorityWorkstreams = result;
        authorityEvidencePresentation = presentation;
        diagnostics?.onAuthorityWorkstreams?.(result);
      }
    },
    history => {
      scenarioResetByCore = true;
      synthesisHistory = history;
      conversationBoundaryMessageId = history.find(message => message.sender === 'user')?.id;
    },
    scenario => {
      deterministicScenario = structuredClone(scenario);
      onDeterministicScenarioCapture?.(scenario);
    },
    signal
  );
  throwIfRequestAborted(signal);
  if (conversationBoundaryMessageId) response.conversationBoundaryMessageId = conversationBoundaryMessageId;
  // Reuse the governed result and its evidence; never restart a failed provider
  // request or let synthesis produce accounting state or image-derived facts.
  if (response.displayFullAnswer || response.advisoryFailureStatus || response.providerStatus === 'FAILED' ||
      findCurrentUserTurn(chatHistory, userInput)?.images?.length || isJournalDisplayRequest(userInput)) return response;
  if (response.calculation && isStandaloneOutputGstCalculationRequest(userInput)) return response;
  try {
    // An unmapped issue is an answer-completeness gap, not proof that the
    // existing retrieval policy cannot establish any useful source passages.
    // Reuse that policy for the original question while retaining every issue
    // gap for synthesis; this does not admit a source or establish application.
    if (hasConfiguredProvider(providerOrApiKey) && authorityWorkstreams && !groundedContext &&
        authorityWorkstreams.workstreams.some(stream => stream.authority === 'IRAS' &&
          stream.issues.some(issue => issue.verifiedClaims.length === 0)) &&
        usesIrasEvidencePolicy(classifyQuestion(userInput), userInput)) {
      const evidenceWorkstreams = authorityWorkstreams;
      const irasIssue = evidenceWorkstreams.issuePlan.issues.find(issue =>
        issue.governingAuthorities.includes('IRAS') && issue.domain.startsWith('IRAS_') &&
        evidenceWorkstreams.workstreams.some(stream => stream.issues.some(candidate =>
          candidate.issueId === issue.id && candidate.verifiedClaims.length === 0)));
      const subjectTopicIds = irasIssue ? defaultQueryTopicResolver.decomposeQuery(irasIssue.subject).topics
        .filter(topic => topic.authorities.includes('IRAS')).map(topic => topic.id) : [];
      const queryTopicIds = defaultQueryTopicResolver.decomposeQuery(userInput).topics
        .filter(topic => topic.authorities.includes('IRAS')).map(topic => topic.id);
      // Two filing issues can split the YA and revenue away from the
      // form name. Retrieve against the original facts, still subject to
      // historical source admission and the full eligibility checks.
      const historicalFiling = queryTopicIds.includes('iras-cit-returns') &&
        /\b(?:YA|year\s+of\s+assessment)\s*:?\s*2025\b/i.test(userInput) &&
        /\b(?:revenue|turnover)\b/i.test(userInput) && /\bform\s+c-s\b/i.test(userInput) &&
        evidenceWorkstreams.workstreams.every(stream => stream.issues.every(issue =>
          /\b(?:form\s+c|(?:corporate|income)\s+(?:income\s+)?tax\s+return|filing)\b/i.test(issue.subject)));
      const useWholeQueryIrasScope = (subjectTopicIds.length === 0 || historicalFiling) && queryTopicIds.length > 0 &&
        evidenceWorkstreams.workstreams.every(stream =>
          stream.authority === 'IRAS' && stream.issues.every(issue => issue.verifiedClaims.length === 0)
        );
      const retrievalTopicIds = subjectTopicIds;
      const requestedConcepts = irasIssue && !useWholeQueryIrasScope
        ? [{ id: `synthesis-rule-${irasIssue.id}`, topicIds: retrievalTopicIds, label: irasIssue.subject, terms: [irasIssue.subject] }]
        : [];
      throwIfRequestAborted(signal);
      groundedContext = await buildGroundedReasoningContext(userInput, null, undefined, undefined, {
        questionUnderstanding: { mode: 'DETERMINISTIC_FALLBACK', failure: 'NO_PROVIDER' },
        requestCompletenessContext: response.scenarioState.requestCompletenessContext,
        signal,
        fetchOptions: signal ? { signal } : undefined,
        ...(irasIssue && !useWholeQueryIrasScope ? {
          evidenceScope: {
            authority: 'IRAS' as const, domain: irasIssue.domain, topicIds: retrievalTopicIds, requestedConcepts,
            context: { domainId: irasIssue.domain, population: irasIssue.population,
              primarySubject: irasIssue.subject, concepts: [irasIssue.subject], requestedOperation: irasIssue.operation }
          },
          authorityIssue: { authority: 'IRAS' as const, issue: irasIssue, requestedConcepts }
        } : {})
      });
      throwIfRequestAborted(signal);
      if (useWholeQueryIrasScope && groundedContext.evidenceQuality?.eligibleRecords.length) {
        authorityWorkstreams = undefined;
      }
      diagnostics?.onGroundedContext?.(groundedContext);
    }
    throwIfRequestAborted(signal);
    const synthesis = await tryGenerateGroundedSynthesis({
      query: userInput, standard, provider: providerOrApiKey, history: synthesisHistory,
      response, context: groundedContext, workstreams: authorityWorkstreams
    }, { signal, onLlmUsage: profiler.recordLlmUsage });
    throwIfRequestAborted(signal);
    const resolveTrustedEngineJournalAttachment = (baseMessageText: string) => {
      const responseEngineGroups = (response.scenarioState.directGroups || []).filter(
        g => g.isBalanced && g.lines?.length && (g.authorityStatus === 'DETERMINISTIC' || g.authorityStatus === 'CONDITIONAL')
      );
      const snapshotEngineGroups = (deterministicScenario?.directGroups || []).filter(
        g => g.isBalanced && g.lines?.length && (g.authorityStatus === 'DETERMINISTIC' || g.authorityStatus === 'CONDITIONAL')
      );
      const engineGroups = responseEngineGroups.length > 0
        ? responseEngineGroups
        : (outputPreference?.journal !== false &&
            response.answerPath !== 'ACCOUNTING_JOURNAL_VALIDATION_REJECTION' &&
            deterministicScenario?.isComplete &&
            snapshotEngineGroups.length > 0)
          ? snapshotEngineGroups
          : [];
      const hasTrustedDeterministicGroups = Boolean(
        outputPreference?.journal !== false &&
        snapshotEngineGroups.length > 0 &&
        engineGroups.length > 0 &&
        validateJournalGroups(engineGroups).isValid
      );
      let finalMessageText = baseMessageText;
      if (hasTrustedDeterministicGroups) {
        const missingJournalDetail = engineGroups.some(grp => {
          const titlePresent = Boolean(grp.title && finalMessageText.includes(grp.title));
          const paymentNotes = grp.lines
            .filter(l => (l.accountCode === '1010' || l.accountCode === '1000') && l.lineExplanation)
            .map(l => l.lineExplanation!);
          const paymentNoteMissing = paymentNotes.some(note => !finalMessageText.includes(note));
          return !titlePresent || paymentNoteMissing;
        });
        if (missingJournalDetail) {
          const currency = response.scenarioState.transactionCurrency || response.scenarioState.functionalCurrency || 'SGD';
          const fmt2 = (val: number) => val.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
          const journalMarkdown = engineGroups.map(grp => {
            const linesMd = grp.lines.map(l => {
              const side = l.debit > 0 ? 'Debit' : 'Credit';
              const amt = l.debit > 0 ? l.debit : l.credit;
              const note = (l.accountCode === '1010' || l.accountCode === '1000') && l.lineExplanation
                ? ` *(${l.lineExplanation})*`
                : '';
              return `* **${side}**: **${l.accountName}** — **${currency} ${fmt2(amt)}**${note}`;
            }).join('\n');
            return `**${grp.title}** (${grp.eventDate})\n\n${linesMd}`;
          }).join('\n\n');
          finalMessageText = `${finalMessageText}\n\n### Double-Entry Journal\n\n${journalMarkdown}`;
        }
      }
      return {
        finalMessageText,
        engineGroups,
        hasTrustedDeterministicGroups,
        responseEngineGroups
      };
    };
    // Only request separate book guidance for an explicitly unresolved
    // accounting issue. This text never enters the verified claim set.
    const supplementMissingBooks = async (answer: GeminiResponse): Promise<GeminiResponse> => {
      // Keep a verified synthesis intact. A second, ungrounded generation
      // should not reinterpret its evidence gaps or consume another call.
      if (synthesis?.verification.claims.some(c => c.outcome === 'ADMITTED')) return answer;
      const streams = authorityWorkstreams?.query === userInput ? authorityWorkstreams.workstreams : [];
      const bookIssues = streams.filter(s => s.authority === 'ACCOUNTING_STANDARDS' || s.authority === 'IFRS_FOUNDATION')
        .flatMap(s => s.issues).filter(i => i.domain === 'ACCOUNTING' && i.evidenceStatus === 'INSUFFICIENT');
      const mixedBookGap = bookIssues.length > 0 && streams.some(s => s.authority === 'IRAS') &&
        streams.every(s => s.issues.every(i => i.operation !== 'PREPARE_JOURNAL'));
      if (mixedBookGap && !answer.scenarioState.committedDirectGroups?.length &&
          !answer.scenarioState.projectedGroups?.length && !answer.deterministicJournalScenario && !plan.journal && !currentScenario && !outputPreference?.journal &&
          !response.calculation && !response.clarifications?.length &&
          !response.scenarioState.directGroups?.length &&
          !answer.scenarioState.directGroups?.length &&
          isEligibleForOptionAGeneralGuidance({query: userInput, provider: providerOrApiKey, response, outputPreference})) {
        answer.scenarioState = { ...answer.scenarioState, isComplete: false };
        let bookNote: Awaited<ReturnType<typeof generateOptionAPracticalGuidance>> | undefined;
        // Never sacrifice an already verified answer to an optional supplement.
        const remaining = signal ? getRequestTimeoutMs(signal, 12000) : 12000;
        if (synthesis && remaining < 6000) return answer;
        let supplementSignal = signal;
        if (synthesis) {
          const cutoff = AbortSignal.timeout(remaining - 1000);
          supplementSignal = signal ? AbortSignal.any([signal, cutoff]) : cutoff;
        }
        try {
          bookNote = await generateOptionAPracticalGuidance({
            query: userInput, standard, provider: providerOrApiKey as ProviderSettings | string,
            history: synthesisHistory, bookTreatmentOnly: true, bookSubjects: bookIssues.map(issue => issue.subject)
          }, {signal: supplementSignal, onUsage: profiler.usageObserver('grounded_synthesis')});
          throwIfRequestAborted(signal);
        } catch {
          throwIfRequestAborted(signal);
        }
        if (!synthesis) addMixedRuleContext(answer, userInput, bookNote?.bookEffect);
        if (bookNote) answer.messageText = bookNote.messageText + '\n\n' + answer.messageText;
      }
      return answer;
    };
    if (!synthesis) {
      const accountingOnlyPlan = hasOnlyAccountingAuthorityPlan(authorityWorkstreams) ||
        (!authorityWorkstreams && hasExclusiveAccountingJournalScope(
          groundedContext?.questionUnderstanding, groundedContext?.classification || classifyQuestion(userInput)
        ));
      const responseContainsStatutoryClaim = hasUnverifiedStatutoryClaim(response, deterministicScenario);
      const journalRejectionOnly = response.answerPath === 'ACCOUNTING_JOURNAL_VALIDATION_REJECTION';
      const statutoryRequest = responseContainsStatutoryClaim || (!journalRejectionOnly && !accountingOnlyPlan && (
        Boolean(groundedContext && groundedContext.classification.intent !== 'TRANSACTION') ||
        response.scenarioState.queryIntent === 'STATUTORY_ADVISORY' ||
        response.scenarioState.queryIntent === 'HYBRID' ||
        Boolean(authorityWorkstreams?.workstreams.some(stream =>
          stream.authority !== 'ACCOUNTING_STANDARDS' && stream.authority !== 'IFRS_FOUNDATION'))
      ));
      const hasUnmappedGroundedStatutoryGap = Boolean(
        !authorityWorkstreams &&
        response.scenarioState.scenarioType !== 'EVENT_SEQUENCE' &&
        !(response.scenarioState.directGroups?.length) &&
        !(deterministicScenario?.directGroups?.length) &&
        groundedContext?.evidenceQuality &&
        groundedContext.evidenceQuality.status === 'INSUFFICIENT' &&
        groundedContext.evidenceQuality.eligibleRecords.length === 0
      );
      if (statutoryRequest &&
          hasUnmappedGroundedStatutoryGap &&
          hasConfiguredProvider(providerOrApiKey) &&
          response.providerStatus !== 'SUCCEEDED' &&
          isEligibleForOptionAGeneralGuidance({
            query: userInput,
            provider: providerOrApiKey,
            response,
            outputPreference,
            hasImages: Boolean(findCurrentUserTurn(chatHistory, userInput)?.images?.length)
          })) {
        try {
          const optionAGuidance = await generateOptionAPracticalGuidance({
            query: userInput,
            standard,
            provider: providerOrApiKey as ProviderSettings | string,
            history: synthesisHistory,
            currentScenario: scenarioResetByCore ? null : currentScenario,
            deterministicScenario,
            engineGroups: deterministicScenario?.directGroups
          }, {
            signal,
            onUsage: profiler.usageObserver('grounded_synthesis')
          });
          throwIfRequestAborted(signal);
          const attached = resolveTrustedEngineJournalAttachment(optionAGuidance.messageText);
          return {
            ...response,
            messageText: attached.finalMessageText,
            displayFullAnswer: true,
            answerPath: 'AI_OPTION_A_GENERAL_GUIDANCE',
            providerStatus: 'SUCCEEDED',
            scenarioState: {
              ...response.scenarioState,
              ...(attached.hasTrustedDeterministicGroups && attached.responseEngineGroups.length === 0
                ? { directGroups: attached.engineGroups }
                : {}),
              isComplete: false,
              officialAnswerLinks: optionAGuidance.officialAnswerLinks
            }
          };
        } catch (optionAError) {
          throwIfRequestAborted(signal);
          console.warn('[Option A general guidance] Falling back after provider error:', optionAError);
        }
      }
      if (!hasConfiguredProvider(providerOrApiKey) &&
          (response.applicationConclusions?.length || response.calculation) &&
          response.evidenceQuality &&
          response.evidenceQuality.uncoveredTopicIds.filter(id => !id.startsWith('iras-authority-query-')).length === 0) {
        return {
          ...response,
          displayFullAnswer: true
        };
      }
      if (hasConfiguredProvider(providerOrApiKey) && statutoryRequest) {
        const synthesisUserEvidenceTexts = synthesisHistory.filter(m => m.sender === 'user').map(m => m.text);
        const fallback = buildGroundedSynthesisFailureResponse(
          authorityEvidencePresentation, response, userInput, standard, authorityWorkstreams, groundedContext, 'OTHER',
          deterministicScenario, currentScenario, synthesisUserEvidenceTexts, outputPreference
        );
        return await supplementMissingBooks(fallback);
      }
      const eventGroups = response.scenarioState.directGroups;
      return eventGroups?.length && eventGroups.every(group => journalEventSource(group))
        ? { ...response, displayFullAnswer: true } : response;
    }
    const attached = resolveTrustedEngineJournalAttachment(synthesis.messageText);
    return await supplementMissingBooks({
      ...response,
      messageText: attached.finalMessageText,
      displayFullAnswer: true,
      // Semantic routing can use a provider even when no claims were generated.
      ...(synthesis.sourceFormatted ? {
        answerPath: 'VERIFIED_SOURCE_GUIDANCE',
        providerStatus: response.providerStatus,
        sourceFormattingVerification: synthesis.verification
      } : {
        answerPath: 'AI_GROUNDED_SYNTHESIS',
        providerStatus: 'SUCCEEDED' as const,
        synthesisVerification: synthesis.verification
      }),
      scenarioState: {
        ...response.scenarioState,
        ...(attached.hasTrustedDeterministicGroups && attached.responseEngineGroups.length === 0
          ? { directGroups: attached.engineGroups }
          : {}),
        officialAnswerLinks: synthesis.officialAnswerLinks
      }
    });
  } catch (error) {
    throwIfRequestAborted(signal);
    const advisoryFailureStatus = classifyAdvisoryFailure(error);
    console.warn('[Evidence-grounded synthesis] Re-rendering admitted evidence after synthesis failure.', advisoryFailureStatus);
    const synthesisUserEvidenceTexts = synthesisHistory.filter(m => m.sender === 'user').map(m => m.text);
    return buildGroundedSynthesisFailureResponse(
      authorityEvidencePresentation, response, userInput, standard, authorityWorkstreams, groundedContext,
      advisoryFailureStatus, deterministicScenario, currentScenario, synthesisUserEvidenceTexts, outputPreference
    );
  }
}

/** Rebuild the visible answer from admitted evidence after synthesis fails. */
export const createGroundedSynthesisFailureResponse = buildGroundedSynthesisFailureResponse.bind(undefined, undefined);

function buildGroundedSynthesisFailureResponse(
  admittedPresentation: AuthorityEvidencePresentation | undefined,
  response: GeminiResponse,
  userInput: string,
  standard: AccountingStandard,
  authorityWorkstreams: AuthorityWorkstreamsResult | undefined,
  groundedContext: GroundedReasoningContext | undefined,
  advisoryFailureStatus: AdvisoryFailureStatus,
  deterministicScenario?: AccountingScenarioState,
  priorScenario?: AccountingScenarioState | null,
  evidenceTexts?: string[],
  outputPreference?: OutputPreference
): GeminiResponse {
  const baseScenario = deterministicScenario || getUntrustedFallbackScenario(response.scenarioState);
  const snapshotGroups = [
    ...(deterministicScenario?.directGroups || []),
    ...(deterministicScenario?.committedDirectGroups || []),
    ...(deterministicScenario?.projectedGroups || [])
  ];
  const trustedGroups = snapshotGroups.filter(group => group.authorityStatus === 'DETERMINISTIC');
  const trustedGroupIds = new Set(trustedGroups.map(group => group.id));
  const trustedAccountNames = new Set(trustedGroups.flatMap(group => group.lines.map(line => line.accountName)));
  const trustedConditionalLineAccounts = new Map<string, string>(
    snapshotGroups
      .filter(group => group.authorityStatus === 'CONDITIONAL' && validateJournalGroups([group]).isValid)
      .flatMap(group => (group.lines || []).map(line => [`${group.id}:${line.id}`, line.accountName] as const))
  );
  const safeDirectGroups = mergeFallbackGroups(response.scenarioState.directGroups || [],
    deterministicScenario?.directGroups || [], (deterministicScenario?.directGroups || []).filter(group => group.authorityStatus === 'DETERMINISTIC'),
    trustedGroupIds, trustedAccountNames, false, trustedConditionalLineAccounts);
  const safeCommittedGroups = mergeFallbackGroups(response.scenarioState.committedDirectGroups || [],
    deterministicScenario?.committedDirectGroups || [], (deterministicScenario?.committedDirectGroups || []).filter(group => group.authorityStatus === 'DETERMINISTIC'),
    trustedGroupIds, trustedAccountNames, true, trustedConditionalLineAccounts);
  const safeProjectedGroups = mergeFallbackGroups(response.scenarioState.projectedGroups || [],
    deterministicScenario?.projectedGroups || [], (deterministicScenario?.projectedGroups || []).filter(group => group.authorityStatus === 'DETERMINISTIC'),
    trustedGroupIds, trustedAccountNames, false, trustedConditionalLineAccounts);
  const engineMissingFields = deterministicScenario?.missingFields || [];
  const currentCompletenessContext = [deterministicScenario?.requestCompletenessContext,
    authorityWorkstreams?.requestCompletenessContext, groundedContext?.requestCompletenessContext]
    .find(candidate => candidate && isCurrentRequestCompletenessContext(candidate, userInput));
  const deterministicJournalScenario = createCurrentDeterministicJournalScenario(
    userInput, deterministicScenario, standard, priorScenario, evidenceTexts
  );
  const balancedJournalAvailable = Boolean(deterministicJournalScenario);
  const sanitizedScenario: AccountingScenarioState = {
    ...baseScenario,
    // Keep only transaction structure and amounts from the accounting engine.
    // Narrative fields may have been supplied or overwritten by the provider.
    transactionTitle: deterministicScenario ? 'Transaction facts' : 'Transaction details not verified',
    keyParameters: undefined,
    assetName: undefined,
    expenseAccountName: undefined,
    paymentMethodAccountName: undefined,
    transactionNature: undefined,
    underlyingTransaction: undefined,
    accountingTreatmentSummary: undefined,
    singaporeTaxTreatmentSummary: undefined,
    regulatoryMandatesSummary: undefined,
    queryIntent: 'TRANSACTION',
    primaryDomain: undefined,
    assumptions: [],
    effectiveDateOrTiming: undefined,
    missingFacts: deterministicScenario?.missingFacts,
    missingFields: engineMissingFields,
    requestCompletenessContext: currentCompletenessContext,
    statutoryAdvisory: [],
    officialAnswerLinks: [],
    authorityEvidencePresentation: undefined,
    irasEvidencePresentation: undefined,
    directGroups: safeDirectGroups,
    committedDirectGroups: safeCommittedGroups,
    projectedGroups: safeProjectedGroups,
    ...(response.scenarioState.factAmendments?.length
      ? { factAmendments: response.scenarioState.factAmendments }
      : {}),
    isComplete: Boolean(baseScenario.isComplete && engineMissingFields.length === 0)
  };
  // No provider narrative survives failed synthesis. For a standalone
  // accounting question the existing renderer can quote local standards.
  if (!authorityWorkstreams && !admittedPresentation && !priorScenario && !evidenceTexts?.length &&
      !outputPreference?.statutory && !outputPreference?.journal && !groundedContext?.evidenceQuality &&
      groundedContext?.classification?.primaryDomain === 'ACCOUNTING' &&
      deterministicScenario?.rawQuery === userInput && sanitizedScenario.scenarioType === 'UNRECOGNIZED' &&
      !snapshotGroups.length && !safeDirectGroups.length && !safeCommittedGroups.length &&
      !safeProjectedGroups.length && !engineMissingFields.length && !isJournalDisplayRequest(userInput)) {
    const reference = renderStructuredOfflineResponse(sanitizedScenario, standard, null, groundedContext);
    if (reference.answerPath === 'LOCAL_ACCOUNTING_REFERENCE') {
      return { ...reference, advisoryFailureStatus, providerStatus: 'FAILED' };
    }
  }
  let messageText: string;
  let officialAnswerLinks: AccountingScenarioState['officialAnswerLinks'] = [];
  let authorityEvidencePresentation: AuthorityEvidencePresentation | undefined;
  let irasEvidencePresentation: AccountingScenarioState['irasEvidencePresentation'];
  let irasPrimaryDomain: AccountingScenarioState['primaryDomain'];
  let irasQueryIntent: AccountingScenarioState['queryIntent'];
  let statutoryAdvisory: AccountingScenarioState['statutoryAdvisory'] = [];
  let fallbackMissingFacts: AccountingScenarioState['missingFacts'];
  const mergeMissingFacts = (facts?: string[]) => {
    fallbackMissingFacts = [...new Set([...(deterministicScenario?.missingFacts || []), ...(fallbackMissingFacts || []), ...(facts || [])])];
  };
  const renderAdmittedIrasFallback = (): void => {
    if (!groundedContext?.evidenceQuality || !contextualIrasIssueMatchesWorkstreams(groundedContext, authorityWorkstreams, userInput)) return;
    const fallback = renderIrasEvidenceResponse(
      {}, groundedContext, userInput, sanitizedScenario, standard, 'PROVIDER_FAILURE'
    );
    if (!fallback.scenarioState.irasEvidencePresentation?.sourceGroups.some(group => group.passages.length > 0)) return;
    irasEvidencePresentation = fallback.scenarioState.irasEvidencePresentation;
    irasPrimaryDomain = fallback.scenarioState.primaryDomain;
    irasQueryIntent = fallback.scenarioState.queryIntent;
    statutoryAdvisory = fallback.scenarioState.statutoryAdvisory;
    mergeMissingFacts(fallback.scenarioState.missingFacts);
    officialAnswerLinks = [...(officialAnswerLinks || []), ...(irasEvidencePresentation.sourceGroups.flatMap(source =>
      source.canonicalUrl ? [{ title: source.title, url: source.canonicalUrl }] : []
    ))];
    messageText += `\n\n### Additional admitted IRAS evidence\n\n${fallback.messageText}`;
  };
  if (authorityWorkstreams?.query === userInput) {
    const presentation = admittedPresentation ?? createAuthorityEvidencePresentation(authorityWorkstreams);
    authorityEvidencePresentation = presentation;
    messageText = renderAuthorityEvidenceResponseText(
      presentation, balancedJournalAvailable
    );
    officialAnswerLinks = presentation.workstreams.flatMap(stream => stream.sources.flatMap(source =>
      source.officialUrl ? [{ title: source.title, url: source.officialUrl }] : []
    ));
    renderAdmittedIrasFallback();
    if (!priorScenario && !balancedJournalAvailable && !outputPreference?.journal &&
        !evidenceTexts?.some(text => text.trim() !== userInput.trim())) {
      const calculation = admittedTaxCalculation(userInput, authorityWorkstreams);
      if (calculation && !messageText.includes(calculation.split('\n\n')[1])) {
        messageText = calculation + '\n\n' + messageText;
      }
    }
  } else if (groundedContext?.evidenceQuality && contextualIrasIssueMatchesWorkstreams(groundedContext, authorityWorkstreams, userInput)) {
    const fallback = renderIrasEvidenceResponse(
      {}, groundedContext, userInput, sanitizedScenario, standard, 'PROVIDER_FAILURE'
    );
    messageText = fallback.messageText;
    irasEvidencePresentation = fallback.scenarioState.irasEvidencePresentation;
    irasPrimaryDomain = fallback.scenarioState.primaryDomain;
    irasQueryIntent = fallback.scenarioState.queryIntent;
    statutoryAdvisory = fallback.scenarioState.statutoryAdvisory;
    mergeMissingFacts(fallback.scenarioState.missingFacts);
    officialAnswerLinks = irasEvidencePresentation?.sourceGroups.flatMap(source =>
      source.canonicalUrl ? [{ title: source.title, url: source.canonicalUrl }] : []
    ) || [];
  } else {
    messageText = '### Statutory evidence unresolved\n\nThe available evidence did not support a verified answer to the statutory question.' +
      (balancedJournalAvailable ? '\n\nThe deterministic journal remains available in the Double Entry Journal tab.' : '');
  }
  const hasValidatedEngineJournal = Boolean(
    balancedJournalAvailable ||
    (deterministicScenario?.directGroups?.some(g => g.isBalanced && g.lines?.length) &&
      validateJournalGroups(deterministicScenario.directGroups).isValid)
  );
  const renderableFallbackGroups = safeDirectGroups.filter(
    g => g.isBalanced && g.lines?.length && (g.authorityStatus === 'DETERMINISTIC' || g.authorityStatus === 'CONDITIONAL')
  );
  const trustedEnginePaymentNotes = new Map<string, string>();
  for (const grp of deterministicScenario?.directGroups || []) {
    if (!grp.isBalanced || !grp.lines?.length || !validateJournalGroups([grp]).isValid) continue;
    for (const line of grp.lines) {
      if ((line.accountCode !== '1010' && line.accountCode !== '1000') || !line.lineExplanation) continue;
      const key = `${grp.id}:${line.id}`;
      const isTrustedLine = trustedAccountNames.has(line.accountName) ||
        trustedConditionalLineAccounts.get(key) === line.accountName;
      if (isTrustedLine) {
        trustedEnginePaymentNotes.set(key, line.lineExplanation);
      }
    }
  }
  const getPaymentNote = (grpId: string, l: JournalEntryGroup['lines'][number]): string | undefined => {
    if (l.accountCode !== '1010' && l.accountCode !== '1000') return undefined;
    if (l.lineExplanation) return l.lineExplanation;
    const key = `${grpId}:${l.id}`;
    const isTrustedLine = trustedAccountNames.has(l.accountName) ||
      trustedConditionalLineAccounts.get(key) === l.accountName;
    return isTrustedLine ? trustedEnginePaymentNotes.get(key) : undefined;
  };
  const missingBankOrCashNote = renderableFallbackGroups.some(grp =>
    grp.lines.some(l => {
      const paymentNote = getPaymentNote(grp.id, l);
      return Boolean(paymentNote) && !messageText.includes(paymentNote!);
    })
  );
  if (outputPreference?.journal !== false && hasValidatedEngineJournal && renderableFallbackGroups.length > 0 && missingBankOrCashNote) {
    const currency = sanitizedScenario.transactionCurrency || sanitizedScenario.functionalCurrency || 'SGD';
    const fmt2 = (val: number) => val.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const journalMarkdown = renderableFallbackGroups.map(grp => {
      const linesMd = grp.lines.map(l => {
        const side = l.debit > 0 ? 'Debit' : 'Credit';
        const amt = l.debit > 0 ? l.debit : l.credit;
        const paymentNote = getPaymentNote(grp.id, l);
        const note = paymentNote ? ` *(${paymentNote})*` : '';
        return `* **${side}**: **${l.accountName}** — **${currency} ${fmt2(amt)}**${note}`;
      }).join('\n');
      return `**${grp.title}** (${grp.eventDate})\n\n${linesMd}`;
    }).join('\n\n');
    messageText = `${messageText}\n\n### Double-Entry Journal\n\n${journalMarkdown}`;
  }
  const fallbackResponse: GeminiResponse = {
    ...response,
    ...(deterministicJournalScenario ? { deterministicJournalScenario } : {}),
    messageText,
    displayFullAnswer: true,
    answerPath: 'AI_GROUNDED_SYNTHESIS_FALLBACK',
    advisoryFailureStatus,
    scenarioState: {
      ...sanitizedScenario,
      missingFacts: fallbackMissingFacts?.length ? fallbackMissingFacts : sanitizedScenario.missingFacts,
      isComplete: Boolean(sanitizedScenario.isComplete && !engineMissingFields.length && !fallbackMissingFacts?.length),
      statutoryAdvisory,
      authorityEvidencePresentation,
      irasEvidencePresentation,
      ...(irasEvidencePresentation ? { primaryDomain: irasPrimaryDomain, queryIntent: irasQueryIntent } : {}),
      uncertaintyDisclaimer: 'The original advisory response was not retained because its claims did not pass verification.' ,
      officialAnswerLinks: [...new Map(officialAnswerLinks.map(link => [link.url, link])).values()]
    },
    clarifications: engineMissingFields
  };
  const admittedSettlement = response.deterministicJournalScenario;
  return admittedSettlement?.hasCompleteDeterministicJournal
    ? attachVerifiedSettlementJournal(fallbackResponse, admittedSettlement)
    : fallbackResponse;
}

function attachVerifiedSettlementJournal(
  response: GeminiResponse,
  journal: AccountingScenarioState
): GeminiResponse {
  return {
    ...response,
    deterministicJournalScenario: journal,
    scenarioState: {
      ...response.scenarioState,
      scenarioType: journal.scenarioType,
      queryIntent: 'HYBRID',
      transactionId: journal.transactionId,
      functionalCurrency: journal.functionalCurrency,
      transactionCurrency: journal.transactionCurrency,
      directGroups: journal.directGroups,
      committedDirectGroups: journal.committedDirectGroups,
      projectedGroups: undefined,
      isHypothetical: false,
      actualEvents: journal.actualEvents,
      accountingEvents: journal.accountingEvents,
      missingFields: journal.missingFields,
      hasCompleteDeterministicJournal: true
    }
  };
}

function createCurrentDeterministicJournalScenario(
  userInput: string,
  scenario: AccountingScenarioState | undefined,
  standard: AccountingStandard,
  priorScenario?: AccountingScenarioState | null,
  evidenceTexts?: string[]
): AccountingScenarioState | undefined {
  if (!scenario || scenario.rawQuery.trim() !== userInput.trim() || scenario.missingFields.length > 0 ||
      !scenario.directGroups?.length) return undefined;
  const hasSettlementGroup =
    scenario.scenarioType === 'SUPPLIER_PAYMENT' ||
    scenario.scenarioType === 'CUSTOMER_RECEIPT' ||
    scenario.directGroups.some(
      grp =>
        grp.id.startsWith('grp-settle-') ||
        Boolean(grp.targetTransactionId) ||
        /\b(?:settle|settlement|supplier\s+payment|customer\s+receipt|payment\s+to\s+supplier|receipt\s+from\s+customer)\b/i.test(grp.title || '')
    );
  if (hasSettlementGroup && !hasAffirmativeCompletedSettlement(userInput)) {
    return undefined;
  }
  const baselinePrior = priorScenario ?? null;
  const committed = updateCommittedJournalScenario(baselinePrior, {
    ...scenario,
    directGroups: scenario.directGroups,
    committedDirectGroups: undefined,
    projectedGroups: undefined
  }, standard, false, {
    rawQuery: userInput,
    evidenceTexts
  });
  return committed && committed !== baselinePrior ? committed : undefined;
}

function getUntrustedFallbackScenario(scenario: AccountingScenarioState): AccountingScenarioState {
  return {
    scenarioType: 'UNRECOGNIZED',
    rawQuery: scenario.rawQuery,
    transactionTitle: 'Transaction details not verified',
    functionalCurrency: 'SGD',
    transactionCurrency: 'SGD',
    isComplete: false,
    missingFields: []
  };
}

function mergeFallbackGroups(
  responseGroups: JournalEntryGroup[], snapshotGroups: JournalEntryGroup[], trustedGroups: JournalEntryGroup[], trustedGroupIds: Set<string>,
  trustedAccountNames: Set<string>, committedOnly = false, trustedConditionalLineAccounts?: Map<string, string>
): JournalEntryGroup[] {
  const preservedTrusted = (committedOnly ? trustedGroups.filter(group => !group.isHypothetical) : trustedGroups)
    .filter(group => group.authorityStatus === 'DETERMINISTIC' && validateJournalGroups([group]).isValid);
  // A failed synthesis cannot promote a suggestion into the committed
  // ledger. Empty placeholders are not illustrative journals either.
  if (committedOnly) return preservedTrusted;
  const proposals = [...new Map([...responseGroups, ...snapshotGroups].filter(group => !trustedGroupIds.has(group.id))
    .map(group => [group.id, group])).values()].map(group => ({
    ...group,
    eventDate: sanitizeJournalEventDate(group.eventDate),
    title: group.authorityStatus === 'CONDITIONAL' ? 'Conditional illustrative journal' : 'Unverified AI-proposed journal',
    summary: '',
    taxSummary: undefined,
    rationalePoints: [],
    citations: [],
    authorityStatus: group.authorityStatus === 'CONDITIONAL' ? 'CONDITIONAL' as const : 'AI_PROPOSED' as const,
    lines: (group.lines || []).map(line => ({
      ...line,
      accountName: trustedAccountNames.has(line.accountName) || trustedConditionalLineAccounts?.get(`${group.id}:${line.id}`) === line.accountName
        ? line.accountName
        : 'Unverified proposed account',
      lineExplanation: '',
      foreignCurrency: typeof line.foreignCurrency === 'string' && /^[A-Z]{3}$/.test(line.foreignCurrency) ? line.foreignCurrency : undefined,
      foreignDebit: safeNonNegativeNumber(line.foreignDebit),
      foreignCredit: safeNonNegativeNumber(line.foreignCredit),
      exchangeRate: safePositiveNumber(line.exchangeRate)
    }))
  }));
  return [...preservedTrusted, ...proposals.filter(group => group.lines.length > 0)];
}

function sanitizeJournalEventDate(value: string): string {
  const normalized = value.trim();
  const dmy = normalized.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  const ymd = normalized.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const day = Number(dmy?.[1] || ymd?.[3]);
  const month = Number(dmy?.[2] || ymd?.[2]);
  const year = Number(dmy?.[3] || ymd?.[1]);
  if (!dmy && !ymd) return '';
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) return '';
  return `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}/${year}`;
}

function safeNonNegativeNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function safePositiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

export function hasUnverifiedStatutoryClaim(
  response: GeminiResponse,
  deterministicScenario?: AccountingScenarioState
): boolean {
  const scenario = response.scenarioState;
  if (scenario.singaporeTaxTreatmentSummary?.trim() || scenario.regulatoryMandatesSummary?.trim() ||
      scenario.statutoryAdvisory?.some(advisory => advisory.authority !== 'ASC' && Boolean(advisory.summary?.trim()))) {
    return true;
  }
  const groups = [...(scenario.directGroups || []), ...(scenario.committedDirectGroups || []), ...(scenario.projectedGroups || [])];
  const deterministicGroups = [
    ...(deterministicScenario?.directGroups || []),
    ...(deterministicScenario?.committedDirectGroups || []),
    ...(deterministicScenario?.projectedGroups || [])
  ].filter(group => group.authorityStatus === 'DETERMINISTIC' && validateJournalGroups([group]).isValid);
  const deterministicGroupById = new Map(deterministicGroups.map(group => [group.id, group]));
  const deterministicScenarioTitle = deterministicGroups.length > 0 && deterministicScenario?.scenarioType !== 'UNRECOGNIZED'
    ? deterministicScenario?.transactionTitle?.trim()
    : undefined;
  const matchesTrustedGroupNarrative = (group: JournalEntryGroup, field: 'title' | 'summary' | 'taxSummary' | 'eventDate', text: string | undefined) => {
    const trustedGroup = deterministicGroupById.get(group.id);
    return Boolean(trustedGroup && trustedGroup[field] === text);
  };
  const matchesTrustedLineNarrative = (group: JournalEntryGroup, lineId: string, field: 'accountName' | 'lineExplanation', text: string | undefined) => {
    const trustedGroup = deterministicGroupById.get(group.id);
    const trustedLine = trustedGroup?.lines.find(candidate => candidate.id === lineId);
    return Boolean(trustedLine && trustedLine[field] === text);
  };
  const candidateNarrative = [
    response.messageText,
    ...(scenario.transactionTitle?.trim() === deterministicScenarioTitle ? [] : [scenario.transactionTitle]),
    scenario.accountingTreatmentSummary,
    scenario.singaporeTaxTreatmentSummary,
    scenario.regulatoryMandatesSummary,
    scenario.effectiveDateOrTiming,
    scenario.uncertaintyDisclaimer,
    scenario.keyParameters?.map(fact => `${fact.label}: ${fact.value} ${fact.badge || ''}`).join('. '),
    ...(scenario.statutoryAdvisory || []).flatMap(advisory => [advisory.summary, ...(advisory.keyRules || [])]),
    ...groups.flatMap(group => [
      ...(matchesTrustedGroupNarrative(group, 'title', group.title) ? [] : [group.title]),
      ...(matchesTrustedGroupNarrative(group, 'summary', group.summary) ? [] : [group.summary]),
      ...(matchesTrustedGroupNarrative(group, 'taxSummary', group.taxSummary) ? [] : [group.taxSummary]),
      ...(group.rationalePoints || []).filter(point => !deterministicGroupById.get(group.id)?.rationalePoints?.includes(point)),
      ...(matchesTrustedGroupNarrative(group, 'eventDate', group.eventDate) ? [] : [group.eventDate]),
      ...(group.lines || []).flatMap(line => [
        ...(matchesTrustedLineNarrative(group, line.id, 'accountName', line.accountName) ? [] : [line.accountName]),
        ...(matchesTrustedLineNarrative(group, line.id, 'lineExplanation', line.lineExplanation) ? [] : [line.lineExplanation]),
        line.foreignCurrency,
        line.foreignDebit,
        line.foreignCredit,
        line.exchangeRate
      ])
    ])
  ].filter((text): text is string => typeof text === 'string' && Boolean(text.trim()));
  return candidateNarrative.flatMap(text => text.split(/\n+|(?<=[.!?])\s+/)).some(sentence => {
    const classification = classifyQuestion(sentence);
    return classification.taxAnalysisRequired || classification.regulatoryAnalysisRequired || isHighRiskStatutoryClaim(sentence);
  });
}

function hasOnlyAccountingAuthorityPlan(workstreams: AuthorityWorkstreamsResult | undefined): boolean {
  if (!workstreams) return false;
  const plannedIssues = workstreams.issuePlan.issues;
  if (plannedIssues.length > 0) return plannedIssues.every(issue => issue.domain === 'ACCOUNTING' &&
    issue.governingAuthorities.length > 0 && issue.governingAuthorities.every(authority =>
      authority === 'ACCOUNTING_STANDARDS' || authority === 'IFRS_FOUNDATION'));
  const evidenceIssues = workstreams.workstreams.flatMap(stream => stream.issues);
  return evidenceIssues.length > 0 && evidenceIssues.every(issue => issue.domain === 'ACCOUNTING' &&
    (issue.governingAuthority === 'ACCOUNTING_STANDARDS' || issue.governingAuthority === 'IFRS_FOUNDATION'));
}

function isFullyCoveredAccountingJournalPlan(issuePlan: SemanticIssueReconciliation): boolean {
  if (!issuePlan.coverageEstablished || issuePlan.hasUnmappedResidual || issuePlan.issues.length === 0) return false;
  return issuePlan.issues.every(issue => issue.domain === 'ACCOUNTING' &&
    issue.status === 'MAPPED' &&
    issue.operation === 'PREPARE_JOURNAL' &&
    issue.governingAuthorities.length > 0 && issue.governingAuthorities.every(authority =>
      authority === 'ACCOUNTING_STANDARDS' || authority === 'IFRS_FOUNDATION'));
}

function hasExclusiveAccountingJournalScope(
  understanding: SemanticQuestionUnderstanding | undefined,
  classification: QuestionClassificationResult,
  issuePlan?: SemanticIssueReconciliation
): boolean {
  const interpretation = understanding?.interpretation;
  const issues: readonly SemanticQuestionIssue[] = issuePlan?.issues ?? interpretation?.issues ?? [];
  const accountingAuthorities = ['ACCOUNTING_STANDARDS', 'IFRS_FOUNDATION'];
  return understanding?.assessmentStatus === 'PASSED' &&
    interpretation?.requestedOperation === 'PREPARE_JOURNAL' &&
    interpretation.domain === 'ACCOUNTING' &&
    issues.length > 0 &&
    issues.every(issue => issue.domain === 'ACCOUNTING' && issue.operation === 'PREPARE_JOURNAL' &&
      issue.governingAuthorities.length > 0 && issue.governingAuthorities.every(authority =>
        accountingAuthorities.includes(authority)) &&
      issue.contextualAuthorities.every(authority => accountingAuthorities.includes(authority) || authority === 'UNKNOWN')) &&
    (!issuePlan || !issuePlan.issues.some(issue => issue.unresolvedReason === 'UNASSIGNED_QUERY_TOPIC' ||
      issue.domain !== 'ACCOUNTING' || issue.operation !== 'PREPARE_JOURNAL')) &&
    !classification.taxAnalysisRequired && !classification.regulatoryAnalysisRequired &&
    !classification.domains.includes('ACRA_COMPANIES') &&
    classification.authorities.every(authority => authority === 'UNKNOWN' || authority === 'ACRA' || accountingAuthorities.includes(authority)) &&
    interpretation.contextualAuthorities.every(authority => authority === 'UNKNOWN' || accountingAuthorities.includes(authority));
}

const EXPLICIT_STATUTORY_ADVISORY_CUE_PATTERN = /\b(?:confirm\s+whether|check\s+whether|determine\s+whether|can\s+we\s+claim|deductib(?:le|ility)|explain|advise|assess|eligib\w*|qualif\w*|treaty|filing\s+deadline|due\s+date|under\s+(?:iras|mom|acra|mas|cpf))\b/i;

/** Keep a journal-selected declarative bookkeeping statement on the accounting path when the model adds unrequested tax issues. */
function scopeSelectedPaymentJournal(
  query: string,
  understanding: SemanticQuestionUnderstanding,
  classification: QuestionClassificationResult,
  statedTaxExclusion = false
): SemanticQuestionUnderstanding {
  const interpretation = understanding.interpretation;
  if (understanding.assessmentStatus !== 'PASSED' || !interpretation?.issues?.length ||
      usesIrasEvidencePolicy(classification, query) || classification.regulatoryAnalysisRequired ||
      query.includes('?') || EXPLICIT_STATUTORY_ADVISORY_CUE_PATTERN.test(query) ||
      /\bs[- ]?plate\b|\bprivate\s+cars?\b|\b(?:private\s+)?(?:motor|passenger)\s+cars?\b|\bregulation\s*27\b|\breg\s*27\b/i.test(query) ||
      (!statedTaxExclusion && getSemanticQueryClauses(query).length !== 1)) return understanding;

  const journalIssues = interpretation.issues.filter(issue =>
    issue.domain === 'ACCOUNTING' && issue.operation === 'PREPARE_JOURNAL');
  const onlyAccountingOrUnrequestedIras = interpretation.issues.every(issue =>
    (issue.domain === 'ACCOUNTING' && issue.operation === 'PREPARE_JOURNAL') ||
    issue.domain === 'IRAS_GST' || issue.domain === 'IRAS_INCOME_TAX');
  if (journalIssues.length === 0 || !onlyAccountingOrUnrequestedIras) return understanding;

  const isAccountingOrUnknown = (authority: string) =>
    authority === 'ACCOUNTING_STANDARDS' || authority === 'IFRS_FOUNDATION' || authority === 'UNKNOWN';
  const primaryJournalIssue = journalIssues[0];
  const scopedIssues = journalIssues.map(issue => ({
    ...issue,
    contextualAuthorities: issue.contextualAuthorities.filter(isAccountingOrUnknown)
  }));
  const alreadyScoped = scopedIssues.length === interpretation.issues.length &&
    interpretation.contextualAuthorities.every(isAccountingOrUnknown) &&
    journalIssues.every((issue, idx) => issue.contextualAuthorities.length === scopedIssues[idx].contextualAuthorities.length);
  if (alreadyScoped) return understanding;

  const scoped = validateSemanticQuestionInterpretation({
    ...interpretation,
    domain: primaryJournalIssue.domain,
    population: primaryJournalIssue.population,
    authorityCandidates: primaryJournalIssue.governingAuthorities,
    contextualAuthorities: [],
    primarySubject: primaryJournalIssue.subject,
    concepts: [{ concept: primaryJournalIssue.subject, role: 'PRIMARY' }],
    requestedOperation: primaryJournalIssue.operation,
    issues: scopedIssues
  }, query);
  return scoped ? { ...understanding, interpretation: scoped } : understanding;
}

function contextualIrasIssueMatchesWorkstreams(
  context: GroundedReasoningContext,
  workstreams: AuthorityWorkstreamsResult | undefined,
  userInput: string
): boolean {
  if (workstreams && workstreams.query !== userInput) return false;
  if (!context.requestCompletenessContext ||
      !isCurrentRequestCompletenessContext(context.requestCompletenessContext, userInput)) return false;
  const contextualIssue = context.authorityIssue?.issue;
  if (!contextualIssue) return !workstreams && context.classification.authorities.includes('IRAS');
  if (!workstreams) return true;
  return workstreams.workstreams.some(stream => stream.authority === 'IRAS' &&
    stream.issues.some(issue => issue.issueId === contextualIssue.id && issue.subject === contextualIssue.subject &&
      issue.operation === contextualIssue.operation && issue.domain === contextualIssue.domain &&
      issue.population === contextualIssue.population && issue.evidenceRequirement === contextualIssue.evidenceRequirement &&
      contextualIssue.governingAuthorities.includes('IRAS')));
}

function stripSuppressedAccountingScope(classification: QuestionClassificationResult): QuestionClassificationResult {
  const statutoryClassification: QuestionClassificationResult = {
    ...classification,
    intent: 'STATUTORY_ADVISORY',
    accountingAnalysisRequired: false,
    journalEntryRequired: false
  };
  const statutoryDomains = classification.domains.filter(domain =>
    !domain.startsWith('ACCOUNTING_') && domain !== 'MULTI_AUTHORITY' && domain !== 'GENERAL'
  );
  if (!statutoryDomains.length || !classification.domains.some(domain => domain.startsWith('ACCOUNTING_'))) {
    return statutoryClassification;
  }

  // The classifier also adds ACRA for accounting standards. Retain it for corporate issues.
  const authorities = statutoryDomains.some(domain => domain.startsWith('ACRA_'))
    ? classification.authorities
    : classification.authorities.filter(authority => authority !== 'ACRA');
  if (!authorities.length) return statutoryClassification;

  const multiAuthority = authorities.length > 1;
  return {
    ...statutoryClassification,
    authorities,
    multiAuthority,
    domains: multiAuthority ? [...statutoryDomains, 'MULTI_AUTHORITY'] : statutoryDomains
  };
}

async function processAccountingQueryCore(
  profiler: RequestProfiler,
  plan: ReturnType<typeof planAccountingRequest>,
  currentScenario: AccountingScenarioState | null,
  standard: AccountingStandard,
  providerOrApiKey?: ProviderSettings | string,
  modelName: string = 'gemini-3.5-flash-lite',
  chatHistory: ChatMessage[] = [],
  outputPreference?: OutputPreference,
  journalRecallProposal?: AccountingScenarioState,
  diagnostics?: Pick<AccountingQueryDiagnostics, 'onGroundedContext'> & {
    onAuthorityWorkstreams?: (result: AuthorityWorkstreamsResult, presentation: AuthorityEvidencePresentation) => void;
  },
  onConversationScope?: (history: ChatMessage[]) => void,
  onDeterministicScenario?: (scenario: AccountingScenarioState) => void,
  signal?: AbortSignal
): Promise<GeminiResponse> {
  const userInput = plan.query;
  throwIfRequestAborted(signal);
  const requestUserTurn = findCurrentUserTurn(chatHistory, userInput);
  const scopedImages = (history: ChatMessage[]): ChatImageAttachment[] =>
    requestUserTurn && history.includes(requestUserTurn) ? requestUserTurn.images || [] : [];
  let imageAttachments = scopedImages(chatHistory);
  let hasImages = imageAttachments.length > 0;
  let relevantChatHistory = chatHistory;
  const isNewAccountingScenario = startsNewAccountingScenario(userInput, currentScenario);
  if (isNewAccountingScenario) {
    const currentUserTurn = [...chatHistory].reverse().find(message => message.sender === 'user' && message.text === userInput);
    relevantChatHistory = currentUserTurn ? [currentUserTurn] : [];
    imageAttachments = scopedImages(relevantChatHistory);
    hasImages = imageAttachments.length > 0;
    onConversationScope?.(relevantChatHistory);
  }
  if (outputPreference?.shareStructure) {
    const shareAnswer = answerShareStructureQuery(userInput, currentScenario);
    if (shareAnswer) return shareAnswer;
  }
  let apiErrorMessage: string | null = null;
  // Keep prior state only where the incoming message is compatible with it.
  // The parser has the same boundary as a defence in depth measure; applying
  // it here also prevents grounding and provider prompts from seeing stale
  // balances on a complete new transaction.
  let activeScenario = isNewAccountingScenario ? null : currentScenario;
  if (currentScenario && !hasImages && !journalRecallProposal && outputPreference?.journal !== false &&
      !outputPreference?.statutory && !outputPreference?.shareStructure && !isNewAccountingScenario) {
    const lastReply = chatHistory.at(-1)?.sender === 'user' ? chatHistory.at(-2) : chatHistory.at(-1);
    if (lastReply?.sender === 'assistant' && lastReply.scenarioSnapshot?.rawQuery === currentScenario.rawQuery &&
        lastReply.scenarioSnapshot?.directGroups?.[0]?.id === currentScenario.directGroups?.[0]?.id) {
      const revised = reviseProposedAmount(userInput, currentScenario, standard);
      if (revised) return {
        scenarioState: revised, displayFullAnswer: true,
        messageText: 'Revised the previous proposal to SGD ' + revised.amount!.toFixed(2) +
          '. Please review the accounts in the journal. No new transaction was recorded.\n\n' + describeJournalPlan(revised.directGroups!)
      };
    }
  }
  const rawAmendmentResolution = resolveFactAmendment(userInput, activeScenario);
  let amendmentResolution = activeScenario?.scenarioType === 'PAYROLL_CPF_SALARY' &&
    !isSingleMonthlySalaryAmendment(userInput)
    ? { intent: 'QUESTION' as const }
    : rawAmendmentResolution;
  let authorityEvidencePresentation: AuthorityEvidencePresentation | undefined;
  let accountingOnlyAuthorityPlan = false;
  let authorityEvidenceQueryIntent: AccountingScenarioState['queryIntent'];
  let requestCompletenessContext: RequestCompletenessContext | undefined;
  let advisoryFailureStatus: AdvisoryFailureStatus | undefined;
  let verifiedSettlementJournal: AccountingScenarioState | undefined;
  let suppressJournalForStatutoryOptOut = false;
  const attachAdvisoryFailureStatus = (response: GeminiResponse): GeminiResponse => advisoryFailureStatus
    ? { ...response, advisoryFailureStatus }
    : response;
  const attachAmendmentProvenance = (response: GeminiResponse): GeminiResponse => {
    if (verifiedSettlementJournal) response = attachVerifiedSettlementJournal(response, verifiedSettlementJournal);
    if (suppressJournalForStatutoryOptOut) {
      response = {
        ...response,
        deterministicJournalScenario: undefined,
        scenarioState: {
          ...response.scenarioState,
          directGroups: [],
          committedDirectGroups: [],
          projectedGroups: undefined,
          actualEvents: undefined,
          accountingEvents: undefined,
          hasCompleteDeterministicJournal: undefined
        }
      };
    }
    if (!amendmentResolution.amendments?.length && !authorityEvidencePresentation && !requestCompletenessContext) return attachAdvisoryFailureStatus(response);
    const balancedJournalAvailable = Boolean(response.scenarioState.directGroups?.some(group =>
      group.isBalanced && group.lines?.length > 0 && group.totalDebit > 0 && group.totalCredit > 0
    ));
    const clarificationPrompts = [...new Set([
      ...(response.clarifications || []).map(item => item.prompt),
      ...(response.scenarioState.missingFields || []).map(item => item.prompt)
    ].map(prompt => prompt.trim()).filter(Boolean))];
    const authorityMessage = authorityEvidencePresentation
      ? `${renderAuthorityEvidenceResponseText(authorityEvidencePresentation, balancedJournalAvailable)}${clarificationPrompts.length ? `\n\n### Clarification Required\n\n${clarificationPrompts.join('\n')}` : ''}`
      : undefined;
    const scenarioState = authorityEvidencePresentation ? {
      ...response.scenarioState,
      rawQuery: userInput,
      primaryDomain: 'MULTI_AUTHORITY' as const,
      queryIntent: authorityEvidenceQueryIntent || response.scenarioState.queryIntent,
      authorityEvidencePresentation
    } : response.scenarioState;
    const scenarioWithCompleteness = requestCompletenessContext
      ? { ...scenarioState, requestCompletenessContext }
      : scenarioState;
    return {
      ...response,
      ...(authorityMessage ? { messageText: authorityMessage } : {}),
      scenarioState: amendmentResolution.amendments?.length ? {
        ...scenarioWithCompleteness,
        ...(typeof deterministicScenario?.amount === 'number' && scenarioWithCompleteness.amount === undefined
          ? { amount: deterministicScenario.amount }
          : {}),
        factAmendments: [
          ...(activeScenario?.factAmendments || []),
          ...amendmentResolution.amendments
        ]
      } : scenarioWithCompleteness,
      ...(advisoryFailureStatus ? { advisoryFailureStatus } : {})
    };
  };

  // A request to reveal or repeat the already-calculated journal must not be
  // reclassified as a new transaction and sent to a model.  Preserve the last
  // committed journal exactly; if none exists, say so rather than inventing
  // one from generic expense defaults.
  if (isJournalDisplayRequest(userInput)) {
    const hasRetainedCommittedSnapshot = Boolean(currentScenario?.committedDirectGroups?.length);
    const candidateGroups = currentScenario?.committedDirectGroups?.length
      ? currentScenario.committedDirectGroups
      : currentScenario?.directGroups || [];
    const committedGroups = currentScenario && !currentScenario.isHypothetical &&
      (hasRetainedCommittedSnapshot || currentScenario.isComplete) &&
      candidateGroups.every(group => group.authorityStatus === 'DETERMINISTIC' && !group.isHypothetical) &&
      validateJournalGroups(candidateGroups).isValid
      ? candidateGroups
      : [];
    const lastGroup = committedGroups[committedGroups.length - 1];
    profiler.recordFirstVisibleResponse();

    if (currentScenario && lastGroup) {
      return attachAmendmentProvenance({
        messageText: `### Double Entry Journal\n\nThe most recent committed journal is **${lastGroup.title}** (${lastGroup.eventDate}). It is shown in the Double Entry Journal tab.`,
        scenarioState: {
          ...currentScenario,
          directGroups: committedGroups,
          committedDirectGroups: committedGroups
        }
      });
    }

    const uncommittedScenario = journalRecallProposal || currentScenario;
    const recallEvidenceTexts = relevantChatHistory
      .filter(message => message.sender === 'user' && !isJournalDisplayRequest(message.text))
      .map(message => message.text);
    const uncommittedGroups = getDisplayableUncommittedJournalGroups(
      uncommittedScenario,
      standard,
      uncommittedScenario
        ? { rawQuery: uncommittedScenario.rawQuery, evidenceTexts: recallEvidenceTexts }
        : undefined,
      null
    );
    if (uncommittedScenario && uncommittedGroups.length > 0) {
      const hasConditionalGroups = uncommittedGroups.some(group => group.authorityStatus === 'CONDITIONAL');
      const hasAiProposedGroups = uncommittedGroups.some(group => group.authorityStatus === 'AI_PROPOSED');
      const messageText = hasConditionalGroups && hasAiProposedGroups
        ? '### Mixed Unconfirmed Journal (Conditional and AI-Proposed)\n\nThere is no confirmed journal available. The current journal in the Double Entry Journal tab includes both conditional entries that depend on current assumptions and unverified AI-proposed entries for review; neither has been committed.'
        : hasConditionalGroups
          ? '### Conditional Journal (Unconfirmed)\n\nA complete journal is available under the current assumptions. It remains conditional and has not been committed; review the assumptions before relying on it. The journal is shown in the Double Entry Journal tab.'
          : '### AI-Proposed Journal (Not Confirmed)\n\nThere is no confirmed journal available. The current AI-proposed journal is shown in the Double Entry Journal tab for review; it has not been committed.';
      return attachAmendmentProvenance({
        messageText,
        scenarioState: {
          ...uncommittedScenario,
          directGroups: uncommittedGroups,
          committedDirectGroups: undefined,
          projectedGroups: undefined,
          isHypothetical: false
        }
      });
    }

    return attachAmendmentProvenance({
      messageText: '### No Double Entry Available Yet\n\nThere is no confirmed journal in this conversation to repeat. I need the original transaction facts or a clarification before a journal can be calculated.',
      scenarioState: currentScenario || {
        scenarioType: 'UNRECOGNIZED',
        rawQuery: userInput,
        transactionTitle: 'Journal Not Yet Calculated',
        functionalCurrency: 'SGD',
        transactionCurrency: 'SGD',
        directGroups: [],
        isComplete: false,
        missingFields: []
      }
    });
  }

  if (isFinancialStatementImpactRequest(userInput)) {
    profiler.recordFirstVisibleResponse();
    const func = (currentScenario?.functionalCurrency || journalRecallProposal?.functionalCurrency || 'SGD').toUpperCase();

    const committedCandidateGroups = currentScenario?.committedDirectGroups?.length
      ? currentScenario.committedDirectGroups
      : currentScenario && !currentScenario.isHypothetical && currentScenario.isComplete
        ? (currentScenario.directGroups || [])
        : [];
    const committedGroups = currentScenario &&
      committedCandidateGroups.length > 0 &&
      committedCandidateGroups.every(group => group.authorityStatus === 'DETERMINISTIC' && !group.isHypothetical) &&
      validateJournalGroups(committedCandidateGroups).isValid
      ? committedCandidateGroups
      : [];

    const committedIds = new Set(committedGroups.map(group => group.id));
    const uncommittedScenario = journalRecallProposal || currentScenario;
    const recallEvidenceTexts = relevantChatHistory
      .filter(message => message.sender === 'user' && !isJournalDisplayRequest(message.text) && !isFinancialStatementImpactRequest(message.text))
      .map(message => message.text);
    const displayableUncommitted = getDisplayableUncommittedJournalGroups(
      uncommittedScenario,
      standard,
      uncommittedScenario
        ? { rawQuery: uncommittedScenario.rawQuery, evidenceTexts: recallEvidenceTexts }
        : undefined,
      null
    );
    const fallbackUncommittedCandidates = [
      ...(journalRecallProposal?.directGroups || []),
      ...(currentScenario?.projectedGroups || []),
      ...((currentScenario?.directGroups || []).filter(group =>
        group.authorityStatus === 'AI_PROPOSED' ||
        group.authorityStatus === 'CONDITIONAL' ||
        group.isHypothetical ||
        Boolean(currentScenario?.isHypothetical)
      ))
    ].filter(group =>
      !committedIds.has(group.id) &&
      (Boolean(journalRecallProposal?.directGroups?.includes(group)) ||
        group.authorityStatus === 'AI_PROPOSED' ||
        group.authorityStatus === 'CONDITIONAL' ||
        group.isHypothetical ||
        Boolean(currentScenario?.isHypothetical))
    );
    const rawProposedGroups = displayableUncommitted.length > 0
      ? displayableUncommitted.filter(group => !committedIds.has(group.id))
      : fallbackUncommittedCandidates;
    const seenProposedIds = new Set<string>();
    const dedupedProposedGroups = rawProposedGroups.filter(group => {
      if (group.id && seenProposedIds.has(group.id)) return false;
      if (group.id) seenProposedIds.add(group.id);
      return true;
    });
    const proposedGroups = dedupedProposedGroups.length > 0 && validateJournalGroups(dedupedProposedGroups).isValid
      ? dedupedProposedGroups
      : [];

    const messageText = committedGroups.length > 0 && proposedGroups.length > 0
      ? `### Committed Balance Impact\n\n${formatFinancialStatementImpact(committedGroups, func)}\n\n### Proposed / Uncommitted Entries (not posted to committed balances)\n\n${formatFinancialStatementImpact(proposedGroups, func)}`
      : committedGroups.length > 0
        ? `### Committed Balance Impact\n\n${formatFinancialStatementImpact(committedGroups, func)}`
        : proposedGroups.length > 0
          ? `### Proposed / Uncommitted Entries (not posted to committed balances)\n\n${formatFinancialStatementImpact(proposedGroups, func)}`
          : '### Financial Statement Impact\n\nThere are no posted or proposed journal entries in the active conversation yet. Please describe the transaction so I can calculate the entries and their financial statement impact.';

    return attachAmendmentProvenance({
      messageText,
      displayFullAnswer: true,
      scenarioState: currentScenario || {
        scenarioType: 'UNRECOGNIZED',
        rawQuery: userInput,
        transactionTitle: 'Journal Not Yet Calculated',
        functionalCurrency: func,
        transactionCurrency: func,
        directGroups: [],
        isComplete: false,
        missingFields: []
      }
    });
  }

  // 1. Check if query matches an explicit deterministic test fixture
  let deterministicScenario: AccountingScenarioState | null = null;
  const isFixture = isDeterministicFixture(userInput);
  // A completed reply to a pending journal carries its task from the prior
  // turn. Words such as "bad debt" in the reply alone can look statutory.
  if (!hasImages && outputPreference?.journal !== false && !outputPreference?.statutory &&
      activeScenario?.scenarioType === 'BASIC_BOOKKEEPING' && !activeScenario.isComplete &&
      activeScenario.missingFields?.length && !userInput.includes('?') &&
      resolveBasicOwnerDrawingsFollowUp(userInput, activeScenario)?.isComplete) {
    const clarified = await parseAccountingQuery(userInput, activeScenario, undefined, signal, standard);
    const verified = updateCommittedJournalScenario(activeScenario, clarified, standard, false, { rawQuery: userInput });
    if (verified && verified !== activeScenario) {
      onDeterministicScenario?.(clarified);
      profiler.recordFirstVisibleResponse();
      return { ...renderStructuredOfflineResponse(verified, standard), displayFullAnswer: true };
    }
  }
  // A dated multi-event narrative is complete as a sequence even when it does
  // not look like one of the legacy single-scenario parser fixtures. Resolve it
  // before the generic journal clarification gate can discard the chronology.
  const journalIntentQuery = removeNegatedJournalDirectives(userInput);
  const outputJournalRequested = Boolean(outputPreference?.journal);
  const asksToRecordSettlement = Boolean(activeScenario &&
    /(?:^|[.!?;]\s*)(?:please\s+)?(?:record|book|post)\s+(?:it|this|that)\s*(?:[.!?]|$)/i.test(journalIntentQuery) &&
    hasAffirmativeCompletedSettlement(userInput));
  let semanticAccountingJournalRequest = false;
  let journalRequested = plan.journal || asksToRecordSettlement;
  const deterministicClassification = plan.classification;
  const explicitNewQuestion = /\b(?:new (?:case|scenario|situation|question|transaction|analysis|example)|unrelated|(?:separate|different) (?:case|scenario|situation|analysis|question|transaction|example))\b/i.test(userInput) ||
    hasAffirmativeResetDirective(userInput) ||
    hasExplicitSeparateTopicLead(userInput);
  const isContextualFollowUp = !explicitNewQuestion &&
    (isShortSemanticFollowUp(userInput, activeScenario) || hasExplicitPriorFactReference(userInput, activeScenario));
  const isPayrollSalaryAmendment = activeScenario?.scenarioType === 'PAYROLL_CPF_SALARY' &&
    amendmentResolution.amendments?.length === 1 &&
    amendmentResolution.amendments[0].field === 'monthlySalary' &&
    isSingleMonthlySalaryAmendment(userInput);
  const isFactualClarificationReply = Boolean(
      activeScenario?.missingFields?.length ||
      (activeScenario?.authorityStatus === 'CONDITIONAL' && activeScenario?.assumptions?.length)
    ) &&
    !/[?]/.test(userInput) &&
    !/\b(?:what|when|which|how|why|who|where|explain|describe|outline|actually|instead)\b/i.test(userInput) &&
    (/^\s*(?:(?:sgd|usd|eur|s\$|\$)\s*)?[\d,]+(?:\.\d+)?\s*$/i.test(userInput) ||
      /^\s*(?:he|she|they|it|i|we|(?:the|our|this)\s+(?:employee|worker|company|business|input\s+gst|gst))\b[\s\S]*\b(?:is|are|was|were|has|have|earns?|receives?|started|aged)\b/i.test(userInput));
  const retainConversationContext = isContextualFollowUp ||
    (!explicitNewQuestion && (isPayrollSalaryAmendment || isFactualClarificationReply));
  const postingGap = !hasImages && (journalRequested || /\b(?:journal|post|record|accrue)\b/i.test(journalIntentQuery)) && outputPreference?.journal !== false &&
    !outputPreference?.statutory && unresolvedPostingFacts(userInput);
  if (postingGap) {
    return {
      scenarioState: { scenarioType: 'UNRECOGNIZED', rawQuery: userInput, queryIntent: 'TRANSACTION',
        isComplete: false, missingFields: [postingGap], directGroups: [], authorityStatus: 'CONDITIONAL',
        functionalCurrency: 'SGD', transactionCurrency: 'SGD', transactionTitle: 'Unresolved posting facts' },
      messageText: postingGap.prompt, clarifications: [postingGap], displayFullAnswer: true
    };
  }
  const basicTransactionMatch = !hasImages &&
    (!/[?]/.test(userInput) || journalRequested || outputJournalRequested)
    ? matchBasicTransaction(userInput)
    : null;
  const isBasicBookkeepingTransaction = Boolean(basicTransactionMatch);
  const standaloneBasicAfterIncompleteScenario = Boolean(
    activeScenario &&
    !activeScenario.isComplete &&
    basicTransactionMatch?.isComplete &&
    !/settlement|supplier\s+payable|customer\s+receivable/i.test(basicTransactionMatch.transactionTitle || '') &&
    !retainConversationContext
  );
  const independentStatutoryRequest = deterministicClassification.intent === 'STATUTORY_ADVISORY' &&
    deterministicClassification.authorities.some(authority => authority !== 'UNKNOWN') &&
    !deterministicClassification.accountingAnalysisRequired && !deterministicClassification.journalEntryRequired &&
    !isBasicBookkeepingTransaction &&
    !journalRequested && !outputJournalRequested && !retainConversationContext;
  const conflictingPriorSubject = !retainConversationContext && hasConflictingPriorSubject(userInput, activeScenario);
  if (explicitNewQuestion || independentStatutoryRequest || conflictingPriorSubject || standaloneBasicAfterIncompleteScenario) {
    const currentUserTurn = [...chatHistory].reverse().find(message =>
      message.sender === 'user' && message.text.trim() === userInput.trim());
    relevantChatHistory = currentUserTurn ? [currentUserTurn] : [];
    imageAttachments = scopedImages(relevantChatHistory);
    hasImages = imageAttachments.length > 0;
    activeScenario = null;
    amendmentResolution = resolveFactAmendment(userInput, null);
    onConversationScope?.(relevantChatHistory);
  }
  if (hasImages && providerOrApiKey && typeof providerOrApiKey === 'object' && providerOrApiKey.activeProvider !== 'gemini') {
    profiler.setQueryMode('IMAGE_ANALYSIS_UNAVAILABLE');
    return {
      messageText: '### Image analysis unavailable\n\nThe selected AI model cannot analyse images. Select a Gemini model in Settings, then retry; your screenshots remain attached to this message.',
      scenarioState: activeScenario ?? {
        scenarioType: 'UNRECOGNIZED',
        rawQuery: userInput,
        transactionTitle: 'Image analysis unavailable',
        functionalCurrency: 'SGD',
        transactionCurrency: 'SGD',
        directGroups: [],
        isComplete: false,
        missingFields: []
      },
      providerStatus: 'NOT_ATTEMPTED',
      imageAnalysisFailed: true
    };
  }
  // A fully labelled measurement needs interpretation before arithmetic,
  // even if the question also resembles a short conceptual prompt.
  const measurement = hasConfiguredProvider(providerOrApiKey) && !hasImages && !activeScenario &&
    !retainConversationContext && !journalRequested && !outputJournalRequested &&
    !outputPreference?.statutory && !outputPreference?.shareStructure &&
    deterministicClassification.primaryDomain === 'ACCOUNTING' &&
    !deterministicClassification.taxAnalysisRequired && !deterministicClassification.regulatoryAnalysisRequired &&
    !/\b(?:cite|citations?|references?|sources?|paragraphs?|explain|why|compare|disclosures?)\b/i.test(userInput)
    ? measureAsset(userInput, standard) : undefined;
  if (!measurement && isAiFirstAdvisoryEligible(userInput, providerOrApiKey, hasImages, activeScenario, outputPreference)) {
    try {
      const advisory = await generateAiFirstAdvisory(
        userInput, activeScenario, standard, providerOrApiKey, relevantChatHistory,
        { onGroundedContext: context => diagnostics?.onGroundedContext?.(context), signal,
          onUsage: profiler.usageObserver('conceptual_advisory') }
      );
      throwIfRequestAborted(signal);
      profiler.setQueryMode('AI_FIRST_ADVISORY');
      profiler.recordFirstVisibleResponse();
      return attachAmendmentProvenance({
        messageText: advisory.messageText,
        scenarioState: advisory.scenarioState,
        displayFullAnswer: true
      });
    } catch (error) {
      throwIfRequestAborted(signal);
      advisoryFailureStatus = classifyAdvisoryFailure(error);
      console.warn('[AI-first advisory] Generation failed; using the existing offline response path.', advisoryFailureStatus);
      profiler.recordFallback();
      providerOrApiKey = undefined;
    }
  }
  type StatedAllocationPart = {
    valueCents: number;
    rail?: 'BANK' | 'CASH';
  };

  type TurnAmountAnalysis = {
    totalCents: number;
    statedParts: StatedAllocationPart[];
    isExplicitSubPart: boolean;
    hasTotalLabel: boolean;
    isPaymentTurn: boolean;
    allSgd: boolean;
    singleRail?: 'BANK' | 'CASH';
  };

  const coordinatedPayment = new RegExp(`\\b(?:and|plus)(?:\\s+(?:also\\s+)?(${paymentAction}|received|collected))?(?:\\s+another)?$`, 'i');

  const analyzeTurnMentions = (text: string, mentions: ExplicitMonetaryMention[]): TurnAmountAnalysis | undefined => {
    // The extractor reports offsets in this same evidence text.
    const evidence = stripReferenceIdsAndNegatedAmounts(text);
    const allSgd = mentions.every(m => m.currency === 'SGD');
    const hasTotalLabel = mentions.some(m => m.isTotalLabel) ||
      /\b(?:total(?:s|ing|led)?|incurred|expense\s+(?:is|was|of)|invoice\s+(?:is|was|of)|cost\s+(?:is|was|of))\b/i.test(text);
    const isPaymentTurn =
      /\b(?:paid|pay|remitted|transferred|settled|deposited|received|collected|by\s+bank|in\s+cash)\b/i.test(text) &&
      !/\b(?:actually|correction|instead|i\s+mean|rather)\b/i.test(text);

    if (mentions.length === 1) {
      return {
        totalCents: mentions[0].valueCents,
        statedParts: [],
        isExplicitSubPart: /\b(?:of\s+(?:that|this|the)\b|part\s+of|towards|with\s+the\s+(?:rest|balance|remainder)\b|and\s+the\s+(?:rest|balance|remainder)\b)/i.test(text),
        hasTotalLabel,
        isPaymentTurn,
        allSgd,
        singleRail: mentions[0].rail
      };
    }
    const labeledTotals = mentions.filter(m => m.isTotalLabel);
    if (labeledTotals.length > 1) return undefined;
    if (labeledTotals.length === 1) {
      const [explicitTotal] = labeledTotals;
      const rest = mentions.filter(m => m !== explicitTotal);
      return {
        totalCents: explicitTotal.valueCents,
        statedParts: rest.map(m => ({ valueCents: m.valueCents, rail: m.rail })),
        isExplicitSubPart: false,
        hasTotalLabel: true,
        isPaymentTurn,
        allSgd
      };
    }
    const ofWhichMatch = evidence.match(/\b(?:of\s+which|out\s+of\s+which)\b/i);
    if (ofWhichMatch && ofWhichMatch.index !== undefined) {
      const ofWhichIdx = ofWhichMatch.index;
      const precedingMentions = mentions.filter(m => m.end <= ofWhichIdx);
      const followingMentions = mentions.filter(m => m.start >= ofWhichIdx);
      if (precedingMentions.length > 0 && followingMentions.length > 0) {
        const precedingTotal = precedingMentions[precedingMentions.length - 1];
        const rest = mentions.filter(m => m !== precedingTotal);
        return {
          totalCents: precedingTotal.valueCents,
          statedParts: rest.map(m => ({ valueCents: m.valueCents, rail: m.rail })),
          isExplicitSubPart: false,
          hasTotalLabel: true,
          isPaymentTurn,
          allSgd
        };
      }
    }
    // A single journal total can be calculated from coordinated components of
    // one payment. Independent mentions (e.g. an invoice and a payment) are
    // not addends merely because they occur in the same turn.
    const firstPaymentAction = [...evidence.slice(0, mentions[0]?.start).matchAll(
      new RegExp(`\\b(?:${paymentAction}|received|collected)\\b`, 'gi')
    )].at(-1)?.[0].toLowerCase();
    if (!hasAffirmativeCompletedSettlement(text) || mentions.some((mention, index) => {
      if (!mention.rail || mention.start < 0) return true;
      if (index === 0) return false;
      const between = evidence.slice(mentions[index - 1].end, mention.start).trim();
      const connector = coordinatedPayment.exec(between);
      return /[.!?;\n]|\b(?:or|but|however|whereas|while)\b/i.test(between) ||
        !connector || Boolean(connector[1] && connector[1].toLowerCase() !== firstPaymentAction);
    })) return undefined;
    return {
      totalCents: mentions.reduce((sum, m) => sum + m.valueCents, 0),
      statedParts: mentions.map(m => ({ valueCents: m.valueCents, rail: m.rail })),
      isExplicitSubPart: false,
      hasTotalLabel,
      isPaymentTurn,
      allSgd
    };
  };

  const matchesMultiset = (actual: number[], expected: number[]): boolean => {
    if (actual.length !== expected.length) return false;
    const a = [...actual].sort((x, y) => x - y);
    const e = [...expected].sort((x, y) => x - y);
    return a.every((val, idx) => val === e[idx]);
  };

  const lineMatchesPaymentRail = (
    line: JournalEntryGroup['lines'][number],
    rail: 'BANK' | 'CASH',
    expectedSide?: 'CREDIT' | 'DEBIT'
  ): boolean => {
    const accountName = line.accountName || '';
    if (line.category && line.category !== 'ASSET') return false;
    if (expectedSide === 'CREDIT' && !((line.credit || 0) > 0 && (line.debit || 0) === 0)) return false;
    if (expectedSide === 'DEBIT' && !((line.debit || 0) > 0 && (line.credit || 0) === 0)) return false;
    if (rail === 'BANK') {
      if (/\b(?:loan|overdraft|borrowing|payable|liability|charges?|fees?|interest|mortgage|credit\s+card|facility|receivable)\b/i.test(accountName)) {
        return false;
      }
      return /\b(?:bank|cheque|check|giro|paynow)\b/i.test(accountName);
    }
    if (/\b(?:bank|loan|overdraft|payable|liability|expense|revenue|income|discount|flow|receivable)\b/i.test(accountName)) {
      return false;
    }
    return /\b(?:cash|till)\b/i.test(accountName);
  };

  const areLineAllocationsSupported = (
    proposalLines: JournalEntryGroup['lines'],
    debitLineCents: number[],
    creditLineCents: number[],
    totalCents: number,
    statedParts: StatedAllocationPart[],
    expectedCashSide?: 'CREDIT' | 'DEBIT'
  ): boolean => {
    if (statedParts.length === 0) return true;
    const partCents = statedParts.map(p => p.valueCents);
    const partsSum = partCents.reduce((a, b) => a + b, 0);
    const remainder = totalCents - partsSum;
    if (remainder < 0) return false;
    const expectedSplitSide = remainder > 0 ? [...partCents, remainder] : [...partCents];

    const numericStructureOk =
      matchesMultiset(creditLineCents, expectedSplitSide) ||
      matchesMultiset(debitLineCents, expectedSplitSide) ||
      (() => {
        const allowedValues = new Set([totalCents, ...expectedSplitSide]);
        const allLines = [...debitLineCents, ...creditLineCents];
        if (!allLines.every(v => allowedValues.has(v))) return false;
        const remaining = [...allLines];
        for (const part of partCents) {
          const idx = remaining.indexOf(part);
          if (idx === -1) return false;
          remaining.splice(idx, 1);
        }
        return true;
      })();
    if (!numericStructureOk) return false;

    // Validate canonical account-role identity AND debit/credit posting direction for every stated bank/cash rail.
    const availableLines = proposalLines
      .map((line, idx) => ({
        idx,
        line,
        cents: Math.round(((line.debit || 0) > 0 ? line.debit : (line.credit || 0)) * 100)
      }))
      .filter(item => item.cents > 0);
    const usedLineIndices = new Set<number>();
    for (const part of statedParts) {
      if (!part.rail) continue;
      if (!expectedCashSide) return false;
      const match = availableLines.find(
        item => !usedLineIndices.has(item.idx) && item.cents === part.valueCents && lineMatchesPaymentRail(item.line, part.rail!, expectedCashSide)
      );
      if (!match) return false;
      usedLineIndices.add(match.idx);
    }
    return true;
  };

  // This final gate is independent of the AI provider's own guardrails.
  // Metadata or a model assertion of balance cannot authorize a journal.
  const validateJournalResponse = (response: GeminiResponse): GeminiResponse => {
    const groups = response.scenarioState.directGroups || [];
    if (groups.length === 0) return response;
    // Authority routing can prevent an accounting-only shortcut (for example,
    // after a company designation) but cannot exempt a free-form journal from
    // the amount and rail checks when a provider still returns a proposal.
    const strictFreeFormProposal = deterministicScenario?.scenarioType === 'UNRECOGNIZED' &&
      (semanticAccountingJournalRequest || (journalRequested && groups.some(group =>
        group.authorityStatus === 'AI_PROPOSED' || (group.authorityStatus === 'CONDITIONAL' &&
          group.lines.some(line => line.debit > 0 || line.credit > 0)))));
    const validProposalShape = strictFreeFormProposal &&
      groups.length === 1 &&
      groups[0].lines.length >= 2 &&
      groups[0].lines.some(line => line.debit > 0) &&
      groups[0].lines.some(line => line.credit > 0);
    const currentTransactionCurrency = strictFreeFormProposal
      ? defaultTransactionUnderstandingService.understandTransactionSync(userInput).currency
      : undefined;
    const debitLineCents = validProposalShape
      ? groups[0].lines.map(line => Math.round((line.debit || 0) * 100)).filter(c => c > 0)
      : [];
    const creditLineCents = validProposalShape
      ? groups[0].lines.map(line => Math.round((line.credit || 0) * 100)).filter(c => c > 0)
      : [];
    const debitCents = validProposalShape
      ? debitLineCents.reduce((total, c) => total + c, 0)
      : undefined;
    const creditCents = validProposalShape
      ? creditLineCents.reduce((total, c) => total + c, 0)
      : undefined;
    const hasPriorContextAmount = hasSameTransactionPriorMonetaryEvidence(
      activeScenario,
      response.scenarioState,
      userInput
    );
    const canUseActiveTurnHistory = !activeScenario || !activeScenario.isComplete || hasPriorContextAmount;
    const hasImageEvidence =
      hasVerifiedImageMonetaryEvidence(response.scenarioState) ||
      (canUseActiveTurnHistory && hasVerifiedImageMonetaryEvidence(activeScenario));
    const evidenceTexts = canUseActiveTurnHistory
      ? relevantChatHistory
          .filter(message => message.sender === 'user')
          .map(message => message.text)
      : undefined;
    const currentMentions = strictFreeFormProposal
      ? defaultTransactionUnderstandingService.extractExplicitMonetaryMentionsSync(userInput, singleOutgoingPaymentStatement)
      : [];
    const priorTurnAnalyses: TurnAmountAnalysis[] = [];
    if (strictFreeFormProposal && hasPriorContextAmount) {
      const seenPriorKeys = new Set<string>();
      const pushPriorTurn = (text: string, mentions: ExplicitMonetaryMention[]) => {
        if (mentions.length === 0) return;
        const analysis = analyzeTurnMentions(text, mentions);
        if (!analysis) return;
        const key = `${analysis.totalCents}:${analysis.statedParts.map(p => `${p.valueCents}${p.rail || ''}`).join(',')}:${analysis.isExplicitSubPart ? '1' : '0'}:${analysis.allSgd ? '1' : '0'}`;
        if (!seenPriorKeys.has(key)) {
          seenPriorKeys.add(key);
          priorTurnAnalyses.push(analysis);
        }
      };
      for (const t of (evidenceTexts || []).filter(text => text.trim() !== userInput.trim())) {
        const turnMentions = defaultTransactionUnderstandingService.extractExplicitMonetaryMentionsSync(t);
        pushPriorTurn(t, turnMentions);
      }
      if (typeof activeScenario?.amount === 'number' && Number.isFinite(activeScenario.amount) && activeScenario.amount > 0) {
        const amtCents = Math.round(activeScenario.amount * 100);
        if (!priorTurnAnalyses.some(a => a.totalCents === amtCents)) {
          const curr = (activeScenario.transactionCurrency || activeScenario.functionalCurrency || 'SGD').toUpperCase();
          pushPriorTurn(activeScenario.rawQuery || '', [{
            valueCents: amtCents,
            amount: amtCents / 100,
            currency: curr,
            isTotalLabel: false,
            start: -1,
            end: -1
          }]);
        }
      }
      for (const grp of activeScenario?.committedDirectGroups || activeScenario?.directGroups || []) {
        if (typeof grp.totalDebit === 'number' && Number.isFinite(grp.totalDebit) && grp.totalDebit > 0) {
          const grpCents = Math.round(grp.totalDebit * 100);
          if (!priorTurnAnalyses.some(a => a.totalCents === grpCents)) {
            const curr = (activeScenario?.transactionCurrency || activeScenario?.functionalCurrency || 'SGD').toUpperCase();
            pushPriorTurn('', [{
              valueCents: grpCents,
              amount: grpCents / 100,
              currency: curr,
              isTotalLabel: false,
              start: -1,
              end: -1
            }]);
          }
        }
      }
    }
    const allCurrentSgd = currentMentions.every(m => m.currency === 'SGD');
    const allPriorSgd = priorTurnAnalyses.every(p => p.allSgd);
    const isSgdSupported = currentMentions.length > 0
      ? (allCurrentSgd && currentTransactionCurrency?.value === 'SGD')
      : (allPriorSgd && (activeScenario?.transactionCurrency || activeScenario?.functionalCurrency || 'SGD') === 'SGD');
    let explicitAmountEvidence: boolean | undefined;
    if (!strictFreeFormProposal) {
      explicitAmountEvidence = undefined;
    } else if (currentMentions.length > 0 || priorTurnAnalyses.length > 0) {
      let amountSupported = false;
      if (
        validProposalShape &&
        isSgdSupported &&
        debitCents !== undefined &&
        creditCents !== undefined &&
        debitCents === creditCents
      ) {
        const proposalLines = groups[0].lines;
        const expectedCashSide = singleOutgoingPaymentStatement && currentMentions.length === 1 && !bankStatementSide(userInput)
          ? 'CREDIT'
          : inferExpectedCashSide(currentMentions.length > 0 ? userInput : [userInput, ...(evidenceTexts || [])].join(' '));
        if (currentMentions.length >= 2) {
          const currentAnalysis = analyzeTurnMentions(userInput, currentMentions);
          amountSupported = Boolean(currentAnalysis &&
            debitCents === currentAnalysis.totalCents &&
            areLineAllocationsSupported(proposalLines, debitLineCents, creditLineCents, currentAnalysis.totalCents, currentAnalysis.statedParts, expectedCashSide));
        } else if (currentMentions.length === 1) {
          const currentSingle = currentMentions[0];
          const currentAnalysis = analyzeTurnMentions(userInput, currentMentions);
          const matchingLargerPrior = priorTurnAnalyses.find(
            p => p.allSgd && !p.isExplicitSubPart && p.totalCents === debitCents && p.totalCents > currentSingle.valueCents
          );
          const hasLargerPriorTotal = priorTurnAnalyses.some(
            p => p.allSgd && !p.isExplicitSubPart && p.totalCents > currentSingle.valueCents &&
              (p.hasTotalLabel || currentAnalysis?.isExplicitSubPart)
          );
          const currentIsPartialPaymentOfPriorTotal =
            hasLargerPriorTotal &&
            (currentAnalysis?.isExplicitSubPart || (currentAnalysis?.isPaymentTurn && !currentAnalysis.hasTotalLabel));
          if (matchingLargerPrior) {
            amountSupported = areLineAllocationsSupported(
              proposalLines,
              debitLineCents,
              creditLineCents,
              matchingLargerPrior.totalCents,
              [{ valueCents: currentSingle.valueCents, rail: currentSingle.rail }],
              expectedCashSide
            );
          } else if (!currentIsPartialPaymentOfPriorTotal) {
            amountSupported =
              debitCents === currentSingle.valueCents &&
              (!currentSingle.rail || areLineAllocationsSupported(
                proposalLines,
                debitLineCents,
                creditLineCents,
                currentSingle.valueCents,
                [{ valueCents: currentSingle.valueCents, rail: currentSingle.rail }],
                expectedCashSide
              ));
          }
        } else {
          // Prior-turn monetary evidence only: never sum amounts across separate prior turns.
          // If an earlier/larger turn establishes a total and another smaller turn states a partial
          // payment (e.g. "We paid SGD 1,200 by bank"), the smaller payment turn is a component of
          // that total rather than a standalone total.
          const maxTotalTurn = priorTurnAnalyses
            .filter(p => !p.isExplicitSubPart && p.hasTotalLabel)
            .reduce((max, p) => Math.max(max, p.totalCents), 0);
          const maxNonSubPartTotal = Math.max(
            maxTotalTurn,
            priorTurnAnalyses
              .filter(p => !p.isExplicitSubPart && !(p.isPaymentTurn && maxTotalTurn > p.totalCents))
              .reduce((max, p) => Math.max(max, p.totalCents), 0)
          );
          const isTurnSubPartOfLargerTotal = (p: TurnAmountAnalysis): boolean =>
            (p.isExplicitSubPart && maxNonSubPartTotal > p.totalCents) ||
            (p.isPaymentTurn && maxTotalTurn > p.totalCents);

          const matchedPrior = priorTurnAnalyses.find(p => {
            if (p.totalCents !== debitCents) return false;
            if (isTurnSubPartOfLargerTotal(p)) return false;
            return true;
          });
          if (matchedPrior) {
            const subPartsFromOtherTurns: StatedAllocationPart[] = priorTurnAnalyses
              .filter(p => p !== matchedPrior && isTurnSubPartOfLargerTotal(p) && p.totalCents < matchedPrior.totalCents)
              .map(p => ({ valueCents: p.totalCents, rail: p.singleRail }));
            const combinedParts = matchedPrior.statedParts.length > 0
              ? matchedPrior.statedParts
              : subPartsFromOtherTurns;
            amountSupported = areLineAllocationsSupported(
              proposalLines,
              debitLineCents,
              creditLineCents,
              matchedPrior.totalCents,
              combinedParts,
              expectedCashSide
            );
          }
        }
      }
      explicitAmountEvidence = amountSupported;
    } else if (hasImageEvidence) {
      explicitAmountEvidence = undefined;
    } else {
      explicitAmountEvidence = false;
    }
    if (groups.every(group => journalEventProvenance(group) || journalEventSource(group))) {
      // A sequence cannot be validated against one aggregate payment. Bind
      // each rail and allocation to its own source, never to another turn.
      explicitAmountEvidence = groups.every(group => {
        const provenance = journalEventProvenance(group);
        const total = Math.round(group.totalDebit * 100);
        const creditTotal = Math.round(group.totalCredit * 100);
        if (provenance) {
          if (total !== provenance.totalCents || creditTotal !== provenance.totalCents || group.isBalanced !== true) {
            return false;
          }
          if (provenance.kind !== 'EXPLICIT') return true;
          const mentions = defaultTransactionUnderstandingService.extractExplicitMonetaryMentionsSync(provenance.source, true);
          if (mentions[0]?.valueCents !== total) return false;
          const side = (field: 'credit' | 'debit') => group.lines.map(l => Math.round(l[field] * 100)).filter(Boolean);
          const linked = group.relatedEventIds?.length === 1
            ? groups.find(prior => prior.id === group.relatedEventIds![0]) : undefined;
          const direction = inferExpectedCashSide(provenance.source, linked && journalEventSource(linked));
          return areLineAllocationsSupported(group.lines, side('debit'), side('credit'), total, provenance.explicitRailParts, direction);
        }
        const source = journalEventSource(group)!;
        const mentions = defaultTransactionUnderstandingService.extractExplicitMonetaryMentionsSync(source, true);
        if (mentions[0]?.valueCents !== total) return false;
        const parts = mentions.length === 1 ? mentions.filter(m => m.rail) : mentions.slice(1);
        const side = (field: 'credit' | 'debit') => group.lines.map(l => Math.round(l[field] * 100)).filter(Boolean);
        return areLineAllocationsSupported(group.lines, side('debit'), side('credit'), total, parts, inferExpectedCashSide(source));
      });
    }
    const integrity = validateJournalGroups(groups, {
      rawQuery: userInput,
      hasPriorContextAmount,
      hasImageEvidence,
      evidenceTexts,
      ...(explicitAmountEvidence !== undefined ? { explicitAmountEvidence } : {})
    });
    if (integrity.isValid) return response;

    const unstatedIssue = integrity.issues.find(i => i.code === 'UNSTATED_AMOUNT');
    const trustedIssue: MissingFieldInfo = unstatedIssue
      ? missingJournalAmountClarification()
      : { fieldKey: 'journalValidation', fieldName: 'Journal validation',
          prompt: 'The proposed journal could not be validated. Please confirm the transaction amount and account details.',
          whyNeeded: 'Only validated accounting facts can produce an accepted journal.' };
    if (deterministicScenario) {
      onDeterministicScenario?.({
        ...deterministicScenario,
        directGroups: deterministicScenario.directGroups || [],
        isComplete: false,
        missingFields: [...deterministicScenario.missingFields.filter(field =>
          field.fieldKey !== trustedIssue.fieldKey), trustedIssue]
      });
    }

    return {
      ...response,
      messageText: '### AI-Proposed Journal Rejected\n\n' + trustedIssue.prompt,
      answerPath: 'ACCOUNTING_JOURNAL_VALIDATION_REJECTION',
      scenarioState: {
        ...response.scenarioState,
        directGroups: [],
        projectedGroups: [],
        isComplete: false,
        missingFields: [trustedIssue]
      },
      clarifications: [trustedIssue]
    };
  };

  // A bank deduction can be mistaken for tax language and an isolated
  // purchase for a prior invoice settlement. Keep both drafts review-only.
  if (!currentScenario && !retainConversationContext && !hasImages && plan.journal &&
      outputPreference?.journal !== false && !outputPreference?.statutory &&
      !plan.classification.regulatoryAnalysisRequired) {
    const source = withoutExcludedGst(userInput);
    const suggestion = paymentFacts(source)?.suggested;
    const fee = !bankStatementSide(source) && suggestion === 'Bank Charges';
    const repair = suggestion === 'Repairs and Maintenance' && /^settled\b/i.test(source) &&
      !/\b(?:invoice|payable|balance|capital|upgrade|improvement|supplier|liability)\b/i.test(source);
    if ((fee || repair) && !/\b(?:tax|iras|deductible|deductibility|deduction)\b/i.test(source)) {
      const draft = buildPaymentDraft(source);
      if (draft) {
        draft.scenarioState.rawQuery = userInput;
        return validateJournalResponse(attachAmendmentProvenance(draft));
      }
    }
  }

  // Preserve the established no-provider path only for the complete, dated
  // output-GST calculator case, after the deterministic calculation confirms
  // that an admitted local Section 16 rate applies. A lexical GST match alone
  // can never bypass semantic interpretation.
  if (!hasImages && !journalRequested && isStandaloneOutputGstCalculationRequest(userInput) &&
      computeVerifiedStandardGst(userInput, Object.values(UNIFIED_SOURCE_REGISTRY))) {
    const localUnderstanding = { mode: 'DETERMINISTIC_FALLBACK' as const, failure: 'NO_PROVIDER' as const };
    const localContext = await buildGroundedReasoningContext(userInput, null, undefined, undefined, {
      questionUnderstanding: localUnderstanding,
      authorityLevelDiscovery: false,
      localOnly: true,
      signal,
      fetchOptions: signal ? { signal } : undefined
    });
    const localQuality = localContext.evidenceQuality;
    if (localQuality?.status === 'LOCAL_SUFFICIENT' && localQuality.uncoveredTopicIds.length === 0 &&
        computeVerifiedStandardGst(userInput, localQuality.eligibleRecords, localQuality.targetDate, localContext.missingFacts)) {
      profiler.setQuestionUnderstanding(projectQuestionUnderstandingDiagnostics(localContext.questionUnderstanding || localUnderstanding));
      profiler.setQueryMode('IRAS_LOCAL_VERIFIED_CALCULATION');
      diagnostics?.onGroundedContext?.(localContext);
      profiler.recordFirstVisibleResponse();
      return attachAmendmentProvenance(renderIrasEvidenceResponse({}, localContext, userInput, null, standard, 'LOCAL'));
    }
  }

  requestCompletenessContext = createRequestCompletenessContext(userInput);
  const semanticConversation = relevantChatHistory.length
    ? buildAdvisoryConversation(relevantChatHistory, userInput)
    : undefined;
  const providerQuestionUnderstanding = await interpretSemanticQuestion(
    userInput, providerOrApiKey, undefined, semanticConversation, signal, profiler.usageObserver('question_understanding'),
    outputJournalRequested
  );
  throwIfRequestAborted(signal);
  // A standalone "No GST." is a supplied fact. Only narrow the evidence
  // plan if a journal is requested and no other tax or regulatory scope remains.
  const accountingText = withoutExcludedGst(userInput).replace(/(^|[.;\n])\s*no gst\s*(?=[.;\n]|$)/gi, '$1');
  const statedTaxExclusion = accountingText !== userInput && !outputPreference?.statutory &&
    !retainConversationContext && !hasImages &&
    (journalRequested || providerQuestionUnderstanding.interpretation?.issues?.some(issue =>
      issue.domain === 'ACCOUNTING' && issue.operation === 'PREPARE_JOURNAL')) &&
    !hasTaxCue(accountingText);
  const journalClassification = statedTaxExclusion ? classifyQuestion(accountingText) : deterministicClassification;
  const scopeTaxFact = Boolean(statedTaxExclusion && !journalClassification.taxAnalysisRequired &&
    !journalClassification.regulatoryAnalysisRequired);
  const selectedJournalOnly = outputJournalRequested && outputPreference?.statutory === false && !hasImages;
  const rawQuestionUnderstanding = selectedJournalOnly || scopeTaxFact
    ? scopeSelectedPaymentJournal(userInput, providerQuestionUnderstanding, scopeTaxFact ? journalClassification : deterministicClassification, scopeTaxFact)
    : providerQuestionUnderstanding;

  // Transport has already applied its retry policy. Do not spend additional
  // extraction, generation and synthesis calls against the same exhausted quota.
  if (rawQuestionUnderstanding.failure === 'RATE_LIMITED') {
    providerOrApiKey = undefined;
    advisoryFailureStatus = 'RATE_LIMIT';
    apiErrorMessage = 'Provider rate limit reached';
  }
  if (rawQuestionUnderstanding.failure === 'TIMEOUT') profiler.recordTimeout();
  else if (rawQuestionUnderstanding.failure && rawQuestionUnderstanding.failure !== 'NO_PROVIDER') profiler.recordFallback();
  const classificationStarted = performance.now();
  const reconciledQuestionUnderstanding = reconcileQuestionUnderstanding(
    userInput, scopeTaxFact && (rawQuestionUnderstanding !== providerQuestionUnderstanding ||
      (rawQuestionUnderstanding.assessmentStatus === 'PASSED' &&
        rawQuestionUnderstanding.interpretation?.issues?.every(issue => issue.domain === 'ACCOUNTING')))
      ? journalClassification : deterministicClassification,
    rawQuestionUnderstanding, requestCompletenessContext, semanticConversation
  );
  requestCompletenessContext = reconciledQuestionUnderstanding.requestCompletenessContext;
  const classification = reconciledQuestionUnderstanding.classification;
  const questionUnderstanding = rawQuestionUnderstanding.assessmentStatus === 'PASSED' && rawQuestionUnderstanding.fxTransactionEvidence
    ? { ...reconciledQuestionUnderstanding.understanding, fxTransactionEvidence: rawQuestionUnderstanding.fxTransactionEvidence }
    : reconciledQuestionUnderstanding.understanding;
  profiler.recordClassification(performance.now() - classificationStarted);
  profiler.setQuestionUnderstanding(projectQuestionUnderstandingDiagnostics(questionUnderstanding));
  if (questionUnderstanding.mode === 'DETERMINISTIC_FALLBACK' && rawQuestionUnderstanding.mode !== 'DETERMINISTIC_FALLBACK') profiler.recordFallback();
  if (!retainConversationContext && isSemanticUnderstandingDisjointFromScenario(questionUnderstanding, activeScenario)) {
    const currentUserTurn = [...chatHistory].reverse().find(message =>
      message.sender === 'user' && message.text.trim() === userInput.trim());
    relevantChatHistory = currentUserTurn ? [currentUserTurn] : [];
    imageAttachments = scopedImages(relevantChatHistory);
    hasImages = imageAttachments.length > 0;
    activeScenario = null;
    amendmentResolution = resolveFactAmendment(userInput, null);
    onConversationScope?.(relevantChatHistory);
  }
  const explicitIrasEvidenceRequest = usesIrasEvidencePolicy(classification, userInput);
  semanticAccountingJournalRequest = !hasImages && !explicitIrasEvidenceRequest &&
    hasExclusiveAccountingJournalScope(questionUnderstanding, classification, reconciledQuestionUnderstanding.issuePlan);
  if (semanticAccountingJournalRequest) journalRequested = true;
  const hasStatutoryScope = classification.regulatoryAnalysisRequired || classification.taxAnalysisRequired;
  suppressJournalForStatutoryOptOut = (explicitIrasEvidenceRequest && outputPreference?.journal === false) ||
    (hasConfiguredProvider(providerOrApiKey) && !hasImages && hasStatutoryScope &&
      !journalRequested && !isBasicBookkeepingTransaction &&
      (outputPreference?.journal === false ||
        (classification.intent === 'STATUTORY_ADVISORY' && !classification.accountingAnalysisRequired &&
          !classification.journalEntryRequired && !isPayrollSalaryAmendment && !isFactualClarificationReply)));
  if (suppressJournalForStatutoryOptOut) journalRequested = false;
  const unsupportedAccountingRuleExplanationRuntimeEnabled = shouldUseUnmappedAccountingRuleExplanationRuntime({
    issuePlan: reconciledQuestionUnderstanding.issuePlan,
    classification,
    rawQuery: userInput,
    semanticRequestedOperation: questionUnderstanding.interpretation?.requestedOperation,
    explicitIrasEvidenceRequest,
    explicitJournalRequest: journalRequested,
    outputJournalRequest: outputJournalRequested,
    hasImages,
    isShortSemanticFollowUp: isContextualFollowUp
  });
  const pendingRentPayment = isPendingRentPayment(activeScenario) ? activeScenario : undefined;
  const queryClauses = getSemanticQueryClauses(userInput);
  const independentAdvisoryClause = queryClauses.length > 1 ? queryClauses.find(clause => {
    const scoped = classifyQuestion(clause);
    return scoped.taxAnalysisRequired || scoped.regulatoryAnalysisRequired ||
      (scoped.primaryDomain !== 'ACCOUNTING' && ((pendingRentPayment && userInput.includes(`${clause}?`)) ||
        /^(?:please\s+)?(?:determine|assess|advise|check)\s+(?:whether|if)\b/i.test(clause)));
  }) : undefined;
  const plannedIssues = reconciledQuestionUnderstanding.issuePlan.issues;
  const separateStatutoryIssue = plannedIssues.length > 1 && plannedIssues.some(issue =>
    issue.domain !== 'ACCOUNTING' && (issue.domain !== 'UNKNOWN' ||
      (issue.operation !== 'OTHER' && issue.operation !== 'PREPARE_JOURNAL')));
  const interpretation = questionUnderstanding.interpretation;
  const accountingOrUnknownAuthority = (authority: string) =>
    authority === 'UNKNOWN' || authority === 'ACCOUNTING_STANDARDS' || authority === 'IFRS_FOUNDATION';
  const planAllowsAccountingScope = !separateStatutoryIssue && interpretation &&
    interpretation.authorityCandidates.every(accountingOrUnknownAuthority) &&
    interpretation.contextualAuthorities.every(accountingOrUnknownAuthority) &&
    plannedIssues.every(issue =>
      (issue.domain === 'ACCOUNTING' || issue.domain === 'UNKNOWN') &&
      issue.governingAuthorities.every(accountingOrUnknownAuthority) &&
      issue.contextualAuthorities.every(accountingOrUnknownAuthority));
  const hasSeparateAdvisoryScope = explicitIrasEvidenceRequest || independentAdvisoryClause || separateStatutoryIssue ||
    classification.taxAnalysisRequired || classification.regulatoryAnalysisRequired;
  // Reuse the engine after interpretation for a standalone measurement.
  // Mixed issues, evidence requests and journals retain their own workflows.
  if (measurement && !journalRequested && !hasSeparateAdvisoryScope &&
      classification.primaryDomain === 'ACCOUNTING' && !classification.journalEntryRequired &&
      (planAllowsAccountingScope || !interpretation) &&
      plannedIssues.every(issue => issue.domain === 'ACCOUNTING' || issue.domain === 'UNKNOWN') &&
      plannedIssues.every(issue => !['PREPARE_JOURNAL','EXPLAIN_RULE','EXPLAIN_INTERACTION'].includes(issue.operation)) &&
      userInput.split('?').length <= 2) {
    return attachAmendmentProvenance({
      messageText: measurement, displayFullAnswer: true, answerPath: 'ASSET_MEASUREMENT',
      scenarioState: {
        scenarioType: 'UNRECOGNIZED', transactionTitle: 'Asset measurement', rawQuery: userInput,
        functionalCurrency: 'SGD', transactionCurrency: 'SGD', directGroups: [], missingFields: [], isComplete: true
      }
    });
  }
  const defaultLeaseJournalRequested = outputPreference === undefined && !hasSeparateAdvisoryScope &&
    planAllowsAccountingScope && interpretation?.domain === 'UNKNOWN' && interpretation.requestedOperation === 'OTHER' &&
    queryClauses.length === 1 && !userInput.includes('?') &&
    plannedIssues.some(issue => issue.mappedTopicIds.includes('sfrsi_leases'));
  const mixedRentFollowUp = Boolean(pendingRentPayment && (independentAdvisoryClause || separateStatutoryIssue));
  const unresolvedRentAdvisory = () => {
    const subjects = independentAdvisoryClause ? [independentAdvisoryClause] :
      plannedIssues.filter(issue => issue.domain !== 'ACCOUNTING').map(issue => issue.subject);
    const subjectText = subjects.join('; ');
    const endPunctuation = /[.!?]$/.test(subjectText) ? '' : '.';
    profiler.recordFirstVisibleResponse();
    return attachAmendmentProvenance({
      messageText: `### Statutory question unresolved\n\nVerified evidence is still needed for: ${subjectText}${endPunctuation}`,
      answerPath: 'AI_GROUNDED_SYNTHESIS_FALLBACK',
      displayFullAnswer: true,
      scenarioState: {
        scenarioType: 'UNRECOGNIZED',
        rawQuery: userInput,
        transactionTitle: 'Separate statutory question',
        functionalCurrency: 'SGD',
        transactionCurrency: 'SGD',
        queryIntent: 'HYBRID',
        directGroups: [],
        missingFields: [],
        isComplete: false
      }
    });
  };
  const pendingAccountingReply = !hasImages && !explicitIrasEvidenceRequest && !mixedRentFollowUp &&
    !classification.taxAnalysisRequired && !classification.regulatoryAnalysisRequired &&
    outputPreference?.journal !== false && !userInput.includes('?') &&
    (rawQuestionUnderstanding.interpretation?.issues ?? []).every(issue =>
      issue.domain === 'ACCOUNTING' || issue.domain === 'UNKNOWN')
    ? pendingRentPayment
    : undefined;
  const confirmedRent = resolveConfirmedRentExpense(userInput, pendingAccountingReply);
  const isPendingLeaseReply = pendingAccountingReply && deterministicClassification.primaryDomain === 'ACCOUNTING' &&
    !/[.!;]\s+\S/.test(userInput) && !explicitNewQuestion;
  const bypassAuthorityForBasicBookkeeping = isBasicBookkeepingTransaction &&
    !mixedRentFollowUp && !separateStatutoryIssue &&
    !hasMomRulesAndUnresolvedAccountingJournal(reconciledQuestionUnderstanding.issuePlan, classification);
  const authorityEvidenceRuntimeEnabled = !confirmedRent && !isPendingLeaseReply &&
    !isPayrollSalaryAmendment && !semanticAccountingJournalRequest &&
    !bypassAuthorityForBasicBookkeeping && (shouldUseAuthorityEvidenceRuntime({
    issuePlan: reconciledQuestionUnderstanding.issuePlan,
    classification,
    explicitIrasEvidenceRequest,
    hasImages,
    questionUnderstanding,
    rawQuery: userInput
  }) || unsupportedAccountingRuleExplanationRuntimeEnabled);
  const hasActiveOpenSettlementFollowUp = Boolean(
    (outputJournalRequested || journalRequested) &&
    activeScenario &&
    hasAffirmativeCompletedSettlement(userInput) &&
    (() => {
      const ctx = extractAccountingContext(activeScenario);
      if (!ctx.outstandingBalances.some(b => b.remainingAmount > 0)) return false;
      const u = defaultTransactionUnderstandingService.understandTransactionSync(
        userInput,
        activeScenario.functionalCurrency || 'SGD',
        'SG',
        ctx
      );
      return u.followUpAnalysis?.eventType === 'settlement' || u.followUpAnalysis?.eventType === 'partial_settlement';
    })()
  );
  if (authorityEvidenceRuntimeEnabled) {
    authorityEvidenceQueryIntent = classification.intent;
    const authorityResult = await buildAuthorityWorkstreams(userInput, reconciledQuestionUnderstanding.issuePlan, {
      questionUnderstanding,
      requestCompletenessContext,
      signal
    });
    throwIfRequestAborted(signal);
    accountingOnlyAuthorityPlan = hasOnlyAccountingAuthorityPlan(authorityResult);
    authorityEvidencePresentation = createAuthorityEvidencePresentation(authorityResult);
    diagnostics?.onAuthorityWorkstreams?.(authorityResult, authorityEvidencePresentation);
    profiler.setQueryMode('AUTHORITY_WORKSTREAM_EVIDENCE');
    const materialPlanRequestsAccounting = reconciledQuestionUnderstanding.issuePlan.issues.some(issue =>
      issue.unresolvedReason !== 'UNASSIGNED_QUERY_TOPIC' &&
      (issue.domain === 'ACCOUNTING' || issue.operation === 'PREPARE_JOURNAL')
    );
    const authorityOnlyQuestion = !hasActiveOpenSettlementFollowUp && (
      mixedRentFollowUp || unsupportedAccountingRuleExplanationRuntimeEnabled ||
      (!materialPlanRequestsAccounting && !journalRequested && !defaultLeaseJournalRequested)
    );
    // No supported accounting application has been established for this mixed
    // plan. Parsing its combined amounts as payroll would misattribute sale
    // proceeds as salary and invent employee/CPF facts.
    const unresolvedMixedJournal = hasMomRulesAndUnresolvedAccountingJournal(
      reconciledQuestionUnderstanding.issuePlan, classification
    );
    if (authorityOnlyQuestion || unresolvedMixedJournal) {
      activeScenario = null;
      amendmentResolution = resolveFactAmendment(userInput, null);
      // Advisory continuations need labeled history, not transaction parsing.
      // A standalone question or unresolved mixed journal still clears it.
      if (unsupportedAccountingRuleExplanationRuntimeEnabled || unresolvedMixedJournal || !isContextualFollowUp) {
        const currentUserTurn = [...chatHistory].reverse().find(message =>
          message.sender === 'user' && message.text.trim() === userInput.trim());
        relevantChatHistory = currentUserTurn ? [currentUserTurn] : [];
        onConversationScope?.(relevantChatHistory);
      }
      const authorityScenario: AccountingScenarioState = {
        scenarioType: unresolvedMixedJournal ? 'UNRECOGNIZED' : 'AUTHORITY_ADVISORY',
        rawQuery: userInput,
        transactionTitle: 'Unresolved accounting and statutory obligations',
        functionalCurrency: 'SGD',
        transactionCurrency: 'SGD',
        directGroups: [],
        missingFields: unresolvedMixedJournal ? [{
          fieldKey: 'independentAccountingFacts',
          fieldName: 'Separate sale and final-salary facts',
          prompt: 'Please confirm the sale settlement and measurement details separately from the salary rate, pay period and departure facts.',
          whyNeeded: 'Sale proceeds cannot establish an employee’s salary or CPF contribution.'
        }] : [],
        isComplete: !unresolvedMixedJournal && authorityEvidencePresentation.status !== 'INSUFFICIENT',
        queryIntent: classification.intent,
        primaryDomain: 'MULTI_AUTHORITY',
        requestCompletenessContext
      };
      onDeterministicScenario?.(authorityScenario);
      profiler.recordFirstVisibleResponse();
      return attachAmendmentProvenance({
        messageText: '',
        scenarioState: authorityScenario
      });
    }
  }
  if (!hasImages && mixedRentFollowUp) return unresolvedRentAdvisory();
  const standaloneIrasQuestion = usesIrasEvidencePolicy(classification, userInput) &&
    !classification.accountingAnalysisRequired && !classification.journalEntryRequired &&
    (!questionUnderstanding.interpretation || questionUnderstanding.interpretation.requestedOperation !== 'PREPARE_JOURNAL') &&
    !semanticAccountingJournalRequest && !retainConversationContext && !hasActiveOpenSettlementFollowUp;
  if (standaloneIrasQuestion) {
    activeScenario = null;
    amendmentResolution = resolveFactAmendment(userInput, null);
    const currentUserTurn = [...chatHistory].reverse().find(message =>
      message.sender === 'user' && message.text.trim() === userInput.trim());
    relevantChatHistory = currentUserTurn ? [currentUserTurn] : [];
    onConversationScope?.(relevantChatHistory);
    imageAttachments = currentUserTurn?.images || [];
    hasImages = imageAttachments.length > 0;
  }
  const irasEvidenceRequired = explicitIrasEvidenceRequest;
  const governedOfflineResponse = async (scenario: AccountingScenarioState): Promise<GeminiResponse> => {
    if (!irasEvidenceRequired) return renderStructuredOfflineResponse(scenario, standard);
    const context = await buildGroundedReasoningContext(userInput, activeScenario, undefined, providerOrApiKey, {
      questionUnderstanding, requestCompletenessContext, signal, onLlmUsage: profiler.recordLlmUsage,
      fetchOptions: signal ? { signal } : undefined
    });
    throwIfRequestAborted(signal);
    const effectiveContext: GroundedReasoningContext = verifiedSettlementJournal
      ? {
          ...context,
          classification: {
            ...context.classification,
            intent: 'HYBRID',
            accountingAnalysisRequired: true,
            journalEntryRequired: true
          }
        }
      : context;
    if (effectiveContext.sourceMapFallbackTrace) profiler.recordOfficialSourceFallback(effectiveContext.sourceMapFallbackTrace);
    diagnostics?.onGroundedContext?.(effectiveContext);
    return renderIrasEvidenceResponse(
      { treatment: scenario.accountingTreatmentSummary },
      effectiveContext,
      userInput,
      scenario,
      standard,
      effectiveContext.evidenceQuality?.eligibleRecords.some(record => record.provenance !== 'LIVE_EXTERNAL') ? 'LOCAL' : 'BLOCKED'
    );
  };
  if (journalRequested && !hasImages) {
    const deterministicSequence = resolveEventSequence(userInput, standard);
    let aiCandidate: AccountingEventSequence | undefined;
    let aiExtractionRequired = false;
    let aiExtractionFailure: string | undefined;
    try {
      const geminiConfig = typeof providerOrApiKey === 'object' && providerOrApiKey.activeProvider === 'gemini' ? providerOrApiKey.gemini : undefined;
      const apiKey = typeof providerOrApiKey === 'string' ? providerOrApiKey : geminiConfig?.apiKey;
      aiExtractionRequired = Boolean(!irasEvidenceRequired && outputJournalRequested && apiKey?.trim() && apiKey.trim().length > 10 && /\btransaction\s*2\b/i.test(userInput));
      if (!irasEvidenceRequired && apiKey?.trim() && apiKey.trim().length > 10 &&
          (aiExtractionRequired || deterministicSequence || hasCommercialGoodsSequenceCues(userInput))) {
        const extractionStarted = performance.now();
        try {
          aiCandidate = await extractEventSequenceWithGemini(
            userInput, apiKey.trim(), geminiConfig?.model || modelName, signal, profiler.usageObserver('event_extraction')
          );
        } finally {
          profiler.recordGeminiCall({ durationMs: performance.now() - extractionStarted });
        }
      }
    } catch (error) {
      throwIfRequestAborted(signal);
      aiExtractionFailure = error instanceof Error ? error.message : 'Gemini event extraction failed.';
    }
    if (aiExtractionRequired && !aiCandidate) {
      profiler.setQueryMode('EVENT_SEQUENCE');
      profiler.recordFirstVisibleResponse();
      const clarification: MissingFieldInfo = { fieldKey: 'aiEventExtraction', fieldName: 'AI event extraction', prompt: aiExtractionFailure || 'Gemini responded, but its event-fact sequence did not pass validation. Please retry or check the configured model.', whyNeeded: 'Multi-event journals are configured to require validated AI fact extraction before deterministic accounting treatment.' };
      return attachAmendmentProvenance({ messageText: `### AI Event Extraction Failed\n\n${clarification.prompt}`, scenarioState: { scenarioType: 'EVENT_SEQUENCE', rawQuery: userInput, transactionTitle: 'Pending AI event extraction', functionalCurrency: 'SGD', transactionCurrency: 'SGD', directGroups: [], isComplete: false, missingFields: [] }, providerStatus: 'FAILED' });
    }
    const resolution = aiCandidate ? resolveEventSequence(userInput, standard, aiCandidate) : deterministicSequence;
    if (resolution) {
      profiler.setQueryMode('EVENT_SEQUENCE');
      const sequenceScenario: AccountingScenarioState = {
        scenarioType: 'EVENT_SEQUENCE', rawQuery: userInput, transactionTitle: resolution.family === 'fixed_asset' ? 'Related fixed-asset events' : 'Related accounting events',
        functionalCurrency: 'SGD', transactionCurrency: 'SGD', directGroups: resolution.groups,
        eventSequence: resolution.sequence, evidence: resolution.sequence.events.flatMap(event => event.evidence),
        isComplete: resolution.clarifications.length === 0, missingFields: resolution.clarifications
      };
      onDeterministicScenario?.(sequenceScenario);
      profiler.recordFirstVisibleResponse();
      if (resolution.clarifications.length) {
        if (irasEvidenceRequired) {
          const response = await governedOfflineResponse(sequenceScenario);
          return attachAmendmentProvenance({ ...response, clarifications: resolution.clarifications,
            messageText: `${response.messageText}\n\n${resolution.clarifications.map(item => item.prompt).join('\n')}` });
        }
        return attachAmendmentProvenance({
          messageText: `### Clarification Required for Event Sequence\n\n${resolution.clarifications[0].prompt}`,
          scenarioState: sequenceScenario,
          clarifications: resolution.clarifications
        });
      }
      return attachAmendmentProvenance(await governedOfflineResponse(sequenceScenario));
    }
  }
  // Serve reviewed SFRS(I) 9 knowledge queries before transaction parsing.
  // This also avoids unrelated parser matches (for example, "carrying amount"
  // being interpreted as a passenger motor car) without changing parser rules.
  // A standards shortcut cannot answer a tax or regulatory workstream.
  // In particular a percentage may describe business use, not voting power.
  if (!hasImages && !journalRequested && !explicitIrasEvidenceRequest) {
    const standardsAnswer = answerSfrsi9KnowledgeQuery(userInput, standard);
    if (standardsAnswer) {
      profiler.recordFirstVisibleResponse();
      return attachAmendmentProvenance(standardsAnswer);
    }
    // The reviewed SFRS(I) 9 pack keeps first priority. These selective
    // consolidation rules run next, before transaction parsing, and only use
    // URLs from explicitly verified source-map records.
    const consolidationAnswer = answerConsolidationKnowledgeQuery(userInput, standard);
    if (consolidationAnswer) {
      profiler.recordFirstVisibleResponse();
      return attachAmendmentProvenance(consolidationAnswer);
    }
  }
  const tDet0 = Date.now();
  throwIfRequestAborted(signal);
  if (confirmedRent) {
    onDeterministicScenario?.(confirmedRent);
    profiler.recordFirstVisibleResponse();
    return { ...attachAmendmentProvenance(renderStructuredOfflineResponse(confirmedRent, standard)), displayFullAnswer: true };
  }
  // A statutory-only request still uses the governed evidence and provider
  // path. Leave the ledger engine and its synthesis-recovery snapshot empty.
  deterministicScenario = suppressJournalForStatutoryOptOut ? {
    scenarioType: 'SINGAPORE_STATUTORY_ADVISORY',
    rawQuery: userInput,
    transactionTitle: explicitIrasEvidenceRequest ? 'IRAS evidence review' : 'Singapore statutory evidence review',
    functionalCurrency: activeScenario?.functionalCurrency ?? 'SGD',
    transactionCurrency: activeScenario?.transactionCurrency ?? 'SGD',
    directGroups: [],
    committedDirectGroups: [],
    isComplete: false,
    missingFields: []
  } : await parseAccountingQuery(userInput, activeScenario, questionUnderstanding, signal, standard);
  throwIfRequestAborted(signal);
  if (isPendingLeaseReply && pendingAccountingReply && deterministicScenario.scenarioType === 'LEASE_IFRS16' &&
      !deterministicScenario.isComplete &&
      !defaultTransactionUnderstandingService.extractExplicitMonetaryMentionsSync(userInput).length) {
    const settlesLiability = hasAffirmativeCompletedSettlement(userInput) ||
      /\b(?:a|an|the|our)\s+lease liability\s+(?:(?:has|had)\s+been|is|was)\s+(?:already\s+)?recogni[sz]ed\b/i.test(userInput);
    const clarification: MissingFieldInfo = {
      fieldKey: RENT_PAYMENT_TREATMENT_FIELD,
      fieldName: settlesLiability ? 'Lease payment allocation' : 'Lease recognition exemption',
      prompt: settlesLiability
        ? 'For this payment against the existing lease liability, how much is principal and how much is interest? Please confirm the payment date as well.'
        : 'Please confirm the lease term at commencement, including renewal periods you are reasonably certain to take, any purchase option, and whether you elected the short-term lease recognition exemption.',
      whyNeeded: 'The payment alone does not establish the correct debit accounts.'
    };
    profiler.recordFirstVisibleResponse();
    return attachAmendmentProvenance({
      messageText: `### Lease payment clarification\n\n${clarification.prompt}`,
      displayFullAnswer: true,
      scenarioState: { ...pendingAccountingReply, missingFacts: [clarification.fieldName], missingFields: [clarification] },
      clarifications: [clarification]
    });
  }
  if (irasEvidenceRequired && hasActiveOpenSettlementFollowUp && deterministicScenario.directGroups?.some(group =>
    group.targetTransactionId && !activeScenario?.directGroups?.some(prior => prior.id === group.id)
  ) && !deterministicScenario.directGroups.some(group => group.lines.some(line => /\bgst\b|input tax|output tax/i.test(line.accountName)))) {
    const admittedJournal = createCurrentDeterministicJournalScenario(
      userInput, deterministicScenario, standard, activeScenario,
      relevantChatHistory.filter(message => message.sender === 'user').map(message => message.text)
    );
    if (admittedJournal) verifiedSettlementJournal = { ...admittedJournal, hasCompleteDeterministicJournal: true };
  }
  if (!suppressJournalForStatutoryOptOut) onDeterministicScenario?.(deterministicScenario);
  profiler.recordStage('deterministic_engine', Date.now() - tDet0);

  const deterministicJournal = semanticAccountingJournalRequest &&
    isFullyCoveredAccountingJournalPlan(reconciledQuestionUnderstanding.issuePlan)
    ? createCurrentDeterministicJournalScenario(userInput, deterministicScenario, standard)
    : undefined;
  if (!hasImages && deterministicJournal) {
    profiler.recordFirstVisibleResponse();
    return {
      ...attachAmendmentProvenance(renderStructuredOfflineResponse(deterministicJournal, standard)),
      displayFullAnswer: true
    };
  }

  if (deterministicScenario.scenarioType === 'DEFERRED_TAX_IAS12' && !hasImages) {
    profiler.recordFirstVisibleResponse();
    return attachAmendmentProvenance(renderStructuredOfflineResponse(deterministicScenario, standard));
  }

  // A recognized but incomplete calculation is a pending conversation, not
  // permission for a provider to invent a value. This is field-agnostic: new
  // scenarios can supply their own missingFields without editing this gate.
  const materialClarification = deterministicScenario.missingFields?.[0];
  const hasExplicitUnresolvedSaleJournal = journalRequested &&
    deterministicScenario.missingFields?.some(field => field.fieldKey === 'independentSaleJournal');
  // A complete deterministic journal wins. Otherwise permit the existing AI
  // pipeline to attempt a proposal, but never invent missing recognized facts.
  const leaseJournalScope = deterministicScenario.scenarioType === 'LEASE_IFRS16' && deterministicScenario.isComplete &&
    outputPreference?.journal !== false && (journalRequested || defaultLeaseJournalRequested) && !hasSeparateAdvisoryScope &&
    (!authorityEvidencePresentation || accountingOnlyAuthorityPlan || defaultLeaseJournalRequested);
  const isPureBookkeepingClarification =
    !irasEvidenceRequired &&
    !authorityEvidencePresentation &&
    !independentAdvisoryClause &&
    !separateStatutoryIssue &&
    !classification.regulatoryAnalysisRequired;
  if ((journalRequested || leaseJournalScope) && !hasImages) {
    const calculatedDeterministicGroups = !deterministicScenario.directGroups?.length &&
      deterministicScenario.isComplete &&
      ((deterministicScenario.authorityStatus === 'DETERMINISTIC' &&
        deterministicScenario.scenarioType === 'LEASE_IFRS16') ||
       (isPureBookkeepingClarification && !hasSeparateAdvisoryScope && !activeScenario && !retainConversationContext &&
        deterministicScenario.scenarioType === 'GENERAL_EXPENSE' && deterministicScenario.authorityStatus === 'CONDITIONAL' &&
        deterministicScenario.paymentMethodAccountName === 'Trade Payables' &&
        /\bunpaid\b/i.test(userInput) && !deterministicScenario.isHypothetical))
      ? calculateDoubleEntries(deterministicScenario, standard).groups
      : [];
    const groups = deterministicScenario.directGroups?.length
      ? deterministicScenario.directGroups
      : calculatedDeterministicGroups;
    const hasPriorContextAmount = hasSameTransactionPriorMonetaryEvidence(activeScenario, deterministicScenario, userInput);
    const canUseActiveTurnHistory = !activeScenario || !activeScenario.isComplete || hasPriorContextAmount;
    const integrity = groups.length > 0
      ? validateJournalGroups(groups, {
          rawQuery: userInput,
          hasPriorContextAmount,
          hasImageEvidence:
            hasVerifiedImageMonetaryEvidence(deterministicScenario) ||
            (canUseActiveTurnHistory && hasVerifiedImageMonetaryEvidence(activeScenario)),
          evidenceTexts: canUseActiveTurnHistory
            ? relevantChatHistory.filter(message => message.sender === 'user').map(message => message.text)
            : undefined
        })
      : { isValid: false, issues: [] };
    const grounded = deterministicScenario.isComplete && groups.length > 0 && integrity.isValid;
    if (grounded) {
      const groundedScenario = deterministicScenario.directGroups?.length
        ? deterministicScenario
        : { ...deterministicScenario, directGroups: groups };
      profiler.recordFirstVisibleResponse();
      const explicitBookkeepingOnlyPreference = Boolean(
        outputJournalRequested &&
        outputPreference?.statutory === false &&
        !irasEvidenceRequired &&
        !independentAdvisoryClause &&
        !classification.regulatoryAnalysisRequired &&
        !userInput.includes('?') &&
        !EXPLICIT_STATUTORY_ADVISORY_CUE_PATTERN.test(userInput)
      );
      const pureBookkeepingJournalScope = Boolean(
        !irasEvidenceRequired &&
        (!authorityEvidencePresentation || accountingOnlyAuthorityPlan || explicitBookkeepingOnlyPreference) &&
        !independentAdvisoryClause &&
        (!separateStatutoryIssue || explicitBookkeepingOnlyPreference) &&
        !classification.regulatoryAnalysisRequired &&
        groundedScenario.queryIntent !== 'STATUTORY_ADVISORY' &&
        groundedScenario.queryIntent !== 'HYBRID'
      );
      if (leaseJournalScope || pureBookkeepingJournalScope) {
        if (leaseJournalScope || explicitBookkeepingOnlyPreference) authorityEvidencePresentation = undefined;
        const journal = {
          ...groundedScenario,
          singaporeTaxTreatmentSummary: undefined,
          regulatoryMandatesSummary: undefined,
          statutoryAdvisory: undefined
        };
        onDeterministicScenario?.(journal);
        return { ...attachAmendmentProvenance(renderStructuredOfflineResponse(journal, standard)), displayFullAnswer: true };
      }
      return attachAmendmentProvenance(await governedOfflineResponse(groundedScenario));
    }
    if (groups.length > 0 && !integrity.isValid) {
      const validationClarification: MissingFieldInfo = {
        fieldKey: 'journalValidation',
        fieldName: 'Transaction details',
        prompt: integrity.issues[0]?.message || 'The transaction details could not be validated into a balanced journal entry. Please confirm the figures.',
        whyNeeded: 'Only validated, balanced double-entry journals may be emitted.'
      };
      return attachAmendmentProvenance({
        messageText: `### Clarification Required for Double Entry\n\n${validationClarification.prompt}`,
        ...(isPureBookkeepingClarification ? { displayFullAnswer: true } : {}),
        scenarioState: {
          ...deterministicScenario,
          ...(isPureBookkeepingClarification ? {
            singaporeTaxTreatmentSummary: undefined,
            regulatoryMandatesSummary: undefined,
            statutoryAdvisory: undefined
          } : {}),
          directGroups: [],
          isComplete: false,
          missingFields: [validationClarification]
        },
        clarifications: [validationClarification]
      });
    }
    if (deterministicScenario.scenarioType === 'UNRECOGNIZED' &&
        !providerOrApiKey && /\b(?:unspecified|unknown) transaction\b/i.test(userInput)) {
      const clarification: MissingFieldInfo = {
        fieldKey: 'transactionDetails', fieldName: 'Transaction details',
        prompt: 'What transaction occurred, for what amount, and which accounts or payment method were involved?',
        whyNeeded: 'No transaction type or posting basis was provided.'
      };
      return {
        messageText: '### Clarification Required for Double Entry\n\n' + clarification.prompt,
        ...(isPureBookkeepingClarification ? { displayFullAnswer: true } : {}),
        scenarioState: {
          ...deterministicScenario,
          ...(isPureBookkeepingClarification ? {
            singaporeTaxTreatmentSummary: undefined,
            regulatoryMandatesSummary: undefined,
            statutoryAdvisory: undefined
          } : {}),
          directGroups: [],
          isComplete: false,
          missingFields: [clarification]
        },
        clarifications: [clarification],
        ...(advisoryFailureStatus ? { advisoryFailureStatus } : {})
      };
    }
    if (materialClarification && deterministicScenario.scenarioType !== 'UNRECOGNIZED' &&
        !hasExplicitUnresolvedSaleJournal && !authorityEvidencePresentation) {
      return attachAmendmentProvenance({
        messageText: '### Clarification Required for Double Entry\n\n' + deterministicScenario.missingFields.map(f => f.prompt).join('\n'),
        ...(isPureBookkeepingClarification ? { displayFullAnswer: true } : {}),
        scenarioState: {
          ...deterministicScenario,
          ...(isPureBookkeepingClarification ? {
            singaporeTaxTreatmentSummary: undefined,
            regulatoryMandatesSummary: undefined,
            statutoryAdvisory: undefined
          } : {}),
          directGroups: [],
          isComplete: false
        },
        clarifications: deterministicScenario.missingFields
      });
    }
  }
  const isAdvisoryFactDiscoveryQuestion = !outputJournalRequested &&
    !/\b(?:prepare|show|post|record|book|create|generate)\b[^.!?;]{0,40}\b(?:journal|double\s+entr(?:y|ies)|entries)\b/i.test(journalIntentQuery) &&
    /\b(?:what|which)\s+(?:cpf\s+(?:contribution\s+)?rates?|employee\s+facts?|facts?|rules?)\b/i.test(userInput) &&
    /\b(?:still\s+need\s+to\s+be\s+confirmed|need(?:ed)?\s+before\s+calculat|apply\s+to\s+(?:the|our)\s+employee)\b/i.test(userInput);
  if (!hasImages && deterministicScenario.scenarioType !== 'UNRECOGNIZED' &&
      !deterministicScenario.isComplete && materialClarification &&
      !hasExplicitUnresolvedSaleJournal && !authorityEvidencePresentation &&
      !isAdvisoryFactDiscoveryQuestion &&
      (!deterministicScenario.directGroups || deterministicScenario.directGroups.length === 0)) {
    profiler.recordFirstVisibleResponse();
    if (irasEvidenceRequired) return attachAmendmentProvenance(await governedOfflineResponse(deterministicScenario));
    return attachAmendmentProvenance({
      messageText: `### Clarification Required\n\n${materialClarification.prompt}`,
      ...(isPureBookkeepingClarification ? { displayFullAnswer: true } : {}),
      scenarioState: isPureBookkeepingClarification
        ? {
            ...deterministicScenario,
            singaporeTaxTreatmentSummary: undefined,
            regulatoryMandatesSummary: undefined,
            statutoryAdvisory: undefined
          }
        : deterministicScenario,
      clarifications: [materialClarification]
    });
  }

  // A resignation or proration modifies the established payroll facts. The
  // deterministic payroll calculation takes precedence over a provider's
  // generic follow-up label (which may otherwise mistake "payroll" for pay).
  if (activeScenario?.scenarioType === 'PAYROLL_CPF_SALARY' &&
      deterministicScenario.scenarioType === 'PAYROLL_CPF_SALARY' &&
      deterministicScenario.isComplete &&
      deterministicScenario.directGroups?.length &&
      /\b(resign(?:ed|ation)?|pro[ -]?rat(?:e|ed|ion)|last\s+day|incomplete\s+month)\b/i.test(userInput)) {
    const payrollIntegrity = validateJournalGroups(deterministicScenario.directGroups, {
      rawQuery: userInput,
      hasPriorContextAmount: hasSameTransactionPriorMonetaryEvidence(activeScenario, deterministicScenario, userInput),
      hasImageEvidence: hasVerifiedImageMonetaryEvidence(deterministicScenario) || hasVerifiedImageMonetaryEvidence(activeScenario),
      evidenceTexts: relevantChatHistory.filter(message => message.sender === 'user').map(message => message.text)
    });
    if (payrollIntegrity.isValid) {
      profiler.recordFirstVisibleResponse();
      return attachAmendmentProvenance(renderStructuredOfflineResponse(deterministicScenario, standard));
    }
  }

  // Multi-workstream compliance was independently resolved above. Keep the
  // deterministic accounting state and do not let a provider add statutory
  // prose that falls outside the admitted per-issue evidence projection.
  if (authorityEvidencePresentation) {
    profiler.recordFirstVisibleResponse();
    return attachAmendmentProvenance(renderStructuredOfflineResponse(deterministicScenario, standard));
  }

  // 2. Build grounded context to evaluate evidence provenance and classification
  const tGround0 = Date.now();
  const builtGroundedContext = await buildGroundedReasoningContext(userInput, activeScenario, undefined, providerOrApiKey, {
    questionUnderstanding, requestCompletenessContext, signal, onLlmUsage: profiler.recordLlmUsage,
    resolvedRequest: { query: userInput, plan: { ...reconciledQuestionUnderstanding, understanding: questionUnderstanding } },
    journalRequested: journalRequested || outputJournalRequested, hasImages,
    fetchOptions: signal ? { signal } : undefined
  });
  throwIfRequestAborted(signal);
  const transaction = builtGroundedContext.semanticUnderstanding;
  const isSingleStatement = !/[?]|[.!]\s+\S/.test(userInput) && queryClauses.length === 1;
  const isOutgoingRentPayment = isOutgoingRentPaymentTransaction(transaction);
  if (isOutgoingRentPayment && independentAdvisoryClause) return unresolvedRentAdvisory();
  // The payment method can qualify a single outgoing payment even when it
  // occurs later in the statement than the amount.
  const singleOutgoingPaymentStatement = isSingleStatement &&
    ((transaction?.transactionType === 'expense_payment' && transaction.paymentStatus === 'paid') || isOutgoingRentPayment);
  // The generic classifier defaults to advisory. An explicit journal request
  // can use validated transaction facts for one statement with no statutory scope.
  const resolvedJournalOutput = (journalRequested || (outputPreference === undefined && isOutgoingRentPayment)) &&
    !hasImages && planAllowsAccountingScope &&
    builtGroundedContext.classification.primaryDomain === 'GENERAL' && !builtGroundedContext.evidenceQuality &&
    isSingleStatement && questionUnderstanding.assessmentStatus === 'PASSED' && interpretation?.domain === 'UNKNOWN' &&
    interpretation.requestedOperation === 'OTHER' &&
    transaction?.transactionType && transaction.transactionType !== 'unclassified_transaction';
  // An unresolved outgoing payment needs the posting basis even when the
  // interpretation asks for treatment without explicitly requesting a journal.
  const accountingRentTreatment = isSingleStatement && !hasImages && !hasSeparateAdvisoryScope &&
    planAllowsAccountingScope && questionUnderstanding.assessmentStatus === 'PASSED' &&
    interpretation?.domain === 'ACCOUNTING' &&
    (interpretation.requestedOperation === 'DETERMINE_TREATMENT' || interpretation.requestedOperation === 'OTHER');
  const rentPaymentClarification: MissingFieldInfo | undefined = (semanticAccountingJournalRequest ||
    resolvedJournalOutput || accountingRentTreatment) &&
    outputPreference?.journal !== false && !builtGroundedContext.evidenceQuality &&
    isOutgoingRentPayment && deterministicScenario?.scenarioType === 'UNRECOGNIZED'
    ? {
      fieldKey: RENT_PAYMENT_TREATMENT_FIELD,
      fieldName: 'Whether the rent payment settles a recognized lease liability or is treated as a direct rent expense',
      prompt: 'Does this payment settle an existing lease liability or qualify as a direct rent expense? If you are unsure, please share the lease term and whether a lease liability was already recognized.',
      whyNeeded: 'The debit account depends on how the lease is accounted for.'
    }
    : undefined;
  const useJournalScope = semanticAccountingJournalRequest || resolvedJournalOutput || Boolean(rentPaymentClarification);
  const groundedContext: GroundedReasoningContext = useJournalScope ? {
    ...builtGroundedContext,
    missingFacts: [...new Set([
      ...builtGroundedContext.missingFacts,
      ...(resolvedJournalOutput ? transaction.factsMissing : []),
      ...(rentPaymentClarification ? [rentPaymentClarification.fieldName] : [])
    ])],
    classification: {
      ...builtGroundedContext.classification,
      primaryDomain: 'ACCOUNTING',
      intent: 'TRANSACTION',
      accountingAnalysisRequired: true,
      journalEntryRequired: true
    }
  } : verifiedSettlementJournal ? {
    ...builtGroundedContext,
    classification: {
      ...builtGroundedContext.classification,
      intent: 'HYBRID',
      accountingAnalysisRequired: true,
      journalEntryRequired: true
    }
  } : suppressJournalForStatutoryOptOut ? {
    ...builtGroundedContext,
    classification: stripSuppressedAccountingScope(builtGroundedContext.classification)
  } : builtGroundedContext;
  if (groundedContext.sourceMapFallbackTrace) profiler.recordOfficialSourceFallback(groundedContext.sourceMapFallbackTrace);
  diagnostics?.onGroundedContext?.(groundedContext);
  profiler.recordStage('grounding', Date.now() - tGround0);

  if (rentPaymentClarification && deterministicScenario && transaction) {
    const amounts = defaultTransactionUnderstandingService.extractExplicitMonetaryMentionsSync(userInput);
    const statedAmount = amounts.length === 1 ? amounts[0] : undefined;
    const statedDate = extractExplicitTransactionDate(userInput);
    const paymentDate = statedDate.date ??
      (!statedDate.invalid && /\b(?:today|this (?:morning|afternoon|evening))\b/i.test(userInput)
        ? formatSingaporeDate(getSingaporeDateString())
        : null);
    profiler.recordFirstVisibleResponse();
    return attachAmendmentProvenance({
      messageText: `### Clarification Required for Double Entry\n\n${rentPaymentClarification.prompt}`,
      displayFullAnswer: true,
      scenarioState: {
        ...deterministicScenario,
        queryIntent: 'TRANSACTION',
        authorityStatus: 'CONDITIONAL',
        transactionTitle: 'Rent payment',
        transactionCurrency: statedAmount?.currency ?? deterministicScenario.transactionCurrency,
        amount: statedAmount?.amount,
        semanticUnderstanding: { ...transaction, transactionDate: paymentDate },
        missingFacts: groundedContext.missingFacts,
        missingFields: [rentPaymentClarification],
        directGroups: [],
        isComplete: false
      },
      clarifications: [rentPaymentClarification]
    });
  }

  // Evidence quality is a pre-generation decision, not a warning added after a
  // model has already manufactured a tax answer. Local knowledge remains first.
  if (groundedContext.evidenceQuality) {
    const quality = groundedContext.evidenceQuality;
    const accountingRequested = groundedContext.classification.accountingAnalysisRequired ||
      groundedContext.classification.journalEntryRequired ||
      verifiedSettlementJournal || semanticAccountingJournalRequest ||
      isFactualClarificationReply;
    const localCoversQuestion = quality.eligibleRecords.length > 0 && quality.uncoveredTopicIds.length === 0 &&
      quality.eligibleRecords.every(record => record.provenance !== 'LIVE_EXTERNAL');
    if (!accountingRequested && (localCoversQuestion || quality.status === 'INSUFFICIENT')) {
      profiler.recordFirstVisibleResponse();
      return attachAmendmentProvenance(renderIrasEvidenceResponse(
        {}, groundedContext, userInput, deterministicScenario, standard,
        localCoversQuestion ? 'LOCAL' : 'BLOCKED'
      ));
    }
    if (!accountingRequested && !journalRequested && !outputJournalRequested &&
        groundedContext.classification.intent === 'STATUTORY_ADVISORY' &&
        !plannedIssues.some(issue => issue.domain === 'ACCOUNTING' || issue.operation === 'PREPARE_JOURNAL') &&
        !hasImages && !requestUserTurn?.images?.length && !isJournalDisplayRequest(userInput) &&
        hasConfiguredProvider(providerOrApiKey)) {
      const scaffold = renderIrasEvidenceResponse({}, groundedContext, userInput, deterministicScenario, standard, 'BLOCKED');
      if (!(scaffold.calculation && isStandaloneOutputGstCalculationRequest(userInput)) &&
          hasCompleteGroundedSynthesisResponseEvidence({
            query: userInput, standard, provider: providerOrApiKey, history: relevantChatHistory,
            response: scaffold, context: groundedContext
          })) {
        profiler.recordFirstVisibleResponse();
        return attachAmendmentProvenance(scaffold);
      }
    }
  }

  // 3. Evaluate Fast-Path Bypass (ONLY for explicit deterministic fixtures)
  if (isFixture && !groundedContext.evidenceQuality) {
    const fastPathCheck = evaluateFastPathEligibility(userInput, deterministicScenario, groundedContext);
    if (fastPathCheck.canBypass) {
      profiler.recordFirstVisibleResponse();

      return attachAmendmentProvenance(renderStructuredOfflineResponse(deterministicScenario, standard, null, groundedContext));
    }
  }

  // An explicit settlement of a booked balance has both accounts and
  // a verified rail. Retain the same review-only draft with a provider.
  const canDraftPayment = journalRequested && outputPreference?.journal !== false && !outputPreference?.statutory &&
      !hasImages && !activeScenario && !retainConversationContext && isPureBookkeepingClarification &&
      !groundedContext.evidenceQuality && deterministicScenario.scenarioType === 'UNRECOGNIZED' &&
      !deterministicScenario.directGroups?.length && classification.intent === 'TRANSACTION' &&
      !classification.taxAnalysisRequired && !transaction?.isHypothetical && !transaction?.followUpAnalysis?.isFollowUp;
  if (canDraftPayment) {
    // The same source-bound compiler handles offline and interpreted events.
    // Keep conditional groups separate from the committed ledger.
    if (semanticAccountingJournalRequest && !hasSeparateAdvisoryScope && planAllowsAccountingScope) {
      const local = buildLocalJournalDraft(userInput);
      if (local) return validateJournalResponse(attachAmendmentProvenance(local));
    }
    const movement = paymentFacts(userInput);
    // A transfer does not identify the funding account. Ask before a
    // provider can infer a bank credit from the payment verb alone.
    if (!movement && /^(?:we )?transferred\b/i.test(userInput) &&
        !resolveCashOrBankAccount(userInput,'missing').account && !hasForeignCurrencyMention(userInput) &&
        defaultTransactionUnderstandingService.extractExplicitMonetaryMentionsSync(userInput).length === 1) {
      const choices = repairFundingChoices(userInput);
      const field: MissingFieldInfo = {
        fieldKey:'paymentMethod', fieldName:'Funding account',
        ...(choices.length ? { suggestions: choices } : {}),
        prompt: choices.length ? 'Which business account paid for the routine repair?' : 'Which account funded the transfer? Please confirm the account and what the payment covered.',
        whyNeeded:'The transfer amount alone does not identify the account to credit.'
      };
      return attachAmendmentProvenance({
        scenarioState:{...deterministicScenario, ...(choices.length ? {scenarioType:'PAYMENT_REVIEW', rawQuery:userInput} : {}),
          isComplete:false,missingFields:[field],directGroups:[]},
        messageText:field.prompt,displayFullAnswer:true,clarifications:[field]
      });
    }
    // An explicit bank statement supplies the direction independently.
    // Keep ordinary payment descriptions on the provider decision path.
    const interpretedPayment = bankStatementSide(userInput) && typeof providerOrApiKey === 'object' && providerOrApiKey?.activeProvider === 'groq' &&
      semanticAccountingJournalRequest && planAllowsAccountingScope && !hasSeparateAdvisoryScope;
    if (movement?.suggested && (interpretedPayment || movement.suggested === 'Trade Payables' ||
        movement.suggested === 'Trade Receivables')) {
      const draft = buildPaymentDraft(userInput);
      if (draft) return validateJournalResponse(attachAmendmentProvenance(draft));
    }
  }

  // 4. Live AI API call if provider settings or apiKey is provided
  if (providerOrApiKey) {
    if (typeof providerOrApiKey === 'object') {
      const active = providerOrApiKey.activeProvider;
      const compatible = getOpenAICompatibleConfig(providerOrApiKey);
      if (active === 'azure' && providerOrApiKey.azure?.apiKey && providerOrApiKey.azure.endpoint) {
        try {
          const azureResult = validateJournalResponse(attachAmendmentProvenance(await callAzureOpenAI(userInput, activeScenario, standard, providerOrApiKey.azure, relevantChatHistory, groundedContext, deterministicScenario, signal, profiler)));
          return { ...azureResult, providerStatus: azureResult.providerStatus ?? 'SUCCEEDED' };
        } catch (err: any) {
        throwIfRequestAborted(signal);
          console.warn('Azure OpenAI API call failed, falling back to smart universal engine:', err);
          apiErrorMessage = err?.message || 'Azure OpenAI Error';
          profiler.recordFallback();
        }
      } else if (active === 'gemini' && providerOrApiKey.gemini?.apiKey && providerOrApiKey.gemini.apiKey.trim().length > 10) {
        try {
          const geminiResult = validateJournalResponse(attachAmendmentProvenance(await callGeminiAPI(
            userInput,
            activeScenario,
            standard,
            providerOrApiKey.gemini.apiKey.trim(),
            providerOrApiKey.gemini.model || modelName,
            relevantChatHistory,
            groundedContext,
            deterministicScenario,
            profiler,
            imageAttachments,
            signal
          )));
          return { ...geminiResult, providerStatus: geminiResult.providerStatus ?? 'SUCCEEDED' };
        } catch (err: any) {
          throwIfRequestAborted(signal);
          console.warn('Gemini API call failed, falling back to smart universal engine:', err);
          apiErrorMessage = err?.message || 'Gemini API Error';
          profiler.recordFallback();
        }
      } else if (compatible?.apiKey && compatible.apiKey.trim().length > 10) {
        try {
          const openAiResult = validateJournalResponse(attachAmendmentProvenance(await callStandardOpenAI(
            userInput,
            activeScenario,
            standard,
            compatible,
            relevantChatHistory,
            groundedContext,
            deterministicScenario,
            signal,
            profiler,
            providerOrApiKey
          )));
          return { ...openAiResult, providerStatus: openAiResult.providerStatus ?? 'SUCCEEDED' };
        } catch (err: any) {
          throwIfRequestAborted(signal);
          console.warn(`${compatible.label} API call failed, falling back to smart universal engine:`, err);
          apiErrorMessage = err?.message || `${compatible.label} API Error`;
          profiler.recordFallback();
        }
      }
    } else if (typeof providerOrApiKey === 'string' && providerOrApiKey.trim().length > 10) {
      try {
        const geminiKeyResult = validateJournalResponse(attachAmendmentProvenance(await callGeminiAPI(
          userInput,
          activeScenario,
          standard,
          providerOrApiKey.trim(),
          modelName,
          relevantChatHistory,
          groundedContext,
          deterministicScenario,
          profiler,
          imageAttachments,
          signal
        )));
        return { ...geminiKeyResult, providerStatus: geminiKeyResult.providerStatus ?? 'SUCCEEDED' };
      } catch (err: any) {
        throwIfRequestAborted(signal);
        console.warn('Gemini API call failed, falling back to smart universal engine:', err);
        apiErrorMessage = err?.message || 'Gemini API Error';
        profiler.recordFallback();
      }
    }
  }

  // 5. Fallback structured offline response rendered from deterministic state
  profiler.recordFallback();
  profiler.recordFirstVisibleResponse();
  if (groundedContext.evidenceQuality) {
    const response: GeminiResponse = renderIrasEvidenceResponse(
      { treatment: deterministicScenario.accountingTreatmentSummary },
      groundedContext,
      userInput,
      deterministicScenario,
      standard,
      apiErrorMessage ? 'PROVIDER_FAILURE' : 'BLOCKED'
    );
    if (apiErrorMessage) response.providerStatus = 'FAILED';
    return attachAmendmentProvenance(response);
  }
  // Only offer a local draft after the normal engine has declined the
  // transaction. Keep supported journals, mixed advice and retries intact.
  const failure = advisoryFailureStatus ?? (apiErrorMessage ? classifyAdvisoryFailure(new Error(apiErrorMessage)) : undefined);
  const draftAfterFailure = failure === 'RATE_LIMIT' || failure === 'TIMEOUT';
  const offline = !apiErrorMessage && !advisoryFailureStatus && !hasConfiguredProvider(providerOrApiKey);
  if ((offline || draftAfterFailure) && canDraftPayment) {
    const local = buildLocalJournalDraft(userInput);
    if (local) {
      if (draftAfterFailure) advisoryFailureStatus = failure;
      return validateJournalResponse(attachAmendmentProvenance(local));
    }
    const movement = paymentFacts(userInput);
    if (movement && (offline || movement.suggested)) {
      const draft = buildPaymentDraft(userInput);
      if (draft) {
        if (draftAfterFailure) advisoryFailureStatus = failure;
        return validateJournalResponse(attachAmendmentProvenance(draft));
      }
      const field: MissingFieldInfo = {
        fieldKey: 'paymentCounterAccount', fieldName: 'Counter-account',
        prompt: 'Which account explains this movement? Choose only if the entire amount belongs to one account.',
        whyNeeded: 'The selection creates a draft for review. For a split or a different transaction, describe it in chat.',
        suggestions: paymentAccounts.filter(a => a.flow === movement.flow).map(a => ({label:a.name,value:a.name}))
      };
      return attachAmendmentProvenance({
        scenarioState: { ...deterministicScenario, scenarioType: 'PAYMENT_REVIEW', rawQuery: userInput,
          isComplete: false, missingFields: [field], directGroups: [] },
        messageText: `I found **SGD ${movement.amount.toLocaleString('en-SG', {minimumFractionDigits: 2})}** ${movement.flow === 'in' ? 'into' : 'out of'} **${movement.instrument}**. No entry has been posted.`,
        displayFullAnswer: true, clarifications: [field]
      });
    }
  }
  const fallbackResponse = attachAmendmentProvenance(renderStructuredOfflineResponse(deterministicScenario, standard, apiErrorMessage, groundedContext, journalRequested));
  if (apiErrorMessage) fallbackResponse.providerStatus = 'FAILED';
  fallbackResponse.imageAnalysisFailed = hasImages && Boolean(apiErrorMessage);
  return fallbackResponse;
}

const OFFLINE_STANDARD_STOPWORDS = new Set([
  'about', 'accounting', 'accounted', 'after', 'against', 'among', 'amount', 'amounts',
  'apply', 'applies', 'asset', 'assets', 'based', 'before', 'below', 'between', 'board',
  'cannot', 'company', 'conceptual', 'could', 'criteria', 'current', 'determine',
  'determined', 'difference', 'entity', 'expense', 'expensed', 'financial', 'first',
  'general', 'guidance', 'having', 'income', 'initial', 'instead', 'journal', 'liabilities',
  'liability', 'local', 'measured', 'measurement', 'method', 'model', 'neither', 'other',
  'period', 'periods', 'policy', 'present', 'profit', 'question', 'recognise', 'recognised',
  'recognize', 'recognized', 'recognition', 'record', 'recorded', 'reporting', 'require',
  'required', 'requires', 'rules', 'sfrs', 'ifrs', 'should', 'singapore', 'standard',
  'standards', 'statement', 'statements', 'subsequent', 'their', 'there', 'these', 'those',
  'treatment', 'under', 'value', 'what', 'when', 'where', 'whether', 'which', 'while',
  'without', 'would', 'written'
]);

function extractStandardNumbersFromText(text: string): Set<string> {
  const numbers = new Set<string>();
  for (const match of text.matchAll(/\b(?:SFRS\s*\(\s*I\s*\)\s*(?:1\s*-\s*)?|IFRS\s+|IAS\s+)(\d+)\b/gi)) {
    numbers.add(match[1]);
  }
  return numbers;
}

function selectRelevantOfflineAccountingStandards(
  query: string,
  groundedContext: GroundedReasoningContext
): AuthoritativeSourceRecord[] {
  // A stated rental term and fixed payments can identify a lease even
  // when the query omits the standard number and the word "lease".
  const rental = /\b(?:rent|renting|rented)\b/i.test(query) && /\bfixed (?:rent|payments?)\b/i.test(query) &&
    /\b\d+ (?:months?|years?)\b/i.test(query) && !/\b(?:lessor|landlord|sublease)\b/i.test(query);
  const candidates = [
    ...(rental ? [UNIFIED_SOURCE_REGISTRY.IFRS16_LEASE_INCEPTION] : []),
    ...(groundedContext.primaryEvidence || []),
    ...(groundedContext.officialGuidance || []),
    ...(groundedContext.curatedSummaries || [])
  ].filter(record =>
    record.recordRole !== 'SOURCE_MAP_POINTER' &&
    record.groundingEligible !== false &&
    record.lifecycleState !== 'REJECTED' &&
    (record.sourceStatus as string) !== 'REJECTED' &&
    record.authority !== 'IRAS' &&
    (record.domain === 'ACCOUNTING_SFRS' || /^(?:SFRS|IFRS|IAS|ASC)/i.test(record.standardOrActCode || '')) &&
    Boolean(record.sourceText?.trim())
  );
  if (candidates.length === 0) return [];

  const deduped = [...new Map(candidates.map(record => [record.id, record])).values()];
  const queryNumbers = extractStandardNumbersFromText(query);
  const queryTokens = new Set(
    (query.toLowerCase().match(/[a-z0-9]{3,}/g) || [])
      .filter(token => !OFFLINE_STANDARD_STOPWORDS.has(token) && !/^\d+$/.test(token))
  );

  const scored = deduped.map((record, idx) => {
    const codeText = `${record.standardOrActCode || ''} ${record.legalOrStandardInstrument || ''}`;
    const recordNumbers = extractStandardNumbersFromText(codeText);
    const standardNumberMatched = queryNumbers.size > 0 &&
      [...queryNumbers].some(num => recordNumbers.has(num));
    const searchable = `${record.documentTitle || ''} ${record.sourceText || ''} ${record.principleSummary || ''}`.toLowerCase();
    const recordTokens = new Set(searchable.match(/[a-z0-9]{3,}/g) || []);
    let overlap = 0;
    for (const token of queryTokens) {
      if (recordTokens.has(token)) overlap++;
    }
    if (rental && record.id === 'IFRS16_LEASE_INCEPTION') overlap += 3;
    return { record, idx, standardNumberMatched, overlap };
  });

  if (queryNumbers.size > 0) {
    const numberMatches = scored
      .filter(item => item.standardNumberMatched)
      .sort((a, b) => (b.overlap - a.overlap) || (a.idx - b.idx));
    if (numberMatches.length > 0) {
      return numberMatches.slice(0, 2).map(item => item.record);
    }
  }

  return scored
    .filter(item => item.overlap >= 2 || (item.overlap >= 1 && queryTokens.size <= 2))
    .sort((a, b) => (b.overlap - a.overlap) || (a.idx - b.idx))
    .slice(0, 2)
    .map(item => item.record);
}

/**
 * Structured offline response renderer.
 * Modularizes offline message generation cleanly without cluttering the pipeline coordinator.
 */
export function renderStructuredOfflineResponse(
  parsed: AccountingScenarioState,
  standard: AccountingStandard,
  apiErrorMessage: string | null = null,
  groundedContext?: GroundedReasoningContext,
  journalRequested = false
): GeminiResponse {
  const renderResponse = (): GeminiResponse => {
  const std1 = standard === 'SFRS_I' ? 'SFRS(I) 1-1' : 'IAS 1';
  const std9 = standard === 'SFRS_I' ? 'SFRS(I) 9' : 'IFRS 9';
  const std16 = standard === 'SFRS_I' ? 'SFRS(I) 16' : 'IFRS 16';
  const std21 = standard === 'SFRS_I' ? 'SFRS(I) 1-21' : 'IAS 21';
  const std16Name = standard === 'SFRS_I' ? 'SFRS(I) 1-16' : 'IAS 16';
  const std38Name = standard === 'SFRS_I' ? 'SFRS(I) 1-38' : 'IAS 38';

  const finalizeMessage = (text: string, state: AccountingScenarioState) => {
    const fullText = apiErrorMessage
      ? `> ⚠️ **Provider Notice**: ${apiErrorMessage}. Reverted seamlessly to the Singapore Statutory Offline Engine.\n\n${text}`
      : text;
    return appendStatutorySourceFooter(fullText, state);
  };

  if (parsed.scenarioType === 'DEFERRED_TAX_IAS12') {
    const incomeTaxStandard = standard === 'SFRS_I' ? 'SFRS(I) 1-12' : 'IAS 12';
    const citation = getCitation('SFRS_I_1_12_INCOME_TAXES', standard);
    const replyText = `### ${incomeTaxStandard} (Income Taxes) — Deferred Tax\n\n` +
      `When tax depreciation or an upfront write-off exceeds accounting depreciation, the asset's **tax base** is lower than its **carrying amount**. The difference is a taxable temporary difference, so recognise a **deferred tax liability** (subject to the standard's recognition exceptions).\n\n` +
      `Measure the liability as the temporary difference multiplied by the applicable tax rate expected when it reverses. In later periods, reverse it as accounting depreciation reduces the carrying amount relative to the tax base.\n\n` +
      `**Conceptual entries:** Dr Deferred Tax Expense; Cr Deferred Tax Liability on recognition. On reversal: Dr Deferred Tax Liability; Cr Deferred Tax Income. Current tax from the deduction is accounted for separately.\n\n` +
      `No amounts were provided for the asset carrying amount, tax base, or applicable tax rate, so no numerical journal has been created.\n\n` +
      `**Standard:** ${citation.officialSourceUrl
        ? `[${citation.standard}, ${citation.paragraph}](${citation.officialSourceUrl})`
        : `${citation.standard}, ${citation.paragraph}`} — ${citation.title}.`;
    return { messageText: finalizeMessage(replyText, parsed), scenarioState: parsed };
  }

  const ensureEventSourcedState = (state: AccountingScenarioState): AccountingScenarioState => {
    if (state.isHypothetical) return state;
    if (state.directGroups && state.directGroups.length > 0 && (!state.actualEvents || state.actualEvents.length === 0)) {
      const committed = (state.committedDirectGroups && state.committedDirectGroups.length > 0)
        ? state.committedDirectGroups
        : state.directGroups.filter(g => !g.isHypothetical);
      const actualEvts: AccountingEvent[] = committed.map((grp, idx) => {
        const txId = grp.transactionId || grp.id || `tx-init-${idx + 1}`;
        grp.transactionId = txId;
        return {
          id: grp.id || `evt-init-${idx + 1}`,
          transactionId: txId,
          targetTransactionId: grp.targetTransactionId,
          type: (grp.title && grp.title.toLowerCase().includes('settle')) ? 'settlement' : 'initial_transaction',
          description: grp.title || 'Initial transaction',
          amount: grp.totalDebit,
          currency: state.transactionCurrency || state.functionalCurrency || 'SGD',
          affectedAccounts: grp.lines.map(l => l.accountName),
          journalLines: grp.lines,
          eventDate: grp.eventDate,
          isHypothetical: false
        };
      });
      return {
        ...state,
        transactionId: state.transactionId || committed[0]?.transactionId || 'tx-init-1',
        committedDirectGroups: committed,
        actualEvents: actualEvts,
        accountingEvents: state.accountingEvents || actualEvts
      };
    }
    return state;
  };

  // A recognized share subscription enters committed history on its first
  // turn, regardless of which renderer branch formats the explanation.
  if (parsed.scenarioType === 'SHARE_CAPITAL_UNPAID' || parsed.scenarioType === 'SHARE_CAPITAL_PAID') {
    parsed = ensureEventSourcedState(parsed);
  }

  // 1. UNRECOGNIZED / FREE-FORM QUERY (OFFLINE MODE)
  if (parsed.scenarioType === 'UNRECOGNIZED' && !groundedContext?.semanticUnderstanding?.ownershipContext?.includes('equity')) {
    const accountingOnly = !journalRequested &&
      groundedContext &&
      groundedContext.classification &&
      !groundedContext.evidenceQuality &&
      !usesIrasEvidencePolicy(groundedContext.classification, parsed.rawQuery || '') &&
      groundedContext.classification.primaryDomain === 'ACCOUNTING' &&
      !groundedContext.classification.journalEntryRequired &&
      !groundedContext.classification.taxAnalysisRequired &&
      !groundedContext.classification.regulatoryAnalysisRequired;

    if (accountingOnly) {
      const measurement = measureAsset(parsed.rawQuery || '', standard);
      if (measurement) return {
        messageText: apiErrorMessage ? 'The provider was unavailable. Calculated locally from the stated amounts.\n\n' + measurement : measurement,
        scenarioState: parsed
      };
    }
    if (accountingOnly && !hasMonetaryEvidence(parsed.rawQuery || '') && groundedContext) {
      const reference = accountingReference(parsed.rawQuery || '', standard);
      const matchedStandards = selectRelevantOfflineAccountingStandards(parsed.rawQuery || '', groundedContext);
      if (matchedStandards.length > 0) {
        const referenceLines = matchedStandards.map(record => {
          const citationParts = [record.standardOrActCode, record.paragraphOrSection]
            .map(part => (part || '').trim())
            .filter(Boolean);
          const citationLabel = reference?.principle === record.sourceText ? reference.code :
            citationParts.length === 2 && citationParts[0].endsWith(citationParts[1]) ? citationParts[0] : citationParts.join(' ');
          const heading = record.documentTitle
            ? `**${citationLabel || record.documentTitle}** — ${record.documentTitle}`
            : `**${citationLabel}**`;
          const sourceLine = record.officialSourceUrl
            ? `\n  * Source: [${record.authorityName || record.sourcePublisher || citationLabel}](${record.officialSourceUrl})`
            : '';
          return `* ${heading}\n  * ${record.sourceText.trim()}${sourceLine}`;
        });
        const replyText =
          `### Offline Standards Reference (General Reference Guidance)\n\n` +
          `These local accounting-standard excerpts are general guidance. The application to your facts has not been verified.\n\n` +
          `${referenceLines.join('\n\n')}`;
        return {
          messageText: replyText,
          answerPath: 'LOCAL_ACCOUNTING_REFERENCE',
          ...(apiErrorMessage ? {advisoryFailureStatus: classifyAdvisoryFailure(new Error(apiErrorMessage))} : {}),
          displayFullAnswer: true,
          scenarioState: { ...parsed, directGroups: [], isComplete: false, authorityStatus: 'CONDITIONAL' }
        };
      }
    }

    return {
      messageText: apiErrorMessage
        ? '### Journal unavailable\n\nThe AI provider could not complete the request and the offline engine cannot verify this transaction. No entry was generated. Retry the request when the provider is available.'
        : '### Unsupported transaction offline\n\nThis transaction type is not supported by the offline journal engine. Configure an AI provider or provide a more specific supported transaction.',
      scenarioState: { ...parsed, directGroups: [], isComplete: false }
    };
  }
  if (parsed.scenarioType === 'UNRECOGNIZED') {
    const errorPrefix = apiErrorMessage
      ? `> ⚠️ **Gemini API Call Notice**: ${apiErrorMessage}\n> Please verify your API Key and Model in the **Settings** panel.\n\n`
      : '';

    let replyText = `${errorPrefix}### Semantic Transaction Analysis (Offline Mode)\n\n`;

    if (groundedContext?.semanticUnderstanding) {
      const sem = groundedContext.semanticUnderstanding;
      replyText += `**Extracted Economic Facts**:\n` +
        `* **Reporting Entity**: ${sem.reportingEntity.type.toUpperCase()}${sem.reportingEntity.description ? ` (${sem.reportingEntity.description})` : ''}\n` +
        (sem.counterparty ? `* **Counterparty Role**: ${sem.counterparty.role.toUpperCase()}${sem.counterparty.description ? ` (${sem.counterparty.description})` : ''}\n` : '') +
        `* **Transaction Nature**: ${sem.transactionType || 'General Commercial Transaction'}\n` +
        `* **Ownership Context**: ${(sem.ownershipContext || 'unknown').toUpperCase()}\n` +
        `* **Payment Status**: ${(sem.paymentStatus || 'unknown').toUpperCase()}\n` +
        `* **Currency Fact**: ${sem.currency.value || 'Unspecified'} (Source: ${sem.currency.source}, Confidence: ${sem.currency.confidence})\n\n`;

      if (sem.ownershipContext === 'own_equity') {
        const funcCurr = (parsed.functionalCurrency || 'SGD').toUpperCase();
        const semCurr = sem.currency.value ? sem.currency.value.toUpperCase() : undefined;
        if (semCurr && semCurr !== funcCurr) {
          const prompt = `This share subscription is stated in ${semCurr}, whereas the company's functional currency is ${funcCurr}. What is the transaction-date ${semCurr}/${funcCurr} spot exchange rate (or exact ${funcCurr} equivalent amount)?`;
          return {
            messageText: `${replyText}### Clarification Required\n\n${prompt}`,
            scenarioState: {
              ...parsed,
              directGroups: [],
              isComplete: false,
              missingFields: [{
                fieldKey: 'fxRate',
                fieldName: 'Transaction-date spot FX rate or functional currency amount',
                prompt,
                whyNeeded: `SFRS(I) 1-21 requires foreign-currency transactions to be translated into ${funcCurr} at the transaction-date spot exchange rate.`
              }]
            }
          };
        }

        const amt = sem.amount;
        const cents = typeof amt === 'number' && Number.isFinite(amt) ? Math.round(amt * 100) : NaN;
        const invalidAmt = !amt || !Number.isSafeInteger(cents) || cents <= 0 || cents / 100 !== amt;
        if (invalidAmt || (sem.paymentStatus !== 'paid' && sem.paymentStatus !== 'unpaid')) {
          const prompt = invalidAmt
            ? `What is the exact share subscription amount in ${funcCurr} (up to 2 decimal places)?`
            : 'Was the share subscription paid, unpaid, or partly paid? If partly paid, please provide the amount received.';
          return {
            messageText: `${replyText}### Clarification Required\n\n${prompt}`,
            scenarioState: {
              ...parsed,
              directGroups: [],
              isComplete: false,
              missingFields: [{
                fieldKey: invalidAmt ? 'amount' : 'paymentStatus',
                fieldName: invalidAmt ? 'Share subscription amount' : 'Share subscription payment status',
                prompt,
                whyNeeded: 'Share Capital and the corresponding debit require established consideration facts.'
              }]
            }
          };
        }

        const cleanAmt = cents / 100;
        const curr = funcCurr;
        const isUnpaid = sem.paymentStatus === 'unpaid';
        const debitAccountName = isUnpaid ? 'Amount Due from Shareholder (Receivable)' : 'Cash at Bank (Current Account)';
        const debitAccountCode = isUnpaid ? '1150' : '1010';
        const debitLineExplanation = isUnpaid ? 'Allotment receivable under Companies Act §63(1)' : 'Receipt of share capital';

        const allotmentTxId = `tx-allot-${Date.now()}`;
        const initialGroup: JournalEntryGroup = {
          id: 'grp-equity-allotment-1',
          transactionId: allotmentTxId,
          eventDate: formatSingaporeDate(new Date()),
          title: isUnpaid ? 'Share Capital Allotment (Unpaid)' : 'Share Capital Issuance (Paid)',
          summary: `Allotment of ordinary shares ${isUnpaid ? 'unpaid' : 'fully paid'} under Singapore Companies Act §68`,
          lines: [
            {
              id: 'l-equity-dr',
              accountCode: debitAccountCode,
              accountName: debitAccountName,
              category: 'ASSET',
              debit: cleanAmt,
              credit: 0,
              lineExplanation: debitLineExplanation
            },
            {
              id: 'l-equity-cr',
              accountCode: '3000',
              accountName: 'Share Capital (Ordinary Shares)',
              category: 'EQUITY',
              debit: 0,
              credit: cleanAmt,
              lineExplanation: 'Credited 100% to share capital under Companies Act §68 (par value abolished)'
            }
          ],
          totalDebit: cleanAmt,
          totalCredit: cleanAmt,
          isBalanced: true,
          citations: [],
          rationalePoints: [
            'Under Singapore Companies Act 1967 §68, shares have no nominal/par value. 100% of consideration is credited to share capital.',
            isUnpaid ? 'Under §63(1), shares can be allotted unpaid, creating an enforceable receivable.' : 'Funds received directly into bank account.',
            'Under SFRS(I) 1-32 §33, own equity instruments are never financial assets.'
          ],
          authorityStatus: 'DETERMINISTIC'
        };

        const validation = validateJournalGroups([initialGroup], { rawQuery: parsed.rawQuery });
        if (!validation.isValid) {
          const prompt = validation.issues[0]?.message || 'Unable to validate share subscription journal entry against stated facts.';
          return {
            messageText: `${replyText}### Clarification Required\n\n${prompt}`,
            scenarioState: {
              ...parsed,
              directGroups: [],
              isComplete: false,
              missingFields: [{
                fieldKey: 'amount',
                fieldName: 'Share subscription details',
                prompt,
                whyNeeded: 'Journal entries must pass integrity and amount-evidence validation before posting.'
              }]
            }
          };
        }

        replyText += `**Statutory & Standard Directives**:\n` +
          `* **Singapore Companies Act 1967 §68**: Shares of a Singapore company have no nominal or par value. Share premium is abolished; 100% of consideration is credited to Share Capital under Equity.\n` +
          `* **Singapore Companies Act 1967 §63(1)**: Allotment of shares can be fully paid, partly paid, or unpaid. When shares are unpaid, an enforceable allotment receivable is recognized against the subscriber.\n` +
          `* **SFRS(I) 1-32 §33**: An entity's own equity instruments can NEVER be recognized as a financial asset (no FVTPL/FVTOCI).\n\n` +
          `**Double Entry Journal**:\n` +
          `* **Debit**: **${debitAccountName}** — **${curr} ${cleanAmt.toFixed(2)}** *(${debitLineExplanation})*\n` +
          `* **Credit**: **Share Capital (Ordinary Shares)** — **${curr} ${cleanAmt.toFixed(2)}** *(Credited 100% to share capital under Companies Act §68)*\n\n`;

        const initialEvent: AccountingEvent = {
          id: 'evt-allot-1',
          transactionId: allotmentTxId,
          type: 'initial_transaction',
          description: initialGroup.title,
          amount: cleanAmt,
          currency: curr,
          affectedAccounts: initialGroup.lines.map(l => l.accountName),
          journalLines: initialGroup.lines,
          eventDate: initialGroup.eventDate,
          isHypothetical: false
        };

        parsed = {
          ...parsed,
          scenarioType: 'UNIVERSAL',
          transactionId: allotmentTxId,
          amount: cleanAmt,
          isComplete: true,
          missingFields: [],
          transactionTitle: isUnpaid ? 'Issuance of Unpaid Share Capital' : 'Issuance of Share Capital',
          directGroups: [initialGroup],
          committedDirectGroups: [initialGroup],
          actualEvents: [initialEvent],
          accountingEvents: [initialEvent]
        };
      }
    } else {
      replyText += `The local offline rule engine could not find a predefined pattern for this specific transaction.\n\n`;
    }

    replyText += `*Note: To answer free-form, custom commercial transactions with dynamic reasoning, connect an AI Provider (Google Gemini, Azure OpenAI, or OpenAI) in Settings.*`;

    const finalState = ensureEventSourcedState(parsed);
    return {
      messageText: replyText,
      scenarioState: finalState
    };
  }

  // 2. CAPITALISATION OF EXPENDITURE (SFRS(I) 1-38 vs IRAS TAX DEDUCTIBILITY)
  if (parsed.scenarioType === 'CAPITALISATION_SFRS138' && parsed.directGroups) {
    const grp = parsed.directGroups[0];
    const cost = grp.totalDebit;
    const replyText = `### Accounting Analysis: Capitalisation of Expenditure\n\n` +
      `**Governing Frameworks**: **${std38Name} (*Intangible Assets*)** & **Income Tax Act 1947 (§14 / §15 / §14C)**\n\n` +
      `---\n\n` +
      `#### 1. Financial Reporting Treatment (${std38Name})\n` +
      `* **Research Phase (§54)**: All expenditure on research (or the research stage of an internal project) **must be expensed in P&L when incurred**. No intangible asset may ever be recognized from research.\n` +
      `* **Development Phase (§57)**: Expenditure can be capitalized as an Intangible Asset **if and only if** the entity demonstrates all 6 cumulative criteria:\n` +
      `  1. **Technical Feasibility** of completing the intangible asset so that it will be available for use or sale.\n` +
      `  2. **Intention to Complete** the intangible asset and use or sell it.\n` +
      `  3. **Ability to Use or Sell** the intangible asset.\n` +
      `  4. **Probable Future Economic Benefits** (existence of a market or internal usefulness).\n` +
      `  5. **Adequate Technical, Financial, and Other Resources** to complete development.\n` +
      `  6. **Reliable Measurement** of the expenditure attributable to the development phase.\n` +
      `* **Tangible Fixed Assets**: Under **${std16Name} §7**, expenditure is capitalised only if probable future economic benefits flow to the entity and cost can be reliably measured. Routine repairs and maintenance must be expensed.\n\n` +
      `---\n\n` +
      `#### 2. Singapore Tax Treatment (IRAS)\n` +
      `* **Accounting Treatment $\\neq$ Tax Treatment**: Capitalizing an expenditure for financial reporting does not grant a tax deduction.\n` +
      `* **Section 15(1) Disallowance**: Capital expenditure and accounting amortization/depreciation are disallowed as direct P&L deductions and must be added back in Form C-S.\n` +
      `* **Enterprise Innovation Scheme (EIS) / Section 14C**: Under the Enterprise Innovation Scheme, qualifying businesses enjoy a **400% enhanced tax deduction** on up to SGD 400,000 of qualifying R&D expenditure per Year of Assessment.\n` +
      `* **Section 19A / 19B Allowances**: Plant and machinery claim Section 19A Capital Allowances (1-year 100% write-off for computers/qualifying equipment or 3-year write-off); qualifying intellectual property acquisitions claim Section 19B writing-down allowances.\n\n` +
      `---\n\n` +
      `### Illustrative Compound Journal Entry (${grp.eventDate})\n\n` +
      `* **Debit**: **Intangible Assets - Capitalised Development Costs (Non-Current Asset)** — **SGD ${cost.toLocaleString(undefined, { minimumFractionDigits: 2 })}**\n` +
      `* **Credit**: **Cash at Bank / Trade Payables** — **SGD ${cost.toLocaleString(undefined, { minimumFractionDigits: 2 })}**\n\n` +
      `**Balance Check**: $\\text{Total Debits (SGD } ${cost.toLocaleString(undefined, { minimumFractionDigits: 2 })}) == \\text{Total Credits (SGD } ${cost.toLocaleString(undefined, { minimumFractionDigits: 2 })}) \\quad \\checkmark\\ \\mathbf{Balanced}$`;

    return {
      messageText: finalizeMessage(replyText, parsed),
      scenarioState: parsed
    };
  }

  // 3. SINGAPORE STATUTORY & REGULATORY ADVISORY (IRAS / ACRA / CPF / MOM / MAS)
  if (parsed.scenarioType === 'SINGAPORE_STATUTORY_ADVISORY') {
    const adv = parsed.statutoryAdvisory?.[0];
    const scenarioState = { ...parsed, directGroups: [], committedDirectGroups: [] };
    if (!adv) {
      return {
        messageText: finalizeMessage('Verified statutory guidance is unavailable for this question.', scenarioState),
        scenarioState
      };
    }
    const authority = adv?.authority || 'IRAS / ACRA';
    const rawTitle = parsed.transactionTitle || adv?.topic || 'Statutory Compliance Directive';
    const cleanTitle = rawTitle.replace(/^(?:Statutory\s*Directives?:\s*)+/i, '');
    const act = adv?.statuteOrAct || 'Singapore Statutes';
    const section = adv?.sectionOrSchedule || '';
    const normalizeSourceLabel = (value: string | undefined) => (value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const normalizedAct = normalizeSourceLabel(adv?.statuteOrAct);
    const normalizedSection = normalizeSourceLabel(adv?.sectionOrSchedule);
    const verifiedAdvSource = adv?.officialUrl
      ? Object.values(UNIFIED_SOURCE_REGISTRY).find(record =>
        Boolean(normalizedAct && normalizedSection) &&
        record.officialSourceUrl === adv.officialUrl &&
        record.sourceStatus === 'VERIFIED' &&
        record.lifecycleState === 'ACTIVE' &&
        record.isVerbatimText &&
        (normalizeSourceLabel(record.documentTitle).includes(normalizedAct) || normalizeSourceLabel(record.legalOrStandardInstrument).includes(normalizedAct)) &&
        normalizeSourceLabel(record.paragraphOrSection).includes(normalizedSection))
      : undefined;
    const url = verifiedAdvSource?.officialSourceUrl;

    let replyText = `### Statutory Directive: ${cleanTitle}\n\n` +
      `**Governing Authority**: **${authority}** | **Legislation**: **${act} (${section})**\n\n` +
      `---\n\n` +
      `#### 1. Statutory Principle\n` +
      `${adv?.summary || 'Governed strictly under Singapore statutory law.'}\n\n` +
      `---\n\n` +
      `#### 2. Key Rules, Thresholds & Compliance Mandates\n`;

    if (adv?.keyRules) {
      for (const rule of adv.keyRules) {
        replyText += `* ${rule}\n`;
      }
    }

    replyText += `\n---\n\n` +
      `#### 3. Official Statutory Source & Verification\n` +
      (verifiedAdvSource
        ? `* Verified against [${act} ${section}](${url}) using the registered official source record.\n`
        : `* No matching verified official source record was available for ${act} ${section}; no authoritative URL is shown.\n`) +
      `* Review the **Statutory Citations & "Why"** tab for full legal references and citations.`;

    return {
      messageText: finalizeMessage(replyText, scenarioState),
      scenarioState
    };
  }

  // 3.5. PAYROLL, PRORATED SALARY & STATUTORY CPF (MOM EA §22 & CPF ACT §7)
  if (parsed.scenarioType === 'PAYROLL_CPF_SALARY') {
    const grp = parsed.projectedGroups?.[0] || parsed.directGroups?.[0];
    if (!parsed.isComplete || !grp || !grp.lines?.length) {
      const prompt = parsed.missingFields?.[0]?.prompt || 'Please provide the employee salary, citizenship/residency status, age (if CPF applies), and payroll period before preparing the journal.';
      return {
        messageText: finalizeMessage(`### Clarification Required\n\n${prompt}`, parsed),
        scenarioState: { ...parsed, directGroups: [], isComplete: false }
      };
    }

    const fmt2 = (val: number) => val.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const currency = parsed.functionalCurrency || 'SGD';

    const grossLine = grp.lines.find(l => l.accountCode === '5010');
    const employerCpfLine = grp.lines.find(l => l.accountCode === '5020');
    const cpfPayableLine = grp.lines.find(l => l.accountCode === '2050');
    const netSalaryLine = grp.lines.find(l => l.accountCode === '2060');
    const sdlExpenseLine = grp.lines.find(l => l.accountCode === '5030');

    const grossSalary = grossLine?.debit || 0;
    const employerCpf = employerCpfLine?.debit || 0;
    const totalCpf = cpfPayableLine?.credit || 0;
    const netSalary = netSalaryLine?.credit || 0;
    const employeeCpf = Math.max(0, totalCpf - employerCpf);
    const sdlAmount = sdlExpenseLine?.debit || 0;

    const findParam = (fragment: string) => parsed.keyParameters?.find(p => p.label.includes(fragment));
    const baseSalaryParam = findParam('Basic Monthly Salary')?.value || `${currency} ${fmt2(grossSalary)}`;
    const statusParam = findParam('Employee Status')?.value;
    const periodParam = findParam('Salary Period')?.value;
    const workingDaysParam = findParam('Working Days')?.value;
    const employeeCpfParam = findParam('Employee CPF');
    const employerCpfParam = findParam('Employer CPF');
    const totalCpfParam = findParam('Total CPF');
    const cpfExemptParam = findParam('CPF Applicability');
    const sdlParam = findParam('Skills Development Levy')?.value || `${currency} ${fmt2(sdlAmount)}`;

    const isProrated = Boolean(workingDaysParam && /\bProrated\b/i.test(workingDaysParam));
    const isCpfExempt = Boolean(cpfExemptParam) || Boolean(statusParam && /Foreign Worker/i.test(statusParam));

    const totalDrCents = grp.lines.reduce((sum, l) => sum + Math.round((l.debit || 0) * 100), 0);
    const totalCrCents = grp.lines.reduce((sum, l) => sum + Math.round((l.credit || 0) * 100), 0);
    const grpBalanced = totalDrCents > 0 && totalDrCents === totalCrCents;
    const lineBullets = grp.lines
      .map(l => {
        const side = l.debit > 0 ? 'Debit' : 'Credit';
        const amt = l.debit > 0 ? l.debit : l.credit;
        return `* **${side}**: **${l.accountName}** — **${currency} ${fmt2(amt)}**`;
      })
      .join('\n');

    let replyText = `### Statutory Payroll & ${isCpfExempt ? 'SDL' : 'CPF'} Assessment: ${parsed.transactionTitle}\n\n` +
      `**Governing Authorities**: **${isCpfExempt ? 'MOM, SSG/CPF Board & IRAS' : 'MOM, CPF Board & IRAS'}** | **Legislation**: **Employment Act 1968**, **Skills Development Levy Act 1979**${isCpfExempt ? '' : ' & **Central Provident Fund Act 1953 §7 / First Schedule**'}\n\n` +
      `---\n\n` +
      `#### 1. Payroll Basis & Salary Computation${isProrated ? ' (MOM Employment Act §22)' : ''}\n` +
      `* **Contracted Basic Monthly Salary**: **${baseSalaryParam}**\n` +
      `${statusParam ? `* **Employee Status**: **${statusParam}**\n` : ''}` +
      `${periodParam ? `* **Salary Period**: **${periodParam}**\n` : ''}` +
      `${workingDaysParam ? `* **Statutory Working Days (Mon–Fri)**: **${workingDaysParam}**\n` : ''}` +
      `${isProrated ? `* **MOM Incomplete Month Formula**:\n  $$\\text{Gross Salary Payable} = \\frac{\\text{Monthly Basic Rate of Pay}}{\\text{Total Working Days in Month}} \\times \\text{Actual Working Days Worked}$$\n` : ''}` +
      `* **${isProrated ? 'Gross Prorated Salary Payable' : 'Gross Monthly Salary Payable'}**: **${currency} ${fmt2(grossSalary)}**\n\n` +
      `---\n\n` +
      `#### 2. Statutory CPF, SDL & Net Salary Breakdown\n`;

    if (isCpfExempt) {
      replyText += `* **CPF Applicability**: **${cpfExemptParam?.value || 'Exempt (Foreign Worker — 0%)'}**\n`;
    } else {
      const empLabel = employeeCpfParam?.label || 'Employee CPF';
      const erLabel = employerCpfParam?.label || 'Employer CPF';
      const totLabel = totalCpfParam?.label || 'Total CPF to CPF Board';
      replyText += `* **Gross Salary Subject to CPF (Ordinary Wage)**: **${currency} ${fmt2(grossSalary)}** *(${grossSalary > 8000 ? 'Capped at 2026 OW ceiling of SGD 8,000' : 'Within 2026 OW ceiling of SGD 8,000'})*\n` +
        `* **${empLabel}**: **${currency} ${fmt2(employeeCpf)}** *(Statutory Rule: Cents discarded per CPF Act §7)*\n` +
        `* **${erLabel}**: **${currency} ${fmt2(employerCpf)}** *(Statutory Rule: Total rounded to nearest dollar)*\n` +
        `* **${totLabel}**: **${currency} ${fmt2(totalCpf)}**\n`;
    }

    replyText += `* **Net Take-Home Salary Payable to Staff**: **${currency} ${fmt2(netSalary)}**${!isCpfExempt && employeeCpf > 0 ? ` *(Gross ${currency} ${fmt2(grossSalary)} - Employee CPF ${currency} ${fmt2(employeeCpf)})*` : ''}\n` +
      `* **Skills Development Levy (SDL)**: **${sdlParam}** *(0.25% of monthly wages, min SGD 2.00, max SGD 11.25)*\n\n` +
      `---\n\n` +
      `#### 3. Singapore Tax Deductibility & Statutory Compliance (IRAS & MOM)\n` +
      `* **Tax Deductibility**: Under **Section 14(1)${!isCpfExempt ? ' and Section 14(1)(e)' : ''} of the Income Tax Act 1947**, staff salaries (**${currency} ${fmt2(grossSalary)}**)${!isCpfExempt && employerCpf > 0 ? `, mandatory employer CPF (**${currency} ${fmt2(employerCpf)}**)` : ''}, and SDL (**${currency} ${fmt2(sdlAmount)}**) are allowable business deductions.\n` +
      `* **Payment & Filing Timelines**: Under the **Employment Act 1968**, salary must be paid within statutory timelines; ${isCpfExempt ? 'SDL' : 'CPF and SDL'} must be remitted to CPF Board by the 14th of the following month.\n\n` +
      `---\n\n` +
      `### ${grp.title} (${grp.eventDate})\n\n` +
      `${lineBullets}\n\n` +
      `**Balance Check**: ${currency} ${fmt2(totalDrCents / 100)} == ${currency} ${fmt2(totalCrCents / 100)} ${grpBalanced ? '✓ Balanced' : '✗ Imbalanced'}`;

    return {
      messageText: finalizeMessage(replyText, parsed),
      scenarioState: parsed
    };
  }

  // 4. CAR PURCHASE WITH CONDITIONAL STATUTORY TREATMENT
  if (parsed.scenarioType === 'CAR_PURCHASE_STATUTORY' && parsed.directGroups) {
    const grp = parsed.directGroups[0];
    const cost = grp.totalDebit;
    const replyText = `### Statutory Guidance: S-Plate Private Passenger Car Purchase\n\n` +
      `**Governing Authorities**: **IRAS & AGC Singapore** | **Statutes**: **Income Tax Act 1947 §15(1)(k)** & **GST (General) Regulations Reg 27**\n\n` +
      `**Scope and assumptions**: This summary assumes an ordinary Singapore-registered S-plate private passenger car used by the company or its employees, with no applicable exception. Confirm the vehicle definition, registration and use facts before applying the income-tax treatment. Qualifying private-hire or instructional vehicles used in the company’s business, certain foreign-registered cars used exclusively outside Singapore, and the limited rules for older Q/RU business cars may have different income-tax treatment. Taxi running expenses are a separate exception under Sections 15(1)(k)(i) and 15(2D): for expenses from 12 November 2018, deduct only amounts attributable to an authorised purpose under Section 14ZA(8). That taxi rule does not itself extend to private-hire cars. GST input-tax recovery must be assessed separately under the GST Regulations, including the vehicle definition, use, attribution and ordinary claim conditions.\n\n` +
      `---\n\n` +
      `#### 1. GST Input-Tax Treatment (Regulation 27)\n` +
      `* For the assumed car, if it falls within the motor-car definition in Regulation 25(1), **Regulation 27 generally blocks** input tax on the car and related costs when supplied or imported for use by the taxable person or its employees. Check the definition and exclusions against the actual vehicle.\n` +
      `* **Accounting Treatment**: On the stated blocked-input-tax assumption, capitalize the supplied acquisition amount of **SGD ${cost.toLocaleString(undefined, { minimumFractionDigits: 2 })}** as the asset cost, including any input GST that is non-recoverable.\n\n` +
      `---\n\n` +
      `#### 2. General Income-Tax Treatment (§15(1)(k))\n` +
      `* For ordinary private and business cars, **Section 15(1)(k) generally disallows** related expenses and capital allowances, subject to vehicle- and business-specific exceptions.\n` +
      `* Where the disallowance applies, add back accounting depreciation and generally disallow running costs. IRAS identifies a capped running-cost deduction for qualifying Q- or RU-plated business cars registered before 1 April 1998; qualifying private-hire or instructional vehicles and certain foreign-registered cars may also have separate capital-allowance treatment. Verify the applicable conditions before computing the company’s tax deduction or allowances.\n\n` +
      `---\n\n` +
      `### Single Compound Journal Entry (${grp.eventDate})\n\n` +
      `* **Debit**: **Motor Vehicles - Cost (Non-Current Asset)** — **SGD ${cost.toLocaleString(undefined, { minimumFractionDigits: 2 })}** *(Full gross outlay capitalized)*\n` +
      `* **Credit**: **Cash at Bank (Current Asset)** — **SGD ${cost.toLocaleString(undefined, { minimumFractionDigits: 2 })}** *(Bank disbursement)*\n\n` +
      `**Balance Check**: $\\text{Total Debits (SGD } ${cost.toLocaleString(undefined, { minimumFractionDigits: 2 })}) == \\text{Total Credits (SGD } ${cost.toLocaleString(undefined, { minimumFractionDigits: 2 })}) \\quad \\checkmark\\ \\mathbf{Balanced}$`;

    return {
      messageText: finalizeMessage(replyText, parsed),
      scenarioState: parsed
    };
  }

  // 5. ASSET PURCHASE WITH TRADE DISCOUNT, GST, CASH & CREDIT TERMS
  if (parsed.scenarioType === 'ASSET_PURCHASE_DISCOUNT') {
    if (!parsed.isComplete || !parsed.directGroups?.length) {
      const prompt = parsed.missingFields?.[0]?.prompt || 'Please provide the asset list price, discount, GST, and payment terms before preparing the journal.';
      return {
        messageText: finalizeMessage(`### Clarification Required\n\n${prompt}`, parsed),
        scenarioState: { ...parsed, directGroups: [], isComplete: false }
      };
    }

    const grp = parsed.directGroups[0];
    const fmt2 = (val: number) => val.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const currency = parsed.functionalCurrency || 'SGD';
    const equipLine = grp.lines.find(l => l.accountCode === '1500');
    const gstLine = grp.lines.find(l => l.accountCode === '1190');
    const bankLine = grp.lines.find(l => l.accountCode === '1010' || l.accountCode === '1000');
    const payableLine = grp.lines.find(l => l.accountCode === '2010');

    const assetName = equipLine?.accountName.replace(/\s*-\s*Cost.*$/i, '') || 'Equipment';
    const costVal = equipLine?.debit ?? 0;
    const gstVal = gstLine?.debit ?? 0;
    const bankVal = bankLine?.credit ?? 0;
    const immediatePayLabel = bankLine?.accountCode === '1000' ? 'Immediate Cash Payment' : 'Immediate Bank Transfer';
    const payableVal = payableLine?.credit ?? 0;
    const grossVal = Math.round((costVal + gstVal) * 100) / 100;

    const listPriceParam = parsed.keyParameters?.find(p => p.label.includes('List Price'));
    const discountParam = parsed.keyParameters?.find(p => p.label.includes('Trade Discount'));
    const gstParam = parsed.keyParameters?.find(p => p.label.includes('Input GST'));
    const gstRateLabel = gstParam?.label.match(/(\d+(?:\.\d+)?%)/)?.[1] ?? '0%';
    const isNonRecoverableGst = Boolean(gstParam?.label.includes('Non-Recoverable'));
    const isConditionalGst = Boolean(parsed.authorityStatus === 'CONDITIONAL' || gstParam?.label.includes('Conditional'));

    const totalDrCents = grp.lines.reduce((sum, l) => sum + Math.round((l.debit || 0) * 100), 0);
    const totalCrCents = grp.lines.reduce((sum, l) => sum + Math.round((l.credit || 0) * 100), 0);
    const grpBalanced = totalDrCents > 0 && totalDrCents === totalCrCents;
    const lineBullets = grp.lines
      .map(l => {
        const side = l.debit > 0 ? 'Debit' : 'Credit';
        const amt = l.debit > 0 ? l.debit : l.credit;
        const bankNote = l.accountCode === '1010' && l.lineExplanation ? ` *(${l.lineExplanation})*` : '';
        return `* **${side}**: **${l.accountName}** — **${currency} ${fmt2(amt)}**${bankNote}`;
      })
      .join('\n');

    const conditionalCallout = isConditionalGst && parsed.uncertaintyDisclaimer
      ? `> ⚠️ **Conditional Journal (Input GST Recoverability Unconfirmed)**: ${parsed.uncertaintyDisclaimer}\n\n`
      : '';

    const gstSection = gstVal > 0
      ? (isConditionalGst
          ? `#### 2. Conditional Input GST (Subject to IRAS Recovery Conditions) & Invoice Total\n` +
            `* **Conditional Input GST (${gstRateLabel})**: **${currency} ${fmt2(gstVal)}** *(shown as recoverable on a conditional basis; if non-recoverable, capitalise into asset cost under ${std16Name} §16(a))*\n` +
            `* **Total Gross Invoice**: **${currency} ${fmt2(grossVal)}**\n\n`
          : `#### 2. Recoverable Input GST & Invoice Total\n` +
            `* **Recoverable Input GST (${gstRateLabel})**: **${currency} ${fmt2(gstVal)}**\n` +
            `* **Total Gross Invoice**: **${currency} ${fmt2(grossVal)}**\n\n`)
      : isNonRecoverableGst
        ? `#### 2. Non-Recoverable Input GST & Invoice Total\n` +
          `* **Non-Recoverable Input GST (${gstRateLabel})**: **${gstParam?.value ?? `${currency} 0.00`}** *(capitalised into asset cost under ${std16Name} §16(a); no GST Input Tax Receivable is recognised)*\n` +
          `* **Total Gross Invoice**: **${currency} ${fmt2(grossVal)}**\n\n`
        : `#### 2. GST & Invoice Total\n` +
          `* **Input GST (${gstRateLabel})**: **${currency} 0.00**\n` +
          `* **Total Gross Invoice**: **${currency} ${fmt2(grossVal)}**\n\n`;

    let replyText = `### Under ${std16Name} (*Property, Plant and Equipment* §16(a))${gstVal > 0 || isNonRecoverableGst ? ' & Singapore GST Act' : ''}\n\n` +
      conditionalCallout +
      `Here is the ${isConditionalGst ? 'conditional ' : ''}journal entry on **${grp.eventDate}** to record the purchase of **${assetName}**:\n\n` +
      `---\n\n` +
      `#### 1. Asset Capitalization & Trade Discount Deduction (${std16Name} §16(a))\n` +
      `${listPriceParam ? `* **${listPriceParam.label}**: **${listPriceParam.value}**\n` : ''}` +
      `${discountParam ? `* **Less ${discountParam.label}**: **${discountParam.value}**\n` : ''}` +
      `* **Initial Capitalized Asset Cost**: **${currency} ${fmt2(costVal)}**\n` +
      `  *(Statutory Rule: Under ${std16Name} §16(a), trade discounts are deducted directly from the list price and are never recorded as separate ledger lines${isNonRecoverableGst ? '; non-recoverable purchase taxes are included in asset cost' : ''}.)*\n\n` +
      `---\n\n` +
      gstSection +
      `---\n\n` +
      `#### 3. Settlement Breakdown\n` +
      `* **${immediatePayLabel}**: **${currency} ${fmt2(bankVal)}**\n` +
      `* **Initial Balance on Credit Terms (Trade Payables)**: **${currency} ${fmt2(payableVal)}**\n\n` +
      `---\n\n` +
      `### ${grp.title} (${grp.eventDate})\n\n` +
      `${lineBullets}\n\n` +
      `**Balance Check**: ${currency} ${fmt2(totalDrCents / 100)} == ${currency} ${fmt2(totalCrCents / 100)} ${grpBalanced ? '✓ Balanced' : '✗ Imbalanced'}`;

    let runningRemainingPayableCents = Math.round(payableVal * 100);
    for (let i = 1; i < parsed.directGroups.length; i++) {
      const nextGrp = parsed.directGroups[i];
      const nDrCents = nextGrp.lines.reduce((sum, l) => sum + Math.round((l.debit || 0) * 100), 0);
      const nCrCents = nextGrp.lines.reduce((sum, l) => sum + Math.round((l.credit || 0) * 100), 0);
      const nBalanced = nDrCents > 0 && nDrCents === nCrCents;
      const settledPayableCents = nextGrp.lines
        .filter(l => l.accountCode === '2010')
        .reduce((sum, l) => sum + Math.round((l.debit || 0) * 100), 0);
      runningRemainingPayableCents = Math.max(0, runningRemainingPayableCents - settledPayableCents);
      const nLines = nextGrp.lines
        .map(l => {
          const side = l.debit > 0 ? 'Debit' : 'Credit';
          const amt = l.debit > 0 ? l.debit : l.credit;
          const bankNote = l.accountCode === '1010' && l.lineExplanation ? ` *(${l.lineExplanation})*` : '';
          return `* **${side}**: **${l.accountName}** — **${currency} ${fmt2(amt)}**${bankNote}`;
        })
        .join('\n');
      const settlementFootnote = runningRemainingPayableCents > 0
        ? `*(Under ${std9} §3.3.1, only the settled portion of ${currency} ${fmt2(settledPayableCents / 100)} is derecognised; remaining Trade Payables balance is **${currency} ${fmt2(runningRemainingPayableCents / 100)}**).*`
        : `*(Under ${std9} §3.3.1, the financial liability is extinguished upon full settlement).*`;
      replyText += `\n\n---\n\n### Subsequent Event: ${nextGrp.title} (${nextGrp.eventDate})\n\n${nLines}\n\n` +
        `**Balance Check**: ${currency} ${fmt2(nDrCents / 100)} == ${currency} ${fmt2(nCrCents / 100)} ${nBalanced ? '✓ Balanced' : '✗ Imbalanced'}\n\n` +
        settlementFootnote;
    }

    return {
      messageText: finalizeMessage(replyText, parsed),
      scenarioState: parsed
    };
  }

  // 6. PPE MACHINERY ACQUISITION WITH TRADE-IN, GST, DEPRECIATION & LOAN
  if (parsed.scenarioType === 'PPE_IAS16') {
    if (!parsed.isComplete || !parsed.directGroups?.length) {
      const prompt = parsed.missingFields?.[0]?.prompt || 'Please provide the missing machinery, depreciation, trade-in, and settlement details before preparing the journal.';
      return {
        messageText: finalizeMessage(`### Clarification Required\n\n${prompt}`, parsed),
        scenarioState: { ...parsed, directGroups: [], isComplete: false }
      };
    }

    const fmt2 = (val: number) => val.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const currency = parsed.functionalCurrency || 'SGD';
    const primaryDate = parsed.directGroups[0]?.eventDate || '';
    const isConditionalPpe = parsed.authorityStatus === 'CONDITIONAL' && Boolean(parsed.uncertaintyDisclaimer);
    const factRows = (parsed.keyParameters || [])
      .map(param => `* **${param.label}**: **${param.value}**`)
      .join('\n');

    const groupSections = parsed.directGroups.map((grp, idx) => {
      const drCents = grp.lines.reduce((sum, l) => sum + Math.round((l.debit || 0) * 100), 0);
      const crCents = grp.lines.reduce((sum, l) => sum + Math.round((l.credit || 0) * 100), 0);
      const balanced = drCents > 0 && drCents === crCents;
      const lineBullets = grp.lines
        .map(l => {
          const side = l.debit > 0 ? 'Debit' : 'Credit';
          const amt = l.debit > 0 ? l.debit : l.credit;
          return `* **${side}**: **${l.accountName}** — **${currency} ${fmt2(amt)}**`;
        })
        .join('\n');
      return `#### ${idx + 1}. ${grp.title} (${grp.eventDate})\n` +
        `${grp.summary}\n\n` +
        `${lineBullets}\n\n` +
        `**Balance Check**: ${currency} ${fmt2(drCents / 100)} == ${currency} ${fmt2(crCents / 100)} ${balanced ? '✓ Balanced' : '✗ Imbalanced'}`;
    }).join('\n\n---\n\n');

    const ppeConditionalCallout = isConditionalPpe
      ? `> ⚠️ **Conditional Journal (Input GST Recoverability Unconfirmed)**: ${parsed.uncertaintyDisclaimer}\n\n`
      : '';

    const replyText = `### Under ${std16Name} (*Property, Plant and Equipment*), Singapore GST Act, & ${std9} (*Financial Instruments*)\n\n` +
      ppeConditionalCallout +
      `Here is the ${isConditionalPpe ? 'conditional ' : ''}statutory accounting breakdown and double-entry schedule${primaryDate ? ` on **${primaryDate}**` : ''}:\n\n` +
      `${factRows ? `#### Key Figures\n${factRows}\n\n---\n\n` : ''}` +
      `${groupSections}`;

    return {
      messageText: finalizeMessage(replyText, parsed),
      scenarioState: parsed
    };
  }

  // 7. GENERAL EXPENSES (Entertainment, Travel, Utilities, Salaries, etc.)
  if (parsed.scenarioType === 'GENERAL_EXPENSE') {
    const group = calculateDoubleEntries(parsed, standard).groups[0];
    if (!group) {
      const questions = parsed.missingFields.map(field => field.prompt).join('\n');
      return {
        messageText: '### Clarification Required\n\n' + (questions || 'Please confirm the expense amount and settlement account.'),
        clarifications: parsed.missingFields,
        scenarioState: { ...parsed, directGroups: [], isComplete: false }
      };
    }
    const entries = group.lines.map(line => {
      const amount = (line.debit || line.credit).toLocaleString('en-SG', { minimumFractionDigits: 2 });
      const kind = line.category === 'LIABILITY' ? 'Current Liability' : line.category === 'ASSET' ? 'Current Asset' : 'Operating Expense';
      return `* **${line.debit ? 'Debit' : 'Credit'}**: **${line.accountName} (${kind})** — **${parsed.functionalCurrency} ${amount}**\n  ${line.lineExplanation}`;
    });
    const replyText = [`### ${group.title} · ${std1}`, ...entries, ...group.rationalePoints].join('\n\n');

    return {
      messageText: finalizeMessage(replyText, parsed),
      scenarioState: parsed
    };
  }

  // 8. LEASE ACCOUNTING (IFRS 16 / SFRS(I) 16)
  if (parsed.scenarioType === 'LEASE_IFRS16' && !parsed.isComplete) {
    return {
      messageText: '### Lease facts required\n\n' + parsed.missingFields.map(field => field.prompt).join('\n'),
      scenarioState: parsed,
      clarifications: parsed.missingFields
    };
  }
  if (parsed.scenarioType === 'LEASE_IFRS16') {
    const journal = calculateDoubleEntries(parsed, standard).groups;
    if (journal.length === 0) {
      return {
        messageText: '### Lease facts required\n\nPlease confirm the lease term, monthly lease payment, and incremental borrowing rate so the lease schedule can be calculated.',
        scenarioState: { ...parsed, directGroups: [], isComplete: false }
      };
    }
    const fmt2 = (val: number) => val.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const currency = parsed.functionalCurrency || 'SGD';
    const details = journal.map(group => {
      const drCents = group.lines.reduce((sum, l) => sum + Math.round((l.debit || 0) * 100), 0);
      const crCents = group.lines.reduce((sum, l) => sum + Math.round((l.credit || 0) * 100), 0);
      const balanced = drCents > 0 && drCents === crCents;
      const lineItems = group.lines.map(line =>
        `* **${line.debit > 0 ? 'Debit' : 'Credit'}**: **${line.accountName}** — **${currency} ${fmt2(line.debit > 0 ? line.debit : line.credit)}**`
      ).join('\n');
      return `#### ${group.title} (${group.eventDate})\n${lineItems}\n\n**Balance Check**: ${currency} ${fmt2(drCents / 100)} == ${currency} ${fmt2(crCents / 100)} ${balanced ? '✓ Balanced' : '✗ Imbalanced'}`;
    }).join('\n\n---\n\n');
    return {
      messageText: finalizeMessage(
        `### Lease accounting (${std16})\n\n${details}\n\nReview the calculated journal and confirm the contractual payment timing and discount rate.`,
        parsed
      ),
      scenarioState: { ...parsed, directGroups: journal }
    };
  }

  // 9. EQUITY SHARES WITH FOREX (IFRS 9 / IAS 21)
  if (parsed.scenarioType === 'EQUITY_INVESTMENT_FX' && parsed.isComplete &&
      parsed.purchaseDate && parsed.purchaseAmountForeign && parsed.purchaseFxRate !== undefined &&
      parsed.saleDate && parsed.saleAmountForeign !== undefined && parsed.saleFxRate !== undefined) {
    const journal = calculateDoubleEntries(parsed, standard).groups;
    const details = journal.map(group => {
      const lines = group.lines.map(line => {
        const amount = line.debit || line.credit;
        return `* **${line.debit ? 'Debit' : 'Credit'}**: **${line.accountName}** — **${parsed.functionalCurrency} ${amount.toLocaleString('en-SG', { minimumFractionDigits: 2 })}**`;
      });
      return [`#### ${group.title} (${group.eventDate})`, ...lines].join('\n');
    }).join('\n\n');
    const replyText = `### Under ${std9} (*Financial Instruments*) & ${std21} (*Foreign Exchange*)\n\n${details}`;

    return {
      messageText: finalizeMessage(replyText, parsed),
      scenarioState: parsed
    };
  }

  // 10. UNIVERSAL / MULTI-TURN SETTLEMENT / DIRECT ENTRIES
  if (parsed.directGroups && parsed.directGroups.length > 0) {
    let replyText = `### Accounting Analysis: ${parsed.transactionTitle}\n\n`;
    if (parsed.accountingTreatmentSummary) {
      replyText += `#### 1. Accounting Treatment\n${parsed.accountingTreatmentSummary}\n\n---\n\n`;
    }

    replyText += `#### 2. Double Entry Schedule\n\n`;
    for (const grp of parsed.directGroups) {
      replyText += `**${grp.title}** (${grp.eventDate}):\n`;
      for (const line of grp.lines) {
        if (line.debit > 0) {
          replyText += `* **Debit**: **${line.accountName}** — **${parsed.functionalCurrency} ${line.debit.toLocaleString(undefined, { minimumFractionDigits: 2 })}** *(${line.lineExplanation})*\n`;
        } else if (line.credit > 0) {
          replyText += `* **Credit**: **${line.accountName}** — **${parsed.functionalCurrency} ${line.credit.toLocaleString(undefined, { minimumFractionDigits: 2 })}** *(${line.lineExplanation})*\n`;
        }
      }
      if (grp.isBalanced) {
        replyText += `*Balance Check: Debits (${parsed.functionalCurrency} ${grp.totalDebit.toFixed(2)}) == Credits (${parsed.functionalCurrency} ${grp.totalCredit.toFixed(2)}) ✓ Balanced*\n\n`;
      }
    }

    if (parsed.singaporeTaxTreatmentSummary) {
      replyText += `---\n\n#### 3. Singapore Tax Implications\n${parsed.singaporeTaxTreatmentSummary}\n\n`;
    }

    replyText += `Check the **Double Entry Journal** tab for complete ledger posting details.`;

    return {
      messageText: finalizeMessage(replyText, parsed),
      scenarioState: parsed
    };
  }

  // 11. FALLBACK UNCLASSIFIED / UNRECOGNIZED
  const fallbackText = `### Accounting Inquiry Assessment\n\n` +
    `**Transaction**: ${parsed.transactionTitle || 'Unclassified Query'}\n\n` +
    `The offline engine could not match this inquiry to an explicit pre-calculated benchmark fixture. ` +
    `Connect an AI Provider (Gemini, Azure OpenAI, or OpenAI) in Settings for dynamic reasoning and source citation.`;

  return {
    messageText: finalizeMessage(fallbackText, parsed),
    scenarioState: parsed
  };
  };

  const response = renderResponse();
  return groundedContext?.sourceMapFallbackTrace
    ? { ...response, sourceMapFallbackTrace: groundedContext.sourceMapFallbackTrace }
    : response;
}

const GEMINI_STREAM_NO_FALLBACK_STATUSES = new Set([400, 401, 403, 404, 413, 429]);

export async function callGeminiAPI(
  userInput: string,
  currentScenario: AccountingScenarioState | null,
  standard: AccountingStandard,
  apiKey: string,
  modelName: string = 'gemini-3.5-flash-lite',
  chatHistory: ChatMessage[] = [],
  groundedContext?: GroundedReasoningContext,
  deterministicScenario?: AccountingScenarioState | null,
  existingProfiler?: RequestProfiler,
  imageAttachments: ChatImageAttachment[] = [],
  signal?: AbortSignal
): Promise<GeminiResponse> {
  if (imageAttachments.length > 0 && !supportsGeminiVision(modelName)) {
    throw new Error('The selected Gemini model cannot analyse images.');
  }
  const profiler = existingProfiler || new RequestProfiler(userInput, modelName);
  const imageEvidence = await extractImageEvidenceWithGemini(
    apiKey, modelName, imageAttachments, signal, profiler.usageObserver('image_extraction')
  );
  const imageEvidenceSummary = formatImageEvidenceForAccounting(imageEvidence);
  const tGround0 = Date.now();
  const context = groundedContext || await buildGroundedReasoningContext(userInput, currentScenario, undefined, apiKey, {
    signal, onLlmUsage: profiler.recordLlmUsage, hasImages: imageAttachments.length > 0,
    fetchOptions: signal ? { signal } : undefined
  });
  if (context.sourceMapFallbackTrace) profiler.recordOfficialSourceFallback(context.sourceMapFallbackTrace);
  const systemInstruction = formatGroundedSystemPrompt(context, standard);
  profiler.recordStage('grounding', Date.now() - tGround0);

  // Multi-turn conversational history for Gemini: Condense prior turns to eliminate prompt re-bloat
  type GeminiPart = { text: string } | { inlineData: { mimeType: string; data: string } };
  const contents: Array<{ role: 'user' | 'model'; parts: GeminiPart[] }> = [];

  for (const turn of condenseAccountingHistory(chatHistory, Boolean(context.evidenceQuality))) {
    const role = turn.role === 'user' ? 'user' : 'model';
    const textToSend = turn.content;
    if (contents.length > 0 && contents[contents.length - 1].role === role) {
      const part = contents[contents.length - 1].parts[0];
      if ('text' in part) part.text += `\n\n${textToSend}`;
    } else {
      contents.push({ role, parts: [{ text: textToSend }] });
    }
  }

  const activeScenarioSummary = formatAccountingHistory(currentScenario, Boolean(context.evidenceQuality)) +
    (currentScenario?.imageEvidence?.length ? `Previously extracted image evidence: ${formatImageEvidenceForAccounting(currentScenario.imageEvidence)}\n` : '');

  const currentTurnText = context.economicSources && context.classification.intent === 'TRANSACTION'
    ? JSON.stringify(context.economicSources.map((text, i) => ({ sourceId: i + 1, text })))
    : `${activeScenarioSummary}\n[USER QUERY / FOLLOW-UP]:\n${userInput}${imageAttachments.length ? `\n\n[EXTRACTED IMAGE EVIDENCE — NOT ACCOUNTING JUDGMENT]\n${imageEvidenceSummary}` : ''}`.trim();

  if (contents.length > 0) {
    if (contents[contents.length - 1].role === 'user') {
      const part = contents[contents.length - 1].parts[0];
      if ('text' in part) part.text = currentTurnText;
    } else {
      contents.push({ role: 'user', parts: [{ text: currentTurnText }] });
    }
  } else {
    contents.push({ role: 'user', parts: [{ text: currentTurnText }] });
  }

  // Optimize generationConfig:
  // For models with thinking support (gemini-2.5-flash / thinking models), set thinking budget
  // to prevent runaway chain-of-thought tokens on statutory and transactional queries.
  const generationConfig: any = {
    temperature: 0.1,
    responseMimeType: 'application/json'
  };

  if (modelName.includes('2.5') || modelName.includes('thinking')) {
    if (context.classification.intent === 'STATUTORY_ADVISORY') {
      generationConfig.thinkingConfig = { thinkingBudget: 0 };
    } else if (context.classification.intent === 'TRANSACTION') {
      generationConfig.thinkingConfig = { thinkingBudget: 512 };
    } else {
      generationConfig.thinkingConfig = { thinkingBudget: 1024 };
    }
  }

  const requestBody = {
    contents,
    systemInstruction: {
      parts: [{ text: systemInstruction }]
    },
    generationConfig
  };

  // 45-second AbortController timeout to guarantee reliable completion of complex statutory reasoning
  const timeoutMs = signal ? getRequestTimeoutMs(signal, 45000) : 45000;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener('abort', onExternalAbort, { once: true });

  const tReq0 = Date.now();
  let rawJsonText = '';
  let streamFailureStatus: number | undefined;
  let streamTokens: LlmUsage | undefined;
  let restTokens: LlmUsage | undefined;
  const updateStreamUsage = (metadata: unknown) => {
    const tokens = readLlmUsage('gemini', metadata);
    if (tokens) streamTokens = { ...streamTokens, ...tokens };
  };

  try {
    throwIfRequestAborted(signal);
    // Attempt streaming with Server-Sent Events (?alt=sse) to measure genuine Time to First Visible Response (TTFVR)
    const streamUrl = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:streamGenerateContent?alt=sse`;
    const streamRes = await fetchGemini(streamUrl, apiKey, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify(requestBody),
      signal: controller.signal
    }, timeoutMs);

    if (streamRes.ok && streamRes.body) {
      const reader = streamRes.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let isFirstChunk = true;

      const consumeEvent = (line: string) => {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) return;
        const data = trimmed.slice(5).trim();
        if (!data || data === '[DONE]') return;
        const chunk = JSON.parse(data);
        // Gemini can report a failure inside a successful HTTP stream.
        // Never pass a truncated journal to JSON repair in that case.
        if (chunk.error) {
          streamFailureStatus = Number(chunk.error.code) || 503;
          throw toSafeProviderError('Gemini API', streamFailureStatus);
        }
        for (const part of chunk.candidates?.[0]?.content?.parts ?? []) {
          if (!part.thought && part.text) rawJsonText += part.text;
        }
        updateStreamUsage(chunk.usageMetadata);
      };
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (isFirstChunk) {
          profiler.recordFirstVisibleResponse();
          isFirstChunk = false;
        }
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        lines.forEach(consumeEvent);
      }
      consumeEvent(buffer + decoder.decode());
    } else {
      streamFailureStatus = streamRes.status;
      throw toSafeProviderError('Gemini API', streamFailureStatus);
    }
  } catch (streamErr: any) {
    if (controller.signal.aborted || streamErr?.name === 'AbortError') {
      clearTimeout(timeoutId);
      profiler.recordStage('gemini_request', Date.now() - tReq0);
      profiler.recordTimeout();
      profiler.recordFallback();
      throw new Error(`Gemini request timed out after 45s. Reverting to deterministic accounting engine.`);
    }
    if (streamFailureStatus !== undefined && GEMINI_STREAM_NO_FALLBACK_STATUSES.has(streamFailureStatus)) {
      profiler.recordStage('gemini_request', Date.now() - tReq0);
      throw streamErr;
    }

    // Fallback to standard generateContent if streaming is unavailable
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`;
      const res = await fetchGemini(url, apiKey, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify(requestBody),
        signal: controller.signal
      }, timeoutMs);
      profiler.recordFirstVisibleResponse();

      if (!res.ok) {
        throw toSafeProviderError('Gemini API', res.status);
      }

      const data = await res.json();
      restTokens = readLlmUsage('gemini', data?.usageMetadata);
      rawJsonText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    } catch (stdErr: any) {
      clearTimeout(timeoutId);
      profiler.recordStage('gemini_request', Date.now() - tReq0);
      if (stdErr?.name === 'AbortError' || controller.signal.aborted) {
        profiler.recordTimeout();
        profiler.recordFallback();
        throw new Error(`Gemini request timed out after 45s. Reverting to deterministic accounting engine.`);
      }
      throw stdErr;
    }
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener('abort', onExternalAbort);
    const onUsage = profiler.usageObserver('accounting_response');
    emitLlmUsage(streamTokens, onUsage);
    emitLlmUsage(restTokens, onUsage);
    const tokens = restTokens ?? streamTokens;
    if (tokens) profiler.setTokenCounts(tokens.inputTokens ?? 0, tokens.outputTokens ?? 0, tokens.thinkingTokens);
  }

  profiler.recordStage('gemini_request', Date.now() - tReq0);

  if (!rawJsonText) {
    throw new Error('No content returned by Gemini');
  }

  const tPost0 = Date.now();
  const parsed = repairAndParseAIJson(rawJsonText);
  const result = postProcessAIResponse(parsed, currentScenario, userInput, context, deterministicScenario, standard);
  const functionalCurrency = deterministicScenario?.functionalCurrency || currentScenario?.functionalCurrency;
  const hasExistingJournal = Boolean(currentScenario?.committedDirectGroups?.length || deterministicScenario?.directGroups?.length);
  if (imageEvidence.length > 0) {
    result.scenarioState.imageEvidence = imageEvidence;
    result.scenarioState.evidence = [
      ...(result.scenarioState.evidence || []),
      ...flattenImageEvidence(imageEvidence)
    ];
    const extractedJournalGroups = buildJournalGroupsFromImageEvidence(imageEvidence);
    const extractedTransactionGroups = buildTransactionGroupsFromImageEvidence(imageEvidence);
    const extractedGroups = extractedJournalGroups.length > 0 ? extractedJournalGroups : extractedTransactionGroups;
    if (extractedGroups.length > 0) {
      const imageErrors = getGuardrailErrorViolations(extractedGroups, context.semanticUnderstanding, functionalCurrency);
      if (imageErrors.length > 0) {
        // Fail-closed: image-derived journals must not override deterministic output or clear committed groups
        result.messageText += `\n\n${buildGuardrailValidationMessage(imageErrors)}\n\nImage-derived journal was not applied because it failed accounting validation.`;
        result.scenarioState.isComplete = false;
        result.scenarioState.missingFields = [
          ...(result.scenarioState.missingFields || []),
          ...imageErrors.map((v) => ({
            fieldKey: `imageGuardrail-${v.code}`,
            fieldName: 'Image-derived journal validation',
            prompt: `${v.code}: ${v.message}`,
            whyNeeded: 'The screenshot-derived journal violates an accounting guardrail and cannot be posted automatically.'
          }))
        ];
      } else if (hasExistingJournal) {
        // Preserve deterministic/committed journals; do not clear committedDirectGroups
        result.messageText += `\n\n### Journal visible in screenshot\n\nA balanced journal was extracted from the screenshot, but the existing deterministic journal has been preserved. Review the image evidence before overriding it.`;
      } else {
        // No deterministic output available; merge validated image-derived groups
        result.scenarioState.directGroups = extractedGroups;
        result.messageText += `\n\n### Journal visible in screenshot\n\nThe extracted journal is balanced and has passed validation. It remains image-derived evidence and should be confirmed against the underlying transaction before posting.`;
      }
    }
  } else if (currentScenario?.imageEvidence?.length) {
    result.scenarioState.imageEvidence = currentScenario.imageEvidence;
    result.scenarioState.evidence = currentScenario.evidence;
  }
  const uncertainMaterialFields = getMaterialImageUncertainties(imageEvidence);
  if (uncertainMaterialFields.length > 0) {
    const fieldNames = [...new Set(uncertainMaterialFields.map((field) => field.field.replace(/([A-Z])/g, ' $1').toLowerCase()))];
    const prompt = `Please verify the screenshot ${fieldNames.join(', ')} before I prepare a definitive journal entry.`;
    result.scenarioState = {
      ...result.scenarioState,
      directGroups: [],
      projectedGroups: [],
      isComplete: false,
      missingFacts: [...new Set([...(result.scenarioState.missingFacts || []), ...fieldNames])],
      missingFields: [{
        fieldKey: 'imageVerification',
        fieldName: 'Screenshot amount or other material fact',
        prompt,
        whyNeeded: 'The image evidence is not sufficiently reliable for a balanced accounting entry.'
      }],
      uncertaintyDisclaimer: `Possible value detected from screenshot. ${prompt}`
    };
    result.messageText = `${result.messageText}\n\n### Screenshot verification required\n\n${prompt}`;
  }
  enforceAccountingResponseGuardrails(result, context.semanticUnderstanding, currentScenario, functionalCurrency);

  profiler.recordStage('assembly', Date.now() - tPost0);
  profiler.recordFirstVisibleResponse();

  if (!existingProfiler) profiler.logSummary();

  return result;
}
