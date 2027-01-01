import { UNIFIED_SOURCE_REGISTRY } from '../standards/unifiedSourceModel';
import { compareTaxableTurnover } from './singaporeTaxCalculator';
import { getSingaporeDateString } from '../utils/dateUtils';

interface ThresholdEvidence {
  sourceRecordId: string;
  authority: string;
  verifiedQuote: string;
  supportKind?: string;
  canonicalUrl?: string;
  needsSemanticSupport?: boolean;
  targetDate?: string;
}

// Only format complete, already admitted registry passages. Partial excerpts,
// contextual evidence and case-specific determinations stay in claim review.
export function thresholdGuidance(query: string, operation: string | undefined, passage: ThresholdEvidence) {
  const record = UNIFIED_SOURCE_REGISTRY[passage.sourceRecordId];
  const quote = passage.verifiedQuote;
  if (!record || record.sourceStatus !== 'VERIFIED' || !passage.canonicalUrl ||
      record.officialSourceUrl !== passage.canonicalUrl || passage.needsSemanticSupport ||
      record.sourceText !== quote || (passage.targetDate && passage.targetDate !== getSingaporeDateString()) ||
      /\b(?:19|20)\d{2}\b|\b(?:historical|formerly|previously|amendments?|changes?|deadline|penalt\w*|journal|compare)\b/i.test(query)) return;
  if (record.id === 'IRAS_GST_COMPULSORY_REGISTRATION_TIMELINE' && passage.authority === 'IRAS' &&
      passage.supportKind === 'REVIEWED_EDITORIAL_SUMMARY' &&
      ['CHECK_ELIGIBILITY','DETERMINE_TREATMENT','EXPLAIN_RULE'].includes(operation ?? '') &&
      !/\b(?:voluntary|exempt\w*|zero[- ]rated|overseas|reverse charge|deregister\w*|cancel\w*|forecast|next|projected|calendar year|when)\b/i.test(query)) {
    const figure = compareTaxableTurnover(query, quote);
    const tests = quote.match(/Retrospective basis — if (.+?) exceeds SGD [\d,]+, it must apply[\s\S]*?Prospective basis — if (.+?) to exceed SGD [\d,]+ \(such as (.+?)\), the business must apply/);
    if (!figure || !tests || !/reasonable grounds to expect taxable turnover in the next 12 months/i.test(tests[2])) return;
    const above = figure.comparison === 'exceeds';
    return [
      '**' + (above ? 'Yes, if you meet either GST registration test.' : 'This amount alone does not exceed the registration threshold.') + '**',
      figure.amount + ' ' + figure.comparison + ' the ' + figure.limit + ' threshold. ' +
        (above ? 'Which test applies depends on the period the amount covers.' : 'The test requires turnover to exceed the threshold. Check both periods.'),
      '| Registration test | What must exceed the threshold |',
      '| --- | --- |',
      '| Retrospective | ' + tests[1] + ' |',
      '| Prospective | Expected taxable turnover for the next 12 months, with reasonable grounds such as ' + tests[3] + ' |',
      'Is this your actual taxable turnover for January to December, or a forecast for the next 12 months?'
    ].join('\n');
  }
  if (record.id !== 'ACRA_REVIEWED_SMALL_COMPANY_AUDIT' || passage.authority !== 'ACRA' ||
      passage.supportKind !== 'EXACT_SOURCE_QUOTE' || operation !== 'EXPLAIN_RULE' ||
      /\b(?:maintain\w*|los\w*|cease\w*|disqualif\w*|subsidiar\w*|dormant|filing|shareholders?|directors?|transition|consolidated|our|we|my)\b/i.test(query)) return;
  const rows = quote.split('\n');
  const start = rows.findIndex(s => s.startsWith('To qualify for audit exemption as a small company'));
  const group = rows.indexOf('If your company is part of a group');
  const newly = rows.findIndex(s => s.startsWith('If your company is newly incorporated'));
  if (start < 0 || group < 0 || newly < 0 || !rows[start+2]?.includes('at least two') ||
      !rows[group+3]?.includes('including foreign entities') || !rows[newly+1]?.includes('current financial year')) return;
  const criteria = rows.slice(start+3,start+6);
  const headings = ['Total annual revenue','Total assets','Full-time employees'];
  const limits = criteria.map((row,i) => row.match(i===2 ? /^(\d+ employees or fewer),/ : / of (\$[\d.]+ million or less),/)?.[1]);
  if (limits.length !== 3 || limits.some((value,i) => !value || !rows[group+4+i]?.includes(value))) return;
  return [
    '**Small-company audit exemption**',
    rows[start+1].replace('Your company is', 'The company must be').replace(/; and$/,'.') + ' ' + rows[start+2].replace('Your company meets', 'It must meet').replace(/:$/,'.'),
    '| Measure | Limit |','| --- | --- |',
    ...headings.map((name,i) => '| ' + name + ' | ' + limits[i] + ' |'),
    'Use financial statements prepared under accounting standards and count full-time employees at financial year-end.',
    '**' + rows[newly] + '**',rows[newly+1],
    '**' + rows[group] + '**',rows[group+2].replace('qualifies', 'must qualify').replace(/; and$/,'.') + ' ' + rows[group+3].replace('meets', 'must meet').replace(/:$/,'.') +
      ' Use consolidated financial statements for group revenue and assets.',
    rows.find(s=>s.startsWith('Note: The audit exemption applies')) ?? ''
  ].join('\n');
}
