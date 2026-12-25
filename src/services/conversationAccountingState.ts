import { isReceivableAccount } from '../engine/accountRoles';
import type { AccountingScenarioState, JournalEntryGroup, JournalLine } from '../types/accounting';
import type {
  AccountingEvent,
  AccountingEventType,
  AccountingDelta,
  ConversationAccountingContext,
  FollowUpEventAnalysis,
  OutstandingAccountBalance,
  TargetResolutionResult,
  CandidateScore,
  TargetResolutionCriteria,
  OwnershipContext,
  TransactionNatureType,
  InstrumentType,
  EquityMeasurementBasis,
  UnderlyingTransactionState
} from '../types/conversationState';
import { formatSingaporeDate } from '../utils/dateUtils';
import { isMeasurementBasisApplicable } from '../engine/projectionBuilder';
import { extractObligationReference } from './obligationIdentity';

export type { TargetResolutionCriteria, EquityMeasurementBasis, UnderlyingTransactionState };

/**
 * Deterministically generates a standardized unique balance key.
 * Format: `${accountCode || normalize(accountName)}_${counterpartyRole || 'none'}_${transactionId || 'default'}`
 */
export function generateBalanceKey(
  accountCode?: string,
  accountName?: string,
  counterpartyRole?: string,
  transactionId?: string
): string {
  const codeOrName = (accountCode && accountCode.trim())
    ? accountCode.trim().toLowerCase()
    : (accountName || 'unknown').trim().toLowerCase().replace(/[^a-z0-9]/g, '_');
  const role = (counterpartyRole && counterpartyRole.trim()) ? counterpartyRole.trim().toLowerCase() : 'none';
  const tx = (transactionId && transactionId.trim()) ? transactionId.trim().toLowerCase() : 'default';
  return `${codeOrName}_${role}_${tx}`;
}

/**
 * Replays an immutable sequence of accounting events to derive deterministic account balances
 * and cumulative recognized equity.
 */
export function deriveAccountingStateFromEvents(
  events: AccountingEvent[],
  functionalCurrency: string = 'SGD'
): {
  outstandingBalances: OutstandingAccountBalance[];
  recognizedEquityTotal: number;
} {
  const balancesMap = new Map<string, OutstandingAccountBalance>();
  let recognizedEquityCents = 0;

  for (const ev of events) {
    const lines = ev.journalLines || [];
    const eventCurrency = ev.currency || functionalCurrency;
    const documentReference = typeof ev.metadata?.documentReference === 'string' ? ev.metadata.documentReference : undefined;

    // Process journal lines for initial transactions and recognitions
    for (const line of lines) {
      const nameLower = line.accountName.toLowerCase();

      // 1. Detect Outstanding Receivables (Asset debit)
      if (
        line.category === 'ASSET' &&
        line.debit > 0 &&
        isReceivableAccount(line.accountName)
      ) {
        const role = nameLower.includes('shareholder') ? 'shareholder' :
                     nameLower.includes('director') ? 'director' :
                     (nameLower.includes('customer') || nameLower.includes('trade receivable')) ? 'customer' : 'other';
        const txId = ev.transactionId || ev.id || 'default';
        const key = generateBalanceKey(line.accountCode, line.accountName, role, txId);
        const debitCents = Math.round(line.debit * 100);

        if (!balancesMap.has(key)) {
          balancesMap.set(key, {
            balanceKey: key,
            accountCode: line.accountCode,
            accountName: line.accountName,
            category: 'ASSET',
            nature: 'RECEIVABLE',
            counterpartyRole: role,
            transactionId: txId,
            documentReference,
            originalAmount: debitCents / 100,
            settledAmount: 0,
            remainingAmount: debitCents / 100,
            currency: eventCurrency
          });
        } else {
          const existing = balancesMap.get(key)!;
          existing.originalAmount = (Math.round(existing.originalAmount * 100) + debitCents) / 100;
          existing.remainingAmount = (Math.round(existing.remainingAmount * 100) + debitCents) / 100;
        }
      }

      // 2. Detect Outstanding Payables (Liability credit)
      if (
        line.category === 'LIABILITY' &&
        line.credit > 0 &&
        (nameLower.includes('due to') ||
         nameLower.includes('payable') ||
         nameLower.includes('creditor') ||
         nameLower.includes('liability'))
      ) {
        const role = nameLower.includes('shareholder') ? 'shareholder' :
                     nameLower.includes('director') ? 'director' :
                     (nameLower.includes('supplier') || nameLower.includes('trade payable')) ? 'supplier' : 'other';
        const txId = ev.transactionId || ev.id || 'default';
        const key = generateBalanceKey(line.accountCode, line.accountName, role, txId);
        const creditCents = Math.round(line.credit * 100);

        if (!balancesMap.has(key)) {
          balancesMap.set(key, {
            balanceKey: key,
            accountCode: line.accountCode,
            accountName: line.accountName,
            category: 'LIABILITY',
            nature: 'PAYABLE',
            counterpartyRole: role,
            transactionId: txId,
            documentReference,
            originalAmount: creditCents / 100,
            settledAmount: 0,
            remainingAmount: creditCents / 100,
            currency: eventCurrency
          });
        } else {
          const existing = balancesMap.get(key)!;
          existing.originalAmount = (Math.round(existing.originalAmount * 100) + creditCents) / 100;
          existing.remainingAmount = (Math.round(existing.remainingAmount * 100) + creditCents) / 100;
        }
      }

      // 3. Track Recognized Equity (Credit to Share Capital)
      if (line.category === 'EQUITY' && line.credit > 0 && nameLower.includes('share capital')) {
        recognizedEquityCents += Math.round(line.credit * 100);
      }
    }

    // Process settlements
    if (ev.type === 'settlement' || ev.type === 'partial_settlement') {
      let targetBal: OutstandingAccountBalance | undefined;
      // Match by explicit targetBalanceKey
      if (ev.targetBalanceKey && balancesMap.has(ev.targetBalanceKey)) {
        targetBal = balancesMap.get(ev.targetBalanceKey);
      }
      // Match by authoritative targetTransactionId
      else if (ev.targetTransactionId) {
        for (const b of balancesMap.values()) {
          if (b.transactionId === ev.targetTransactionId) {
            targetBal = b;
            break;
          }
        }
      }

      if (targetBal) {
        const settleCents = BigInt(Math.round((ev.amount ?? 0) * 100));
        const remCents = BigInt(Math.round(targetBal.remainingAmount * 100));
        const effectiveCents = settleCents < remCents ? settleCents : remCents;
        const nextSettledCents = BigInt(Math.round(targetBal.settledAmount * 100)) + (effectiveCents > 0n ? effectiveCents : 0n);
        const nextRemCents = remCents - (effectiveCents > 0n ? effectiveCents : 0n);
        targetBal.settledAmount = Number(nextSettledCents) / 100;
        targetBal.remainingAmount = Number(nextRemCents > 0n ? nextRemCents : 0n) / 100;
      }
    }
  }

  return {
    outstandingBalances: Array.from(balancesMap.values()),
    recognizedEquityTotal: recognizedEquityCents / 100
  };
}

