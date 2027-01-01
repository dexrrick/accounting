import type { GeminiResponse } from './geminiService';
import { classifyQuestion } from '../classification/questionClassifier';
import { STANDARDS_REPOSITORY } from '../standards/standardsKnowledge';
import { YA2025_TRADING_EXPENSES } from '../standards/reviewedStatutoryGuidance';
import { UNIFIED_SOURCE_REGISTRY } from '../standards/unifiedSourceModel';
import { evaluateEvidenceQuality } from '../retrieval/evidenceQualityGate';
import { defaultTargetDateResolver } from '../retrieval/targetDateResolver';
import { verifyEvidenceClaims } from '../verification/claimEvidenceVerifier';
import { getSingaporeDateString } from '../utils/dateUtils';
import type { AccountingStandard } from '../types/accounting';

import { evaluateSingaporeTaxPractical, illustrativeAllocation } from './singaporeTaxCalculator';

// Retrieval hints only. Never treat a keyword match as evidence of applicability.
function terms(text: string) {
  return ' ' + text.normalize('NFKC').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
}

export function accountingReference(query: string, standard: AccountingStandard) {
  const text = terms(query);
  const has = (phrase: string) => text.includes(' ' + phrase + ' ');
  const returns = ['product returns', 'right of return', 'expected returns', 'returned stock', 'returned goods']
    .some(has) && ['sale','sales','revenue','refunds','refund','retailer','ifrs 15','sfrs i 15'].some(has);
  const estimate = ['useful life','depreciation estimate','accounting estimate'].some(has) &&
    ['new information','new engineering data','revised','changed','revision','prospective','retrospective'].some(has);
  const credit = ['loan','loans','financial asset'].some(has) &&
    ['credit risk','credit deterioration','expected credit losses','stage 2'].some(has) &&
    ['general approach','general model','ifrs 9','sfrs i 9'].some(has);
  const warranty = has('warranty') && ['assurance','present obligation','ias 37','provision'].some(has) &&
    !['service warranty','separately priced','extended warranty'].some(has);
  if ([returns, estimate, credit, warranty].filter(Boolean).length !== 1) return;
  const rule = credit ? STANDARDS_REPOSITORY.IFRS9_ECL_GENERAL :
    warranty ? STANDARDS_REPOSITORY.SFRS_I_1_37_PROVISIONS :
    returns ? STANDARDS_REPOSITORY.IFRS15_RIGHT_OF_RETURN : STANDARDS_REPOSITORY.SFRS_I_1_8_POLICIES_ESTIMATES_ERRORS;
  const explicitIfrs = has(credit ? 'ifrs 9' : warranty ? 'ias 37' : returns ? 'ifrs 15' : 'ias 8');
  const code = explicitIfrs || (standard === 'IFRS' && !has('sfrs i')) ? rule.ifrsCode : rule.sfrsCode;
  return { returns, code, principle: rule.principle };
}

// The liability and recovery asset have separate measurement bases. Reject
// an answer that substitutes recovery costs for the customer refund.
export function conflatesReturnAmounts(answer: string) {
  return terms(answer).split(' liability ').slice(1).some(part =>
    /^(?:for |is |should be |must be )?(?:measured at |based on |equal to )?(?:the )?(?:present value of )?(?:the )?(?:expected |estimated )?(?:costs? of (?:those returns|returning|recovering|returns)|restocking costs?)/.test(part));
}

