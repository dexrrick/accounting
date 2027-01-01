import { classifyQuestion } from '../classification/questionClassifier';
import { withoutExcludedGst } from '../engine/basicTransactions';
import { removeNegatedJournalDirectives } from '../utils/journalRequestIntent';
import type { ChatMessage } from '../types/accounting';

export function requestsJournal(text: string) {
  const query = removeNegatedJournalDirectives(text);
  return /\b(?:double[ -]+entr(?:y|ies)|journal[ -]+entr(?:y|ies)|debits? and credits?)\b/i.test(query) ||
    /\b(?:which|what)\s+accounts?\b.{0,100}\bdebit(?:ed)?\b.{0,60}\bcredit(?:ed)?\b/i.test(query) ||
    /\b(?:debit(?:ed)?|dr)\b.{0,60}\b(?:credit(?:ed)?|cr)\b/i.test(query);
}

// Resolve explicit output constraints once, before any provider, classifier,
// retrieval or final synthesis sees the request. Keep prior turns immutable.
export function planAccountingRequest(original: string, history: ChatMessage[], hasContext: boolean,
  preference?: { journal: boolean; statutory: boolean }) {
  const current = history.length === 1 && history[0].sender === 'user' &&
    history[0].text.trim() === original.trim() ? history[0] : undefined;
  const journal = preference?.journal === true || requestsJournal(original);
  const fresh = !hasContext && (!history.length || (current && !current.images?.length));
  const candidate = fresh && journal && preference?.journal !== false && !preference?.statutory
    ? withoutExcludedGst(original) : original;
  const scoped = candidate !== original;
  const projected = scoped ? classifyQuestion(candidate) : undefined;
  const excludeGst = projected && !projected.taxAnalysisRequired && !projected.regulatoryAnalysisRequired &&
    !hasTaxCue(candidate);
  const query = excludeGst ? candidate : original;
  return {
    original, query, journal,
    history: excludeGst && current ? [{ ...current, text: query }] : history,
    classification: excludeGst ? projected : classifyQuestion(original)
  };
}

// A completed bank deduction describes settlement, not deductibility.
export function hasTaxCue(candidate: string) {
  return /\b(?:tax\w*|iras|gst|deduct\w*|allowances?|exempt\w*|claim\w*)\b/i.test(candidate.replace(/\bbank (?:automatically )?deducted\b/gi, 'bank debited'));
}