/**
 * Resolves the target outstanding account balance using multi-factor scoring
 * and explicit ambiguity detection.
 */
export function resolveSettlementTarget(
  context: ConversationAccountingContext,
  criteria: TargetResolutionCriteria
): TargetResolutionResult {
  if (!context.outstandingBalances || context.outstandingBalances.length === 0) {
    return {
      resolutionStatus: 'NOT_FOUND',
      confidence: 0,
      margin: 0,
      candidateScores: [],
      reason: 'No outstanding balances recorded in context'
    };
  }

  const candidateScores: Array<CandidateScore & { hasExplicitLinkage: boolean }> = [];

  for (const b of context.outstandingBalances) {
    if (criteria.transactionId && b.transactionId?.toLowerCase().trim() !== criteria.transactionId.toLowerCase().trim()) continue;
    if (criteria.documentReference && b.documentReference?.toUpperCase() !== criteria.documentReference.toUpperCase()) continue;
    if (criteria.currency && b.currency.toUpperCase() !== criteria.currency.toUpperCase()) continue;
    if (b.remainingAmount <= 0) continue;
    // Conflicting payment direction (RECEIVABLE/ASSET vs PAYABLE/LIABILITY) is a hard disqualifier.
    const rawNature = String(b.nature || '').toUpperCase();
    const effectiveNature: 'RECEIVABLE' | 'PAYABLE' | undefined =
      (rawNature === 'RECEIVABLE' || rawNature === 'ASSET' || (!rawNature && b.category === 'ASSET'))
        ? 'RECEIVABLE'
        : (rawNature === 'PAYABLE' || rawNature === 'LIABILITY' || (!rawNature && b.category === 'LIABILITY'))
          ? 'PAYABLE'
          : undefined;
    if (criteria.nature && effectiveNature && criteria.nature !== effectiveNature) continue;
    let score = 0;
    let hasExplicitLinkage = Boolean(criteria.documentReference);
    const rationales: string[] = [];

    // 0. Authoritative Transaction ID match
    if (criteria.transactionId) {
      const critTx = criteria.transactionId.toLowerCase().trim();
      const balTx = (b.transactionId || '').toLowerCase().trim();
      if (critTx === balTx) {
        score += 15;
        hasExplicitLinkage = true;
        rationales.push(`Authoritative transaction ID match [${critTx}] (+15)`);
      } else if (balTx && balTx !== 'default') {
        score -= 20;
        rationales.push(`Conflicting transaction ID [${critTx} vs ${balTx}] (-20)`);
      }
    }

    // 1. Account Name match
    if (criteria.accountName) {
      const critName = criteria.accountName.toLowerCase().trim();
      const balName = b.accountName.toLowerCase().trim();
      if (critName === balName) {
        score += 10;
        hasExplicitLinkage = true;
        rationales.push('Exact account name match (+10)');
      } else if (balName.includes(critName) || critName.includes(balName)) {
        score += 6;
        hasExplicitLinkage = true;
        rationales.push('Partial account name match (+6)');
      }
    }

    // 2. Counterparty Role match
    if (criteria.counterpartyRole) {
      const critRole = criteria.counterpartyRole.toLowerCase().trim();
      const balRole = (b.counterpartyRole || '').toLowerCase().trim();
      if (critRole === balRole) {
        score += 8;
        hasExplicitLinkage = true;
        rationales.push(`Counterparty role match [${critRole}] (+8)`);
      } else if (balRole && critRole && balRole !== 'none' && critRole !== 'none') {
        score -= 8;
        rationales.push(`Conflicting counterparty role [${critRole} vs ${balRole}] (-8)`);
      }
    }

    // 3. Nature match (RECEIVABLE vs PAYABLE)
    if (criteria.nature && effectiveNature) {
      if (criteria.nature === effectiveNature) {
        score += 5;
        rationales.push(`Account nature match [${b.nature}] (+5)`);
      }
    }

    // 4. Query tokens hints (meaningful tokens >= 4 chars only, excluding generic prepositions/noise)
    if (criteria.queryTokens && criteria.queryTokens.length > 0) {
      for (const token of criteria.queryTokens) {
        const t = token.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (t.length < 4 || ['from', 'with', 'into', 'that', 'this', 'paid', 'bank', 'cash', 'transfer'].includes(t)) continue;
        if (b.accountName.toLowerCase().includes(t)) {
          score += 3;
          hasExplicitLinkage = true;
          rationales.push(`Account name contains query token "${t}" (+3)`);
        }
        if (b.counterpartyRole && b.counterpartyRole.toLowerCase().includes(t)) {
          score += 4;
          hasExplicitLinkage = true;
          rationales.push(`Counterparty role matches query token "${t}" (+4)`);
        }
      }
    }

    // 5. Viability: Remaining balance > 0
    if (b.remainingAmount > 0) {
      score += 2;
      rationales.push('Account has positive outstanding balance (+2)');
    }

    // 6. Amount match (exact amount match to remaining balance)
    if (criteria.amount && criteria.amount > 0 && Math.abs(b.remainingAmount - criteria.amount) < 0.01) {
      score += 3;
      rationales.push(`Settlement amount matches exact outstanding balance (${criteria.amount}) (+3)`);
    }

    candidateScores.push({
      balanceKey: b.balanceKey,
      accountName: b.accountName,
      transactionId: b.transactionId,
      score,
      rationale: rationales.join('; '),
      hasExplicitLinkage
    });
  }

  // Sort descending by score
  candidateScores.sort((a, b) => b.score - a.score);

  const topCandidateScore = candidateScores[0];
  if (!topCandidateScore || topCandidateScore.score <= 0) {
    return {
      resolutionStatus: 'NOT_FOUND',
      confidence: 0,
      margin: 0,
      candidateScores,
      reason: 'No candidate balance matched with a positive score'
    };
  }

  const topBalance = context.outstandingBalances.find(b => b.balanceKey === topCandidateScore.balanceKey);

  // If single candidate
  if (candidateScores.length === 1) {
    // Matching payment direction (+5) and positive remaining balance (+2) alone is NEVER
    // sufficient to settle an open item — require explicit linkage evidence.
    const hasSpecificLinkage = topCandidateScore.hasExplicitLinkage;
    const confidence = Math.min(1.0, topCandidateScore.score / 15);
    return {
      targetBalance: hasSpecificLinkage ? topBalance : undefined,
      resolutionStatus: hasSpecificLinkage && confidence >= 0.25 ? 'RESOLVED' : 'NOT_FOUND',
      confidence: hasSpecificLinkage ? Math.round(confidence * 100) / 100 : 0,
      margin: topCandidateScore.score,
      candidateScores,
      reason: hasSpecificLinkage
        ? `Single candidate matched with score ${topCandidateScore.score}`
        : `Insufficient linkage: matched direction/viability only without specific item reference (score ${topCandidateScore.score})`
    };
  }

  // If multiple candidates
  const secondCandidateScore = candidateScores[1];
  const margin = Math.round((topCandidateScore.score - secondCandidateScore.score) * 100) / 100;
  const confidence = Math.min(1.0, Math.max(0, topCandidateScore.score / 20));

  if (margin < 2.0) {
    return {
      resolutionStatus: 'AMBIGUOUS',
      confidence: Math.round(confidence * 100) / 100,
      margin,
      candidateScores,
      reason: `Ambiguous match: top candidate (${topCandidateScore.accountName}, score ${topCandidateScore.score}) and second candidate (${secondCandidateScore.accountName}, score ${secondCandidateScore.score}) have margin of ${margin} (< 2.0)`
    };
  }
  if (!topCandidateScore.hasExplicitLinkage) {
    return {
      resolutionStatus: 'NOT_FOUND',
      confidence: 0,
      margin,
      candidateScores,
      reason: 'No specific item reference supports the highest-ranked balance'
    };
  }

  return {
    targetBalance: topBalance,
    resolutionStatus: 'RESOLVED',
    confidence: Math.round(confidence * 100) / 100,
    margin,
    candidateScores,
    reason: `Resolved decisively with margin ${margin}`
  };
}

