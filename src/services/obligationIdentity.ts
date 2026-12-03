const SEPARATE_MODIFIER_PATTERN = '(?:new|another|separate|second|different|additional|fresh|other|unrelated)';
const PAYMENT_OR_META_LOOKAHEAD = '(?!\\s+(?:bank(?:ing)?(?:\\s+(?:account|details?|info(?:rmation)?|instructions?))?|account(?:\\s+(?:number|no\\.?|details?))?|iban|swift|bic|routing|paynow|giro|cheque|check|wire|remittance|beneficiary|(?:payment|settlement)(?:\\s+(?:method|details?|instructions?|account|info))?|ref(?:erence)?|no\\.?|num(?:ber)?|id|code|address|email|contact|details?|portal)\\b)';
const SAME_CLOSED_OR_PRIOR_ITEM_REGEX_1 = new RegExp(
  `\\b(?:same|that|this|above|previous|prior|remaining|settled|closed(?:[- ]out)?|earlier|original|existing)\\s+(?:(?!\\b${SEPARATE_MODIFIER_PATTERN}\\b)[\\w'-]+\\s+){0,3}(?:invoice|bill|payable|receivable|balance|purchase|sale|order)\\b`,
  'i'
);
const SAME_CLOSED_OR_PRIOR_ITEM_REGEX_2 = new RegExp(
  `\\bthe\\s+(?:closed(?:[- ]out)?|settled|already[- ]?(?:paid|settled)|prior|previous|earlier|original|existing|same)\\s+(?:(?!\\b${SEPARATE_MODIFIER_PATTERN}\\b)[\\w'-]+\\s+){0,2}(?:invoice|bill|payable|receivable|balance|purchase|sale|order)\\b`,
  'i'
);
const SEPARATE_NEW_OBLIGATION_REGEX = new RegExp(
  `\\b${SEPARATE_MODIFIER_PATTERN}\\s+(?:(?:supplier|vendor|customer|client|party)${PAYMENT_OR_META_LOOKAHEAD}|(?:[\\w'-]+\\s+){0,2}(?:invoice${PAYMENT_OR_META_LOOKAHEAD}|bill${PAYMENT_OR_META_LOOKAHEAD}|purchase|sale|order|payable|receivable|transaction|obligation|shipment|delivery|batch|contract))\\b`,
  'i'
);
const SEPARATE_COUNTERPARTY_REGEX = new RegExp(
  '\\b' + SEPARATE_MODIFIER_PATTERN + '\\s+(?:supplier|vendor|customer|client|lender|party|agency|contractor|provider)' + PAYMENT_OR_META_LOOKAHEAD,
  'i'
);

export function detectObligationIdentity(query: string): {
  referencesSameClosedOrPriorItem: boolean;
  referencesClosedObligation: boolean;
  declaresSeparateNewObligation: boolean;
  declaresSeparateCounterparty: boolean;
} {
  return {
    referencesSameClosedOrPriorItem:
      SAME_CLOSED_OR_PRIOR_ITEM_REGEX_1.test(query) ||
      SAME_CLOSED_OR_PRIOR_ITEM_REGEX_2.test(query),
    referencesClosedObligation: /\b(?:closed(?:[- ]out)?|already[- ](?:paid|settled)|fully\s+settled)\s+(?:[\w'-]+\s+){0,2}(?:invoice|bill|payable|receivable|balance|purchase|sale|order)\b/i.test(query) ||
      /\b(?:invoice|bill|payable|receivable|balance)\s+(?:(?:that|which)\s+)?(?:(?:was|had\s+been|has\s+been)\s+)?(?:already|previously)\s+(?:paid|settled|closed)\b/i.test(query),
    declaresSeparateNewObligation: SEPARATE_NEW_OBLIGATION_REGEX.test(query),
    declaresSeparateCounterparty: SEPARATE_COUNTERPARTY_REGEX.test(query)
  };
}

/** An explicit source-document identifier, rather than a description of its amount. */
export function extractObligationReference(text: string): string | undefined {
  const labelled = /\b(?:invoice|bill)(?:\s+(?:ref(?:erence)?|no\.?|number|id|code)\s*[:#-]?|\s*#)\s*([a-z0-9-]*\d[a-z0-9-]*)(?![\w/-]|[.,]\d)/i.exec(text);
  if (labelled) return labelled[1].toUpperCase();

  const bare = /\b(?:invoice|bill)\s+((?=[a-z0-9-]*[a-z])(?=[a-z0-9-]*\d)[a-z0-9-]+)(?![\w/-]|[.,]\d)/i.exec(text);
  return bare?.[1].toUpperCase();
}
