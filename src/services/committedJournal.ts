import type { AccountingScenarioState, AccountingStandard } from '../types/accounting';
import { calculateDoubleEntries } from '../engine/accountingEngine';
import { hasVerifiedNumericImageEvidence, validateJournalGroups } from '../verification/journalIntegrity';
import { classifyQuestion } from '../classification/questionClassifier';
import { isSingleMonthlySalaryAmendment, resolveFactAmendment } from './factAmendmentService';
import {
  assessConversationRelation,
  hasExplicitPriorFactReference,
  isJournalDisplayRequest,
  startsNewAccountingScenario
} from './conversationBoundary';
import { extractAccountingContext } from './conversationAccountingState';
import { defaultTransactionUnderstandingService } from './transactionUnderstandingService';

export interface JournalValidationContext {
  rawQuery?: string;
  evidenceTexts?: string[];
  hasPriorContextAmount?: boolean;
}

/** Returns true when a scenario carries verified positive numeric evidence from an attached image. */
export function hasVerifiedImageMonetaryEvidence(scenario?: AccountingScenarioState | null): boolean {
  if (!scenario) return false;
  return hasVerifiedNumericImageEvidence(scenario.imageEvidence, scenario.evidence);
}

function hasVerifiedPriorMonetaryFacts(scenario: AccountingScenarioState | null | undefined): boolean {
  if (!scenario) return false;
  if (typeof scenario.amount === 'number' && Number.isFinite(scenario.amount) && scenario.amount > 0) {
    return true;
  }
  const priorGroups = scenario.committedDirectGroups?.length
    ? scenario.committedDirectGroups
    : scenario.directGroups || [];
  if (
    priorGroups.some(group => typeof group.totalDebit === 'number' && Number.isFinite(group.totalDebit) && group.totalDebit > 0) &&
    validateJournalGroups(priorGroups).isValid
  ) {
    return true;
  }
  return hasVerifiedImageMonetaryEvidence(scenario);
}

function hasCumulativeGroupContinuation(
  prior: AccountingScenarioState,
  candidate: AccountingScenarioState
): boolean {
  const priorGroups = prior.committedDirectGroups?.length
    ? prior.committedDirectGroups
    : prior.directGroups || [];
  const candidateGroups = candidate.directGroups || [];
  if (priorGroups.length === 0 || candidateGroups.length <= priorGroups.length) return false;
  const candidateIds = new Set(candidateGroups.map(g => g.id).filter(Boolean));
  return priorGroups.every(g => Boolean(g.id && candidateIds.has(g.id)));
}

/**
 * Returns true only when `prior` exists, carries verified monetary facts,
 * and `candidate` is explicitly linked to or semantically continues the same
 * transaction rather than merely sharing a `scenarioType`.
 */