/** Preserve explicit committed snapshots and legacy entries without proposal markers. */
export function getCommittedAccountingGroups(scenario?: AccountingScenarioState | null): JournalEntryGroup[] {
  if (scenario?.committedDirectGroups?.length) return [...scenario.committedDirectGroups];
  return scenario?.directGroups?.filter(group => !group.isHypothetical &&
    group.authorityStatus !== 'AI_PROPOSED' && group.authorityStatus !== 'CONDITIONAL') ?? [];
}

/** Derives structured conversation accounting context from the active scenario state and history. */
export function extractAccountingContext(
  currentScenario?: AccountingScenarioState | null,
  _chatHistory?: any[]
): ConversationAccountingContext {
  const priorJournals = getCommittedAccountingGroups(currentScenario);

  // Determine base actual events (source of truth - strictly committed history)
  let actualEvents: AccountingEvent[] = [];
  if (currentScenario?.actualEvents && currentScenario.actualEvents.length > 0) {
    actualEvents = currentScenario.actualEvents.filter(e => !e.isHypothetical);
  } else if (priorJournals.length > 0) {
    const recognitions = priorJournals.filter(group => !group.targetTransactionId &&
      !/\bsettle(?:ment|d)?\b/i.test(group.title));
    const legacyDocumentReference = recognitions.length === 1
      ? extractObligationReference(currentScenario?.rawQuery || '')
      : undefined;
    actualEvents = priorJournals.map((grp, idx) => {
      const documentReference = grp.documentReference ?? (grp === recognitions[0] ? legacyDocumentReference : undefined);
      return {
        id: grp.id || `evt-init-${idx + 1}`,
        transactionId: grp.transactionId || grp.id || `tx-init-${idx + 1}`,
        targetTransactionId: grp.targetTransactionId,
        type: (Boolean(grp.targetTransactionId) || (grp.title && grp.title.toLowerCase().includes('settle'))) ? 'settlement' : 'initial_transaction',
        description: grp.title || 'Initial transaction',
        amount: grp.totalDebit,
        currency: currentScenario?.transactionCurrency || currentScenario?.functionalCurrency || 'SGD',
        affectedAccounts: grp.lines.map(l => l.accountName),
        journalLines: grp.lines,
        ...(documentReference ? { metadata: { documentReference } } : {}),
        isHypothetical: false,
        timestamp: grp.eventDate,
        eventDate: grp.eventDate
      };
    });
  }

  // Replay actual events to derive deterministic balances and equity
  const derived = deriveAccountingStateFromEvents(
    actualEvents,
    currentScenario?.transactionCurrency || currentScenario?.functionalCurrency || 'SGD'
  );

  const outstandingBalances: OutstandingAccountBalance[] = [...derived.outstandingBalances];
  const recognizedEquityTotal = derived.recognizedEquityTotal;

  // Determine ownership context from prior scenario structured state
  let ownershipContext: OwnershipContext = 'unknown';
  if (currentScenario?.ownershipContext && currentScenario.ownershipContext !== 'unknown') {
    ownershipContext = currentScenario.ownershipContext;
  } else if (currentScenario?.semanticUnderstanding?.ownershipContext && currentScenario.semanticUnderstanding.ownershipContext !== 'unknown') {
    ownershipContext = currentScenario.semanticUnderstanding.ownershipContext;
  } else if (recognizedEquityTotal > 0) {
    ownershipContext = 'own_equity';
  } else if (currentScenario?.scenarioType === 'EQUITY_INVESTMENT_FX') {
    ownershipContext = 'external_investment';
  } else if (currentScenario) {
    ownershipContext = 'not_applicable';
  }

  const mapScenarioTypeToNature = (scenarioType?: string): TransactionNatureType => {
    switch (scenarioType) {
      case 'SHARE_CAPITAL_UNPAID':
      case 'SHARE_CAPITAL_PAID':
        return 'share_capital_issuance';
      case 'EQUITY_INVESTMENT_FX':
        return 'equity_investment_acquisition';
      case 'COMMERCIAL_LEASE':
      case 'LEASE_IFRS16':
        return 'lease_contract';
      case 'INTANGIBLE_ASSET_CAP':
        return 'rd_capitalization';
      case 'PPE_IAS16':
        return 'asset_purchase';
      case 'ASSET_PURCHASE_DISCOUNT':
        return 'trade_discount_purchase';
      case 'CUSTOMER_ADVANCE':
        return 'customer_advance_payment';
      case 'DIRECTOR_EXPENSE':
        return 'director_expense_settlement';
      case 'GENERAL_EXPENSE':
        return 'expense_payment';
      default:
        return 'unclassified_transaction';
    }
  };

  const resolvedTxType: TransactionNatureType =
    (currentScenario?.semanticUnderstanding?.transactionType && currentScenario.semanticUnderstanding.transactionType !== 'unclassified_transaction')
      ? currentScenario.semanticUnderstanding.transactionType
      : mapScenarioTypeToNature(currentScenario?.scenarioType);

  const resolvedInstrument: InstrumentType =
    currentScenario?.semanticUnderstanding?.instrument ||
    (ownershipContext === 'own_equity'
      ? 'own_equity'
      : (ownershipContext === 'external_investment'
        ? 'financial_asset_equity'
        : 'unknown'));

  const priorUnderlying = currentScenario?.underlyingTransaction;

  const actualMeasurementBasis: EquityMeasurementBasis =
    currentScenario?.actualMeasurementBasis ||
    priorUnderlying?.actualMeasurementBasis ||
    (currentScenario?.classification as EquityMeasurementBasis) ||
    'UNKNOWN';

  const projectedMeasurementBasis: EquityMeasurementBasis | undefined =
    currentScenario?.projectedMeasurementBasis ||
    priorUnderlying?.projectedMeasurementBasis;

  const totalAmount = currentScenario?.amount ??
    priorUnderlying?.totalAmount ??
    currentScenario?.purchaseAmountForeign;

  const currency = currentScenario?.transactionCurrency ||
    priorUnderlying?.currency ||
    currentScenario?.functionalCurrency ||
    'SGD';

  const functionalCurrency = currentScenario?.functionalCurrency ||
    priorUnderlying?.functionalCurrency ||
    'SGD';

  const transactionDate = currentScenario?.purchaseDate ||
    priorUnderlying?.transactionDate;

  const disposalDate = currentScenario?.saleDate ||
    priorUnderlying?.disposalDate;

  const disposalAmount = currentScenario?.saleAmountForeign ??
    priorUnderlying?.disposalAmount;

  const acquisitionFxRate = currentScenario?.purchaseFxRate ??
    priorUnderlying?.acquisitionFxRate;

  const disposalFxRate = currentScenario?.saleFxRate ??
    priorUnderlying?.disposalFxRate;

  const assetName = currentScenario?.assetName ||
    priorUnderlying?.assetName;

  const quantity = currentScenario?.quantity ??
    priorUnderlying?.quantity;

  const underlyingTransaction: UnderlyingTransactionState | undefined = currentScenario ? {
    transactionId: currentScenario.transactionId || priorUnderlying?.transactionId || priorJournals[0]?.transactionId,
    type: resolvedTxType,
    subject: currentScenario.transactionTitle || priorUnderlying?.subject || 'Commercial Transaction',
    ownershipContext,
    instrument: resolvedInstrument,
    totalAmount,
    currency,
    functionalCurrency,
    transactionDate,
    disposalDate,
    disposalAmount,
    acquisitionFxRate,
    disposalFxRate,
    actualMeasurementBasis,
    projectedMeasurementBasis,
    assetName,
    quantity,
    counterpartyRole: currentScenario.counterpartyRole || priorUnderlying?.counterpartyRole
  } : undefined;

  return {
    activeEntity: {
      type: 'company',
      description: 'Reporting entity Singapore business'
    },
    underlyingTransaction,
    actualMeasurementBasis,
    projectedMeasurementBasis,
    events: currentScenario?.accountingEvents || actualEvents,
    actualEvents,
    outstandingBalances,
    recognizedEquityTotal,
    priorJournals,
    isHypothetical: Boolean(currentScenario?.isHypothetical)
  };
}