// A calculator row establishes a general computation step for its YA.
// It cannot establish eligibility to file Form C-S or decide an exception.
export function tradingExpenseReference(query: string) {
  const text = terms(query);
  if (!/\b(?:ya|year of assessment) 2025\b/.test(text) ||
      !/\b(?:trading company|trading companies|trading corporation)\b/.test(text) ||
      !/\b(?:income tax|corporate tax|deductibility|deductible|tax computation)\b/.test(text) ||
      /\b(?:gst|individual|personal income|partnership|investment holding|sole proprietor|contractual|liquidated damages)\b/.test(text) ||
      [...text.matchAll(/\b(?:19|20)\d{2}\b/g)].some(m => m[0] !== '2025')) return;
  const matches = YA2025_TRADING_EXPENSES.filter(row => row.terms.some(term => text.includes(' ' + term + ' ')));
  if (matches.length !== 1) return;
  const [item] = matches;
  if (item.row === 40 && !/\b(?:government|statutory|regulatory|court|authority|traffic|law)\b/.test(text)) return;
  if (item.row === 39 && !/\b(?:cars?|vehicles?)\b/.test(text)) return;
  const {targetDate} = defaultTargetDateResolver.resolveAuthorityEvidenceDate(query, getSingaporeDateString());
  if (!targetDate?.startsWith('2025-')) return;
  const record = UNIFIED_SOURCE_REGISTRY[item.id];
  if (!record || record.sourceStatus !== 'HISTORICAL') return;
  const quality = evaluateEvidenceQuality({
    query, records: [record], domain: 'IRAS_TAX', authorities: ['IRAS'],
    topicIds: ['iras-cit-disallowed-expenses'], targetDate, missingFacts: []
  });
  if (quality.status !== 'LOCAL_SUFFICIENT') return;
  const {accepted} = verifyEvidenceClaims([{
    recordId: record.id, kind: 'RULE', text: record.sourceText, quote: record.sourceText
  }], quality.eligibleRecords, {targetDate, expectedAuthority: 'IRAS', expectedDomain: 'IRAS_TAX', missingFacts: []});
  const claim = accepted[0];
  if (!claim?.canonicalUrl || claim.supportKind !== 'EXACT_SOURCE_QUOTE' ||
      !claim.text.endsWith('Add: Non-Tax Deductible Expenses\n' + item.label)) return;
  return {
    title: record.documentTitle, url: claim.canonicalUrl,
    explanation: 'For a trading company, IRAS lists “' + item.label +
      '” under “Add: Non-Tax Deductible Expenses”. Add back the amount deducted in arriving at accounting profit when it falls within that category. Check any exceptions separately.',
    location: record.paragraphOrSection
  };
}

function supplementalTaxReference(query: string) {
  const text = terms(query);
  const gst = text.includes(' gst ') && text.includes(' turnover ') &&
    (text.includes(' zero rated ') || text.includes(' exempt '));
  const car = (text.includes(' s plate ') || text.includes(' s plated ')) &&
    text.includes(' car ') && text.includes(' income tax ');
  if (gst === car || (car && text.includes(' gst '))) return;
  const today = getSingaporeDateString();
  const scope = defaultTargetDateResolver.resolveAuthorityEvidenceDate(query, today);
  if (scope.isHistorical || (scope.targetDate && scope.targetDate !== today)) return;
  const record = UNIFIED_SOURCE_REGISTRY[gst ? 'IRAS_GST_COMPULSORY_REGISTRATION_TIMELINE' : 'ITA_SEC15_1_K_MOTOR_CAR'];
  if (!record || record.sourceStatus !== 'VERIFIED') return;
  const quality = evaluateEvidenceQuality({
    query, records: [record], domain: gst ? 'IRAS_GST' : 'IRAS_TAX', authorities: ['IRAS'],
    topicIds: [gst ? 'gst_compulsory_registration' : 'iras-cit-disallowed-expenses'],
    targetDate: today, missingFacts: []
  });
  if (quality.status !== 'LOCAL_SUFFICIENT') return;
  const { accepted } = verifyEvidenceClaims([{
    recordId: record.id, kind: 'RULE', text: record.sourceText, quote: record.sourceText
  }], quality.eligibleRecords, {
    targetDate: today, expectedAuthority: 'IRAS', expectedDomain: gst ? 'IRAS_GST' : 'IRAS_TAX', missingFacts: []
  });
  const claim = accepted[0];
  if (!claim?.canonicalUrl || claim.supportKind !== 'REVIEWED_EDITORIAL_SUMMARY') return;
  return { claim, title: record.documentTitle, url: claim.canonicalUrl };
}

