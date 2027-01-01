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
import { detectObligationIdentity, extractObligationReference } from './obligationIdentity';
import { defaultTransactionUnderstandingService } from './transactionUnderstandingService';
import { isPrincipalRepayment, unresolvedPostingFacts, isPendingRentPayment, resolveBasicOwnerDrawingsFollowUp, resolveConfirmedRentExpense } from '../engine/basicTransactions';

export interface JournalValidationContext {
  rawQuery?: string;
  evidenceTexts?: string[];
  hasPriorContextAmount?: boolean;
  /** The active scenario when it is distinct from the last committed journal. */
  clarificationScenario?: AccountingScenarioState | null;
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

function needsBasicClarificationProof(
  prior: AccountingScenarioState | null | undefined,
  candidate: AccountingScenarioState
): boolean {
  return prior?.scenarioType === 'BASIC_BOOKKEEPING' && !prior.isComplete &&
    candidate.scenarioType === 'BASIC_BOOKKEEPING' && candidate.isComplete &&
    Boolean(prior.missingFields?.length);
}

function hasResolvedBasicClarification(
  prior: AccountingScenarioState | null | undefined,
  candidate: AccountingScenarioState,
  query: string
): boolean {
  if (!prior || (!needsBasicClarificationProof(prior, candidate) && !isPendingRentPayment(prior)) ||
      candidate.scenarioType !== 'BASIC_BOOKKEEPING' || candidate.authorityStatus !== 'DETERMINISTIC' ||
      !hasVerifiedPriorMonetaryFacts(prior) || startsNewAccountingScenario(query, prior)) {
    return false;
  }

  // Reconstruct the narrowly scoped engine reply. A prior amount is admissible
  // only if the completed journal matches the facts the resolver retained.
  const resolved = isPendingRentPayment(prior)
    ? resolveConfirmedRentExpense(query, prior)
    : resolveBasicOwnerDrawingsFollowUp(query, prior);
  if (!resolved?.isComplete || resolved.rawQuery !== candidate.rawQuery || resolved.amount !== candidate.amount ||
      resolved.functionalCurrency !== candidate.functionalCurrency || resolved.transactionCurrency !== candidate.transactionCurrency) return false;
  const groups = candidate.directGroups || [];
  const expectedGroups = resolved.directGroups || [];
  return groups.length > 0 && groups.length === expectedGroups.length &&
    groups.every((group, index) => {
      const expected = expectedGroups[index];
      return group.eventDate === expected.eventDate && group.lines.length === expected.lines.length &&
        group.lines.every((line, lineIndex) => {
          const expectedLine = expected.lines[lineIndex];
          return line.accountCode === expectedLine.accountCode && line.accountName === expectedLine.accountName &&
            line.debit === expectedLine.debit && line.credit === expectedLine.credit;
        });
    });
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
  const effectiveQuery = (rawQuery ?? candidate.rawQuery ?? '').trim();
  if (!effectiveQuery || startsNewAccountingScenario(effectiveQuery, prior)) return false;
  const obligation = detectObligationIdentity(effectiveQuery);
  if (obligation.declaresSeparateNewObligation) return false;
  const reference = extractObligationReference(effectiveQuery);
  if (reference && reference !== extractObligationReference(prior.rawQuery || '') &&
      !extractAccountingContext(prior).outstandingBalances.some(balance => balance.documentReference === reference)) {
    return false;
  }
  if (needsBasicClarificationProof(prior, candidate) || isPendingRentPayment(prior)) {
    return hasResolvedBasicClarification(prior, candidate, effectiveQuery);
  }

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

  // Shared verified image evidence linkage.
  const priorImageIds = new Set((prior.imageEvidence || []).map(img => img.imageId).filter(Boolean));
  if (priorImageIds.size > 0 && hasVerifiedImageMonetaryEvidence(prior)) {
    const sharesImage = (candidate.imageEvidence || []).some(img => Boolean(img.imageId && priorImageIds.has(img.imageId)));
    if (sharesImage) return true;
  }

  if (isJournalDisplayRequest(effectiveQuery)) return true;

  const relation = assessConversationRelation(effectiveQuery, prior, prior);
  if (relation !== 'RELATED') return false;

  const priorContext = extractAccountingContext(prior);
  const hasOpenBalance = priorContext.outstandingBalances.some(balance => balance.remainingAmount > 0);
  const isAmendmentRequest =
    Boolean(candidate.factAmendments?.length) ||
    resolveFactAmendment(effectiveQuery, prior).intent === 'FACT_AMENDMENT';

  // A settlement inquiry targeting a complete transaction that has zero open balance
  // (e.g. already paid in full) must not inherit prior monetary evidence as a settlement.
  const isSettlementInquiry = /\b(?:settle|settling|settlement|pay\s+off|clear(?:ing)?)\b/i.test(effectiveQuery);
  if (isSettlementInquiry && !isAmendmentRequest && prior.isComplete && !hasOpenBalance) {
    return false;
  }

  if (!prior.isComplete) {
    const hasDirectReference = /\b(?:this|that|the\s+(?:same|above|previous|prior|earlier|existing|said))\s+(?:expense|transaction|purchase|sale|invoice|bill|payment|fee|cost|charge|membership|amount|asset|equipment|item)\b/i.test(effectiveQuery);
    const suppliesPendingFact = Boolean(prior.missingFields?.length) &&
      /^(?:yes|no|cash|bank transfer|paynow|giro|cheque|credit|unpaid|paid|(?:by|via|in)\s+(?:bank transfer|paynow|giro|cheque|cash)|(?:sgd\s*|s\$\s*|\$\s*)?\d[\d,.]*(?:\s*(?:%|days?|months?|years?))?|(?:on\s+)?\d{1,2}[/-]\d{1,2}[/-]\d{4})[.!]?$/i.test(effectiveQuery);
    return Boolean(reference || isAmendmentRequest || hasDirectReference ||
      hasExplicitPriorFactReference(effectiveQuery, prior) || suppliesPendingFact);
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
      return hasOpenBalance;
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
  if (effectiveRawQuery && unresolvedPostingFacts(effectiveRawQuery)) return priorScenario;
  // Balance alone cannot distinguish a repayment from a drawdown.
  if (effectiveRawQuery && isPrincipalRepayment(effectiveRawQuery) && groups.length === 1) {
    const lines = groups[0].lines;
    if (!lines.some(line => line.category === 'LIABILITY' && line.debit > 0) ||
        !lines.some(line => line.category === 'ASSET' && line.credit > 0)) return priorScenario;
  }
  const sameTransactionPrior = !resetPrevious && hasSameTransactionPriorMonetaryEvidence(priorScenario, candidate, effectiveRawQuery);
  const hasImageEvidence = hasVerifiedImageMonetaryEvidence(candidate) ||
    (!resetPrevious && hasVerifiedImageMonetaryEvidence(priorScenario) && sameTransactionPrior);
  const hasPriorContextAmount = Boolean(
    validationContext?.hasPriorContextAmount ||
    sameTransactionPrior ||
    (!resetPrevious && hasResolvedBasicClarification(validationContext?.clarificationScenario, candidate, effectiveRawQuery))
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

// A revised proposal must never inherit an actual event, old calculation,
// foreign amount, or a committed balance from the previous response.
export function reviseProposedAmount(query: string, previous: AccountingScenarioState, standard: AccountingStandard): AccountingScenarioState | undefined {
  if (!previous.rawQuery || previous.committedDirectGroups?.length || previous.projectedGroups?.length ||
      previous.isHypothetical || previous.functionalCurrency !== 'SGD' ||
      (previous.transactionCurrency && previous.transactionCurrency !== 'SGD') ||
      previous.actualEvents?.length || previous.accountingEvents?.length || unresolvedPostingFacts(previous.rawQuery)) return;
  const extract = (text: string) => defaultTransactionUnderstandingService.extractExplicitMonetaryMentionsSync(text);
  const original = extract(previous.rawQuery);
  const replacement = extract(query);
  if (original.length !== 1 || replacement.length !== 1 || original[0].currency !== 'SGD' ||
      replacement[0].currency !== 'SGD' || replacement[0].valueCents <= 0) return;
  const {start,end,valueCents} = replacement[0];
  if (start < 0 || end <= start || !/^(?:correction(?: to the (?:previous|last) entry)?|actually|i meant)[,: ]+\s*(?:the )?(?:actual |corrected )?amount (?:is|was|should be)\s*$/i.test(query.slice(0,start)) ||
      !/^[.!]?(?:\s*(?:replace the (?:original|previous) amount and )?(?:show|display|give) (?:only )?the (?:corrected|updated|revised) (?:journal|entry|journal entry)[.!]?)?(?:\s*no (?:second|new|additional) transaction[.!]?)?$/i.test(query.slice(end))) return;
  const groups = getDisplayableUncommittedJournalGroups(previous,standard);
  const paymentDraft = previous.scenarioType === 'PAYMENT_DRAFT' && previous.isComplete &&
    previous.authorityStatus === 'CONDITIONAL' && groups[0]?.authorityStatus === 'CONDITIONAL';
  if (groups.length !== 1 || groups[0].lines.length !== 2 ||
      (!paymentDraft && groups[0].authorityStatus !== 'AI_PROPOSED') ||
      Math.round(groups[0].totalDebit * 100) !== original[0].valueCents ||
      groups[0].lines.some(line => line.foreignCurrency || line.foreignDebit || line.foreignCredit || line.exchangeRate)) return;
  const amount = valueCents / 100;
  const authorityStatus = paymentDraft ? 'CONDITIONAL' as const : 'AI_PROPOSED' as const;
  const title = paymentDraft ? 'Revised payment draft for review' : 'Revised proposal for review';
  const group = {
    id: groups[0].id, eventDate: groups[0].eventDate, title, summary: title, totalDebit: amount, totalCredit: amount,
    authorityStatus, isBalanced: true, citations: [], rationalePoints: [],
    lines: groups[0].lines.map(line => ({...line, debit: line.debit ? amount : 0, credit: line.credit ? amount : 0, lineExplanation: ''}))
  };
  if (!validateJournalGroups([group],{rawQuery:query}).isValid) return;
  return {
    rawQuery: query, scenarioType: paymentDraft ? 'PAYMENT_DRAFT' : 'UNIVERSAL', authorityStatus, transactionTitle:title,
    functionalCurrency:'SGD', transactionCurrency:'SGD', queryIntent:'TRANSACTION', amount, missingFields:[],
    directGroups:[group], isComplete:true,
    factAmendments:[{field:'amount',priorValue:groups[0].totalDebit,value:amount,evidence:query,
      confidence:1,source:'deterministic',timestamp:new Date().toISOString()}]
  };
}
