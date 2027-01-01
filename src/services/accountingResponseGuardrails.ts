import { defaultAccountingGuardrails, type GuardrailViolation } from '../engine/accountingGuardrails';
import type { AccountingScenarioState, JournalEntryGroup, MissingFieldInfo } from '../types/accounting';
import { validateJournalGroups } from '../verification/journalIntegrity';
import type { GeminiResponse } from './geminiService';
import type { TransactionUnderstanding } from './transactionUnderstandingService';

export function getGuardrailErrorViolations(
  groups: JournalEntryGroup[],
  semanticUnderstanding?: TransactionUnderstanding,
  functionalCurrency?: string
): GuardrailViolation[] {
  if (!groups.length) return [];
  if (!semanticUnderstanding) {
    return validateJournalGroups(groups).issues.map(issue => ({
      code: issue.code === 'INVALID_LINE' ? 'INVALID_LINE'
        : issue.code === 'CATEGORY_MISMATCH' || issue.code === 'DIRECTION_CONTRADICTION'
          ? 'SEMANTIC_FACT_CONTRADICTION' : 'DOUBLE_ENTRY_IMBALANCE',
      message: issue.message,
      severity: 'ERROR'
    }));
  }
  const validation = defaultAccountingGuardrails.validate(semanticUnderstanding, groups, functionalCurrency);
  return validation.violations.filter((v) => v.severity === 'ERROR');
}

export function buildGuardrailValidationMessage(violations: GuardrailViolation[]): string {
  const errors = violations.filter((v) => v.severity === 'ERROR');
  if (errors.length === 0) return '';
  const list = errors.map((v) => `- ${v.code}: ${v.message}`).join('\n');
  const prefix = errors.length === 1 ? 'This entry has been rejected' : 'These entries have been rejected';
  return `### Accounting Validation Issue${errors.length > 1 ? 's' : ''}\n\nThe proposed journal failed one or more accounting safety checks:\n${list}\n\n${prefix} to prevent an incorrect accounting record.`;
}

function verifiedDeterministicGroups(groups: JournalEntryGroup[] = []): JournalEntryGroup[] {
  return groups.filter(group => group.authorityStatus === 'DETERMINISTIC' && !group.isHypothetical &&
    validateJournalGroups([group]).isValid);
}

export function missingJournalAmountClarification(): MissingFieldInfo {
  return {
    fieldKey: 'amount',
    fieldName: 'Transaction amount',
    prompt: 'What is the transaction amount in SGD?',
    whyNeeded: 'The amount was not supplied by the user and is required to calculate the journal.'
  };
}

export function enforceAccountingResponseGuardrails(
  result: GeminiResponse,
  semanticUnderstanding: TransactionUnderstanding | undefined,
  priorScenario: AccountingScenarioState | null,
  functionalCurrency?: string
): GeminiResponse {
  const scenario = result.scenarioState;
  const groups = scenario.directGroups || [];
  // The assembler can include earlier committed entries beside a current proposal.
  const proposedGroups = groups.filter(group => group.authorityStatus !== 'DETERMINISTIC');
  const aiErrors = getGuardrailErrorViolations(
    proposedGroups, semanticUnderstanding, functionalCurrency
  );
  if (!aiErrors.length) return result;

  const rejection = `### AI-Proposed Journal Rejected\n\n${buildGuardrailValidationMessage(aiErrors)}\n\n`;
  const trustedDirect = verifiedDeterministicGroups(groups);
  const priorCommitted = verifiedDeterministicGroups(priorScenario?.committedDirectGroups);
  const keepPriorEvents = !trustedDirect.length && priorCommitted.length > 0 &&
    priorCommitted.length === priorScenario?.committedDirectGroups?.length;

  // Compact provider payloads may already have produced event and committed
  // group snapshots in the assembler. None of that proposal can survive rejection.
  scenario.directGroups = trustedDirect;
  scenario.committedDirectGroups = trustedDirect.length ? trustedDirect : priorCommitted;
  scenario.projectedGroups = [];
  scenario.actualEvents = keepPriorEvents ? priorScenario?.actualEvents : undefined;
  scenario.accountingEvents = scenario.actualEvents;
  scenario.cumulativeBalances = undefined;
  scenario.amount = undefined;
  scenario.isComplete = false;
  const clarifications = aiErrors.map(violation => ({
    fieldKey: `guardrail-${violation.code}`,
    fieldName: 'Accounting guardrail validation',
    prompt: `${violation.code}: ${violation.message}`,
    whyNeeded: 'The AI-proposed journal violates an accounting safety check and cannot be posted automatically.'
  }));
  // Preserve the amount clarification for standalone proposals rejected
  // before the conversation-level journal validation sees them.
  if (!priorScenario && !scenario.imageEvidence?.length &&
      validateJournalGroups(proposedGroups, { rawQuery: scenario.rawQuery }).issues.some(issue => issue.code === 'UNSTATED_AMOUNT')) {
    clarifications.unshift(missingJournalAmountClarification());
  }
  scenario.missingFields = [...(scenario.missingFields || []), ...clarifications];
  result.clarifications = [...(result.clarifications || []), ...clarifications];
  result.answerPath = 'ACCOUNTING_JOURNAL_VALIDATION_REJECTION';
  result.messageText = rejection + (trustedDirect.length
    ? 'The deterministic journal has been retained.'
    : 'No deterministic journal is available for this request. Please provide additional facts so a valid double entry can be prepared.');
  return result;
}