let settlementEventCounter = 0;

/**
 * Calculates the accounting delta caused by a follow-up event on the established state.
 */
export function calculateAccountingDelta(
  context: ConversationAccountingContext,
  eventAnalysis: FollowUpEventAnalysis,
  currency: string = 'SGD'
): AccountingDelta | null {
  if (
    eventAnalysis.eventType !== 'settlement' &&
    eventAnalysis.eventType !== 'partial_settlement' &&
    eventAnalysis.eventType !== 'hypothetical_branch' &&
    eventAnalysis.eventType !== 'reclassification' &&
    eventAnalysis.eventType !== 'policy_election'
  ) {
    return null;
  }

  // 1. Handle Generic Measurement Basis Projections & Reclassifications
  if (
    eventAnalysis.eventType === 'hypothetical_branch' ||
    eventAnalysis.eventType === 'reclassification' ||
    eventAnalysis.eventType === 'policy_election'
  ) {
    const targetBasis = eventAnalysis.targetMeasurementBasis;
    const tx = context.underlyingTransaction;
    if (!tx || !targetBasis || targetBasis === 'UNKNOWN') return null;

    const applicability = isMeasurementBasisApplicable(tx, targetBasis);
    if (!applicability.isApplicable) {
      return null;
    }

    if (!tx.transactionId || !tx.currency || !tx.functionalCurrency ||
        !Number.isFinite(tx.totalAmount) || !tx.totalAmount || tx.totalAmount <= 0 ||
        !Number.isFinite(tx.acquisitionFxRate) || !tx.acquisitionFxRate || tx.acquisitionFxRate <= 0 ||
        (tx.disposalAmount !== undefined && tx.disposalAmount > 0 &&
          (!Number.isFinite(tx.disposalFxRate) || !tx.disposalFxRate || tx.disposalFxRate <= 0))) {
      return null;
    }

    const funcCurr = tx.functionalCurrency || currency || 'SGD';
    const initialCostCents = Math.round(tx.totalAmount * tx.acquisitionFxRate * 100);
    const initialCostFunc = initialCostCents / 100;
    const proceedsCents = tx.disposalAmount ? Math.round(tx.disposalAmount * tx.disposalFxRate! * 100) : 0;
    const proceedsFunc = proceedsCents / 100;
    const totalOciGainCents = proceedsCents > 0 ? proceedsCents - initialCostCents : 0;
    const assetTitle = tx.assetName || 'Equity Investments';
    const txCurr = tx.currency;

    const lines: JournalLine[] = [];
    if (targetBasis === 'FVOCI') {
      // Group 1: Initial Acquisition
      lines.push(
        {
          id: 'l-fvoci-buy-asset',
          accountCode: '1220',
          accountName: `Financial Asset at FVOCI (${assetTitle})`,
          category: 'ASSET',
          debit: initialCostFunc,
          credit: 0,
          foreignCurrency: txCurr,
          foreignDebit: tx.totalAmount,
          exchangeRate: tx.acquisitionFxRate,
          lineExplanation: `Initial recognition of equity investment designated at FVOCI under SFRS(I) 9 §5.1.1`
        },
        {
          id: 'l-fvoci-buy-bank',
          accountCode: '1010',
          accountName: `Cash at Bank (${txCurr} Account)`,
          category: 'ASSET',
          debit: 0,
          credit: initialCostFunc,
          foreignCurrency: txCurr,
          foreignCredit: tx.totalAmount,
          exchangeRate: tx.acquisitionFxRate,
          lineExplanation: `Outflow of cash for equity share acquisition translated at transaction spot rate`
        }
      );

      // Group 2: Disposal
      if (proceedsCents > 0) {
        lines.push(
          {
            id: 'l-fvoci-sell-bank',
            accountCode: '1010',
            accountName: `Cash at Bank (${txCurr} Account)`,
            category: 'ASSET',
            debit: proceedsFunc,
            credit: 0,
            foreignCurrency: txCurr,
            foreignDebit: tx.disposalAmount,
            exchangeRate: tx.disposalFxRate,
            lineExplanation: `Gross disposal proceeds translated at disposal spot rate`
          },
          {
            id: 'l-fvoci-sell-asset',
            accountCode: '1220',
            accountName: `Financial Asset at FVOCI (${assetTitle})`,
            category: 'ASSET',
            debit: 0,
            credit: initialCostFunc,
            foreignCurrency: txCurr,
            foreignCredit: tx.totalAmount,
            exchangeRate: tx.acquisitionFxRate,
            lineExplanation: `Derecognition of original carrying cost at acquisition spot rate`
          }
        );
        if (totalOciGainCents > 0) {
          lines.push({
            id: 'l-fvoci-sell-reserve',
            accountCode: '3120',
            accountName: 'Fair Value Reserve - FVOCI (Equity / OCI)',
            category: 'EQUITY',
            debit: 0,
            credit: totalOciGainCents / 100,
            lineExplanation: `Cumulative fair value and foreign exchange gain recognized in OCI under SFRS(I) 9 §5.7.5 & SFRS(I) 1-21 §30 (P&L recycling = 0)`
          });
        } else if (totalOciGainCents < 0) {
          lines.push({
            id: 'l-fvoci-sell-reserve',
            accountCode: '3120',
            accountName: 'Fair Value Reserve - FVOCI (Equity / OCI)',
            category: 'OTHER_COMPREHENSIVE_INCOME',
            debit: -totalOciGainCents / 100,
            credit: 0,
            lineExplanation: `Cumulative fair value and foreign exchange loss recognized in OCI under SFRS(I) 9 §5.7.5 & SFRS(I) 1-21 §30 (P&L recycling = 0)`
          });
        }
      }
    } else if (targetBasis === 'FVTPL') {
      const stockGainCents = tx.disposalAmount ? Math.round((tx.disposalAmount - tx.totalAmount) * tx.disposalFxRate! * 100) : 0;
      const fxGainCents = proceedsCents > 0 ? proceedsCents - initialCostCents - stockGainCents : 0;

      lines.push(
        {
          id: 'l-fvtpl-buy-asset',
          accountCode: '1210',
          accountName: `Financial Asset at FVTPL (${assetTitle})`,
          category: 'ASSET',
          debit: initialCostFunc,
          credit: 0,
          foreignCurrency: txCurr,
          foreignDebit: tx.totalAmount,
          exchangeRate: tx.acquisitionFxRate,
          lineExplanation: `Initial fair value recognition under SFRS(I) 9 §5.1.1`
        },
        {
          id: 'l-fvtpl-buy-bank',
          accountCode: '1010',
          accountName: `Cash at Bank (${txCurr} Account)`,
          category: 'ASSET',
          debit: 0,
          credit: initialCostFunc,
          foreignCurrency: txCurr,
          foreignCredit: tx.totalAmount,
          exchangeRate: tx.acquisitionFxRate,
          lineExplanation: `Outflow of cash for equity share acquisition translated at transaction spot rate`
        }
      );

      if (proceedsCents > 0) {
        lines.push(
          {
            id: 'l-fvtpl-sell-bank',
            accountCode: '1010',
            accountName: `Cash at Bank (${txCurr} Account)`,
            category: 'ASSET',
            debit: proceedsFunc,
            credit: 0,
            foreignCurrency: txCurr,
            foreignDebit: tx.disposalAmount,
            exchangeRate: tx.disposalFxRate,
            lineExplanation: `Gross disposal proceeds translated at disposal spot rate`
          },
          {
            id: 'l-fvtpl-sell-asset',
            accountCode: '1210',
            accountName: `Financial Asset at FVTPL (${assetTitle})`,
            category: 'ASSET',
            debit: 0,
            credit: initialCostFunc,
            foreignCurrency: txCurr,
            foreignCredit: tx.totalAmount,
            exchangeRate: tx.acquisitionFxRate,
            lineExplanation: `Derecognition of carrying cost at acquisition spot rate`
          }
        );
        if (stockGainCents > 0) {
          lines.push({
            id: 'l-fvtpl-sell-stockgain',
            accountCode: '4510',
            accountName: `Fair Value Gain on Shares (${assetTitle}) [P&L]`,
            category: 'REVENUE',
            debit: 0,
            credit: stockGainCents / 100,
            lineExplanation: `Stock appreciation gain recognized in P&L`
          });
        } else if (stockGainCents < 0) {
          lines.push({
            id: 'l-fvtpl-sell-stockgain',
            accountCode: '5510',
            accountName: `Fair Value Loss on Shares (${assetTitle}) [P&L]`,
            category: 'EXPENSE',
            debit: -stockGainCents / 100,
            credit: 0,
            lineExplanation: `Stock fair value loss recognized in P&L`
          });
        }
        if (fxGainCents > 0) {
          lines.push({
            id: 'l-fvtpl-sell-fxgain',
            accountCode: '4600',
            accountName: `Realized Foreign Exchange Gain (${txCurr}/${funcCurr}) [P&L / SFRS(I) 1-21]`,
            category: 'REVENUE',
            debit: 0,
            credit: fxGainCents / 100,
            lineExplanation: `Realized foreign currency translation gain recognized in P&L`
          });
        } else if (fxGainCents < 0) {
          lines.push({
            id: 'l-fvtpl-sell-fxgain',
            accountCode: '5600',
            accountName: `Realized Foreign Exchange Loss (${txCurr}/${funcCurr}) [P&L / SFRS(I) 1-21]`,
            category: 'EXPENSE',
            debit: -fxGainCents / 100,
            credit: 0,
            lineExplanation: `Realized foreign currency translation loss recognized in P&L`
          });
        }
      }
    }

    return {
      eventType: eventAnalysis.eventType,
      journalLines: lines,
      amount: proceedsFunc || initialCostFunc,
      currency: funcCurr,
      balanceUpdates: [],
      isHypothetical: true,
      targetBalanceKey: undefined,
      resultingAccountingEvent: {
        id: `evt-hypo-${Date.now()}`,
        transactionId: tx.transactionId,
        targetTransactionId: tx.transactionId,
        type: 'hypothetical_branch',
        description: `Hypothetical ${targetBasis} measurement projection`,
        amount: proceedsFunc || initialCostFunc,
        currency: funcCurr,
        journalLines: lines,
        eventDate: formatSingaporeDate(new Date()),
        isHypothetical: true
      },
      explanation: `Hypothetical accounting treatment under ${targetBasis}. Original transaction facts preserved.`
    };
  }

  // 2. Handle Settlement Events

  const queryTokens: string[] = [];
  const targetAcc = (eventAnalysis.targetOutstandingAccount || '').toLowerCase();
  const expl = (eventAnalysis.explanation || '').toLowerCase();

  const extendedAnalysis = eventAnalysis as FollowUpEventAnalysis & {
    settlementDirection?: string;
    fraction?: { numerator: number; denominator: number };
    settlementFraction?: number | { numerator: number; denominator: number };
  };

  if (targetAcc.includes('shareholder') || expl.includes('shareholder')) queryTokens.push('shareholder');
  if (targetAcc.includes('director') || expl.includes('director')) queryTokens.push('director');
  if (targetAcc.includes('customer') || expl.includes('customer') || targetAcc.includes('client') || expl.includes('client')) queryTokens.push('customer');
  if (targetAcc.includes('supplier') || expl.includes('supplier') || targetAcc.includes('vendor') || expl.includes('vendor')) queryTokens.push('supplier');
  if (targetAcc.includes('lender') || expl.includes('lender') || expl.includes('loan') || expl.includes('debt')) queryTokens.push('lender');

  const counterpartyRole = eventAnalysis.targetCriteria?.counterpartyRole ||
                           (queryTokens.includes('shareholder') ? 'shareholder' :
                            queryTokens.includes('director') ? 'director' :
                            queryTokens.includes('customer') ? 'customer' :
                            queryTokens.includes('supplier') ? 'supplier' :
                            queryTokens.includes('lender') ? 'lender' : undefined);

  const normalizeBalanceNature = (b: OutstandingAccountBalance): 'RECEIVABLE' | 'PAYABLE' | undefined => {
    const raw = String(b.nature || '').toUpperCase();
    if (raw === 'RECEIVABLE' || raw === 'ASSET' || (!raw && b.category === 'ASSET')) return 'RECEIVABLE';
    if (raw === 'PAYABLE' || raw === 'LIABILITY' || (!raw && b.category === 'LIABILITY')) return 'PAYABLE';
    return undefined;
  };
  const openBalances = (context.outstandingBalances || []).filter(b => b.remainingAmount > 0);
  const getUniqueNature = (balances: OutstandingAccountBalance[]): 'RECEIVABLE' | 'PAYABLE' | undefined => {
    const natures = new Set(balances.map(normalizeBalanceNature).filter((n): n is 'RECEIVABLE' | 'PAYABLE' => Boolean(n)));
    return natures.size === 1 ? [...natures][0] : undefined;
  };

  // Infer target nature without ever hard-defaulting open payables to RECEIVABLE.
  let inferredNature: TargetResolutionCriteria['nature'] = eventAnalysis.targetCriteria?.nature;
  if (!inferredNature && counterpartyRole) {
    const roleLower = counterpartyRole.toLowerCase().trim();
    if (roleLower === 'supplier' || roleLower === 'vendor' || roleLower === 'lender') {
      inferredNature = 'PAYABLE';
    } else if (roleLower === 'customer' || roleLower === 'client') {
      inferredNature = 'RECEIVABLE';
    } else if (roleLower === 'director' || roleLower === 'shareholder') {
      const roleBalances = openBalances.filter(b =>
        b.counterpartyRole?.toLowerCase() === roleLower || b.accountName.toLowerCase().includes(roleLower)
      );
      inferredNature = getUniqueNature(roleBalances);
    }
  }
  if (!inferredNature) {
    const dir = (extendedAnalysis.settlementDirection || '').toLowerCase().trim();
    if (dir === 'payable' || dir === 'outgoing' || dir === 'outflow' || dir === 'payment') {
      inferredNature = 'PAYABLE';
    } else if (dir === 'receivable' || dir === 'incoming' || dir === 'inflow' || dir === 'receipt') {
      inferredNature = 'RECEIVABLE';
    } else {
      const combinedText = `${targetAcc} ${expl}`;
      const signalsPayable = /\b(?:paid\s+(?:the\s+)?(?:supplier|vendor)|repaid|repayment|payable|due\s+to|owed\s+to|reimburs(?:e|ed|ing|ement)|creditor|loan\s+repayment|settled\s+(?:the\s+)?(?:supplier|vendor|bill|payable|liability|loan))\b/i.test(combinedText);
      const signalsReceivable = /\b(?:collected|received\s+from\s+(?:the\s+)?(?:customer|client|shareholder|debtor)|receivable|due\s+from|owed\s+by|debtor)\b/i.test(combinedText);
      if (signalsPayable && !signalsReceivable) inferredNature = 'PAYABLE';
      else if (signalsReceivable && !signalsPayable) inferredNature = 'RECEIVABLE';
    }
  }
  // If still unspecified and open balances are mixed (both PAYABLE & RECEIVABLE), keep undefined
  // so resolveSettlementTarget returns AMBIGUOUS instead of guessing. When only one nature exists,
  // leaving undefined lets resolveSettlementTarget resolve unambiguous payables and receivables cleanly.

  const criteria: TargetResolutionCriteria = {
    accountName: eventAnalysis.targetOutstandingAccount,
    counterpartyRole,
    nature: inferredNature,
    transactionId: eventAnalysis.targetTransactionId || eventAnalysis.targetCriteria?.transactionId,
    documentReference: eventAnalysis.targetCriteria?.documentReference,
    queryTokens,
    currency: eventAnalysis.targetCriteria?.currency || currency,
    amount: eventAnalysis.settlementAmount
  };

  const resolution = resolveSettlementTarget(context, criteria);

  // Authoritative validation: Target balance must be found legitimately in context
  if (resolution.resolutionStatus !== 'RESOLVED' || !resolution.targetBalance) {
    return null;
  }

  const targetBalance = resolution.targetBalance;
  const previousCents = BigInt(Math.round(targetBalance.remainingAmount * 100));
  if (previousCents <= 0n) return null;

  let settlementCents: bigint | undefined;
  if (eventAnalysis.settlementAmount !== undefined) {
    if (!Number.isFinite(eventAnalysis.settlementAmount) || eventAnalysis.settlementAmount <= 0) {
      return null;
    }
    settlementCents = BigInt(Math.round(eventAnalysis.settlementAmount * 100));
  } else {
    const rawFraction = extendedAnalysis.fraction ??
      (typeof extendedAnalysis.settlementFraction === 'object' ? extendedAnalysis.settlementFraction : undefined);
    const multiplyHalfUp = (cents: bigint, num: bigint, den: bigint): bigint =>
      (cents * num + den / 2n) / den;

    if (rawFraction) {
      if (!Number.isInteger(rawFraction.numerator) || !Number.isInteger(rawFraction.denominator) ||
          rawFraction.numerator <= 0 || rawFraction.denominator <= 0) {
        return null;
      }
      settlementCents = multiplyHalfUp(previousCents, BigInt(rawFraction.numerator), BigInt(rawFraction.denominator));
    } else if (typeof extendedAnalysis.settlementFraction === 'number') {
      if (!Number.isFinite(extendedAnalysis.settlementFraction) ||
          extendedAnalysis.settlementFraction <= 0 || extendedAnalysis.settlementFraction > 1) {
        return null;
      }
      const scaledNum = BigInt(Math.round(extendedAnalysis.settlementFraction * 1_000_000));
      settlementCents = multiplyHalfUp(previousCents, scaledNum, 1_000_000n);
    } else {
      let num: bigint | undefined;
      let den: bigint | undefined;
      if (/\btwo[- ]?thirds?\b/i.test(expl)) {
        num = 2n; den = 3n;
      } else if (/(?:\bthree[- ]?quarters?\b|\b75\s*%)/i.test(expl)) {
        num = 3n; den = 4n;
      } else if (/(?:\bhalf\b|\b50\s*%)/i.test(expl) && !/\b(?:first|second)\s+half\b|\bhalf[- ]?year\b/i.test(expl)) {
        num = 1n; den = 2n;
      } else if (/(?:\b(?:one[- ]?)?quarter\b|\b25\s*%)/i.test(expl) && !/\b(?:first|second|third|fourth|last|next|this)\s+quarter\b/i.test(expl)) {
        num = 1n; den = 4n;
      } else if (/\b(?:one[- ]?)?third\b/i.test(expl) && !/\bthird[- ]?(?:party|quarter|month|year)\b/i.test(expl)) {
        num = 1n; den = 3n;
      }
      settlementCents = num !== undefined && den !== undefined
        ? multiplyHalfUp(previousCents, num, den)
        : previousCents;
    }
  }

  // Reject zero/negative amounts and overpayments strictly.
  // The excess could be an advance, prepayment, or payment error; do not choose its account without user confirmation.
  if (settlementCents <= 0n || settlementCents > previousCents) return null;

  const resultingCents = previousCents - settlementCents;
  const settlementAmount = Number(settlementCents) / 100;
  const previousBalance = Number(previousCents) / 100;
  const isPartial = settlementCents < previousCents;
  const resolvedEventType: AccountingEventType = isPartial ? 'partial_settlement' : 'settlement';
  const effectiveSettledOnReceivable = settlementAmount;
  const resultingBalance = Number(resultingCents) / 100;

  const isCashOnHand = eventAnalysis.settlementAccount === 'cash_on_hand';
  const isReceivable = targetBalance.nature === 'RECEIVABLE' || targetBalance.category === 'ASSET';
  const lines: JournalLine[] = isReceivable ? [
    {
      id: isCashOnHand ? 'l-settle-cash' : 'l-settle-bank',
      accountCode: isCashOnHand ? '1000' : '1010',
      accountName: isCashOnHand ? 'Cash' : 'Cash at Bank (Current Account)',
      category: 'ASSET',
      debit: settlementAmount,
      credit: 0,
      lineExplanation: isCashOnHand
        ? `Receipt of settlement funds in physical cash (${currency} ${settlementAmount.toFixed(2)})`
        : `Receipt of settlement funds into company bank account (${currency} ${settlementAmount.toFixed(2)})`
    },
    {
      id: 'l-settle-receivable',
      accountCode: targetBalance.accountCode || '1150',
      accountName: targetBalance.accountName,
      category: targetBalance.category,
      debit: 0,
      credit: effectiveSettledOnReceivable,
      lineExplanation: `Settlement and derecognition of outstanding ${targetBalance.accountName}`
    }
  ] : [
    {
      id: 'l-settle-payable',
      accountCode: targetBalance.accountCode || '2100',
      accountName: targetBalance.accountName,
      category: targetBalance.category,
      debit: effectiveSettledOnReceivable,
      credit: 0,
      lineExplanation: `Settlement and derecognition of outstanding ${targetBalance.accountName}`
    },
    {
      id: isCashOnHand ? 'l-settle-cash' : 'l-settle-bank',
      accountCode: isCashOnHand ? '1000' : '1010',
      accountName: isCashOnHand ? 'Cash' : 'Cash at Bank (Current Account)',
      category: 'ASSET',
      debit: 0,
      credit: settlementAmount,
      lineExplanation: isCashOnHand
        ? `Disbursement of settlement funds from physical cash (${currency} ${settlementAmount.toFixed(2)})`
        : `Disbursement of settlement funds from company bank account (${currency} ${settlementAmount.toFixed(2)})`
    }
  ];

  const prefix = eventAnalysis.isHypothetical ? 'Hypothetical' : 'Subsequent';
  const explanation = `${prefix} settlement of outstanding ${targetBalance.accountName} ${isCashOnHand ? 'in physical cash' : 'via bank transfer'}. ` +
    (targetBalance.counterpartyRole === 'shareholder' && targetBalance.nature === 'RECEIVABLE'
      ? 'Share Capital is not credited again because it was recognized on allotment. '
      : '') +
    `Remaining balance on ${targetBalance.accountName}: ${currency} ${resultingBalance.toFixed(2)}.`;

  settlementEventCounter++;
  const uniqueIdSuffix = `${Date.now()}-${settlementEventCounter}-${Math.random().toString(36).slice(2, 6)}`;
  const resultingAccountingEvent: AccountingEvent = {
    id: `evt-settle-${uniqueIdSuffix}`,
    transactionId: `tx-settle-${uniqueIdSuffix}`,
    targetTransactionId: targetBalance.transactionId || context.underlyingTransaction?.transactionId,
    type: resolvedEventType,
    description: explanation,
    amount: settlementAmount,
    currency,
    affectedAccounts: lines.map(l => l.accountName),
    isHypothetical: Boolean(eventAnalysis.isHypothetical),
    targetBalanceKey: targetBalance.balanceKey,
    journalLines: lines,
    timestamp: new Date().toISOString(),
    eventDate: formatSingaporeDate(new Date())
  };

  return {
    eventType: resolvedEventType,
    journalLines: lines,
    amount: settlementAmount,
    currency,
    isHypothetical: Boolean(eventAnalysis.isHypothetical),
    targetBalanceKey: targetBalance.balanceKey,
    resultingAccountingEvent,
    balanceUpdates: [
      {
        balanceKey: targetBalance.balanceKey,
        accountName: targetBalance.accountName,
        previousBalance,
        delta: -effectiveSettledOnReceivable,
        resultingBalance
      }
    ],
    explanation
  };
}