export function hasSameTransactionPriorMonetaryEvidence(
  prior: AccountingScenarioState | null | undefined,
  candidate: AccountingScenarioState,
  rawQuery?: string
): boolean {
  if (!prior || !hasVerifiedPriorMonetaryFacts(prior)) return false;

  // Conflicting explicit transactionIds are strictly separate transactions.
  if (prior.transactionId && candidate.transactionId) {
    return prior.transactionId === candidate.transactionId;
  }

  // Explicit targetTransactionId linkage from candidate groups to prior groups/transaction.
  const priorTxIds = new Set<string>();
  if (prior.transactionId) priorTxIds.add(prior.transactionId);
  for (const grp of [...(prior.committedDirectGroups || []), ...(prior.directGroups || [])]) {
    if (grp.transactionId) priorTxIds.add(grp.transactionId);
  }
  if (priorTxIds.size > 0) {
    const candidateTargetsPrior = (candidate.directGroups || []).some(
      grp => Boolean(grp.targetTransactionId && priorTxIds.has(grp.targetTransactionId))
    );
    if (candidateTargetsPrior) return true;
  }

  const effectiveQuery = (rawQuery ?? candidate.rawQuery ?? '').trim();
  if (effectiveQuery && startsNewAccountingScenario(effectiveQuery, prior)) return false;

  // Shared verified image evidence linkage.
  const priorImageIds = new Set((prior.imageEvidence || []).map(img => img.imageId).filter(Boolean));
  if (priorImageIds.size > 0 && hasVerifiedImageMonetaryEvidence(prior)) {
    const sharesImage = (candidate.imageEvidence || []).some(img => Boolean(img.imageId && priorImageIds.has(img.imageId)));
    if (sharesImage) return true;
  }

  if (!effectiveQuery) return false;
  if (isJournalDisplayRequest(effectiveQuery)) return true;

  const relation = assessConversationRelation(effectiveQuery, prior, prior);
  if (relation !== 'RELATED') return false;

  // 1. Completing a pending incomplete transaction via clarification reply.
  // Do not let an unrelated standalone "prepare the journal entry for <new subject>" or
  // "What are the journal entries for <new subject>?" request inherit an incomplete
  // prior scenario's monetary amount without referencing the prior transaction.
  const declaresSeparateSubject = /\b(?:separate|new|different|another|unrelated|other)\s+(?:[a-z]+\s+){0,2}(?:expense|transaction|purchase|sale|invoice|bill|payment|fee|cost|charge|membership|entry|asset|equipment|item|subscription|service)\b/i.test(effectiveQuery);
  const priorLower = (prior.rawQuery || '').toLowerCase();
  const SUBJECT_MODIFIER_STOPWORDS = new Set([
    'this', 'that', 'these', 'those', 'same', 'above', 'prior', 'previous', 'earlier',
    'existing', 'said', 'the', 'our', 'my', 'your', 'their', 'his', 'her', 'its',
    'new', 'separate', 'different', 'another', 'other', 'unrelated', 'monthly', 'annual',
    'yearly', 'weekly', 'daily', 'total', 'full', 'paid', 'unpaid', 'cash', 'bank',
    'outstanding', 'remaining', 'current', 'initial', 'final', 'business', 'company',
    'journal', 'accounting', 'double', 'entry', 'entries'
  ]);
  const subjectModMatches = [...effectiveQuery.matchAll(/\b([a-z]{4,})\s+(?:space\s+)?(?:membership|expense|fee|fees|cost|charge|subscription|service|purchase|sale|invoice|bill|rent|asset|equipment|item)\b/gi)];
  const introducesUnmatchedSubjectModifier = subjectModMatches.some(m => {
    const mod = m[1].toLowerCase();
    if (SUBJECT_MODIFIER_STOPWORDS.has(mod)) return false;
    const stem = mod.endsWith('s') && mod.length > 4 ? mod.slice(0, -1) : mod;
    return !priorLower.includes(stem);
  });
  const hasDemonstrativePriorReference =
    !declaresSeparateSubject &&
    !introducesUnmatchedSubjectModifier &&
    /\b(?:this|that|the\s+(?:same|above|previous|prior|earlier|existing|said))\s+(?:expense|transaction|purchase|sale|invoice|bill|payment|fee|cost|charge|membership|entry|amount|asset|equipment|item)\b/i.test(effectiveQuery);
  if (!prior.isComplete && ((prior.missingFields?.length ?? 0) > 0 || (prior.scenarioType === 'UNRECOGNIZED' && hasDemonstrativePriorReference))) {
    const standaloneNewJournalRequest =
      (/\b(?:prepare|record|post|book|pass|create|make|give\s+me|show\s+me)\s+(?:the\s+|a\s+)?(?:(?:double[- ]entry\s+)?(?:journal|accounting)\s+entr(?:y|ies)|double[- ]entr(?:y|ies)|journal|entr(?:y|ies))\s+for\b/i.test(effectiveQuery) ||
        /\b(?:what(?:'s|’s|\s+are|\s+is)?\s+(?:the\s+|a\s+)?(?:(?:double[- ]entry\s+)?(?:journal|accounting)\s+)?entr(?:y|ies)(?:\s+(?:should|do|would|can|to)\s+(?:i|we|you)\s+(?:book|record|post|prepare|make|pass))?\s+for|how\s+(?:do|should|would|can)\s+(?:i|we|you)\s+(?:record|book|post|journalis[ez]|journaliz[ez]|account\s+for))\b/i.test(effectiveQuery) ||
        /\bhow\s+(?:should|do|would|can|to)\s+[^?]{1,70}\b(?:be\s+)?(?:record(?:ed)?|book(?:ed)?|post(?:ed)?|journalis(?:e|ed)|journaliz(?:e|ed)|account(?:ed)?\s+for)\b/i.test(effectiveQuery)) &&
      (declaresSeparateSubject || introducesUnmatchedSubjectModifier || (
        !hasDemonstrativePriorReference &&
        !/\b(?:this|that|it|same|above|previous|prior|earlier|existing|said)\b/i.test(effectiveQuery) &&
        !hasExplicitPriorFactReference(effectiveQuery, prior) &&
        !(prior.scenarioType && prior.scenarioType !== 'UNRECOGNIZED' && candidate.scenarioType === prior.scenarioType)
      ));
    if (!standaloneNewJournalRequest) {
      return true;
    }
  }

  const priorContext = extractAccountingContext(prior);
  const isAmendmentRequest =
    Boolean(candidate.factAmendments?.length) ||
    resolveFactAmendment(effectiveQuery, prior).intent === 'FACT_AMENDMENT';

  // A settlement inquiry targeting a complete transaction that has zero open balance
  // (e.g. already paid in full) must not inherit prior monetary evidence as a settlement.
  const isSettlementInquiry = /\b(?:settle|settling|settlement|pay\s+off|clear(?:ing)?)\b/i.test(effectiveQuery);
  if (isSettlementInquiry && !isAmendmentRequest && prior.isComplete && priorContext.outstandingBalances.length === 0) {
    return false;
  }

  // 2. Fact amendment or explicit reference to the prior transaction's facts.
  if (
    isAmendmentRequest ||
    hasExplicitPriorFactReference(effectiveQuery, prior)
  ) {
    return true;
  }

  // 3. Semantic follow-up (settlement, partial settlement, hypothetical branch, reclassification).
  const isSupportedFollowUp = (analysis?: { isFollowUp?: boolean; eventType?: string }): boolean => {
    if (!analysis?.isFollowUp) return false;
    if (analysis.eventType === 'settlement' || analysis.eventType === 'partial_settlement') {
      return priorContext.outstandingBalances.length > 0;
    }
    return true;
  };
  if (isSupportedFollowUp(candidate.semanticUnderstanding?.followUpAnalysis)) {
    return true;
  }
  const semanticFollowUp = defaultTransactionUnderstandingService.understandTransactionSync(
    effectiveQuery,
    prior.functionalCurrency || 'SGD',
    'SG',
    priorContext
  );
  if (isSupportedFollowUp(semanticFollowUp.followUpAnalysis)) {
    return true;
  }

  // 4. Cumulative event continuation (e.g. subsequent settlement appended to prior purchase groups).
  if (hasCumulativeGroupContinuation(prior, candidate)) {
    return true;
  }

  // 5. Payroll resignation/proration follow-up modifying the established employee's payroll.
  if (
    prior.scenarioType === 'PAYROLL_CPF_SALARY' &&
    candidate.scenarioType === 'PAYROLL_CPF_SALARY' &&
    /\b(?:resign(?:ed|ation)?|pro[ -]?rat(?:e|ed|ion)|last\s+day|incomplete\s+month)\b/i.test(effectiveQuery)
  ) {
    return true;
  }

  // 6. Explicit attribute modification targeting the established transaction (without starting a new one).
  if (/\b(?:change|update|adjust|revise|amend|modify|switch)\s+(?:the|his|her|their|our|this|that)\b/i.test(effectiveQuery)) {
    return true;
  }

  return false;
}

/** Keep the last complete, balanced journal available while an advisory answer is displayed. */
export function updateCommittedJournalScenario(
  previous: AccountingScenarioState | null,
  candidate: AccountingScenarioState | null,
  standard: AccountingStandard,
  resetPrevious = false,
  validationContext?: JournalValidationContext
): AccountingScenarioState | null {
  const priorScenario = resetPrevious ? null : previous;
  const hasCompleteJournal = Boolean(
    candidate &&
    !candidate.isHypothetical &&
    (candidate.isComplete || (candidate.hasCompleteDeterministicJournal && !(candidate.missingFields?.length)))
  );
  if (!candidate || !hasCompleteJournal) return priorScenario;

  const outputGroups = calculateDoubleEntries(candidate, standard).groups;
  if (candidate.directGroups?.some(group => group.isHypothetical) ||
      candidate.projectedGroups?.some(group => group.isHypothetical) ||
      outputGroups.some(group => group.isHypothetical || group.authorityStatus !== 'DETERMINISTIC')) return priorScenario;

  const groups = outputGroups;
  const effectiveRawQuery = validationContext?.rawQuery ?? candidate.rawQuery;
  const sameTransactionPrior = !resetPrevious && hasSameTransactionPriorMonetaryEvidence(priorScenario, candidate, effectiveRawQuery);
  const hasImageEvidence = hasVerifiedImageMonetaryEvidence(candidate) ||
    (!resetPrevious && hasVerifiedImageMonetaryEvidence(priorScenario) && sameTransactionPrior);
  const hasPriorContextAmount = Boolean(
    validationContext?.hasPriorContextAmount ||
    sameTransactionPrior
  );
  const allowContextEvidenceTexts = !resetPrevious && (!priorScenario || sameTransactionPrior);
  const integrity = validateJournalGroups(groups, {
    rawQuery: effectiveRawQuery,
    hasPriorContextAmount,
    hasImageEvidence,
    evidenceTexts: allowContextEvidenceTexts ? validationContext?.evidenceTexts : undefined
  });
  if (groups.length === 0 || !integrity.isValid) return priorScenario;
  return {
    ...candidate,
    hasCompleteDeterministicJournal: candidate.hasCompleteDeterministicJournal,
    directGroups: groups,
    committedDirectGroups: groups,
    ...(candidate.hasCompleteDeterministicJournal
      ? {
          actualEvents: candidate.actualEvents,
          accountingEvents: candidate.accountingEvents
        }
      : {}),
    projectedGroups: undefined,
    isHypothetical: false
  };
}

/** Returns a valid current proposal when no transaction facts remain unresolved. */
export function getDisplayableUncommittedJournalGroups(
  candidate: AccountingScenarioState | null,
  standard: AccountingStandard,
  validationContext?: JournalValidationContext,
  priorScenario?: AccountingScenarioState | null
) {
  if (!candidate || candidate.isHypothetical || candidate.missingFacts?.length || candidate.missingFields?.length) return [];
  const groups = calculateDoubleEntries(candidate, standard).groups;
  const effectiveRawQuery = validationContext?.rawQuery ?? candidate.rawQuery;
  const sameTransactionPrior = Boolean(priorScenario && hasSameTransactionPriorMonetaryEvidence(priorScenario, candidate, effectiveRawQuery));
  const hasImageEvidence = hasVerifiedImageMonetaryEvidence(candidate) ||
    (hasVerifiedImageMonetaryEvidence(priorScenario) && sameTransactionPrior);
  const hasPriorContextAmount = Boolean(validationContext?.hasPriorContextAmount || sameTransactionPrior);
  const allowContextEvidenceTexts = !priorScenario || sameTransactionPrior;
  const integrity = validateJournalGroups(groups, {
    rawQuery: effectiveRawQuery,
    hasPriorContextAmount,
    hasImageEvidence,
    evidenceTexts: allowContextEvidenceTexts ? validationContext?.evidenceTexts : undefined
  });
  if (groups.length === 0 || groups.some(group => group.isHypothetical) || !integrity.isValid) return [];
  return groups.some(group => group.authorityStatus === 'AI_PROPOSED' || group.authorityStatus === 'CONDITIONAL') ? groups : [];
}

/** Select prior accounting context only for an accounting operation that needs it. */
export function selectAccountingScenarioForRequest(
  query: string,
  activeScenario: AccountingScenarioState | null,
  committedScenario: AccountingScenarioState | null,
  separateAnalysis = false
): AccountingScenarioState | null {
  if (separateAnalysis) return null;
  if (isJournalDisplayRequest(query)) return committedScenario;
  if (!committedScenario) return activeScenario;

  const classification = classifyQuestion(query);
  const explicitJournalRequest = classification.journalEntryRequired;
  const amendments = resolveFactAmendment(query, committedScenario).amendments || [];
  const isNarrowPayrollSalaryAmendment = committedScenario.scenarioType === 'PAYROLL_CPF_SALARY' &&
    amendments.length === 1 && amendments[0].field === 'monthlySalary' && isSingleMonthlySalaryAmendment(query);
  if (isNarrowPayrollSalaryAmendment) return committedScenario;
  const requestsSupportedAmendment = committedScenario.scenarioType !== 'PAYROLL_CPF_SALARY' &&
    Boolean(amendments.length) &&
    (!classification.taxAnalysisRequired && !classification.regulatoryAnalysisRequired);
  if (!explicitJournalRequest && !requestsSupportedAmendment) return activeScenario;

  const activeGroups = activeScenario?.committedDirectGroups?.length
    ? activeScenario.committedDirectGroups
    : activeScenario?.directGroups || [];
  const hasRetainedCommittedSnapshot = Boolean(activeScenario?.committedDirectGroups?.length);
  const activeHasActualJournal = activeScenario && !activeScenario.isHypothetical &&
    (hasRetainedCommittedSnapshot || activeScenario.isComplete) &&
    activeGroups.length > 0 && activeGroups.every(group =>
      group.authorityStatus === 'DETERMINISTIC' && !group.isHypothetical
    ) && validateJournalGroups(activeGroups).isValid;
  return activeHasActualJournal ? activeScenario : committedScenario;
}
