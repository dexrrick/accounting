import type { AuthoritativeSourceRecord } from '../standards/unifiedSourceModel';
import { computeVerifiedStandardGst } from '../engine/verifiedGstCalculation';
import { hasUnresolvedSection14NBasisPeriod } from '../retrieval/statutoryDateScope';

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

function extractSgdMentions(query: string): MoneyMention[] {
  const mentions: MoneyMention[] = [];
  const regex = /(?:\bSGD\s*|S\$\s*|\$\s*)((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(?:\s*(million|thousand|m|k)\b)?(?!(?:\d|[.,]\d|%))/gi;
  for (const match of query.matchAll(regex)) {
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
  return mentions;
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

  const mentions = extractSgdMentions(query);
  let revenueCents: bigint | undefined;
  for (const mention of mentions) {
    const before = query.slice(Math.max(0, mention.index - 45), mention.index);
    const after = query.slice(mention.end, Math.min(query.length, mention.end + 35));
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
  if (!/\bregist\w*\b/i.test(query)) return undefined;
  if (/\bvoluntary\b/i.test(query) && !/\bcompulsory\b/i.test(query)) return undefined;
  if (!/\b(?:1\s*million|1m|1,000,000|turnover|threshold|exceed\w*|cross\w*|retrospective|compulsory)\b/i.test(query)) return undefined;
  if (!/\b(?:deadline|effective\s+date|when|by\s+what\s+date|apply|date\s+of\s+registration|calendar\s+year)\b/i.test(query)) return undefined;
  if (/\b(?:prospective|next\s+12\s+months|coming\s+12\s+months|forecast\w*|expect\w*\s+(?:to\s+)?(?:exceed|cross)|reasonable\s+grounds)\b/i.test(query) &&
      !/\b(?:retrospective|calendar\s+year|crossed|exceeded)\b/i.test(query)) {
    return undefined;
  }

  const yearMatch = /\b(20\d{2})\s+calendar\s+year\b/i.exec(query) ||
    /\b(?:calendar\s+year|end\s+of(?:\s+calendar\s+year)?|during|for|in)\s+(20\d{2})\b/i.exec(query);
  if (!yearMatch) return undefined;

  const year = Number(yearMatch[1]);
  if (!Number.isInteger(year) || year < 2000 || year > 2099) return undefined;
  const nextYear = year + 1;
  const applicationDeadline = `30 January ${nextYear}`;
  const effectiveDate = `1 March ${nextYear}`;

  const directAnswer = `Under the retrospective compulsory GST registration basis for calendar year ${year}, the business must apply to IRAS for GST registration within 30 days after 31 December ${year} — i.e., by ${applicationDeadline} — and its effective date of GST registration is ${effectiveDate}, from which date it must charge and account for GST on standard-rated supplies.`;
  const conditions = [
    `Prospective-basis caveat: If at any earlier point during ${year} there were reasonable grounds (such as signed contracts or confirmed agreements) to expect taxable turnover in the next 12 months to exceed SGD 1,000,000, compulsory registration was triggered earlier under the prospective basis — requiring application within 30 days of that forecast date, effective on the 31st day from the forecast date.`,
    'Taxable turnover comprises standard-rated and zero-rated supplies (excluding exempt supplies, out-of-scope supplies, and capital asset disposals).'
  ];

  return {
    id: 'PRACTICAL_GST_COMPULSORY_TIMELINE',
    sourceRecordId: 'IRAS_GST_COMPULSORY_REGISTRATION_TIMELINE',
    certainty: 'CONDITIONAL',
    directAnswer,
    calculationBreakdown: [
      `Calendar year end: 31 December ${year} (taxable turnover > SGD 1,000,000.00).`,
      `Application deadline (within 30 days): ${applicationDeadline}.`,
      `Effective date of GST registration (1st day of the month after the month following calendar year-end): ${effectiveDate}.`
    ],
    conditionsAndAssumptions: conditions,
    summaryText: `${directAnswer} ${conditions[0]}`,
    derivedNumericValues: [1_000_000, year, nextYear]
  };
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
  if (!/\b(?:output\s+(?:gst|tax)|gst\s+payable|gst\s+amount|calculate\s+(?:the\s+)?(?:output\s+)?gst|standard[\s-]*rated|gst[\s-]*inclusive|gst[\s-]*exclusive)\b/i.test(query)) {
    return undefined;
  }
  if (/\b(?:bought|purchas\w*|incur\w*|expense\w*|paid\s+(?:for|to)|supplier\s+invoice|vendor|claim\w*|deduct\w*|recover\w*)\b/i.test(query) &&
      !/\b(?:output\s+(?:gst|tax)|gst\s+payable\s+to\s+iras)\b/i.test(query)) {
    return undefined;
  }

  if (eligibleRecords && computeVerifiedStandardGst(query, eligibleRecords, targetDate)) {
    return undefined;
  }

  const mentions = extractSgdMentions(query);
  if (mentions.length !== 1) return undefined;
  const amountCents = mentions[0].cents;

  const isInclusive = /\b(?:gst[\s-]*inclusive|tax[\s-]*inclusive|inclusive\s+of\s+gst|including\s+(?:\d+(?:\.\d+)?\s*%\s*)?gst)\b/i.test(query);
  const isExclusive = /\b(?:gst[\s-]*exclusive|tax[\s-]*exclusive|exclusive\s+of\s+gst|excluding\s+(?:\d+(?:\.\d+)?\s*%\s*)?gst|before\s+gst)\b/i.test(query);
  if (isInclusive === isExclusive) return undefined;

  // Bind percentages to GST, never to an unrelated discount or margin.
  const statedRates = new Set(Array.from(query.matchAll(
    /\bgst(?:[ -](?:inclusive|exclusive))?(?:\s+rate)?(?:\s+(?:at|of|is))?\s*[:=]?\s*(\d+(?:\.\d+)?)\s*%|(?<![\d.])(\d+(?:\.\d+)?)\s*%\s*gst\b/gi
  ), match => Number(match[1] ?? match[2])));
  if (statedRates.size > 1 || (!statedRates.size && query.includes('%'))) return undefined;
  const [statedRate] = statedRates;
  if (statedRate !== undefined && ![7, 8, 9].includes(statedRate)) return undefined;
  const datedRate = targetDate && /^\d{4}-\d{2}-\d{2}$/.test(targetDate)
    ? (targetDate < '2023-01-01' ? 7 : targetDate < '2024-01-01' ? 8 : 9)
    : undefined;
  if (datedRate !== undefined && statedRate !== undefined && statedRate !== datedRate) return undefined;
  const rate = BigInt(datedRate ?? statedRate ?? 9);
  const assumption = `Assumes a local standard-rated supply made by a GST-registered business at ${rate}% GST.`;

  const rateNum = Number(rate);
  if (isInclusive) {
    const denominator = 100n + rate;
    const outputTaxCents = roundHalfUpDiv(amountCents * rate, denominator);
    const netCents = amountCents - outputTaxCents;
    const directAnswer = `For a ${formatSgdFromCents(amountCents)} GST-inclusive local standard-rated supply at ${rateNum}%, the output GST payable to IRAS is ${formatSgdFromCents(outputTaxCents)} (tax fraction ${rateNum}/${Number(denominator)}), and the net GST-exclusive value of supply is ${formatSgdFromCents(netCents)}.`;
    return {
      id: 'PRACTICAL_GST_STANDARD_INCLUSIVE',
      sourceRecordId: 'IRAS_GST_STANDARD_RATED_OUTPUT_GUIDE',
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
  const directAnswer = `For a ${formatSgdFromCents(amountCents)} GST-exclusive local standard-rated supply at ${rateNum}%, the output GST payable to IRAS is ${formatSgdFromCents(outputTaxCents)} and the gross GST-inclusive invoice total is ${formatSgdFromCents(grossCents)}.`;
  return {
    id: 'PRACTICAL_GST_STANDARD_EXCLUSIVE',
    sourceRecordId: 'IRAS_GST_STANDARD_RATED_OUTPUT_GUIDE',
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
  if (!/\b(?:tax|deduct\w*|write[\s-]*off|ya\b|year\s+of\s+assessment|corporate)\b/i.test(query)) return undefined;
  if (hasUnresolvedSection14NBasisPeriod(query)) return undefined;
  if ((targetDate && targetDate < '2025-01-01') || /\b(?:ya|year\s+of\s+assessment)\s*20(?:1\d|2[0-4])\b/i.test(query)) {
    return undefined;
  }

  const mentions = extractSgdMentions(query).filter(mention => {
    const around = query.slice(Math.max(0, mention.index - 25), Math.min(query.length, mention.end + 35));
    return !(mention.cents === 30_000_000n && /\b(?:cap|limit|threshold|maximum|3-year)\b/i.test(around));
  });
  if (mentions.length !== 1) return undefined;

  const amountCents = mentions[0].cents;
  const capCents = 30_000_000n;
  const qualifyingCents = amountCents <= capCents ? amountCents : capCents;
  const excessCents = amountCents > capCents ? amountCents - capCents : 0n;
  const annualThreeYearCents = roundHalfUpDiv(qualifyingCents, 3n);

  const capMessage = excessCents > 0n
    ? ` Since ${formatSgdFromCents(amountCents)} exceeds the SGD 300,000.00 cap for the fixed 3-year period (assuming no prior R&R claims in that period), ${formatSgdFromCents(qualifyingCents)} qualifies and the excess ${formatSgdFromCents(excessCents)} is non-deductible.`
    : '';
  const directAnswer = `Under Section 14N of the Income Tax Act 1947 (for qualifying non-structural renovation and refurbishment works such as flooring, fixed partitions, and lighting), the company may claim either the standard straight-line deduction of ${formatSgdFromCents(annualThreeYearCents)} per Year of Assessment over 3 consecutive YAs, or elect an irrevocable 1-year write-off of ${formatSgdFromCents(qualifyingCents)} in 1 YA (available from YA 2025 onwards), subject to the SGD 300,000.00 cap per fixed 3-year period (YA 2025 to YA 2027, etc.).${capMessage} Any accounting depreciation on capitalised renovation costs is disallowed and replaced by this Section 14N deduction.`;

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
      'Remaining balance of the SGD 300,000.00 fixed 3-year cap (YA 2025–2027) must accommodate the claim, and costs must not be claimed concurrently under Section 14(1)(c) repairs or Sections 19/19A capital allowances.'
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

function evaluateMedicalExpenseCap(query: string): SingaporeTaxPracticalResult | undefined {
  if (!/\bmedical\b/i.test(query)) return undefined;
  if (!/\b(?:remuneration|payroll|salaries|salary)\b/i.test(query)) return undefined;
  if (!/\b(?:tax|deduct\w*|corporate|company|add[\s-]*back|cap|section\s*14\(5\))\b/i.test(query)) return undefined;
  if (/\b(?:input\s+tax|input\s+gst|gst\s+claim|claim\s+gst)\b/i.test(query)) return undefined;

  const mentions = extractSgdMentions(query);
  if (mentions.length < 2) return undefined;

  let medicalCents: bigint | undefined;
  let remunerationCents: bigint | undefined;

  for (let i = 0; i < mentions.length; i++) {
    const mention = mentions[i];
    const prevEnd = i > 0 ? mentions[i - 1].end : 0;
    const nextStart = i + 1 < mentions.length ? mentions[i + 1].index : query.length;
    const rawBefore = query.slice(Math.max(prevEnd, mention.index - 60), mention.index);
    const rawAfter = query.slice(mention.end, Math.min(nextStart, mention.end + 60));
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

  const portablePattern = /\b(?:portable\s+medical\s+benefits?\s+scheme|pmbs|transferable\s+medical\s+insurance\s+scheme|tmis|portable\s+(?:inpatient\s+)?(?:medical\s+)?shield(?:\s+plans?)?)\b/gi;
  const portableMatches = [...query.matchAll(portablePattern)];
  const hasPortableScheme = portableMatches.length > 0 && !portableMatches.some(
    m => m.index !== undefined && (isNegatedImmediatelyBefore(query, m.index, 55) || hasNegationInSameClause(query, m.index))
  );
  const capPercent = hasPortableScheme ? 2n : 1n;

  const capCents = roundHalfUpDiv(remunerationCents * capPercent, 100n);
  const deductibleCents = medicalCents <= capCents ? medicalCents : capCents;
  const disallowedCents = medicalCents > capCents ? medicalCents - capCents : 0n;

  const directAnswer = `Under Section 14(5) of the Income Tax Act 1947, the applicable deduction cap is ${Number(capPercent)}% of total qualifying employee remuneration (${Number(capPercent)}% × ${formatSgdFromCents(remunerationCents)} = ${formatSgdFromCents(capCents)})${hasPortableScheme ? ' because a qualifying portable medical benefits scheme applies' : ' because no qualifying portable medical benefits scheme (PMBS/TMIS/portable shield plan) is implemented'}. Out of ${formatSgdFromCents(medicalCents)} in medical expenses incurred, ${formatSgdFromCents(deductibleCents)} is tax-deductible and ${formatSgdFromCents(disallowedCents)} is non-deductible and must be added back in the corporate tax computation.`;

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

  const mentions = extractSgdMentions(query);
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
  const isSute = /\b(?:sute|start[\s-]?up\s+tax\s+exemption|startup\s+tax\s+exemption)\b/i.test(query);
  const isPte = /\b(?:partial\s+tax\s+exemption|pte(?!\.?\s*ltd\b))\b/i.test(query);
  if (!isSute && !isPte) return undefined;
  if (!/\b(?:chargeable\s+income|tax[\s-]*exempt\w*|how\s+much\b[\s\S]{0,80}\bexempt\w*|exemption\s+amount)\b/i.test(query)) return undefined;
  if (/\b(?:ya|year\s+of\s+assessment)\s*(?:19\d{2}|200\d|201\d)\b/i.test(query) ||
      (targetDate && /^\d{4}-\d{2}-\d{2}$/.test(targetDate) && targetDate < '2020-01-01')) {
    return undefined;
  }

  const mentions = extractSgdMentions(query);
  let ciCents: bigint | undefined;
  for (const mention of mentions) {
    const around = query.slice(Math.max(0, mention.index - 55), Math.min(query.length, mention.end + 45));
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
        'SUTE applies for the first 3 consecutive YAs to a qualifying newly incorporated Singapore-incorporated tax-resident company (excluding investment holding and property development companies for sale/investment) with at most 20 individual shareholders or at least one individual holding at least 10% of issued ordinary shares.'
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

  maybePush(evaluateFormCsEligibility(normalized));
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
