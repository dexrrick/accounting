import type { AuthoritativeSourceRecord } from '../standards/unifiedSourceModel';
import { SourceFreshnessManager } from '../standards/sourceFreshnessManager';
import { getSingaporeDateString } from '../utils/dateUtils';
import { admittedSection16Rate, getSourceRatePercent, computeVerifiedStandardGst } from '../engine/verifiedGstCalculation';
import { hasUnresolvedSection14NBasisPeriod } from '../retrieval/statutoryDateScope';
import { stripReferenceIdsAndNegatedAmounts } from '../verification/journalIntegrity';

export interface SingaporeTaxPracticalResult {
  id: string;
  sourceRecordId: string;
  certainty: 'DETERMINISTIC' | 'CONDITIONAL';
  directAnswer: string;
  calculationBreakdown: string[];
  conditionsAndAssumptions: string[];
  /** Concise single-paragraph conclusion suitable for IrasApplicationConclusion & TrustedOutput */
  summaryText: string;
  /** Exact formatted numeric strings & dates derived deterministically, for synthesis numeric provenance */
  derivedNumericValues: number[];
}

interface MoneyMention {
  cents: bigint;
  index: number;
  end: number;
  rawText: string;
}

function roundHalfUpDiv(numerator: bigint, denominator: bigint): bigint {
  return (numerator + denominator / 2n) / denominator;
}

function parseSgdAmountCents(rawDigits: string, multiplierWord?: string): bigint | undefined {
  const cleaned = rawDigits.replace(/,/g, '');
  if (!/^\d+(?:\.\d+)?$/.test(cleaned)) return undefined;
  const [whole, fraction = ''] = cleaned.split('.');
  const normalizedMultiplier = (multiplierWord || '').toLowerCase();
  const scale = normalizedMultiplier === 'million' || normalizedMultiplier === 'm'
    ? 1_000_000n
    : normalizedMultiplier === 'thousand' || normalizedMultiplier === 'k'
      ? 1_000n
      : 1n;

  const trimmedFrac = fraction.slice(0, 8);
  const denom = 10n ** BigInt(trimmedFrac.length);
  const scaledNumerator = BigInt(whole + trimmedFrac) * scale * 100n;
  try {
    const cents = roundHalfUpDiv(scaledNumerator, denom);
    if (cents <= 0n || cents > BigInt(Number.MAX_SAFE_INTEGER)) return undefined;
    return cents;
  } catch {
    return undefined;
  }
}

function formatSgdFromCents(cents: bigint): string {
  const sign = cents < 0n ? '-' : '';
  const abs = cents < 0n ? -cents : cents;
  const dollars = abs / 100n;
  const rem = abs % 100n;
  const formattedDollars = dollars.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const remStr = rem.toString().padStart(2, '0');
  return `${sign}SGD ${formattedDollars}.${remStr}`;
}

function centsToNumber(cents: bigint): number {
  return Number(cents) / 100;
}

function sanitizeMonetaryQuery(query: string): string {
  return stripReferenceIdsAndNegatedAmounts(query)
    // Discarded / mistaken amounts in self-corrections not already stripped by stripReferenceIdsAndNegatedAmounts
    .replace(/\b(?:scratch|cancel|typo(?:\s+of)?)\s+(?:the\s+)?(?:(?:previous|prior|earlier|wrong|incorrect|mistaken)\s+)?(?:(?:amount|figure|total|price|bill)\s+(?:of\s+)?)?(?:\bSGD\s*|S\$\s*|\$\s*)(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:\s*(?:million|thousand|m|k)\b)?(?!(?:\d|[.,]\d|%))/gi, ' ')
    .replace(/\b(?:typed|entered|wrote|stated|put|quoted|said)\s+(?:\bSGD\s*|S\$\s*|\$\s*)(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:\s*(?:million|thousand|m|k)\b)?(?!(?:\d|[.,]\d|%))\s+instead\b/gi, ' ');
}