/** Add supporting context only. Never replace the outstanding facts, status or issue plan. */
export function supplementAdvisoryFallback(
  response: GeminiResponse, query: string, standard: AccountingStandard, statutoryOnly: boolean
) {
  const classification = classifyQuestion(query);
  if (classification.journalEntryRequired) return;
  const historical = tradingExpenseReference(query);
  if (historical) {
    const links = response.scenarioState.officialAnswerLinks || [];
    if (!links.some(link => link.url === historical.url)) {
      response.scenarioState.officialAnswerLinks = [...links, {title: historical.title, url: historical.url}];
    }
    const remaining = response.messageText.replace(
      'The available evidence does not establish the requested rule for 2025.',
      'The calculator establishes only the listed add-back. Other requested conclusions for 2025 remain unverified.');
    response.messageText = '### YA 2025 corporate tax computation\n\n' + historical.explanation +
      '\n\n[' + historical.title + '](<' + historical.url + '>) — ' + historical.location +
      '\n\n### Remaining evidence checks\n\n' + remaining;
    return;
  }
  if (classification.multiAuthority) return;
  if (classification.primaryDomain === 'ACCOUNTING') {
    if (classification.taxAnalysisRequired || classification.regulatoryAnalysisRequired || statutoryOnly) return;
    const reference = accountingReference(query, standard);
    if (!reference || response.messageText.includes(reference.principle)) return;
    response.messageText = '### General accounting reference (' + reference.code + ')\n\n' +
      reference.principle + '\n\n' + response.messageText;
    return;
  }
  if (classification.primaryDomain !== 'GST' && classification.primaryDomain !== 'TAX') return;
  if (/\bmedical\b/i.test(query)) {
    const example = classification.primaryDomain === 'TAX' && illustrativeAllocation(query);
    if (example && !response.calculation && !response.messageText.includes(example)) {
      response.messageText = example + '\n\n' + response.messageText;
    }
    return;
  }
  const evidence = supplementalTaxReference(query);
  if (!evidence || response.messageText.includes(evidence.claim.text)) return;
  const links = response.scenarioState.officialAnswerLinks || [];
  if (!links.some(link => link.url === evidence.url)) {
    response.scenarioState.officialAnswerLinks = [...links, { title: evidence.title, url: evidence.url }];
  }
  response.messageText = '### General rule (reviewed summary)\n\n' + evidence.claim.text +
    '\n\n[IRAS guidance](<' + evidence.url + '>)\n\n' + response.messageText;
}

// Keep book recognition separate from IRAS rate evidence. The tax invoice
// alone cannot establish completion or the period in which control passes.
export function serviceRevenueNote(query: string, standard: AccountingStandard, answer: string, incompleteTaxAnswer = false) {
  if (!/\brevenue\b/i.test(query) || !/\b(?:service|services|performance obligation)\b/i.test(query) ||
      !/\b(?:output gst|output tax)\b/i.test(query) || !/\bgst\b/i.test(query) ||
      (!incompleteTaxAnswer && !/\b(?:output gst|output tax|gst payable)\b/i.test(answer)) ||
      /\b(?:recognise|recognize|recognition)\b.{0,45}\brevenue\b|\brevenue\b.{0,45}\brecogni[sz]/i.test(answer) ||
      /\b(?:agent|principal|refund|voucher|rebate|lease|deposit|credit note|return right|multiple obligations)\b/i.test(query)) return;
  const rule = STANDARDS_REPOSITORY.SFRS_I_15_REVENUE;
  const code = standard === 'IFRS' ? 'IFRS 15' : 'SFRS(I) 15';
  return '### Service revenue (' + code + ' §§31, 47)\n\n' +
    'Exclude GST collected on behalf of IRAS from revenue. If the service was fully performed and the customer received the benefit, recognise the net service fee as revenue. For a service delivered over time, recognise only the portion earned to date.\n\n' +
    rule.principle;
}

