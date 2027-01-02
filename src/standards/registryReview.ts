import type { AuthoritativeSourceRecord as Record } from './unifiedSourceModel';
import { defaultSourceVersioningManager as versions } from './sourceVersioning';
import { defaultSourceFreshnessManager as freshness, SourceFreshnessManager } from './sourceFreshnessManager';
import { getSingaporeDateString } from '../utils/dateUtils';

export function checkLocalIntegrity(records: Record[]) {
  const skipped: string[] = [], mismatches: string[] = [];
  for (const source of records) {
    if (!source.contentHash) skipped.push(source.id);
    else if (!versions.verifySourceIntegrity(source, source.contentHash)) mismatches.push(source.id);
  }
  return { checked: records.length - skipped.length, skipped, mismatches };
}

export function reviewQueue(records: Record[], today = getSingaporeDateString(), includeUpcoming = false) {
  return records.flatMap(source => {
    const status = freshness.evaluateSourceFreshness(source, today);
    const overdue = status === 'AUDIT_OVERDUE';
    const pending = source.sourceStatus === 'NEEDS_REVIEW';
    const cycle = source.reviewAuditCycleDays ?? SourceFreshnessManager.DEFAULT_AUDIT_CYCLE_DAYS;
    const last = Date.parse(source.lastVerifiedDate || '');
    const due = Number.isFinite(last) ? new Date(last + cycle * 86400000).toISOString().slice(0,10) : '';
    const reason = [
      pending && 'Content needs verification',
      overdue && (due ? 'Review interval elapsed' : 'Missing or invalid verification date')
    ].filter(Boolean).join(' · ');
    // Prioritise time-sensitive provisions without extending any evidence expiry.
    const priority = /\b(rate[s]?|deadline[s]?|threshold[s]?|ceiling[s]?|filing|contributions?)\b/i.test(
      [source.documentTitle, source.paragraphOrSection, ...source.tags].join(' ').replaceAll('_',' '));
    const upcoming = !pending && !overdue;
    if (upcoming && !(includeUpcoming && priority && status === 'ACTIVE_CURRENT' && due &&
        Date.parse(due) - Date.parse(today) <= 30 * 86400000)) return [];
    return [{ source, reason: upcoming ? 'Upcoming priority check' : reason, cycle, due, priority, overdue, upcoming }];
  }).sort((a,b) => Number(b.priority) - Number(a.priority) || Number(b.overdue) - Number(a.overdue)
    || a.due.localeCompare(b.due) || a.source.id.localeCompare(b.source.id));
}

export function compareExcerpts(before: string, after: string) {
  const words = (text: string) => text.trim().split(/\s+/);
  const a = words(before), b = words(after);
  let first = 0;
  while (first < a.length && a[first] === b[first]) first++;
  let end = 0;
  while (end < Math.min(a.length,b.length) - first && a[a.length-end-1] === b[b.length-end-1]) end++;
  return { previous: a.slice(first,a.length-end).join(' '), current: b.slice(first,b.length-end).join(' ') };
}