/**
 * Validates a multi-turn accounting state transition against core accounting invariants.
 */
export function validateAccountingStateTransition(
  context: ConversationAccountingContext,
  proposedLines: JournalLine[],
  eventType: string
): { isValid: boolean; violations: string[] } {
  const violations: string[] = [];

  // Guardrail A: No Duplicate Equity Recognition
  // If Share Capital was already credited in prior turns and current event is a settlement,
  // Share Capital must NOT be credited again!
  if (eventType === 'settlement' || eventType === 'partial_settlement') {
    const creditsShareCapital = proposedLines.some(
      l => l.credit > 0 && l.category === 'EQUITY' && l.accountName.toLowerCase().includes('share capital')
    );
    if (creditsShareCapital && context.recognizedEquityTotal > 0) {
      violations.push(
        'GUARDRAIL_VIOLATION_DUPLICATE_EQUITY: Share Capital was already recognized upon initial allotment. Subsequent settlement must credit the receivable, not Share Capital again.'
      );
    }
  }

  // Guardrail C: Settlement must clear the appropriate outstanding receivable or payable account
  if (eventType === 'settlement' || eventType === 'partial_settlement') {
    const hasReceivableCredit = proposedLines.some(
      l => l.credit > 0 &&
      (l.accountName.toLowerCase().includes('due from') ||
       l.accountName.toLowerCase().includes('receivable') ||
       l.accountName.toLowerCase().includes('debtor'))
    );
    const hasOpenReceivable = context.outstandingBalances.some(b => b.nature === 'RECEIVABLE' && b.remainingAmount > 0);
    const hasOpenPayable = context.outstandingBalances.some(b => b.nature === 'PAYABLE' && b.remainingAmount > 0);
    const hasPayableDebit = proposedLines.some(
      l => l.debit > 0 && l.category === 'LIABILITY' &&
      (l.accountName.toLowerCase().includes('due to') ||
       l.accountName.toLowerCase().includes('payable') ||
       l.accountName.toLowerCase().includes('creditor') ||
       l.accountName.toLowerCase().includes('liability'))
    );
    if (!hasReceivableCredit && !(hasOpenPayable && hasPayableDebit) && hasOpenReceivable) {
      violations.push(
        'GUARDRAIL_VIOLATION_SETTLEMENT_TARGET: Settlement payment must credit the outstanding receivable account.'
      );
    }
  }

  // Guardrail D: Double-entry balance
  const totalDebit = Math.round(proposedLines.reduce((s, l) => s + (l.debit || 0), 0) * 100) / 100;
  const totalCredit = Math.round(proposedLines.reduce((s, l) => s + (l.credit || 0), 0) * 100) / 100;
  if (Math.abs(totalDebit - totalCredit) > 0.01) {
    violations.push(
      `GUARDRAIL_VIOLATION_IMBALANCE: Debits (${totalDebit}) do not equal Credits (${totalCredit}).`
    );
  }

  return {
    isValid: violations.length === 0,
    violations
  };
}