// Recover only arithmetic on user-stated premises. The rate guide cannot
// decide registration, taxability, time of supply or book recognition.
export function supplementOutputGst(response: GeminiResponse, query: string) {
  if (/\binclu(?:ding|sive)\b/i.test(query) && /\bexclu(?:ding|sive)\b/i.test(query)) return;
  if (!/\bgst[- ]registered\s+(?:singapore\s+)?supplier\b/i.test(query) ||
      !/\bstandard[- ]rated\b/i.test(query) || !/\b(?:local|domestic)\b/i.test(query) ||
      !/\boutput\s+(?:gst|tax)\b/i.test(query) ||
      /\b(?:not|non|unregistered|if|whether|unknown|uncertain|possibly|disputed|deposit|advance|discount|refund|partial|credit note|exempt|overseas|import|agent|margin|reverse charge|cancelled)\b|%/i.test(query)) return;
  const date = defaultTargetDateResolver.resolveTargetDate(query);
  const targetDate = date.targetDate;
  if (date.source !== 'EXPLICIT' || !targetDate || targetDate > getSingaporeDateString() ||
      !Number.isFinite(Date.parse(targetDate)) || new Date(targetDate).toISOString().slice(0,10) !== targetDate) return;
  const record = UNIFIED_SOURCE_REGISTRY.IRAS_GST_STANDARD_RATED_OUTPUT_GUIDE;
  if (!record || record.sourceStatus !== 'VERIFIED') return;
  const quality = evaluateEvidenceQuality({
    query, records: [record], domain: 'IRAS_GST', authorities: ['IRAS'],
    topicIds: ['iras-gst-standard-rated-supplies'], targetDate, missingFacts: []
  });
  if (quality.status !== 'LOCAL_SUFFICIENT') return;
  const result = evaluateSingaporeTaxPractical(query, quality.eligibleRecords, targetDate)
    .find(r => r.sourceRecordId === record.id && r.certainty === 'DETERMINISTIC');
  if (!result || response.messageText.includes(result.directAnswer)) return;
  const { accepted } = verifyEvidenceClaims([{
    recordId: record.id, kind: 'RULE', text: record.sourceText, quote: record.sourceText
  }], quality.eligibleRecords, {
    targetDate, expectedAuthority: 'IRAS', expectedDomain: 'IRAS_GST', missingFacts: []
  });
  const url = accepted[0]?.canonicalUrl;
  if (!url || accepted[0].supportKind !== 'REVIEWED_EDITORIAL_SUMMARY') return;
  const links = response.scenarioState.officialAnswerLinks || [];
  if (!links.some(link => link.url === url)) {
    response.scenarioState.officialAnswerLinks = [...links, { title: record.documentTitle, url }];
  }
  response.messageText = '### Output GST calculation\n\nAssuming the stated date (' + targetDate +
    ') is the time of supply and the stated registration and standard rating apply, the calculation is as follows.\n\n' +
    result.directAnswer + '\n\n[IRAS — ' + record.documentTitle + '](<' + url +
    '>)\n\n### Remaining evidence checks\n\n' + response.messageText.replace(
      'The available evidence does not establish the requested rule for ' + targetDate.slice(0, 4) + '.',
      'The IRAS guide supports the calculation above. Other requested conclusions remain unverified.');
}