function getSanitizedSgdMentions(query: string): { mentions: MoneyMention[]; text: string } {
  const text = sanitizeMonetaryQuery(query);
  const mentions: MoneyMention[] = [];
  const regex = /(?:\bSGD\s*|S\$\s*|\$\s*)((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(?:\s*(million|thousand|m|k)\b)?(?!(?:\d|[.,]\d|%))/gi;
  for (const match of text.matchAll(regex)) {
    if (match.index === undefined) continue;
    const cents = parseSgdAmountCents(match[1], match[2]);
    if (cents === undefined) continue;
    mentions.push({
      cents,
      index: match.index,
      end: match.index + match[0].length,
      rawText: match[0]
    });
  }
  return { mentions, text };
}

function hasForeignCurrency(query: string): boolean {
  return /\b(?:USD|EUR|GBP|AUD|NZD|JPY|CNY|RMB|HKD|MYR|THB|IDR|INR|KRW|CHF|CAD|foreign\s+currency)\b/i.test(query);
}

function hasNegationInSameClause(query: string, matchIndex: number): boolean {
  const sentenceStart = Math.max(
    query.lastIndexOf('.', matchIndex),
    query.lastIndexOf(';', matchIndex),
    query.lastIndexOf('?', matchIndex),
    query.lastIndexOf('!', matchIndex)
  ) + 1;
  const clausePrefix = query.slice(Math.max(sentenceStart, matchIndex - 110), matchIndex);
  if (/\b(?:but|however|yet|except)\b[^,.;!?]{0,40}\b(?:claims?|claiming|will\s+claim|intends?\s+to\s+claim|implements?|implementing|has|have|provides?)\b[^,.;!?]{0,30}$/i.test(clausePrefix)) {
    return false;
  }
  return /\b(?:not|no|never|without|neither|nor|doesn't|don't|did\s+not|does\s+not|do\s+not|will\s+not|isn't|is\s+not|are\s+not)\b/i.test(clausePrefix);
}

function isNegatedImmediatelyBefore(query: string, matchIndex: number, windowSize = 50): boolean {
  const before = query.slice(Math.max(0, matchIndex - windowSize), matchIndex);
  return /\b(?:not|never|no|without|doesn't|don't|does\s+not|did\s+not|will\s+not|is\s+not|are\s+not|neither|nor)\b[^.!?;]{0,45}$/i.test(before);
}

// The reviewed Form C-S record starts in 2026. Do not project it backwards
// when callers omit the date or supply the current date for an earlier YA.
export function formCriteriaCoverPeriod(query: string, targetDate?: string): boolean {
  if (targetDate && targetDate < '2026-01-01') return false;
  return ![...query.matchAll(/\b(?:YA|year\s+of\s+assessment)\s*:?\s*((?:19|20)\d{2})\b/gi)]
    .some(match => Number(match[1]) < 2026);
}

// IRAS's dated announcement establishes a necessary revenue test, not
// enough information to grant eligibility or apply current relief exclusions.
function evaluateHistoricalFormRevenue(
  query: string, records: AuthoritativeSourceRecord[] | undefined, targetDate?: string
): SingaporeTaxPracticalResult | undefined {
  const id = 'IRAS_FORM_CS_REVENUE_YA2025';
  // FY 2024 is consistent with YA 2025. Other dated periods require
  // separate attribution, even when the question also mentions YA 2025.
  const otherDates = query.replace(/\b(?:FY|financial\s+year)\s*2024\b/gi, '')
    .replace(/\b(?:YA|year\s+of\s+assessment)\s*:?\s*2025\b/gi, '');
  if (!records?.some(r => r.id === id && r.sourceStatus === 'HISTORICAL' && r.provenance === 'LOCAL_STATIC') ||
      (targetDate && !targetDate.startsWith('2025-')) ||
      !/\bform\s+c-s\b/i.test(query) || !/\b(?:YA|year\s+of\s+assessment)\s*:?\s*2025\b/i.test(query) ||
      /\b(?:19|20)\d{2}\b/.test(otherDates) || /\b(?:US|HK|NZ|AU|CA)\$|[-−]\s*(?:SGD|S?\$)/i.test(query) ||
      /\b(?:dormant|profit|loss|estimate[ds]?|forecast|below|under|less|not|maximum|monthly|quarterly)\b/i.test(query) ||
      hasForeignCurrency(query)) return;
  const {mentions, text} = getSanitizedSgdMentions(query);
  if (mentions.length !== 1) return;
  const [amount] = mentions;
  if (amount.cents <= 500_000_000n ||
      (!/\b(?:revenue|turnover)\s*(?:is|was|of|:)?\s*$/i.test(text.slice(0, amount.index)) &&
       !/^\s*(?:in\s+)?(?:annual\s+)?(?:revenue|turnover)\b/i.test(text.slice(amount.end)))) return;
  const directAnswer = 'For YA 2025, file Form C. Revenue of ' + formatSgdFromCents(amount.cents) +
    ' exceeds the SGD 5 million Form C-S ceiling and also rules out Form C-S (Lite).';
  return {
    id: 'PRACTICAL_FORM_CS_INELIGIBLE', sourceRecordId: id, certainty: 'DETERMINISTIC',
    directAnswer, summaryText: directAnswer, calculationBreakdown: [],
    conditionsAndAssumptions: ['Assumes the amount is the annual revenue for the financial year ending in 2024.'],
    derivedNumericValues: [centsToNumber(amount.cents), 5_000_000]
  };
}

function evaluateFormCsEligibility(query: string): SingaporeTaxPracticalResult | undefined {
  if (!/\bform\s+c-s(?:\s*\(lite\)|\s+lite)?\b/i.test(query)) return undefined;

  const creditClaim = /\b(?:claims?|claiming|will\s+claim|intends?\s+to\s+claim)\s+(?:a\s+)?foreign\s+tax\s+credit\b/i.exec(query);
  if (creditClaim && !isNegatedImmediatelyBefore(query, creditClaim.index, 35)) {
    const before = query.slice(Math.max(0, creditClaim.index - 35), creditClaim.index);
    const conditional = /\b(?:if|whether|assuming|suppose|provided\s+that)\b[^.!?;]{0,30}$/i.test(before);
    const text = conditional
      ? 'If the company claims a foreign tax credit for that Year of Assessment, it cannot use Form C-S or Form C-S (Lite); Form C is required.'
      : 'A company claiming a foreign tax credit for that Year of Assessment cannot use Form C-S or Form C-S (Lite); Form C is required.';
    return {
      id: 'PRACTICAL_FORM_CS_FTC_DISQUALIFIER',
      sourceRecordId: 'IRAS_FORM_CS_LITE_CRITERIA',
      certainty: conditional ? 'CONDITIONAL' : 'DETERMINISTIC',
      directAnswer: text,
      calculationBreakdown: ['Foreign tax credit claim disqualifies Form C-S and Form C-S (Lite); Form C must be filed.'],
      conditionsAndAssumptions: ['Form C requires submission of financial statements and tax computations by 30 November of the YA.'],
      summaryText: text,
      derivedNumericValues: []
    };
  }

  const { mentions, text: sanitizedText } = getSanitizedSgdMentions(query);
  let revenueCents: bigint | undefined;
  for (const mention of mentions) {
    const before = sanitizedText.slice(Math.max(0, mention.index - 45), mention.index);
    const after = sanitizedText.slice(mention.end, Math.min(sanitizedText.length, mention.end + 35));
    if (/\b(?:revenue|turnover|sales)\b/i.test(before) || /\b(?:in\s+)?(?:annual\s+)?(?:revenue|turnover|sales)\b/i.test(after)) {
      revenueCents = mention.cents;
      break;
    }
  }
  if (revenueCents === undefined && mentions.length === 1 && /\b(?:revenue|turnover)\b/i.test(query)) {
    revenueCents = mentions[0].cents;
  }

  const nonSingaporeIncorporated = /\b(?:not|non)[\s-]+singapore[\s-]*incorporated\b|\bincorporated\s+(?:outside\s+singapore|overseas|abroad|in\s+(?!singapore\b)[a-z]+)/i.test(query);
  const explicitlySingaporeIncorporated = !nonSingaporeIncorporated &&
    /\bsingapore[\s-]+incorporated\b|\bincorporated\s+in\s+singapore\b/i.test(query);

  const concessionaryRate = /\b(?:concessionary\s+(?:tax\s+)?rate|pioneer\s+incentive|development\s+and\s+expansion\s+incentive)\b/i.test(query);

  const positiveDisqualifiers: string[] = [];
  const disqualifierPatterns: Array<{ label: string; regex: RegExp }> = [
    { label: 'group relief', regex: /\bgroup\s+relief\b/gi },
    { label: 'carry-back of current-year capital allowances or losses', regex: /\bcarry[\s-]*back\b/gi },
    { label: 'investment allowance', regex: /\binvestment\s+allowance\b/gi },
    { label: 'foreign tax credit', regex: /\bforeign\s+tax\s+credit\b/gi },
    { label: 'tax deducted at source', regex: /\btax\s+deducted\s+at\s+source\b/gi }
  ];

  for (const { label, regex } of disqualifierPatterns) {
    for (const match of query.matchAll(regex)) {
      if (match.index === undefined) continue;
      if (!hasNegationInSameClause(query, match.index)) {
        const nearby = query.slice(Math.max(0, match.index - 40), Math.min(query.length, match.index + match[0].length + 30));
        if (/\b(?:claims?|claiming|used|using|has|with|eligible)\b/i.test(nearby)) {
          positiveDisqualifiers.push(label);
        }
      }
    }
  }

  const uniqueDisqualifiers = [...new Set(positiveDisqualifiers)];
  const fiveMillionCents = 500_000_000n;
  const twoHundredThousandCents = 20_000_000n;

  if (nonSingaporeIncorporated || concessionaryRate || uniqueDisqualifiers.length > 0 || (revenueCents !== undefined && revenueCents > fiveMillionCents)) {
    const reasons: string[] = [];
    if (nonSingaporeIncorporated) reasons.push('not incorporated in Singapore');
    if (revenueCents !== undefined && revenueCents > fiveMillionCents) {
      reasons.push(`annual revenue (${formatSgdFromCents(revenueCents)}) exceeds the SGD 5,000,000 threshold`);
    }
    if (concessionaryRate) reasons.push('derives income subject to a concessionary tax rate rather than only the 17% headline rate');
    if (uniqueDisqualifiers.length > 0) reasons.push(`claims disqualifying relief/credit (${uniqueDisqualifiers.join(', ')})`);

    const directAnswer = `No — the company does not qualify for Form C-S or Form C-S (Lite) because it ${reasons.join('; ')}; Form C must be filed instead (with financial statements and tax computations attached) by 30 November of the Year of Assessment.`;
    return {
      id: 'PRACTICAL_FORM_CS_INELIGIBLE',
      sourceRecordId: 'IRAS_FORM_CS_LITE_CRITERIA',
      certainty: 'DETERMINISTIC',
      directAnswer,
      calculationBreakdown: [
        ...(revenueCents !== undefined ? [`Stated annual revenue: ${formatSgdFromCents(revenueCents)} (Form C-S cap: SGD 5,000,000.00).`] : []),
        `Disqualifying factor(s): ${reasons.join('; ')}.`
      ],
      conditionsAndAssumptions: [
        'Form C requires submitting audited or unaudited financial statements and tax computations via myTax Portal by 30 November of the YA.'
      ],
      summaryText: directAnswer,
      derivedNumericValues: revenueCents !== undefined ? [centsToNumber(revenueCents), 5_000_000] : [5_000_000]
    };
  }

  if (revenueCents === undefined) return undefined;

  const isLiteEligible = revenueCents <= twoHundredThousandCents;
  const recommendedForm = isLiteEligible ? 'Form C-S (Lite)' : 'Form C-S';
  const liteNote = isLiteEligible
    ? 'Because annual revenue is SGD 200,000.00 or below, it also qualifies for the simplified Form C-S (Lite).'
    : 'Because annual revenue exceeds SGD 200,000.00 (while remaining at or below SGD 5,000,000.00), it must file Form C-S rather than Form C-S (Lite).';
  const directAnswer = `Yes — based on the stated facts, the company qualifies to file ${recommendedForm} (without attaching financial statements or tax computations, which must still be prepared and retained). ${liteNote} E-filing is due by 30 November of the Year of Assessment.`;

  const remainingConditions: string[] = [];
  if (!explicitlySingaporeIncorporated) remainingConditions.push('confirm Singapore incorporation');
  remainingConditions.push('confirm no claims are made for investment allowance or tax deducted at source (and no carry-back, group relief, or foreign tax credit claims)');
  remainingConditions.push('confirm all taxable income is subject only to the 17% corporate income tax rate (aside from permitted one-tier tax-exempt Singapore dividends or specified Section 13(8) exempt foreign income)');

  return {
    id: isLiteEligible ? 'PRACTICAL_FORM_CS_LITE_ELIGIBLE' : 'PRACTICAL_FORM_CS_ELIGIBLE',
    sourceRecordId: 'IRAS_FORM_CS_LITE_CRITERIA',
    certainty: 'CONDITIONAL',
    directAnswer,
    calculationBreakdown: [
      `Stated annual revenue: ${formatSgdFromCents(revenueCents)} <= SGD 5,000,000.00 Form C-S limit.`,
      isLiteEligible
        ? `Annual revenue <= SGD 200,000.00: eligible for Form C-S (Lite).`
        : `Annual revenue > SGD 200,000.00 and <= SGD 5,000,000.00: eligible for Form C-S (not Form C-S (Lite)).`
    ],
    conditionsAndAssumptions: remainingConditions,
    summaryText: `${directAnswer} Remaining conditions to verify: ${remainingConditions.join('; ')}.`,
    derivedNumericValues: [centsToNumber(revenueCents), isLiteEligible ? 200_000 : 5_000_000]
  };
}

function evaluateGstRegistrationTimeline(query: string): SingaporeTaxPracticalResult | undefined {
  if (!/\bgst\b|\bgoods\s+and\s+services\s+tax\b/i.test(query)) return undefined;
  if (!/\b(?:regist\w*|apply\s+for\s+gst|start\s+charging\s+(?:it|gst)|charge\s+gst)\b/i.test(query)) return undefined;
  if (/\bvoluntary\b/i.test(query) && !/\bcompulsory\b/i.test(query)) return undefined;
  if (!/\b(?:1\s*million|1m|1,000,000|turnover|taxable\s+sales|threshold|exceed\w*|cross\w*|retrospective|compulsory)\b/i.test(query)) return undefined;
  if (!/\b(?:deadline|effective\s+date|when|by\s+what\s+date|apply|date\s+of\s+registration|calendar\s+year|start\s+charging)\b/i.test(query)) return undefined;

  const prospectiveMatches = [...query.matchAll(/\b(?:prospective|next\s+12\s+months|coming\s+12\s+months|forecast\w*|expect\w*\s+(?:to\s+)?(?:exceed|cross)|reasonable\s+grounds)\b/gi)];
  const hasPositiveProspectiveCue = prospectiveMatches.some(
    match => match.index !== undefined && !isNegatedImmediatelyBefore(query, match.index, 30)
  );
  if (hasPositiveProspectiveCue && !/\b(?:retrospective|calendar\s+year|crossed|exceeded)\b/i.test(query)) {
    return undefined;
  }

  const { mentions, text } = getSanitizedSgdMentions(query);
  // Do not attach an unrelated amount or a negated crossing to a year.
  if (mentions.length > 1 || hasForeignCurrency(query) ||
      /\b(?:did not|never|didn.t|not yet|does not|below|under|at most|no more than)\s+(?:exceed\w*|cross\w*|reach\w*|SGD|S?\$|the threshold)/i.test(query) ||
      new Set(query.match(/\b20\d{2}\b/g)).size > 1) return;
  const oneMillionCents = 100_000_000n;
  const hasExplicitExceedingAmount = mentions.some(m => m.cents > oneMillionCents);
  const hasSubThresholdOnly = mentions.length > 0 && mentions.every(m => m.cents < oneMillionCents);
  if (hasSubThresholdOnly || (hasExplicitExceedingAmount &&
      !/\b(?:taxable\s+(?:turnover|sales|supplies)|turnover|registration threshold)\b/i.test(text))) return undefined;

  const hasThresholdExceedancePhrase =
    /\b(?:exceed(?:ed|s|ing)?|cross(?:ed|es|ing)?|over|above|more\s+than)\b[^.!?;]{0,35}\b(?:1\s*million|1m|1,000,000|threshold)\b/i.test(text) ||
    /\b(?:1\s*million|1m|1,000,000)\b[^.!?;]{0,35}\b(?:exceed(?:ed|s|ing)?|cross(?:ed|es|ing)?)\b/i.test(text);
  if (!hasExplicitExceedingAmount && !hasThresholdExceedancePhrase) {
    return undefined;
  }

  const yearMatch = /\b(20\d{2})\s+calendar\s+year\b/i.exec(query) ||
    /\b(?:calendar\s+year|end\s+of(?:\s+calendar\s+year)?|during|for|in)\s+(20\d{2})\b/i.exec(query);
  if (!yearMatch) return undefined;

  const year = Number(yearMatch[1]);
  if (!Number.isInteger(year) || year < 2019 || year > 2099) return undefined;
  const nextYear = year + 1;
  const applicationDeadline = `30 January ${nextYear}`;
  const effectiveDate = `1 March ${nextYear}`;

  const directAnswer = `Under the retrospective compulsory GST registration basis for calendar year ${year}, the business must apply to IRAS for GST registration within 30 days after 31 December ${year} — i.e., by ${applicationDeadline} — and its effective date of GST registration is ${effectiveDate}, from which date it must charge and account for GST on standard-rated supplies.`;
  const retrospectiveOnly = /\b(?:retrospective(?:\s+gst)?(?:\s+registration)?\s+only|no earlier forecast trigger)\b/i.test(query) && !hasPositiveProspectiveCue;
  const conditions = [
    `Prospective-basis caveat: If at any earlier point during ${year} there were reasonable grounds (such as signed contracts or confirmed agreements) to expect taxable turnover in the next 12 months to exceed SGD 1,000,000, compulsory registration was triggered earlier under the prospective basis — requiring application within 30 days of that forecast date, with registration effective on the 31st day after forecasts before 1 July 2025 and 2 months after forecasts on or after 1 July 2025.`,
    'Taxable turnover includes standard-rated and zero-rated supplies but excludes exempt supplies (including otherwise exempt financial services that are zero-rated as international services), out-of-scope supplies and sales of capital assets.'
  ];

  return {
    id: 'PRACTICAL_GST_COMPULSORY_TIMELINE',
    sourceRecordId: 'IRAS_GST_COMPULSORY_REGISTRATION_TIMELINE',
    certainty: 'CONDITIONAL',
    directAnswer,
    calculationBreakdown: [
      `Calendar year end: 31 December ${year} (taxable turnover > SGD 1,000,000.00).`,
      `Application deadline (within 30 days): ${applicationDeadline}.`,
      `Effective date of GST registration: ${effectiveDate}.`
    ],
    conditionsAndAssumptions: retrospectiveOnly ? conditions.slice(1) : conditions,
    summaryText: retrospectiveOnly ? directAnswer : `${directAnswer} ${conditions[0]}`,
    derivedNumericValues: [1_000_000, year, nextYear]
  };
}

const GST_MONTH_NUMBERS: Record<string, string> = {
  jan: '01', january: '01',
  feb: '02', february: '02',
  mar: '03', march: '03',
  apr: '04', april: '04',
  may: '05',
  jun: '06', june: '06',
  jul: '07', july: '07',
  aug: '08', august: '08',
  sep: '09', sept: '09', september: '09',
  oct: '10', october: '10',
  nov: '11', november: '11',
  dec: '12', december: '12'
};

function inferGstSupplyEffectiveDate(query: string): string | undefined {
  const distinctYears = new Set(Array.from(query.matchAll(/\b(20\d{2})\b/g), m => m[1]));
  if (distinctYears.size > 1) return undefined;

  const monthYearSupplyMatch =
    /\b(?:supplied|invoiced|delivered|paid|sale|accounts|reconstructing|occurred|made)?[^.!?;]{0,45}?\b(?:in|for|during|of|reconstructing)\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(20\d{2})\b/i.exec(query) ||
    /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(20\d{2})\s+(?:accounts?|sale|supply|invoice)\b/i.exec(query);
  if (monthYearSupplyMatch) {
    const month = GST_MONTH_NUMBERS[monthYearSupplyMatch[1].toLowerCase()];
    const year = monthYearSupplyMatch[2];
    const before = query.slice(Math.max(0, monthYearSupplyMatch.index - 35), monthYearSupplyMatch.index);
    if (month && !/\b(?:deadline|due|filing|file\s+by|apply\s+by)\b/i.test(before)) {
      return `${year}-${month}-01`;
    }
  }

  const yearSupplyMatch = /\b(?:supplied|invoiced|delivered|paid|sale|accounts)\b[^.!?;]{0,45}?\b(?:in|during|for)\s+(20(?:0[7-9]|1\d|2\d))\b/i.exec(query);
  if (yearSupplyMatch) {
    return `${yearSupplyMatch[1]}-01-01`;
  }

  return undefined;
}

function evaluateStandardRatedOutputGst(
  query: string,
  eligibleRecords?: AuthoritativeSourceRecord[],
  targetDate?: string
): SingaporeTaxPracticalResult | undefined {
  if (!/\bgst\b|\bgoods\s+and\s+services\s+tax\b/i.test(query)) return undefined;
  if (hasForeignCurrency(query)) return undefined;
  if (/\b(?:input\s+tax|input\s+gst|claim\s+input|recover\s+gst|motor\s+car|s-plate|meal|dining|entertainment|medical|reverse\s+charge|bad\s+debt|zero[\s-]*rated|exempt\s+suppl|export|out[\s-]*of[\s-]*scope)\b/i.test(query)) {
    return undefined;
  }
  if (!/\b(?:output\s+(?:gst|tax)|gst\s+payable|gst\s+amount|calculate\s+(?:the\s+)?(?:output\s+)?gst|standard[\s-]*rated|gst[\s-]*inclusive|gst[\s-]*exclusive|what\s+tax|final\s+bill|split\s+net\s+and\s+tax|revenue\s+and\s+gst|net\s+and\s+tax)\b/i.test(query)) {
    return undefined;
  }
  if (/\b(?:bought|purchas\w*|incur\w*|expense\w*|paid\s+(?:for|to)|supplier\s+invoice|vendor|claim\w*|deduct\w*|recover\w*)\b/i.test(query) &&
      !/\b(?:output\s+(?:gst|tax)|gst\s+payable\s+to\s+iras)\b/i.test(query)) {
    return undefined;
  }

  if (eligibleRecords && computeVerifiedStandardGst(query, eligibleRecords, targetDate)) {
    return undefined;
  }

  const { mentions, text } = getSanitizedSgdMentions(query);
  if (mentions.length === 0 || mentions.length > 2) return undefined;

  const isInclusive = /\b(?:gst[\s-]*inclusive|tax[\s-]*inclusive|inclusive\s+of\s+gst|including\s+(?:standard\s+)?(?:\d+(?:\.\d+)?\s*%\s*)?gst)\b/i.test(query);
  const isExclusive = /\b(?:gst[\s-]*exclusive|tax[\s-]*exclusive|exclusive\s+of\s+gst|excluding\s+(?:\d+(?:\.\d+)?\s*%\s*)?gst|(?:before|plus|excl\.?)\s+(?:\d+(?:\.\d+)?\s*%\s*)?gst)\b/i.test(query);
  if (isInclusive === isExclusive) return undefined;

  let amountCents: bigint;
  let depositCents: bigint | undefined;

  if (mentions.length === 1) {
    amountCents = mentions[0].cents;
  } else {
    if (/\b(?:gst|tax)\s+(?:on|for)\s+(?:the\s+)?deposit\b/i.test(text)) return undefined;
    const depositCuePattern = /\b(?:already\s+collected|collected\s+towards|paid\b[^.!?;]{0,35}\btowards|received\b[^.!?;]{0,35}\btowards|towards\s+(?:the\s+)?(?:gross|final\s+bill|total|invoice|sale)|deposit|partial\s+payment)\b/i;
    const supplyCuePattern = /\b(?:excluding|before|plus|excl\.?|including|inclusive|exclusive|sale|supply|full\s+price|invoice|gross)\b/i;

    const tagged = mentions.map((mention, i) => {
      const prevEnd = i > 0 ? mentions[i - 1].end : 0;
      const nextStart = i + 1 < mentions.length ? mentions[i + 1].index : text.length;
      const rawBefore = text.slice(Math.max(prevEnd, mention.index - 70), mention.index);
      const rawAfter = text.slice(mention.end, Math.min(nextStart, mention.end + 70));
      const beforeClause = rawBefore.replace(/^[\s\S]*?[.;]\s*/, '');
      const afterClause = rawAfter.replace(/[.;][\s\S]*$/, '');
      const clauseText = `${beforeClause} ${afterClause}`;
      return {
        cents: mention.cents,
        isDeposit: depositCuePattern.test(clauseText),
        isSupply: supplyCuePattern.test(clauseText)
      };
    });

    const depositMatches = tagged.filter(item => item.isDeposit);
    const supplyMatches = tagged.filter(item => !item.isDeposit && item.isSupply);
    if (depositMatches.length !== 1 || supplyMatches.length !== 1) return undefined;
    depositCents = depositMatches[0].cents;
    amountCents = supplyMatches[0].cents;
  }

  // Bind percentages to GST, never to an unrelated discount or margin.
  const statedRates = new Set(Array.from(query.matchAll(
    /\bgst(?:[ -](?:inclusive|exclusive))?(?:\s+rate)?(?:\s+(?:at|of|is))?\s*[:=]?\s*(\d+(?:\.\d+)?)\s*%|(?<![\d.])(\d+(?:\.\d+)?)\s*%\s*gst\b|(?:\bbefore\s+gst|\bexcluding\s+gst|\bincluding\s+gst|\bgst[\s-]*(?:inclusive|exclusive)|full\s+price|\bsale|\bsupply)[^.!?;]{0,45}?\bat\s+(\d+(?:\.\d+)?)\s*%(?!\s*(?:discount|off|margin|commission|deposit|interest))/gi
  ), match => Number(match[1] ?? match[2] ?? match[3])));
  if (statedRates.size > 1 || (!statedRates.size && query.includes('%'))) return undefined;
  const [statedRate] = statedRates;
  if (statedRate !== undefined && ![7, 8, 9].includes(statedRate)) return undefined;

  const effectiveDate = targetDate && /^\d{4}-\d{2}-\d{2}$/.test(targetDate)
    ? targetDate
    : inferGstSupplyEffectiveDate(query);
  const datedRate = effectiveDate && /^\d{4}-\d{2}-\d{2}$/.test(effectiveDate)
    ? (effectiveDate < '2007-07-01' ? undefined : effectiveDate < '2023-01-01' ? 7 : effectiveDate < '2024-01-01' ? 8 : 9)
    : undefined;
  if (datedRate !== undefined && statedRate !== undefined && statedRate !== datedRate) return undefined;
  const distinctDates = new Set<string>();
  for (const m of query.matchAll(/\b(\d{1,2})\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(20\d{2})\b/gi)) {
    const month = GST_MONTH_NUMBERS[m[2].toLowerCase()];
    if (month) distinctDates.add(`${m[3]}-${month}-${m[1].padStart(2, '0')}`);
  }
  for (const m of query.matchAll(/\b(20\d{2})-(\d{2})-(\d{2})\b/g)) {
    distinctDates.add(`${m[1]}-${m[2]}-${m[3]}`);
  }
  for (const m of query.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(20\d{2})\b/g)) {
    distinctDates.add(`${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`);
  }
  if (distinctDates.size > 1) return undefined;

  const rate = BigInt(datedRate ?? statedRate ?? 9);
  if (rate < 9n && isExclusive && statedRate === undefined && !/\bgst[- ]?registered\b/i.test(query)) {
    return undefined;
  }
  const assumption = `Assumes a local standard-rated supply made by a GST-registered business at ${rate}% GST.`;
  let boundRecordId = rate === 8n
    ? 'GST_RATE_8_PERCENT_2023'
    : rate === 7n
      ? 'GST_RATE_7_PERCENT'
      : 'IRAS_GST_STANDARD_RATED_OUTPUT_GUIDE';

  // Section 16 establishes the rate only. Use it for an explicit,
  // standalone rate calculation, never to decide registration or taxability.
  if (eligibleRecords && statedRate === 9 && rate === 9n &&
      !eligibleRecords.some(record => record.id === boundRecordId)) {
    const nonMonetary = mentions.reduceRight((s, m) => s.slice(0, m.index) + ' ' + s.slice(m.end), text);
    if (!/\b(?:local|singapore|standard[- ]rated)\b/i.test(query) ||
        /\b(?:register|registration|unregistered|whether|eligible|eligibility|exemption|transitional|reverse charge|refund|foreign|overseas|should|must|can|not|non[- ]registered|exempt|imports?|exports?|filing|deadline|penalty|credit note|input|cross[- ]border|liability)\b/i.test(query) ||
        /\b(?:19|20)\d{2}\b/.test(nonMonetary) && !effectiveDate) return;
    const record = admittedSection16Rate(eligibleRecords, effectiveDate ?? getSingaporeDateString());
    if (!record || record.id !== 'GST_RATE_9_PERCENT' || Number(getSourceRatePercent(record)) !== statedRate ||
        new SourceFreshnessManager().evaluateSourceFreshness(record) !== 'ACTIVE_CURRENT') return;
    boundRecordId = record.id;
  }

  const rateNum = Number(rate);
  if (isInclusive) {
    const denominator = 100n + rate;
    const outputTaxCents = roundHalfUpDiv(amountCents * rate, denominator);
    const netCents = amountCents - outputTaxCents;
    if (depositCents !== undefined) {
      if (depositCents > amountCents) return undefined;
      const remainingCents = amountCents - depositCents;
      const directAnswer = `For a ${formatSgdFromCents(amountCents)} GST-inclusive local standard-rated supply at ${rateNum}%, the output GST payable to IRAS on the full supply is ${formatSgdFromCents(outputTaxCents)} (tax fraction ${rateNum}/${Number(denominator)}) and the net GST-exclusive value is ${formatSgdFromCents(netCents)}. With ${formatSgdFromCents(depositCents)} deposit collected towards gross, the remaining balance payable is ${formatSgdFromCents(remainingCents)}.`;
      return {
        id: 'PRACTICAL_GST_STANDARD_INCLUSIVE',
        sourceRecordId: boundRecordId,
        certainty: 'DETERMINISTIC',
        directAnswer,
        calculationBreakdown: [
          `Gross GST-inclusive amount: ${formatSgdFromCents(amountCents)}.`,
          `Output GST (${rateNum}/${Number(denominator)} × ${formatSgdFromCents(amountCents)}): ${formatSgdFromCents(outputTaxCents)}.`,
          `Net GST-exclusive value (${formatSgdFromCents(amountCents)} - ${formatSgdFromCents(outputTaxCents)}): ${formatSgdFromCents(netCents)}.`,
          `Deposit collected towards gross: ${formatSgdFromCents(depositCents)}.`,
          `Remaining balance payable (${formatSgdFromCents(amountCents)} - ${formatSgdFromCents(depositCents)}): ${formatSgdFromCents(remainingCents)}.`
        ],
        conditionsAndAssumptions: [assumption],
        summaryText: directAnswer,
        derivedNumericValues: [
          centsToNumber(amountCents),
          rateNum,
          centsToNumber(outputTaxCents),
          centsToNumber(netCents),
          centsToNumber(depositCents),
          centsToNumber(remainingCents)
        ]
      };
    }
    const directAnswer = `For a ${formatSgdFromCents(amountCents)} GST-inclusive local standard-rated supply at ${rateNum}%, the output GST payable to IRAS is ${formatSgdFromCents(outputTaxCents)} (tax fraction ${rateNum}/${Number(denominator)}), and the net GST-exclusive value of supply is ${formatSgdFromCents(netCents)}.`;
    return {
      id: 'PRACTICAL_GST_STANDARD_INCLUSIVE',
      sourceRecordId: boundRecordId,
      certainty: 'DETERMINISTIC',
      directAnswer,
      calculationBreakdown: [
        `Gross GST-inclusive amount: ${formatSgdFromCents(amountCents)}.`,
        `Output GST (${rateNum}/${Number(denominator)} × ${formatSgdFromCents(amountCents)}): ${formatSgdFromCents(outputTaxCents)}.`,
        `Net GST-exclusive value (${formatSgdFromCents(amountCents)} - ${formatSgdFromCents(outputTaxCents)}): ${formatSgdFromCents(netCents)}.`
      ],
      conditionsAndAssumptions: [
        assumption
      ],
      summaryText: directAnswer,
      derivedNumericValues: [centsToNumber(amountCents), rateNum, centsToNumber(outputTaxCents), centsToNumber(netCents)]
    };
  }

  const outputTaxCents = roundHalfUpDiv(amountCents * rate, 100n);
  const grossCents = amountCents + outputTaxCents;
  if (depositCents !== undefined) {
    if (depositCents > grossCents) return undefined;
    const remainingCents = grossCents - depositCents;
    const directAnswer = `For a ${formatSgdFromCents(amountCents)} GST-exclusive local standard-rated supply at ${rateNum}%, the output GST payable to IRAS on the full supply is ${formatSgdFromCents(outputTaxCents)} and the gross GST-inclusive invoice total is ${formatSgdFromCents(grossCents)} (net ${formatSgdFromCents(amountCents)}). With ${formatSgdFromCents(depositCents)} deposit collected towards gross, the remaining balance payable is ${formatSgdFromCents(remainingCents)}.`;
    return {
      id: 'PRACTICAL_GST_STANDARD_EXCLUSIVE',
      sourceRecordId: boundRecordId,
      certainty: 'DETERMINISTIC',
      directAnswer,
      calculationBreakdown: [
        `Net GST-exclusive value: ${formatSgdFromCents(amountCents)}.`,
        `Output GST (${rateNum}% × ${formatSgdFromCents(amountCents)}): ${formatSgdFromCents(outputTaxCents)}.`,
        `Gross GST-inclusive invoice total: ${formatSgdFromCents(grossCents)}.`,
        `Deposit collected towards gross: ${formatSgdFromCents(depositCents)}.`,
        `Remaining balance payable (${formatSgdFromCents(grossCents)} - ${formatSgdFromCents(depositCents)}): ${formatSgdFromCents(remainingCents)}.`
      ],
      conditionsAndAssumptions: [assumption],
      summaryText: directAnswer,
      derivedNumericValues: [
        centsToNumber(amountCents),
        rateNum,
        centsToNumber(outputTaxCents),
        centsToNumber(grossCents),
        centsToNumber(depositCents),
        centsToNumber(remainingCents)
      ]
    };
  }

  const directAnswer = `For a ${formatSgdFromCents(amountCents)} GST-exclusive local standard-rated supply at ${rateNum}%, the output GST payable to IRAS is ${formatSgdFromCents(outputTaxCents)} and the gross GST-inclusive invoice total is ${formatSgdFromCents(grossCents)}.`;
  return {
    id: 'PRACTICAL_GST_STANDARD_EXCLUSIVE',
    sourceRecordId: boundRecordId,
    certainty: 'DETERMINISTIC',
    directAnswer,
    calculationBreakdown: [
      `Net GST-exclusive value: ${formatSgdFromCents(amountCents)}.`,
      `Output GST (${rateNum}% × ${formatSgdFromCents(amountCents)}): ${formatSgdFromCents(outputTaxCents)}.`,
      `Gross GST-inclusive invoice total: ${formatSgdFromCents(grossCents)}.`
    ],
    conditionsAndAssumptions: [
      assumption
    ],
    summaryText: directAnswer,
    derivedNumericValues: [centsToNumber(amountCents), rateNum, centsToNumber(outputTaxCents), centsToNumber(grossCents)]
  };
}

function evaluateSection14NRenovation(query: string, targetDate?: string): SingaporeTaxPracticalResult | undefined {
  if (!/\b(?:section\s*14n|14n|renovat\w*|refurbish\w*|r&r)\b/i.test(query)) return undefined;
  if (!/\b(?:tax|deduct\w*|write[\s-]*off|ya\b|year\s+of\s+assessment|corporate|claim\s+each\s+year|3\s+years|three\s+years|normal\s+3\s+years|three[\s-]year\s+write[\s-]off|annual\s+deduction)\b/i.test(query)) return undefined;
  if (hasUnresolvedSection14NBasisPeriod(query)) return undefined;
  if ((targetDate && targetDate < '2025-01-01') || /\b(?:ya|year\s+of\s+assessment)\s*20(?:1\d|2[0-4])\b/i.test(query)) {
    return undefined;
  }

  const { mentions: rawMentions, text } = getSanitizedSgdMentions(query);
  const mentions = rawMentions.filter(mention => {
    const around = text.slice(Math.max(0, mention.index - 25), Math.min(text.length, mention.end + 35));
    return !(mention.cents === 30_000_000n && /\b(?:cap|limit|threshold|maximum|3-year)\b/i.test(around));
  });
  if (mentions.length !== 1) return undefined;

  const amountCents = mentions[0].cents;
  // IRAS Section 14N guide, para 5.3. A transaction date alone is not a YA.
  const years = new Set([...query.matchAll(/\b(?:ya|year of assessment)\s*:?\s*(20\d{2})\b/gi)].map(m => Number(m[1])));
  if (years.size > 1) return undefined;
  const [ya] = years;
  if (ya && ya < 2025) return undefined;
  const start = ya && 2025 + 3 * Math.floor((ya - 2025) / 3);
  const period = start ? 'YA ' + start + ' to YA ' + (start + 2) : 'confirm the YA from the basis period';
  const capCents = 30_000_000n;
  const qualifyingCents = amountCents <= capCents ? amountCents : capCents;
  const excessCents = amountCents > capCents ? amountCents - capCents : 0n;
  const annualThreeYearCents = roundHalfUpDiv(qualifyingCents, 3n);

  const capMessage = excessCents > 0n
    ? ` Since ${formatSgdFromCents(amountCents)} exceeds the SGD 300,000.00 cap for the fixed 3-year period (assuming no prior R&R claims in that period), ${formatSgdFromCents(qualifyingCents)} qualifies and the excess ${formatSgdFromCents(excessCents)} is non-deductible.`
    : '';
  const directAnswer = `Under Section 14N of the Income Tax Act 1947 (for qualifying non-structural renovation and refurbishment works such as flooring, fixed partitions, and lighting), the company may claim either the standard straight-line deduction of ${formatSgdFromCents(annualThreeYearCents)} per Year of Assessment over 3 consecutive YAs, or elect an irrevocable 1-year write-off of ${formatSgdFromCents(qualifyingCents)} in 1 YA (available from YA 2025 onwards), subject to the SGD 300,000.00 cap per fixed 3-year period (${period}).${capMessage} Any accounting depreciation on capitalised renovation costs is disallowed and replaced by this Section 14N deduction.`;

  return {
    id: 'PRACTICAL_SECTION_14N_RR',
    sourceRecordId: 'ITA_SEC14N_RENOVATION_REFURBISHMENT',
    certainty: 'CONDITIONAL',
    directAnswer,
    calculationBreakdown: [
      `Stated R&R expenditure: ${formatSgdFromCents(amountCents)} (fixed 3-year period cap: SGD 300,000.00).`,
      `Standard 3-year Section 14N schedule (1/3 per YA): ${formatSgdFromCents(annualThreeYearCents)} per YA across 3 consecutive YAs.`,
      `Irrevocable 1-year write-off election (from YA 2025): ${formatSgdFromCents(qualifyingCents)} in 1 YA.`
    ],
    conditionsAndAssumptions: [
      'Works must be qualifying non-structural R&R costs (not structural alterations or fine art) for a continuing trade or business.',
      `Remaining balance of the SGD 300,000.00 fixed 3-year cap (${period}) must accommodate the claim, and costs must not be claimed concurrently under Section 14(1)(c) repairs or Sections 19/19A capital allowances.`
    ],
    summaryText: directAnswer,
    derivedNumericValues: [
      centsToNumber(amountCents),
      centsToNumber(qualifyingCents),
      centsToNumber(annualThreeYearCents),
      300_000,
      ...(excessCents > 0n ? [centsToNumber(excessCents)] : [])
    ]
  };
}

// Keep user-supplied assumptions out of verified tax results.
export function illustrativeAllocation(query: string): string | undefined {
  if (needsSeparateMedicalReview(query)) return;
  if (hasForeignCurrency(query) || /\b(?:or|not|incorrect|instead|except|gst|excluding|wrong|does|whether|verify|confirm|refund|minus|less|portable|pmbs|tmis)\b|[-−]\s*(?:SGD|S?\$)/i.test(query)) return;
  const { mentions, text } = getSanitizedSgdMentions(query);
  if (mentions.length !== (query.match(/\bSGD\b|\$/gi) || []).length) return;
  const label = 'Illustration using your assumptions only. Tax eligibility and the applicable rules remain unverified. ';
  const fmt = formatSgdFromCents;
  if (mentions.length === 2 && /\bmedical\b/i.test(text) && /\bqualifying\b/i.test(text) &&
      !/\brenovation\b/i.test(text) && text.split('%').length === 2) {
    const rate = /(?<![\d.,-])\b([1-9]\d?)\s*%\s+cap\b/i.exec(text);
    const inputs = medicalInputs(query);
    if (!rate || !inputs) return;
    const cap = roundHalfUpDiv(inputs.remunerationCents * BigInt(rate[1]),100n);
    const within = inputs.medicalCents < cap ? inputs.medicalCents : cap;
    return label + rate[1]+'% of '+fmt(inputs.remunerationCents)+' is '+fmt(cap)+'. Of '+fmt(inputs.medicalCents)+
      ' in medical costs, '+fmt(within)+' falls within that assumed cap and '+fmt(inputs.medicalCents-within)+' exceeds it.';
  }
  if (mentions.length !== 1 || !/\b(?:renovation|refurbishment|section\s*14n)\b/i.test(text) ||
      !/\b(?:eligible|qualifying)\b/i.test(text) || !/\bwithin (?:the )?(?:limit|cap)\b/i.test(text) ||
      /%|\b(?:medical|months?|accelerated|ineligible|non.qualifying|structural)\b/i.test(text)) return;
  const periods = [...text.matchAll(/(?<![\d.,-])\b(\d{1,2}|one|two|three|four|five)[ -]years?\b/gi)];
  if (periods.length !== 1 || !/\b(?:write.off|each year|straight.line|evenly)\b/i.test(text)) return;
  const count = periods[0][1].toLowerCase();
  const years = Number(count) || ['','one','two','three','four','five'].indexOf(count);
  if (years <= 0 || mentions[0].cents % BigInt(years)) return;
  return label+'Spreading '+fmt(mentions[0].cents)+' evenly over '+years+' years gives '+fmt(mentions[0].cents/BigInt(years))+' per year.';
}

function medicalInputs(query: string) {
  const { mentions, text } = getSanitizedSgdMentions(query);
  if (mentions.length < 2) return undefined;

  let medicalCents: bigint | undefined;
  let remunerationCents: bigint | undefined;

  for (let i = 0; i < mentions.length; i++) {
    const mention = mentions[i];
    const prevEnd = i > 0 ? mentions[i - 1].end : 0;
    const nextStart = i + 1 < mentions.length ? mentions[i + 1].index : text.length;
    const rawBefore = text.slice(Math.max(prevEnd, mention.index - 60), mention.index);
    const rawAfter = text.slice(mention.end, Math.min(nextStart, mention.end + 60));
    const beforeClause = rawBefore.replace(/^[\s\S]*?(?:[.;,]|\b(?:and|while|with|whereas|given)\b)\s*/i, '');
    const afterClause = rawAfter.replace(/\s*(?:[.;,]|\b(?:and|while|with|whereas|given)\b)[\s\S]*$/i, '');
    const clauseText = `${beforeClause} ${afterClause}`;
    const nearMedical = /\bmedical\b/i.test(clauseText);
    const nearRemuneration = /\b(?:remuneration|payroll|salaries|salary)\b/i.test(clauseText);

    if (nearMedical && !nearRemuneration && medicalCents === undefined) {
      medicalCents = mention.cents;
    } else if (nearRemuneration && !nearMedical && remunerationCents === undefined) {
      remunerationCents = mention.cents;
    }
  }

  if (medicalCents === undefined || remunerationCents === undefined) return undefined;

  return { medicalCents, remunerationCents };
}

// These require contribution or premium details beyond the two aggregate inputs.
function needsSeparateMedicalReview(query: string): boolean {
  return /\b(?:medi[\s-]?save|amcs|riders?|co[\s-]?payments?)\b/i.test(query);
}

function evaluateMedicalExpenseCap(query: string): SingaporeTaxPracticalResult | undefined {
  if (needsSeparateMedicalReview(query)) return;
  if (!/\bmedical\b/i.test(query)) return undefined;
  if (!/\b(?:remuneration|payroll|salaries|salary)\b/i.test(query)) return undefined;
  if (!/(?:\b(?:tax|deduct\w*|corporate|company|add[\s-]*back|cap|section\s*14\(5\)|allowed\s+and\s+disallowed|disallowed|deduction)\b|\b[12]%)/i.test(query)) return undefined;
  if (/\b(?:input\s+tax|input\s+gst|gst\s+claim|claim\s+gst)\b/i.test(query)) return undefined;

  const inputs = medicalInputs(query);
  if (!inputs) return;
  const { medicalCents, remunerationCents } = inputs;

  const portablePattern = /\b(?:portable\s+medical\s+benefits?\s+scheme|pmbs|transferable\s+medical\s+insurance\s+scheme|tmis|portable\s+(?:inpatient\s+)?(?:medical\s+)?shield(?:\s+plans?)?)\b/gi;
  const portableMatches = [...query.matchAll(portablePattern)];
  const hasPortableScheme = portableMatches.length > 0 && !portableMatches.some(
    m => m.index !== undefined && (isNegatedImmediatelyBefore(query, m.index, 55) || hasNegationInSameClause(query, m.index))
  );
  const capPercent = hasPortableScheme ? 2n : 1n;

  const capCents = roundHalfUpDiv(remunerationCents * capPercent, 100n);
  const deductibleCents = medicalCents <= capCents ? medicalCents : capCents;
  const disallowedCents = medicalCents > capCents ? medicalCents - capCents : 0n;

  const directAnswer = `Under Section 14(5) of the Income Tax Act 1947, the applicable deduction cap is ${Number(capPercent)}% of total qualifying employee remuneration (${Number(capPercent)}% × ${formatSgdFromCents(remunerationCents)} = ${formatSgdFromCents(capCents)})${hasPortableScheme ? ' because a qualifying portable medical benefits scheme applies' : ' assuming the ordinary cap applies without additional qualifying benefits'}. Out of ${formatSgdFromCents(medicalCents)} in medical expenses incurred, ${formatSgdFromCents(deductibleCents)} is tax-deductible and ${formatSgdFromCents(disallowedCents)} is non-deductible and must be added back in the corporate tax computation.`;

  return {
    id: 'PRACTICAL_SECTION_14_5_MEDICAL_CAP',
    sourceRecordId: 'ITA_SEC14_5_MEDICAL_EXPENSE_CAP',
    certainty: 'DETERMINISTIC',
    directAnswer,
    calculationBreakdown: [
      `Total qualifying employee remuneration: ${formatSgdFromCents(remunerationCents)}.`,
      `Applicable Section 14(5) cap (${Number(capPercent)}%): ${formatSgdFromCents(capCents)}.`,
      `Tax-deductible medical expenses: ${formatSgdFromCents(deductibleCents)}.`,
      `Non-deductible excess to add back: ${formatSgdFromCents(disallowedCents)}.`
    ],
    conditionsAndAssumptions: [
      'Assumes total employee remuneration includes salaries, allowances, bonuses, directors\' remuneration, and employer CPF contributions, while excluding directors\' fees, medical expenses, skills development levy, and benefits-in-kind.'
    ],
    summaryText: directAnswer,
    derivedNumericValues: [
      centsToNumber(medicalCents),
      centsToNumber(remunerationCents),
      Number(capPercent),
      centsToNumber(capCents),
      centsToNumber(deductibleCents),
      centsToNumber(disallowedCents)
    ]
  };
}

function evaluatePrivateCarExpenses(query: string): SingaporeTaxPracticalResult | undefined {
  if (!/\b(?:s-plate\w*|private\s+passenger\s+(?:motor\s+)?car|passenger\s+(?:motor\s+)?car)\b/i.test(query)) return undefined;
  if (!/\b(?:corporate\s+(?:income\s+)?tax|income\s+tax|tax[\s-]*deduct\w*|deduct\w*|section\s*15\(1\)\(k\)|add[\s-]*back)\b/i.test(query)) return undefined;
  if (/\b(?:input\s+tax|input\s+gst|claim\s+gst|gst\s+on)\b/i.test(query)) return undefined;
  if (/\b(?:car[\s-]*hire|driving[\s-]*(?:school|instruction)|taxi|private[\s-]*hire|foreign[\s-]*registered|exclusively\s+outside\s+singapore|before\s+1\s+apr(?:il)?\s+1998|199[0-7])\b/i.test(query)) {
    return undefined;
  }

  const { mentions } = getSanitizedSgdMentions(query);
  const expenseCents = mentions.length === 1 ? mentions[0].cents : undefined;

  const directAnswer = expenseCents !== undefined
    ? `No — SGD 0.00 is tax-deductible. Under Section 15(1)(k) of the Income Tax Act 1947, the full ${formatSgdFromCents(expenseCents)} of running and operating expenses (such as petrol, maintenance, parking, ERP, road tax, and motor insurance) incurred on an S-plated private passenger motor car is completely non-deductible and must be added back in the corporate tax computation, even when used by a director or employee for business purposes such as client visits.`
    : `No — SGD 0.00 is tax-deductible. Under Section 15(1)(k) of the Income Tax Act 1947, running and operating expenses (including petrol, maintenance, parking, ERP, road tax, and motor insurance) incurred on an S-plated private passenger motor car are completely non-deductible and must be added back in the corporate tax computation, even when used for business purposes such as client visits.`;

  return {
    id: 'PRACTICAL_SECTION_15_1_K_MOTOR_CAR',
    sourceRecordId: 'ITA_SEC15_1_K_MOTOR_CAR',
    certainty: 'CONDITIONAL',
    directAnswer,
    calculationBreakdown: [
      ...(expenseCents !== undefined ? [`Stated S-plated motor car expenses: ${formatSgdFromCents(expenseCents)}.`] : []),
      'Tax-deductible amount: SGD 0.00.',
      ...(expenseCents !== undefined ? [`Non-deductible add-back in corporate tax computation: ${formatSgdFromCents(expenseCents)}.`] : [])
    ],
    conditionsAndAssumptions: [
      'Assumes the company is not carrying on a car-hire or driving-instruction business, is not operating a qualifying taxi under Section 15(1)(k)(i) and Section 15(2D), and is not using a qualifying foreign-registered car exclusively outside Singapore.',
      'Capital allowances under Sections 19 and 19A are also generally disallowed on S-plated private passenger cars, and any accounting depreciation must be added back.'
    ],
    summaryText: directAnswer,
    derivedNumericValues: expenseCents !== undefined ? [0, centsToNumber(expenseCents)] : [0]
  };
}

function evaluateSuteOrPte(query: string, targetDate?: string): SingaporeTaxPracticalResult | undefined {
  const isSute = /\b(?:sute|start[\s-]?up\s+(?:tax\s+)?exemption|startup\s+(?:tax\s+)?exemption)\b/i.test(query);
  const isPte = /\b(?:partial\s+tax\s+exemption|pte(?!\.?\s*ltd\b))\b/i.test(query);
  if (!isSute && !isPte) return undefined;
  if (!/\b(?:chargeable(?:\s+income)?|tax[\s-]*exempt\w*|how\s+much\b[\s\S]{0,80}\bexempt\w*|exemption\s+amount|still\s+taxable|remaining\s+amounts?)\b/i.test(query)) return undefined;
  if (/\b(?:ya|year\s+of\s+assessment)\s*(?:19\d{2}|200\d|201\d)\b/i.test(query) ||
      (targetDate && /^\d{4}-\d{2}-\d{2}$/.test(targetDate) && targetDate < '2020-01-01')) {
    return undefined;
  }

  const { mentions, text } = getSanitizedSgdMentions(query);
  if (isSute && (isPte || mentions.length !== 1 || hasForeignCurrency(query) ||
      /\b(?:ineligible|not eligible|do not qualify|does not qualify|not qualifying|fourth YA|4th YA)\b/i.test(query) ||
      !/\b(?:chargeable income|taxable profit|normal income)\b/i.test(text))) return;
  let ciCents: bigint | undefined;
  for (const mention of mentions) {
    const around = text.slice(Math.max(0, mention.index - 55), Math.min(text.length, mention.end + 45));
    if (/\b(?:chargeable\s+income|taxable\s+profit|normal\s+income)\b/i.test(around)) {
      ciCents = mention.cents;
      break;
    }
  }
  if (ciCents === undefined && mentions.length === 1) {
    ciCents = mentions[0].cents;
  }
  if (ciCents === undefined) return undefined;

  if (isSute) {
    const tier1Cap = 10_000_000n;
    const tier2Cap = 10_000_000n;
    const tier1Input = ciCents <= tier1Cap ? ciCents : tier1Cap;
    const tier1Exempt = roundHalfUpDiv(tier1Input * 75n, 100n);
    const remAfterTier1 = ciCents > tier1Cap ? ciCents - tier1Cap : 0n;
    const tier2Input = remAfterTier1 <= tier2Cap ? remAfterTier1 : tier2Cap;
    const tier2Exempt = roundHalfUpDiv(tier2Input * 50n, 100n);
    const totalExempt = tier1Exempt + tier2Exempt;
    const netTaxable = ciCents - totalExempt;
    const taxAt17 = roundHalfUpDiv(netTaxable * 17n, 100n);

    const breakdownText = tier2Input > 0n
      ? `75% of the first ${formatSgdFromCents(tier1Input)} (${formatSgdFromCents(tier1Exempt)}) plus 50% of the next ${formatSgdFromCents(tier2Input)} (${formatSgdFromCents(tier2Exempt)})`
      : `75% of ${formatSgdFromCents(tier1Input)} (${formatSgdFromCents(tier1Exempt)})`;
    const directAnswer = `Under the Start-Up Tax Exemption (SUTE) scheme on normal chargeable income of ${formatSgdFromCents(ciCents)}, ${formatSgdFromCents(totalExempt)} is tax-exempt (${breakdownText}), leaving ${formatSgdFromCents(netTaxable)} chargeable to tax at the 17% corporate income tax rate — resulting in corporate tax payable of ${formatSgdFromCents(taxAt17)} (before any applicable CIT rebate).`;

    return {
      id: 'PRACTICAL_SUTE_EXEMPTION',
      sourceRecordId: 'ITA_SUTE_PTE_TAX_EXEMPTION',
      certainty: 'CONDITIONAL',
      directAnswer,
      calculationBreakdown: [
        `Normal chargeable income: ${formatSgdFromCents(ciCents)}.`,
        `Tier 1 (75% of first ${formatSgdFromCents(tier1Input)}): ${formatSgdFromCents(tier1Exempt)} exempt.`,
        ...(tier2Input > 0n ? [`Tier 2 (50% of next ${formatSgdFromCents(tier2Input)}): ${formatSgdFromCents(tier2Exempt)} exempt.`] : []),
        `Total SUTE tax-exempt income: ${formatSgdFromCents(totalExempt)}.`,
        `Net taxable income: ${formatSgdFromCents(netTaxable)}; tax at 17%: ${formatSgdFromCents(taxAt17)}.`
      ],
      conditionsAndAssumptions: [
        'SUTE applies for the first 3 consecutive YAs to a qualifying newly incorporated Singapore-incorporated tax-resident company (excluding investment holding and property development companies for sale/investment) with direct beneficial ownership throughout the basis period by no more than 20 shareholders, all individuals or including at least one individual holding at least 10% of issued ordinary shares.'
      ],
      summaryText: directAnswer,
      derivedNumericValues: [
        centsToNumber(ciCents),
        centsToNumber(totalExempt),
        centsToNumber(tier1Exempt),
        ...(tier2Input > 0n ? [centsToNumber(tier2Exempt)] : []),
        centsToNumber(netTaxable),
        centsToNumber(taxAt17)
      ]
    };
  }

  const tier1Cap = 1_000_000n;
  const tier2Cap = 19_000_000n;
  const tier1Input = ciCents <= tier1Cap ? ciCents : tier1Cap;
  const tier1Exempt = roundHalfUpDiv(tier1Input * 75n, 100n);
  const remAfterTier1 = ciCents > tier1Cap ? ciCents - tier1Cap : 0n;
  const tier2Input = remAfterTier1 <= tier2Cap ? remAfterTier1 : tier2Cap;
  const tier2Exempt = roundHalfUpDiv(tier2Input * 50n, 100n);
  const totalExempt = tier1Exempt + tier2Exempt;
  const netTaxable = ciCents - totalExempt;
  const taxAt17 = roundHalfUpDiv(netTaxable * 17n, 100n);

  const breakdownText = tier2Input > 0n
    ? `75% of the first ${formatSgdFromCents(tier1Input)} (${formatSgdFromCents(tier1Exempt)}) plus 50% of the next ${formatSgdFromCents(tier2Input)} (${formatSgdFromCents(tier2Exempt)})`
    : `75% of ${formatSgdFromCents(tier1Input)} (${formatSgdFromCents(tier1Exempt)})`;
  const directAnswer = `Under the Partial Tax Exemption (PTE) scheme (YA 2020 onwards) on normal chargeable income of ${formatSgdFromCents(ciCents)}, ${formatSgdFromCents(totalExempt)} is tax-exempt (${breakdownText}), leaving ${formatSgdFromCents(netTaxable)} chargeable to tax at the 17% corporate income tax rate — resulting in corporate tax payable of ${formatSgdFromCents(taxAt17)} (before any applicable CIT rebate).`;

  return {
    id: 'PRACTICAL_PTE_EXEMPTION',
    sourceRecordId: 'ITA_SUTE_PTE_TAX_EXEMPTION',
    certainty: 'DETERMINISTIC',
    directAnswer,
    calculationBreakdown: [
      `Normal chargeable income: ${formatSgdFromCents(ciCents)}.`,
      `Tier 1 (75% of first ${formatSgdFromCents(tier1Input)}): ${formatSgdFromCents(tier1Exempt)} exempt.`,
      ...(tier2Input > 0n ? [`Tier 2 (50% of next ${formatSgdFromCents(tier2Input)}): ${formatSgdFromCents(tier2Exempt)} exempt.`] : []),
      `Total PTE tax-exempt income: ${formatSgdFromCents(totalExempt)}.`,
      `Net taxable income: ${formatSgdFromCents(netTaxable)}; tax at 17%: ${formatSgdFromCents(taxAt17)}.`
    ],
    conditionsAndAssumptions: [
      'Applies to normal chargeable income taxable at the prevailing 17% rate from YA 2020 onwards (maximum exemption SGD 102,500.00 per YA).'
    ],
    summaryText: directAnswer,
    derivedNumericValues: [
      centsToNumber(ciCents),
      centsToNumber(totalExempt),
      centsToNumber(tier1Exempt),
      ...(tier2Input > 0n ? [centsToNumber(tier2Exempt)] : []),
      centsToNumber(netTaxable),
      centsToNumber(taxAt17)
    ]
  };
}

function evaluateFirstAccountsBasisPeriod(query: string): SingaporeTaxPracticalResult | undefined {
  if (!/\bbasis\s+period\b|\byear\s+of\s+assessment\b/i.test(query)) return undefined;
  if (!/\b(?:first\s+(?:set\s+of\s+)?(?:financial\s+statements|accounts)|newly\s+incorporated|incorporation)\b/i.test(query)) return undefined;
  if (/\b(?:2[5-9]|[3-9]\d|\d{3,})[\s-]*months?\b/i.test(query)) return undefined;

  const monthMatch = /\b(1[3-9]|2[0-4])[\s-]*months?\b/i.exec(query);
  const exceedsTwelve = Boolean(monthMatch) || /\b(?:exceed(?:s|ing)?|more\s+than|longer\s+than|over)\s+12\s+months?\b/i.test(query);
  if (!exceedsTwelve) return undefined;

  if (monthMatch) {
    const totalMonths = Number(monthMatch[1]);
    const firstPeriodMonths = totalMonths - 12;
    const secondPeriodMonths = 12;
    const directAnswer = `Because a corporate tax basis period generally cannot exceed 12 months, IRAS requires splitting the ${totalMonths}-month first financial statements into two separate basis periods assessed across two consecutive Years of Assessment (YAs), anchored backwards 12 months from the chosen first Financial Year End (FYE): (1) First YA basis period = the initial ${firstPeriodMonths} months from incorporation up to the day before the final 12-month period; (2) Second YA basis period = the final ${secondPeriodMonths} months ending on the first FYE. Income and expenses must be directly identified and attributed to each basis period from actual accounting records (or time-apportioned only where direct identification is not reasonably practicable), with separate tax computations and returns filed for each YA.`;

    return {
      id: 'PRACTICAL_BASIS_PERIOD_FIRST_ACCOUNTS',
      sourceRecordId: 'IRAS_BASIS_PERIOD_FIRST_ACCOUNTS',
      certainty: 'DETERMINISTIC',
      directAnswer,
      calculationBreakdown: [
        `First financial statements duration: ${totalMonths} months (> 12-month maximum basis period).`,
        `Second basis period (anchored backwards from first FYE): ${secondPeriodMonths} months.`,
        `First basis period (from incorporation): ${firstPeriodMonths} months.`
      ],
      conditionsAndAssumptions: [
        'Each YA is the calendar year following the calendar year in which its respective basis period ends (preceding-year assessment basis).',
        'Direct attribution from accounting records is required where practicable; time apportionment applies only where direct identification is not reasonably practicable.'
      ],
      summaryText: directAnswer,
      derivedNumericValues: [totalMonths, firstPeriodMonths, secondPeriodMonths]
    };
  }

  const directAnswer = 'Because a corporate tax basis period generally cannot exceed 12 months, IRAS requires splitting first financial statements covering more than 12 months into two separate basis periods assessed across two consecutive Years of Assessment (YAs): anchor the second basis period as the final 12 months ending on the first Financial Year End (FYE), and treat the initial months from incorporation up to the day before that 12-month period as the first basis period, attributing income and expenses directly from accounting records (or time-apportioning where direct identification is not practicable) and filing separate tax computations and returns for each YA.';
  return {
    id: 'PRACTICAL_BASIS_PERIOD_FIRST_ACCOUNTS',
    sourceRecordId: 'IRAS_BASIS_PERIOD_FIRST_ACCOUNTS',
    certainty: 'DETERMINISTIC',
    directAnswer,
    calculationBreakdown: [
      'Maximum corporate tax basis period: 12 months.',
      'Second basis period: final 12 months ending on the first FYE.',
      'First basis period: initial months from incorporation up to the day before the 12-month second basis period.'
    ],
    conditionsAndAssumptions: [
      'Each YA is the calendar year immediately following the calendar year in which the respective basis period ends.'
    ],
    summaryText: directAnswer,
    derivedNumericValues: [12]
  };
}

/**
 * Deterministic practical tax and GST evaluators backed by verified IRAS records.
 * Uses integer-cent BigInt arithmetic for all monetary computations.
 */
export function evaluateSingaporeTaxPractical(
  query: string,
  eligibleRecords?: AuthoritativeSourceRecord[],
  targetDate?: string
): SingaporeTaxPracticalResult[] {
  if (typeof query !== 'string' || !query.trim()) return [];
  const normalized = query.normalize('NFC');
  const results: SingaporeTaxPracticalResult[] = [];

  const maybePush = (result: SingaporeTaxPracticalResult | undefined) => {
    if (result && !results.some(existing => existing.sourceRecordId === result.sourceRecordId)) {
      results.push(result);
    }
  };

  if (formCriteriaCoverPeriod(normalized, targetDate)) maybePush(evaluateFormCsEligibility(normalized));
  else maybePush(evaluateHistoricalFormRevenue(normalized, eligibleRecords, targetDate));
  maybePush(evaluateGstRegistrationTimeline(normalized));
  maybePush(evaluateStandardRatedOutputGst(normalized, eligibleRecords, targetDate));
  maybePush(evaluateSection14NRenovation(normalized, targetDate));
  maybePush(evaluateMedicalExpenseCap(normalized));
  maybePush(evaluatePrivateCarExpenses(normalized));
  maybePush(evaluateSuteOrPte(normalized, targetDate));
  maybePush(evaluateFirstAccountsBasisPeriod(normalized));

  return results;
}

const MEDICAL_AND_MOTOR_BOILERPLATE_PATTERN = /^(?:Nature of the expense and what was acquired or supplied|Business purpose and any private element of the expense|Whether the expenditure is capital or revenue in nature|Invoices, receipts or other records supporting the expense and business purpose)$/i;
const SECTION_14N_RR_BOILERPLATE_PATTERN = /^(?:Description and scope of the renovation or refurbishment work|Whether the work is a repair, structural alteration or improvement|Nature of the expense and what was acquired or supplied|Business purpose and any private element of the expense|Whether the expenditure is capital or revenue in nature|Invoices, receipts or other records supporting the expense and business purpose)$/i;

export function filterRedundantPracticalMissingFacts(
  missingFacts: readonly string[],
  practicalIds: readonly string[]
): string[] {
  const hasSection14NRr = practicalIds.includes('PRACTICAL_SECTION_14N_RR');
  const hasMedicalOrCar =
    practicalIds.includes('PRACTICAL_SECTION_14_5_MEDICAL_CAP') ||
    practicalIds.includes('PRACTICAL_SECTION_15_1_K_MOTOR_CAR');

  if (!hasSection14NRr && !hasMedicalOrCar) {
    return [...missingFacts];
  }

  return missingFacts.filter(fact => {
    const trimmed = fact.trim();
    if (hasSection14NRr && SECTION_14N_RR_BOILERPLATE_PATTERN.test(trimmed)) return false;
    if (hasMedicalOrCar && MEDICAL_AND_MOTOR_BOILERPLATE_PATTERN.test(trimmed)) return false;
    return true;
  });
}

// Compare a single labelled SGD figure to the limit in both admitted tests.
// This computes a number comparison only. It cannot establish liability.
export function compareTaxableTurnover(query: string, rule: string) {
  const limits = getSanitizedSgdMentions(rule).mentions;
  if (limits.length !== 2 || limits[0].cents !== limits[1].cents) return;
  const {mentions, text} = getSanitizedSgdMentions(query);
  if (hasForeignCurrency(query) || text !== query || mentions.length !== 1 || /\b(?:not|less|more|under|over|below|above|between|about|around|approximately|excluding|including)\b|%/i.test(text)) return;
  const amount = mentions[0];
  if (!/\btaxable (?:turnover|sales|supplies)\s*(?:is|was|of|reaches?|totals?|equals?|:|=)?\s*$/i.test(text.slice(0,amount.index)) ||
      /^\s*(?:billion|bn|b|crore|lakh|per month|monthly|[-–]|to\s+\d)/i.test(text.slice(amount.end)) ||
      /\.\d{3,}/.test(amount.rawText)) return;
  const threshold = limits[0].cents;
  return {amount: formatSgdFromCents(amount.cents), limit: formatSgdFromCents(threshold),
    comparison: amount.cents > threshold ? 'exceeds' : amount.cents === threshold ? 'equals' : 'is below'};
}