/**
 * Commits an accounting event to the committed event history.
 * Enforces:
 * 1. Events must not be hypothetical.
 * 2. transactionId is mandatory and authoritative (non-empty, != "default").
 * 3. Settlement events must have an authoritative target identity (targetTransactionId or targetBalanceKey).
 * 4. Enforces uniqueness of transactionId across committed events.
 */
export function commitAccountingEvent(
  committedList: AccountingEvent[],
  newEvent: AccountingEvent
): AccountingEvent[] {
  if (newEvent.isHypothetical) {
    throw new Error(`Cannot commit hypothetical event [${newEvent.id || 'unknown'}] to actual history.`);
  }

  const txId = (newEvent.transactionId || '').trim();
  if (!txId || txId.toLowerCase() === 'default') {
    throw new Error(`INVALID_TRANSACTION_ID: Committed event must have an authoritative, non-empty transactionId (received "${newEvent.transactionId}"). "default" is not permitted.`);
  }

  // Settlement events require target identity
  if (newEvent.type === 'settlement' || newEvent.type === 'partial_settlement') {
    const hasTargetTx = Boolean(newEvent.targetTransactionId && newEvent.targetTransactionId.trim() && newEvent.targetTransactionId.trim().toLowerCase() !== 'default');
    const hasTargetBal = Boolean(newEvent.targetBalanceKey && newEvent.targetBalanceKey.trim());
    if (!hasTargetTx && !hasTargetBal) {
      throw new Error(`INVALID_SETTLEMENT_TARGET: Committed settlement event [${txId}] must have an authoritative targetTransactionId or targetBalanceKey.`);
    }
  }

  const eventToCommit: AccountingEvent = {
    ...newEvent,
    transactionId: txId,
    isHypothetical: false
  };
  
  if (committedList.some(e => (e.transactionId || '').trim().toLowerCase() === txId.toLowerCase())) {
    throw new Error(`DUPLICATE_TRANSACTION_ID: Event with transactionId "${txId}" is already committed.`);
  }

  return [...committedList, eventToCommit];
}