// A mixed question may have no case-level conclusion even when a general
// rule is independently supported. Do not mark the issue resolved or attach
// this passage to a calculation, a journal, or the accounting conclusion.
export function addMixedRuleContext(response: GeminiResponse, query: string,
  effect?: import('./practicalAdvisorySynthesis').BookEffect) {
  const classification = classifyQuestion(query);
  if (classification.journalEntryRequired || response.calculation ||
      response.scenarioState.directGroups?.length || response.clarifications?.length) return;
  const deduction = classification.topicIds.includes('iras-cit-deductibility');
  const gst = /\bgst\b/i.test(query) && /\b(?:local|domestic)(?:ly)?\b/i.test(query) &&
    /\b(?:services?|suppl(?:y|ies)|sales?)\b/i.test(query) &&
    !/\b(?:exempt|zero[- ]rated|export|deposit|input|overseas|reverse charge|out of scope|refund)\b/i.test(query);
  if (gst === deduction || (deduction && /\bgst\b/i.test(query))) return;
  const today = getSingaporeDateString();
  const scope = defaultTargetDateResolver.resolveAuthorityEvidenceDate(query, today);
  const years = new Set(query.match(/\b(?:19|20)\d{2}\b/g));
  if (years.size > 1 || (years.size && !scope.targetDate)) return;
  const targetDate = scope.targetDate ?? today;
  if (targetDate > today) return;
  const record = UNIFIED_SOURCE_REGISTRY[deduction ? 'ITA_SEC14_GENERAL_DEDUCTION' : 'IRAS_GST_STANDARD_RATED_OUTPUT_GUIDE'];
  if (!record || record.sourceStatus !== 'VERIFIED' || !record.sourceText ||
      response.messageText.includes(record.sourceText)) return;
  const domain = deduction ? 'IRAS_TAX' : 'IRAS_GST';
  const quality = evaluateEvidenceQuality({
    query, domain, authorities:['IRAS'], records:[record], targetDate, missingFacts:[],
    topicIds:[deduction ? 'iras-cit-deductibility' : 'iras-gst-standard-rated-supplies']
  });
  if (quality.status !== 'LOCAL_SUFFICIENT') return;
  const {accepted} = verifyEvidenceClaims([{
    recordId:record.id, kind:'RULE', text:record.sourceText, quote:record.sourceText
  }],quality.eligibleRecords,{targetDate,expectedAuthority:'IRAS',expectedDomain:domain,missingFacts:[]});
  const claim = accepted[0];
  if (claim?.supportKind !== (deduction ? 'EXACT_SOURCE_QUOTE' : 'REVIEWED_EDITORIAL_SUMMARY')) return;
  const url = claim.canonicalUrl ?? record.canonicalSourceUrl;
  if (!url || url !== record.officialSourceUrl || response.messageText.includes(url)) return;
  const title = deduction ? record.documentTitle + ' ' + record.paragraphOrSection : record.documentTitle;
  const links = response.scenarioState.officialAnswerLinks || [];
  if (!links.some(link => link.url === url)) response.scenarioState.officialAnswerLinks = [...links,{title,url}];
  // An unverified book classification may focus the follow-up questions only.
  // It cannot establish a tax fact or change the evidence decision above.
  const review = effect === 'PRODUCTIVE_ASSET'
    ? 'Check the asset description, acquisition date and trade use for a separate capital allowance review. The quoted expense test does not establish eligibility.'
    : effect === 'FINANCIAL_POSITION_ONLY'
      ? 'Check the underlying agreement for a separate expense. If the payment only moves funds between balance sheet accounts and no income-producing outgoing or expense was incurred, no deduction follows under the quoted test. Book classification alone does not decide this.'
      : '';
  const scopeNote = deduction
    ? review || 'To assess whether the cost is deductible, connect it to the income-producing activity and the period incurred. The general test alone cannot settle capital treatment or specific exclusions.'
    : 'This rule applies only if the supplier is registered and the supply is local and standard-rated. Confirm the classification and time of supply before applying the rate.';
  response.messageText = '### General tax rule — ' + (deduction ? 'statutory extract' : 'reviewed IRAS summary') +
    '\n\n' + claim.text + '\n\n[' + title + '](<' + url + '>)\n\n' + scopeNote +
    '\n\n### Outstanding case-specific questions\n\n' + response.messageText;
}