/** Provider-neutral view of prior facts. Drafts and projections cannot become
 * opening balances merely because they were displayed on the previous turn. */
export function formatAccountingHistory(scenario: AccountingScenarioState | null, evidenceOnly = false): string {
  if (!scenario) return '';
  const currency = scenario.functionalCurrency || 'SGD';
  const context = extractAccountingContext(scenario);
  const latest = new Map((scenario.factAmendments || []).map(a => [a.field, a.value]));
  const committed = getCommittedAccountingGroups(scenario).filter(group =>
    !group.isHypothetical && group.authorityStatus === 'DETERMINISTIC' && group.isBalanced);
  const history = {
    currency,
    title: scenario.transactionTitle,
    parameters: evidenceOnly || latest.size || scenario.isHypothetical ? [] : scenario.keyParameters,
    corrections: Object.fromEntries(latest),
    committed: committed.map(group => ({
      id: group.id, date: group.eventDate, title: group.title,
      lines: group.lines.map(l => [l.accountName, l.debit, l.credit])
    })),
    outstanding: committed.length ? context.outstandingBalances.filter(b => b.remainingAmount > 0) : [],
    priorWasHypothetical: !!scenario.isHypothetical
  };
  return '\n[CURRENT ACTIVE TRANSACTION CONTEXT]\n' + JSON.stringify(history) +
    '\nLines are [account, debit, credit]. Use the latest correction for each fact. The current request overrides history. Never repost a prior event or treat a projection as completed.\n';
}
