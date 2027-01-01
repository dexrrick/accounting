import { getCoverageTopicsByIds, type SingaporeKnowledgeDomain } from '../standards/coverageRegistry';
import { defaultQueryTopicResolver, hasPartialTaxExemptionAcronym } from '../retrieval/queryTopicResolver';
import { hasUnresolvedSection14NBasisPeriod } from '../retrieval/statutoryDateScope';
import { removeNegatedOutputDirectives } from '../utils/journalRequestIntent';
import { isFinalSalaryAmountRequest } from '../utils/momFinalPayIntent';
import { normalizeTaxJurisdictionName, TAX_JURISDICTION_NAMES } from '../utils/taxJurisdictionNames';
import { isCpfLowWageShareQuestion } from '../retrieval/cpfPayrollKnowledge20261027b';
import type { SemanticQuestionDomain } from '../services/semanticQuestionUnderstanding';

export type CanonicalDomain =
  | 'ACCOUNTING'
  | 'TAX'
  | 'GST'
  | 'CORPORATE_REGULATORY'
  | 'EMPLOYMENT'
  | 'PAYROLL'
  | 'MAS_FUNDS'
  | 'MIXED'
  | 'GENERAL';

export interface QuestionClassificationResult {
  primaryDomain: CanonicalDomain;
  /** Fine-grained topic domains from the master Singapore coverage registry. */
  domains: SingaporeKnowledgeDomain[];
  /** Canonical topic IDs shared with retrieval and the coverage catalog. */
  topicIds: string[];
  authorities: string[];
  multiAuthority: boolean;
  currentInformationRequired: boolean;
  accountingAnalysisRequired: boolean;
  taxAnalysisRequired: boolean;
  regulatoryAnalysisRequired: boolean;
  calculationRequired: boolean;
  journalEntryRequired: boolean;
  missingFacts: string[];
  /** Missing facts produced by a classifier branch with a single known semantic domain. */
  missingFactDomains?: Array<{ fact: string; domain: SemanticQuestionDomain }>;
  intent: 'TRANSACTION' | 'STATUTORY_ADVISORY' | 'HYBRID';
  reasoning: string;
}

function hasForeignJurisdictionTarget(complement: string): boolean {
  const words = normalizeTaxJurisdictionName(complement).split(' ').filter(Boolean);
  while (words.length && ['a', 'an', 'the'].includes(words[0])) words.shift();
  if (words.length === 0) return false;

  const explicitForeignTarget = /^(?:foreign|overseas|abroad|host)\s+(?:country|jurisdiction|territory|tax authority)$/.test(words.join(' ')) ||
    /^another\s+(?:country|jurisdiction|territory)$/.test(words.join(' '));
  if (explicitForeignTarget) return true;

  // Match the complete jurisdiction name at the beginning of the complement,
  // allowing a short following phrase such as "for the services".
  for (let length = 1; length <= Math.min(5, words.length); length += 1) {
    const name = words.slice(0, length).join(' ');
    if (name.includes('singapore')) return false;
    if (TAX_JURISDICTION_NAMES.has(name)) return true;
  }
  return false;
}

/** Uses complete country-name matching so unrelated later phrases cannot turn into a foreign tax target. */
export function isExplicitForeignTaxOnlyQuestion(query: string): boolean {
  const taxOutcomeContext = /\b(?:tax(?:able|ed|ability|ation)?|exempt(?:ion)?|chargeable)\b/i.test(query);
  const requestsSingaporeTaxTreatment = taxOutcomeContext && (
    /\b(?:in|into|under|to|for)\s+singapore\b/i.test(query) ||
    /\bsingapore(?:an)?\s+(?:income\s+)?tax\b/i.test(query)
  );
  const foreignTaxTargetCandidates = [...query.matchAll(
    /\b(?:taxable|taxed|subject\s+to\s+tax|tax\s+(?:treatment|liability))\s+(?:in|under|by)\s+(?:(?:the|a|an)\s+)?([a-z][a-z-]*(?:\s+[a-z][a-z-]*){0,5})/gi
  )];
  const explicitlyForeignTaxTarget = taxOutcomeContext && foreignTaxTargetCandidates.some(match =>
    hasForeignJurisdictionTarget(match[1] || '')
  );
  return explicitlyForeignTaxTarget && !requestsSingaporeTaxTreatment && !/\biras\b/i.test(query);
}

/**
 * Deterministic Question Classifier for Singapore Accounting & Statutory domains.
 * Accurately detects multi-authority questions, time-sensitivity, and missing facts.
 */
export function classifyQuestion(query: string): QuestionClassificationResult {
  const q = query.toLowerCase();
  const hasPartialTaxExemption = hasPartialTaxExemptionAcronym(q);
  const entryIntentQuery = removeNegatedOutputDirectives(query).toLowerCase();
  const decomposition = defaultQueryTopicResolver.decomposeQuery(query);
  const allTopicIds = decomposition.topics.map(topic => topic.id);
  const allTopicMetadata = getCoverageTopicsByIds(allTopicIds);
  // Lexical aliases such as "foreign-sourced income" are shared by corporate
  // and individual tax guidance. Use explicit population signals to prevent a
  // corporate topic from winning solely because those words overlap.
  const employmentBenefitSubject = /\b(?:benefits?\s+in\s+kind|perquisites?|employment\s+benefits?|housing\s+allowances?|personal\s+insurance|employee reimbursements?)\b/i.test(query);
  const namesEmploymentRecipient = /\b(?:employee|employees|staff|workers?|employer[ -]?(?:funded|paid))\b/i.test(query) ||
    /\bemployment\s+benefits?\b/i.test(query);
  const employeeBenefitsTaxContext = employmentBenefitSubject && namesEmploymentRecipient &&
    /\b(?:tax(?:able|ability|ed)?|income\s+tax|perquisites?|benefits?\s+in\s+kind)\b/i.test(query);
  const corporateMedicalExpenseCapContext =
    /\bmedical(?:\s+expenses?|\s+costs?|\s+bills?)?\b/i.test(query) &&
    /(?:\b(?:company|companies|corporation|corporate|employer|business|pte\.?\s*ltd\.?|qualifying\s+(?:employee\s+)?remuneration)\b|\bstaff\s+medical\b)/i.test(query) &&
    /(?:\b(?:deduct\w*|disallowed|add[- ]back|cap|remuneration|salaries|salary|portable\s+medical|section\s*14\(5\)|corporate\s+(?:income\s+)?tax)\b|\b[12]%)/i.test(query) &&
    !/\b(?:taxable\s+(?:to|for|on)\s+(?:the\s+)?employee|employee['’]s\s+taxable\s+income|benefit[- ]in[- ]kind|ir8a|ais)\b/i.test(query);
  const individualTaxContext = !corporateMedicalExpenseCapContext && (
    /\b(?:individual|personally|my (?:income|salary|tax)|i (?:earn|receive)|singapore tax resident|tax resident in singapore|employee|employment income|salary|wages|secondment|overseas posting|non[ -]resident individual|non[ -]resident employee)\b/i.test(query) ||
    employeeBenefitsTaxContext
  );
  // A company or employer can be mentioned in an individual employee query.
  // Treat it as the taxpayer only where the query is not framed around an
  // individual's employment, or the company is explicitly the income/tax subject.
  const explicitlyCorporateTaxTarget = corporateMedicalExpenseCapContext ||
    /\b(?:corporate tax|company tax|form c(?:-s|\b)|business income|trade or business|company profits?|branch profits?|company income|company deductions?|company taxable profits?|corporate deductions?)\b/i.test(query);
  const corporateTaxContext = explicitlyCorporateTaxTarget ||
    (/\b(?:company|companies|corporation)\b/i.test(query) && !individualTaxContext && !employeeBenefitsTaxContext);
  const taxOutcomeContext = /\b(?:tax(?:able|ed|ability|ation)?|exempt(?:ion)?|chargeable)\b/i.test(query);
  const requestsSingaporeTaxTreatment = taxOutcomeContext && (
    /\b(?:in|into|under|to|for)\s+singapore\b/i.test(query) ||
    /\bsingapore(?:an)?\s+(?:income\s+)?tax\b/i.test(query)
  );
  const foreignTaxOnlyContext = isExplicitForeignTaxOnlyQuestion(query);
  const employerComplianceContext = /\b(?:employer|payroll|ir8a|ir21|ais submission|report employee|withhold monies)\b/i.test(query);
  const explicitAccountingIntent = /\b(?:accounting|journal|bookkeeping|debit(?:ed)?|balance sheet|financial statements?|p&l|sfrs|ifrs|capitalis\w*)\b/i.test(entryIntentQuery) ||
    /\bdouble entr\w*/i.test(entryIntentQuery);
  const taxCreditWithoutAccountingIntent = /\b(?:foreign tax credit|tax credit|double tax relief foreign tax credit)\b/i.test(q) && !explicitAccountingIntent;
  const passengerCarTaxOnlyContext = /\b(?:s-plate|passenger (?:motor )?car)\b/i.test(q) &&
    /\b(?:deduct\w*|running costs?|capital allowances?|income tax|corporate tax)\b/i.test(q) &&
    !explicitAccountingIntent;
  const employmentTaxAssessmentContext = /\b(?:bonus|directors?(?:['’]s)? fees?)\b/i.test(q) &&
    /\b(?:employee tax|employment income|tax assessment|assessment year|year of assessment|taxable year)\b/i.test(q) &&
    !/\b(?:acra|companies act|annual return|agm|audit exemption|director duties|conflict of interest|section 156)\b/i.test(q);
  const withholdingDueDateOnlyContext = /\b(?:wht|withholding tax)\b/i.test(q) &&
    /\b(?:treated as paid|deemed payment|deemed paid|deemed date|filing due|payment due|due date|deadline)\b/i.test(q) &&
    !/\b(?:rates?|payment categor(?:y|ies)|types? of payment|subject to (?:wht|withholding tax)|whether (?:wht|withholding tax) applies)\b/i.test(q);
  const section13wTaxOnlyContext = /\b(?:section\s*)?13w\b/i.test(q) &&
    /\b(?:tax|iras|disposal|exemption|safe harbour|safe harbor)\b/i.test(q) &&
    !explicitAccountingIntent &&
    !/\b(?:acra|companies act|share class rights|allotment|annual return|corporate filing)\b/i.test(q);
  const irasBasisPeriodOnlyContext =
    /\biras\b/i.test(query) &&
    /\b(?:basis\s+period|year\s+of\s+assessment|\bya\b)\b/i.test(query) &&
    /\b(?:first\s+(?:set\s+of\s+)?(?:financial\s+statements|accounts)|newly\s+incorporated|incorporation)\b/i.test(query) &&
    !/\b(?:acra|agm|annual[- ]returns?|xbrl|audit\s+exemption|companies\s+act|section\s*(?:175|197|201|205c)|journal|bookkeeping|double\s+entr\w*|debit|credit|sfrs|ifrs|ias\s*\d+|recognition|accounting\s+(?:treatment|entr\w*|standard\w*))\b/i.test(entryIntentQuery);
  // The title of IAS 1 / SFRS(I) 1-1 alone does not request Companies Act advice.
  const withoutStandardTitle = q.replace(/\bpresentation of financial statements\b/g, '');
  const standardTitleOnly = withoutStandardTitle !== q &&
    !/\b(?:financial statements|presentation of accounts|true and fair view|acra|companies act|section 201|filing|file|lodge|statutory)\b/.test(withoutStandardTitle);
  const topicMetadata = allTopicMetadata.filter(topic =>
    !(standardTitleOnly && topic.id === 'acra_financial_statements') &&
    !(foreignTaxOnlyContext && topic.domainId.startsWith('IRAS_')) &&
    !(individualTaxContext && !corporateTaxContext && topic.domainId === 'IRAS_CORPORATE_TAX') &&
    !(corporateTaxContext && !individualTaxContext && topic.domainId === 'IRAS_INDIVIDUAL_TAX') &&
    !(individualTaxContext && !employerComplianceContext && topic.domainId === 'IRAS_EMPLOYER_TAX' && /\b(?:foreign|overseas|cross[ -]border|tax resident|double tax|tax credit)\b/i.test(query)) &&
    !(passengerCarTaxOnlyContext && topic.domainId.startsWith('ACCOUNTING_')) &&
    !(employmentTaxAssessmentContext && topic.domainId.startsWith('ACRA_')) &&
    !(irasBasisPeriodOnlyContext && !topic.domainId.startsWith('IRAS_')) &&
    !(withholdingDueDateOnlyContext && topic.id === 'iras-withholding-tax') &&
    !(section13wTaxOnlyContext && [
      'acra_preference-shares', 'acra_share-transfers', 'acra_share-allotments',
      'acra_share_capital', 'sfrsi_own_equity', 'sfrsi_financial_instruments'
    ].includes(topic.id))
  );
  const topicIds = topicMetadata.map(topic => topic.id);
  // ACRA XBRL filing questions refer to financial statements but do not ask
  // for accounting analysis. Keep that filing language from setting the
  // generic financial-statement accounting signal unless the query also asks
  // about accounting work or describes an actual transaction.
  const isAcraFinancialStatementFilingAdvisory = topicIds.includes('acra_financial_statements') &&
    /\bfinancial statements?\b/i.test(entryIntentQuery) &&
    /\b(?:annual[- ]return|file|filing|omit|exempt\w*|dormant|newly incorporat\w*)\b/i.test(entryIntentQuery) &&
    /\b(?:company|companies|incorporat\w*|annual[- ]return|dormant)\b/i.test(entryIntentQuery);
  const isAcraXbrlFilingAdvisory = (topicIds.includes('acra_xbrl') || isAcraFinancialStatementFilingAdvisory) &&
    !/\b(?:journal|bookkeeping|debit|credit|how to record|how do i record|accounting treatment|recognition|measurement|depreciat\w*|amorti\w*|capitalis\w*|capitaliz\w*|sfrs|ifrs|ias\s*\d*|intangible assets?|financial assets?|trade discount|accruals?|leases?|rou asset|fvtpl|fvtoci|balance sheet|p&l|statement of profit|statement of comprehensive income|restatement|restate|reclassif\w*|presentation of income|revenue presentation|bought|sold|purchased|acquired|invested|disposed of|issued|allotted)\b/i.test(entryIntentQuery);

  // 1. Domain Indicator Detection
  const hasAccounting =
    q.includes('capitalis') ||
    q.includes('capitaliz') ||
    q.includes('sfrs') ||
    q.includes('ifrs') ||
    /\bias\s*\d*\b/i.test(q) ||
    q.includes('intangible asset') ||
    (q.includes('depreciat') && !passengerCarTaxOnlyContext) ||
    q.includes('amorti') ||
    q.includes('debit') ||
    (/\bcredit\b/i.test(q) && !taxCreditWithoutAccountingIntent) ||
    entryIntentQuery.includes('journal') ||
    entryIntentQuery.includes('double entr') ||
    q.includes('bookkeeping') ||
    q.includes('accrual') ||
    /\bleases?\b/i.test(q) ||
    q.includes('rou asset') ||
    q.includes('fvtpl') ||
    q.includes('fvtoci') ||
    q.includes('financial asset') ||
    q.includes('trade discount') ||
    q.includes('balance sheet') ||
    q.includes('p&l') ||
    (!isAcraXbrlFilingAdvisory && !irasBasisPeriodOnlyContext && (q.includes('financial statement') || q.includes('financial statements'))) ||
    q.includes('statement of profit') ||
    q.includes('statement of comprehensive income') ||
    q.includes('restatement') ||
    q.includes('restate') ||
    q.includes('reclassif') ||
    q.includes('presentation of income') ||
    q.includes('revenue presentation') ||
    topicMetadata.some(topic => topic.domainId.startsWith('ACCOUNTING_'));

  const hasTaxAcronym = /\b(ir21|ir8a|ir8s|ais|absd|bsd|tpd|crs|fatca|eci)\b/i.test(q);
  const hasNonGstTaxTopic = topicMetadata.some(topic => topic.domainId.startsWith('IRAS_') && topic.domainId !== 'IRAS_GST');
  // An explicit Singapore jurisdiction and tax-outcome question can route to
  // IRAS even when no canonical topic matches. Do not infer Singapore tax
  // authority from taxability language alone on a foreign-jurisdiction query
  // or one explicitly framed under another regulator's remit.
  const explicitOtherAuthorityContext =
    /\b(?:mas|mom|cpf|acra|singapore customs|monetary authority of singapore|central provident fund|ministry of manpower)\b/i.test(q) &&
    !/\b(?:iras|income tax|corporate tax|individual income tax|withholding tax|personal income tax)\b/i.test(q);
  const singaporeTaxOutcomeContext =
    requestsSingaporeTaxTreatment &&
    !/\b(?:gst|goods and services tax)\b/i.test(q) &&
    !explicitOtherAuthorityContext;
  // Mixed questions can mention GST registration as background while asking
  // for a separate Singapore income-tax result. Require both a Singapore tax
  // outcome and an income-tax population/subject signal so a company's mere
  // appearance in a GST question cannot route it to corporate income tax.
  const explicitSingaporeIncomeTaxOutcome = requestsSingaporeTaxTreatment &&
    !foreignTaxOnlyContext &&
    !explicitOtherAuthorityContext &&
    /\b(?:income tax|corporate tax|company tax|personal tax|individual tax|foreign[- ]sourced income|employment income|salary|wages|branch profits?|business income|company profits?|company income|tax residenc\w*|tax resident|foreign tax credit|double tax(?:ation)? relief|double tax agreement)\b/i.test(q);

  const hasTax = !foreignTaxOnlyContext && (
    corporateMedicalExpenseCapContext ||
    employeeBenefitsTaxContext ||
    q.includes('tax deduct') ||
    q.includes('deductib') ||
    q.includes('corporate tax') ||
    q.includes('income tax') ||
    q.includes('iras') ||
    q.includes('section 14') ||
    q.includes('section 15') ||
    q.includes('section 19a') ||
    q.includes('capital allowance') ||
    /\bsute\b/i.test(q) ||
    q.includes('partial tax exempt') ||
    /\bform\s+c\b/i.test(q) ||
    /\beis\b/i.test(q) ||
    q.includes('enterprise innovation') ||
    q.includes('add-back') ||
    q.includes('tax treatment') ||
    singaporeTaxOutcomeContext ||
    explicitSingaporeIncomeTaxOutcome ||
    q.includes('withholding tax') ||
    hasTaxAcronym ||
    hasNonGstTaxTopic);

  const hasGst =
    /\bgst\b/i.test(q) ||
    q.includes('goods and services tax') ||
    q.includes('input tax') ||
    q.includes('output tax') ||
    q.includes('regulation 26') ||
    q.includes('blocked input') ||
    q.includes('taxable turnover') ||
    q.includes('compulsory registration') ||
    q.includes('register for gst') ||
    topicMetadata.some(topic => topic.domainId === 'IRAS_GST');

  // References to an investee's directors can be evidence in an accounting
  // control/significant-influence assessment. They should not independently
  // route the question into company-law coverage unless corporate context is
  // explicit or the question is not framed as an investee accounting issue.
  const hasInvesteeAccountingGovernanceContext =
    /\b(?:investee|associate|subsidiary)\b/i.test(q) &&
    /\b(?:control|significant influence|relevant operating decisions|policy decisions)\b/i.test(q);

  // A director may simply be the counterparty to a payment or a ledger balance.
  const directorFunding = /\b(?:director (?:lent|loaned)|(?:borrowed|loan) from (?:a |the |our )?director)\b/i.test(q) &&
    /\b(?:journal|entries|bookkeeping)\b/i.test(q);
  const directorBookkeeping = (directorFunding || /\b(?:counterparty|paid|paying|payment|reimburs\w*|prepaid|payable|receivable|due (?:to|from)|owes?|current account|liability|credited?|debited?)\b/i.test(q)) &&
    !/\b(?:law|legal\w*|dut(?:y|ies)|disclos\w*|must|required?|prohibit\w*|appoint\w*|resign\w*|approval|conflict|statutory|section|regulation\w*)\b/i.test(q);

  const hasCorporate =
    q.includes('acra') ||
    q.includes('companies act') ||
    q.includes('audit exemption') ||
    q.includes('small company') ||
    q.includes('section 205c') ||
    q.includes('section 201') ||
    q.includes('annual return') ||
    /\bagm\b/i.test(q) ||
    (/\bdirectors?\b/i.test(q) && !directorBookkeeping && !hasInvesteeAccountingGovernanceContext && !employmentTaxAssessmentContext) ||
    q.includes('share capital') ||
    topicMetadata.some(topic => topic.domainId.startsWith('ACRA_'));

  const hasPayroll =
    /\bcpf\b/i.test(q) ||
    q.includes('central provident fund') ||
    q.includes('ordinary wage') ||
    q.includes('ow ceiling') ||
    q.includes('additional wage') ||
    q.includes('aw ceiling') ||
    q.includes('medisave') ||
    q.includes('employer contribution') ||
    q.includes('employee contribution') ||
    q.includes('skills development levy') ||
    /\bsdl\b/i.test(q) ||
    /\b(shg|sinda|cdac|mbmf|ecf)\b/i.test(q) ||
    topicMetadata.some(topic => topic.domainId.startsWith('CPF_'));

  const hasEmploymentContext =
    q.includes('ministry of manpower') ||
    q.includes('employment act') ||
    q.includes('annual leave') ||
    q.includes('sick leave') ||
    q.includes('hospitalisation leave') ||
    q.includes('overtime') ||
    q.includes('part iv') ||
    q.includes('working hours') ||
    q.includes('rest day') ||
    q.includes('retrenchment') ||
    q.includes('progressive wage') ||
    /\bpwm\b/i.test(q) ||
    /\btadm\b/i.test(q) ||
    q.includes('flexible work arrangement') ||
    /\bfwa\b/i.test(q) ||
    q.includes('work permit') ||
    q.includes('employment pass') ||
    /\bs pass\b/i.test(q) ||
    q.includes('foreign worker') ||
    /\bdrc\b|\bfwl\b/i.test(q);

  const hasMomAcronymInEmploymentContext =
    /\bmom\b/i.test(q) &&
    /\b(employment|work pass|employee|worker|salary|leave|overtime|quota|levy|retrenchment|pwms?)\b/i.test(q);

  const hasEmployment =
    hasEmploymentContext || hasMomAcronymInEmploymentContext || topicMetadata.some(topic => topic.domainId.startsWith('MOM_'));

  const hasMasFunds =
    /\bmas\b/i.test(q) ||
    q.includes('family office') ||
    q.includes('single family office') ||
    q.includes('fund manager') ||
    q.includes('fund management company') ||
    q.includes('fund management') ||
    q.includes('fund admin') ||
    q.includes('fund administrator') ||
    q.includes('13o') || q.includes('13u') || q.includes('cms licence') ||
    topicMetadata.some(topic => topic.domainId.startsWith('MAS_'));

  // Age bands, contribution years and wage thresholds carry digits without asking for a payroll result.
  const asksCpfContributionRates =
    /\b(?:cpf|central provident fund)\b/.test(entryIntentQuery) &&
    /\b(?:rates?|percentages?|contribution table|rate table)\b/.test(entryIntentQuery);
  const asksCpfRefundProcedure =
    /\b(?:cpf|central provident fund)\b/.test(entryIntentQuery) &&
    /\brefunds?\b/.test(entryIntentQuery) &&
    /\b(?:deadline|when|due|apply|application|request|procedure|how long|time limit)\b/.test(entryIntentQuery);
  const explicitlyCalculatesCpfContribution =
    /\b(?:calculat\w*|comput\w*|work out|estimate\b|estimating\b|how much)\b/.test(entryIntentQuery) ||
    /\b(?:employer|employee)?\s*cpf contribution\b[^.!?;\n]{0,40}\b(?:is|are)\s+(?:payable|due|owed)\b/.test(entryIntentQuery) ||
    /\b(?:cpf|contribution) amount\b/.test(entryIntentQuery) ||
    /\bhow many\s+(?:singapore\s+)?(?:dollars?|cents?)\b/.test(entryIntentQuery) ||
    /\b(?:cpf|contribution) amount\b[^.!?;\n]{0,40}\b(?:due|owe|owed|payable)\b/.test(entryIntentQuery) ||
    /\bamount\s+(?:due|owed|payable)\b/.test(entryIntentQuery) ||
    /\b(?:owe|owing|owed)\b[^.!?;\n]{0,60}\b(?:cpf|contribution)\b/.test(entryIntentQuery);
  const asksCpfShareApplicability = /\b(?:is|are)\s+there\s+(?:an?\s+)?(?:employee|employer)(?:'s)?\s+(?:cpf\s+)?share\b|\b(?:does|do)\s+(?:an?\s+)?(?:employee|employer)\b[^.!?;]{0,50}\b(?:have|pay|contribute)\b[^.!?;]{0,35}\b(?:cpf\s+)?share\b/i.test(entryIntentQuery);
  const asksCpfWageClassification = /\b(?:which|what)\b[^.!?;]{0,100}\b(?:items?|components?|payments?)\b[^.!?;]{0,100}\b(?:wages?|cpf|attract)\b|\b(?:cpf|central provident fund)\b[^.!?;]{0,100}\b(?:which|what)\b[^.!?;]{0,80}\b(?:items?|components?|payments?)\b/i.test(entryIntentQuery);
  const asksCpfWageBaseOrCeilingApplicability =
    /\b(?:ordinary wages?|additional wages?|ow|aw)\b/i.test(entryIntentQuery) &&
    /\b(?:base|ceiling|cap(?:ping|ped)?)\b/i.test(entryIntentQuery) &&
    /\b(?:is|are|does|do|what|which|whether|prove|subject to|attract)\b/i.test(entryIntentQuery);
  const asksSalaryDeductionGuidance = /\b(?:salary|wage|pay)\b[^.!?;]{0,80}\b(?:deduct\w*|withhold\w*)\b|\b(?:deduct\w*|withhold\w*)\b[^.!?;]{0,80}\b(?:salary|wage|pay)\b/i.test(entryIntentQuery);
  const hasExplicitPayrollAmount = /(?:\b(?:S\$|SGD\s*\$?)|\$)\s*\d[\d,]*(?:\.\d+)?\b|\b(?:salary|wages?|earns?|earnings|monthly pay)\s+(?:of|at|is)?\s*\d[\d,]*(?:\.\d+)?\b/i.test(entryIntentQuery);
  const asksFinalSalaryAmount = isFinalSalaryAmountRequest(entryIntentQuery);
  const hasExplicitSalaryBasis = /\b(?:salary|wages?|earns?|earning|earnings|monthly pay|pay rate|hourly rate|daily rate)\b\s+(?:of|at|is)?\s*(?:(?:S\$|SGD\s*\$?|\$)\s*)?\d[\d,]*(?:\.\d+)?\b/i.test(entryIntentQuery) ||
    /(?:\b(?:S\$|SGD\s*\$?)|\$)\s*\d[\d,]*(?:\.\d+)?\s*(?:per|\/)\s*(?:month|day|hour|week|year)\b/i.test(entryIntentQuery) &&
      !/\b(?:deduct\w*|deduction\w*)\b/i.test(entryIntentQuery);
  const numericPayrollFallbackIsCalculation = hasExplicitPayrollAmount &&
    !asksSalaryDeductionGuidance &&
    !(asksCpfContributionRates && !explicitlyCalculatesCpfContribution) &&
    !(asksCpfRefundProcedure && !explicitlyCalculatesCpfContribution) &&
    !(asksCpfWageBaseOrCeilingApplicability && !explicitlyCalculatesCpfContribution) &&
    !asksCpfShareApplicability && !asksCpfWageClassification;
  const explicitlyRequestsProratedPayroll =
    /\b(?:what if|what will|what would|calculat\w*|comput\w*|estimat\w*)\b[\s\S]{0,140}\b(?:pro[- ]?rat\w*)\b[\s\S]{0,80}\b(?:payroll|salary|wages?)\b/i.test(entryIntentQuery) &&
    /\b(?:resign\w*|last day|termination|ceas\w*)\b/i.test(entryIntentQuery);
  const hasPayrollCalculation = asksFinalSalaryAmount ||
    (explicitlyCalculatesCpfContribution || !isCpfLowWageShareQuestion(entryIntentQuery)) &&
    (entryIntentQuery.includes('salary') || entryIntentQuery.includes('earning') || entryIntentQuery.includes('earns') || entryIntentQuery.includes('payroll') || entryIntentQuery.includes('wages') || entryIntentQuery.includes('wage')) &&
    (entryIntentQuery.includes('cpf') || entryIntentQuery.includes('last day') || entryIntentQuery.includes('resignation') || entryIntentQuery.includes('prorat') || entryIntentQuery.includes('staff') || entryIntentQuery.includes('employee')) &&
    (entryIntentQuery.includes('calculat') || entryIntentQuery.includes('compute') || entryIntentQuery.includes('how much') ||
      explicitlyCalculatesCpfContribution || numericPayrollFallbackIsCalculation || explicitlyRequestsProratedPayroll);

  // 2. Map Authorities
  const authorities: string[] = [];
  if (hasAccounting) authorities.push('ACRA'); // ACRA ASC sets accounting standards
  if (hasTax || hasGst || hasPayrollCalculation) authorities.push('IRAS');
  if (hasCorporate && !authorities.includes('ACRA')) authorities.push('ACRA');
  if (hasPayroll || hasPayrollCalculation) authorities.push('CPF');
  if (hasEmployment || hasPayrollCalculation) authorities.push('MOM');
  if (hasMasFunds) authorities.push('MAS');

  // Topic metadata routes authorities for registered topics (including multiple authorities).
  for (const authority of topicMetadata.flatMap(topic => topic.authorities)) {
    if (!authorities.includes(authority)) authorities.push(authority);
  }

  const multiAuthority = authorities.length > 1;
  const domains = [...new Set(topicMetadata.map(topic => topic.domainId))];
  const addDomainIfMissing = (domain: SingaporeKnowledgeDomain) => {
    if (!domains.includes(domain)) domains.push(domain);
  };
  if (hasAccounting && !domains.some(domain => domain.startsWith('ACCOUNTING_'))) addDomainIfMissing('ACCOUNTING_SFRS');
  if (hasGst && !domains.includes('IRAS_GST')) addDomainIfMissing('IRAS_GST');
  if (hasCorporate && !domains.some(domain => domain.startsWith('ACRA_'))) addDomainIfMissing('ACRA_COMPANIES');
  if (hasEmployment && !domains.some(domain => domain.startsWith('MOM_'))) addDomainIfMissing('MOM_EMPLOYMENT');
  if (hasPayroll && !domains.some(domain => domain.startsWith('CPF_'))) addDomainIfMissing('CPF_CONTRIBUTIONS');
  if (hasMasFunds && !domains.some(domain => domain.startsWith('MAS_'))) addDomainIfMissing('MAS_FUND_MANAGEMENT');
  if (hasTax) {
    if (/\b(ir21|ir8a|ir8s|ais)\b/i.test(q)) addDomainIfMissing('IRAS_EMPLOYER_TAX');
    else if (corporateTaxContext && (corporateMedicalExpenseCapContext || irasBasisPeriodOnlyContext || hasPartialTaxExemption || /\b(corporate tax|company tax|income tax|tax deduct\w*|deductib\w*|capital allowance|form c|sute|section 14|section 15|section 19|transfer pricing|tax loss|group relief|withholding tax|eci)\b/i.test(q))) addDomainIfMissing('IRAS_CORPORATE_TAX');
    else if (employeeBenefitsTaxContext || /\b(benefits-in-kind|benefits in kind)\b/i.test(q)) addDomainIfMissing('IRAS_EMPLOYER_TAX');
    else if (individualTaxContext) addDomainIfMissing('IRAS_INDIVIDUAL_TAX');
    else if (/\b(personal tax|individual tax|tax residency|tax resident|183[- ]day|personal relief)\b/i.test(q)) addDomainIfMissing('IRAS_INDIVIDUAL_TAX');
    else if (singaporeTaxOutcomeContext || explicitSingaporeIncomeTaxOutcome) addDomainIfMissing(corporateTaxContext ? 'IRAS_CORPORATE_TAX' : 'IRAS_INDIVIDUAL_TAX');
    else if (/\b(property tax|annual value)\b/i.test(q)) addDomainIfMissing('IRAS_PROPERTY_TAX');
    else if (/\b(stamp duty|bsd|absd|ssd)\b/i.test(q)) addDomainIfMissing('IRAS_STAMP_DUTY');
    else if (/\b(crs|fatca)\b/i.test(q)) addDomainIfMissing('IRAS_CRS_FATCA');
  }
  if (multiAuthority) domains.push('MULTI_AUTHORITY');

  // 3. Determine Primary Domain
  let primaryDomain: CanonicalDomain = 'GENERAL';
  if (multiAuthority) {
    primaryDomain = 'MIXED';
  } else if (hasAccounting) {
    primaryDomain = 'ACCOUNTING';
  } else if (hasTax && (!hasGst || hasNonGstTaxTopic || explicitSingaporeIncomeTaxOutcome || /\b(corporate tax|income tax|withholding tax|tax deduct|deductib|capital allowance|sute|form c|eci)\b/i.test(q))) {
    primaryDomain = 'TAX';
  } else if (hasGst) {
    primaryDomain = 'GST';
  } else if (hasMasFunds) {
    primaryDomain = 'MAS_FUNDS';
  } else if (hasCorporate) {
    primaryDomain = 'CORPORATE_REGULATORY';
  } else if (hasPayroll) {
    primaryDomain = 'PAYROLL';
  } else if (hasEmployment) {
    primaryDomain = 'EMPLOYMENT';
  }

  // 4. Time-Sensitive Current Information Check
  // Guard against false positives like "depreciation rate" or "burn rate"
  const hasYear = /\b(202[4-9]|203\d)\b/.test(q);
  const asksCurrentStatus = /\b(current|currently|latest|prevailing|recent|new rate|effective date|now)\b/i.test(q);
  const asksStatutoryCeilingOrThreshold =
    (hasGst && (q.includes('register') || q.includes('threshold') || q.includes('turnover') || q.includes('rate') || q.includes('exceeds') || q.includes('million'))) ||
    (hasPayroll && (q.includes('ceiling') || q.includes('rate') || q.includes('tier') || q.includes('ow'))) ||
    (hasTax && (q.includes('tax rate') || q.includes('corporate rate') || q.includes('sute') || hasPartialTaxExemption)) ||
    (hasCorporate && (q.includes('audit exemption') && (q.includes('qualify') || q.includes('threshold') || q.includes('criteria'))));

  const currentInformationRequired = hasYear || asksCurrentStatus || asksStatutoryCeilingOrThreshold;

  // 5. Intent and Calculation / Journal Requirements
  // Guard against numbers in statutory advisory queries falsely triggering journal entries
  const asksForEntries =
    entryIntentQuery.includes('double entr') ||
    entryIntentQuery.includes('journal') ||
    entryIntentQuery.includes('accounting entr') ||
    entryIntentQuery.includes('how to record') ||
    entryIntentQuery.includes('how do i record') ||
    /\bhow should (?:i|we|you) record\b/i.test(entryIntentQuery) ||
    /\bdebit(?:ed)?\b.{0,40}\bcredit(?:ed)?\b/i.test(entryIntentQuery) ||
    entryIntentQuery.includes('debit and credit') ||
    entryIntentQuery.includes('dr and cr') ||
    entryIntentQuery.includes('show entries') ||
    entryIntentQuery.includes('bookkeeping entry') ||
    entryIntentQuery.includes('post entry');
  const mixedCpfContributionAndRefundRequest = hasPayrollCalculation &&
    /\b(?:cpf|central provident fund)\b/.test(entryIntentQuery) &&
    explicitlyCalculatesCpfContribution && asksCpfRefundProcedure && !asksForEntries;

  const isConceptualOrAdvisoryQuery = (value: string) =>
    /^(what is|what are|explain|define|definition|describe|overview|difference between|how does|summarise|summarize|can i|can we|do we qualify|does it qualify|is it allowed|is it deductible|is it claimable|must we|must i|guidance on|requirements for|criteria for)\b/i.test(value.trim()) ||
    /[.?!]\s*(?:must|should) (?:we|i) (?:book|recognise|recognize) (?:a |the )?provision\b/i.test(value) ||
    value.includes('do we qualify') ||
    value.includes('is it deductible') ||
    value.includes('is it claimable') ||
    value.includes('can i claim') ||
    value.includes('can we claim');
  const isConceptualOrAdvisory = isConceptualOrAdvisoryQuery(q);

  const hasTransactionAction =
    (q.includes('bought') || q.includes('sold') || q.includes('purchased') || q.includes('acquired') || q.includes('invested') || q.includes('disposed of')) &&
    (asksForEntries || q.includes('shares') || q.includes('usd') || q.includes('asset') || q.includes('goods'));

  // A conceptual opening clause can suppress an independent sale in a mixed
  // final-pay request. Keep this narrow so ordinary tax and advisory questions
  // retain the classifier's whole-query journal safeguards.
  const independentFinalSalaryTransactionAction = asksFinalSalaryAmount && q
    .split(/[.!?;\n]+|\b(?:and|also|then)\b/i)
    .some(clause => {
      const transactionClause = clause.trim();
      const hasAction = /\b(?:bought|sold|purchased|acquired|invested|disposed of)\b/i.test(transactionClause);
      const hasTransactionContext = asksForEntries || /\b(?:shares|usd|asset|goods)\b/i.test(transactionClause);
      return hasAction && hasTransactionContext && !isConceptualOrAdvisoryQuery(transactionClause);
    });
  const hasActiveTransactionAction = (hasTransactionAction && !isConceptualOrAdvisory) ||
    independentFinalSalaryTransactionAction;
  const calculationIntentQuery = entryIntentQuery;

  let intent: 'TRANSACTION' | 'STATUTORY_ADVISORY' | 'HYBRID' = 'STATUTORY_ADVISORY';
  if (asksForEntries && isConceptualOrAdvisory) {
    intent = 'HYBRID';
  } else if (asksForEntries || hasActiveTransactionAction || hasPayrollCalculation) {
    intent = 'TRANSACTION';
  } else {
    intent = 'STATUTORY_ADVISORY';
  }

  // Journal entry is required if user asked for entries, active transaction, or payroll calculation
  const journalEntryRequired = asksForEntries ||
    (hasPayrollCalculation && !mixedCpfContributionAndRefundRequest && !asksFinalSalaryAmount) ||
    (hasActiveTransactionAction && !mixedCpfContributionAndRefundRequest);

  // Calculation required ONLY if quantitative computation requested or active quantitative transaction
  const calculationRequired =
    calculationIntentQuery.includes('calculat') ||
    calculationIntentQuery.includes('compute') ||
    calculationIntentQuery.includes('how much') ||
    calculationIntentQuery.includes('what is the amount') ||
    calculationIntentQuery.includes('fx gain') ||
    calculationIntentQuery.includes('foreign exchange') ||
    calculationIntentQuery.includes('tax payable') ||
    hasPayrollCalculation ||
    (intent === 'TRANSACTION' && /\d+/.test(calculationIntentQuery) &&
      (!isConceptualOrAdvisory || independentFinalSalaryTransactionAction));

  // 6. Missing Facts Identification
  const missingFacts: string[] = [];
  const missingFactDomains: NonNullable<QuestionClassificationResult['missingFactDomains']> = [];
  const addCpfMissingFact = (fact: string) => {
    missingFacts.push(fact);
    missingFactDomains.push({ fact, domain: 'CPF_PAYROLL' });
  };
  if (asksFinalSalaryAmount && !hasExplicitSalaryBasis) {
    missingFacts.push('Contractual salary rate for final salary calculation');
  }
  if (hasPayrollCalculation && /\b(?:cpf|central provident fund)\b/.test(entryIntentQuery) &&
      (explicitlyCalculatesCpfContribution || /\b(?:salary|wages?|wage|payroll)\b/.test(entryIntentQuery))) {
    if (!/\b(?:age|aged|age band|years? old|date of birth)\b/i.test(entryIntentQuery)) {
      addCpfMissingFact('Employee age on the relevant contribution date or applicable age band');
    }
    if (!/\b(?:singaporean|citizen|citizenship|permanent resident|\bspr\b|\bpr status\b|foreign worker)\b/i.test(entryIntentQuery)) {
      addCpfMissingFact('Employee citizenship or permanent-resident status, including PR contribution year if applicable');
    } else if (/\b(?:permanent resident|\bspr\b|\bpr status\b)\b/i.test(entryIntentQuery) &&
        !/\b(?:first|second|third|1st|2nd|3rd)\s+(?:pr\s+)?(?:cpf\s+)?contribution year\b/i.test(entryIntentQuery)) {
      addCpfMissingFact('Permanent-resident CPF contribution year');
    }
    if (!/\b(?:ordinary wages?|additional wages?|\bow\b|\baw\b)\b/i.test(entryIntentQuery)) {
      addCpfMissingFact('Whether the wages are Ordinary Wages or Additional Wages and their classification');
    }
    if (!/\b(?:contribution period|wage month|for (?:the )?(?:month|period) of|in (?:the )?month of)\b/i.test(entryIntentQuery)) {
      addCpfMissingFact('CPF contribution period or wage month');
    }
  }
  const isPureConceptualQuery =
    /^(what is|what are|explain|define|definition|describe|overview|difference between|how does|summarise|summarize)\b/i.test(q.trim());
  const explicitlyGeneralTaxRuleRequest =
    /\b(?:as\s+a\s+general\s+rule|general\s+(?:rules?|criteria|conditions|test|restriction|eligibility)|generally\s+(?:claimable|allowed|eligible|qualif\w*))\b/i.test(query);

  // Capitalisation missing facts (only for scenario/transactional evaluation, not pure conceptual definitions)
  const tangiblePurchase = /\b(?:machin(?:e|ery)|equipment|vehicles?|furniture|plant|ppe)\b/i.test(q) &&
    !/\b(?:research|development|software|intangible|r&d)\b/i.test(q);
  if (!isPureConceptualQuery && !tangiblePurchase && (q.includes('capitalis') || q.includes('capitaliz') || q.includes('development cost') || q.includes('r&d'))) {
    if (!q.includes('research') && !q.includes('development')) {
      missingFacts.push('Separation between research phase (expensed) and development phase');
    }
    if (!q.includes('criteria') && !q.includes('feasible') && !q.includes('feasibility')) {
      missingFacts.push('Confirmation of all 6 cumulative recognition criteria under SFRS(I) 1-38 §57');
    }
    if (!/\d+/.test(q)) {
      missingFacts.push('Specific expenditure amounts attributable to development activities');
    }
  }

  // Vehicle purchase missing facts (only when assessing a specific acquisition or claim)
  if (!isPureConceptualQuery && !explicitlyGeneralTaxRuleRequest && /\b(?:car|cars|vehicle|vehicles)\b/i.test(q) && (q.includes('bought') || q.includes('purchas') || /\bclaim(?:s|ed|ing)?\b/i.test(q) || q.includes('deduct') || q.includes('entry'))) {
    if (!q.includes('s-plate') && !q.includes('g-plate') && !q.includes('passenger') && !q.includes('commercial')) {
      missingFacts.push('Vehicle registration classification (S-plate passenger car vs commercial goods vehicle)');
    }
  }

  // Scenario-specific tax conclusions need the facts that determine the
  // applicable IRAS treatment. Keep general explain/definition requests clear.
  const asksAboutSpecificTaxCase = !isPureConceptualQuery && !explicitlyGeneralTaxRuleRequest &&
    /\b(?:our|my|this|we|company|paid|paying|claim\w*|file)\b/i.test(q);
  if (asksAboutSpecificTaxCase && hasTax && /\b(?:deductib\w*|deduct\w*|tax deduction)\b/i.test(q) &&
      /\b(?:expense|cost|payment|fee|meal|entertainment|renovat\w*|fit.out|machinery|equipment|car|vehicle|asset)\b/i.test(q)) {
    if (!/\b(?:nature of|description of|purchased|acquired|incurred for)\b/i.test(q)) {
      missingFacts.push('Nature of the expense and what was acquired or supplied');
    }
    if (!/\b(?:business purpose|for the business|for our business|wholly and exclusively|private use|personal use)\b/i.test(q)) {
      missingFacts.push('Business purpose and any private element of the expense');
    }
    if (!/\b(?:capital|revenue expense|operating expense)\b/i.test(q)) {
      missingFacts.push('Whether the expenditure is capital or revenue in nature');
    }
    if (!/\b(?:invoice|receipt|supporting documents?|records?)\b/i.test(q)) {
      missingFacts.push('Invoices, receipts or other records supporting the expense and business purpose');
    }
    if (!/\b(?:basis period|year of assessment|\bya\s*20\d{2})\b/i.test(q)) {
      missingFacts.push('Relevant basis period and Year of Assessment');
    }
  }
  // Section 14N eligibility depends on the actual work and YA-specific
  // election/cap facts. Ask for those details even when a short question does
  // not say "our company" or supply a date.
  if (!isPureConceptualQuery && hasTax &&
      /\b(?:renovat\w*|refurbish\w*|section 14n)\b/i.test(q) &&
      /\b(?:deduct\w*|deduction|claim\w*|immediate(?:ly)?|section 14n)\b/i.test(q)) {
    if (!/\b(?:scope|description|work comprises|work involves)\b/i.test(q)) {
      missingFacts.push('Description and scope of the renovation or refurbishment work');
    }
    if (!/\b(?:repair|improv\w*|structural)\b/i.test(q)) {
      missingFacts.push('Whether the work is a repair, structural alteration or improvement');
    }
    if (!/\b(?:incurred|expenditure date|basis period|year of assessment|\bya\s*20\d{2})\b/i.test(q)) {
      missingFacts.push('Date the expenditure was incurred, its basis period and the relevant Year of Assessment');
    }
    if (!/\b(?:prior|previous|earlier) section 14n claims?\b/i.test(q) &&
        !/\b(?:cap utilization|cap used|election made|elected under section 14n)\b/i.test(q)) {
      missingFacts.push('Prior Section 14N claims, cap utilization and any election made');
    }
    const requestedYa = Number(/\b(?:ya|year of assessment)\s*(20\d{2})\b/i.exec(q)?.[1]);
    if (requestedYa >= 2025 && !/\b(?:commenc\w*|started trading|operated throughout|trade began)\b/i.test(q)) {
      missingFacts.push('Trade or business commencement and operation throughout the applicable cap period');
    }
  }
  if (hasUnresolvedSection14NBasisPeriod(q)) {
    missingFacts.push('Company financial year end and YA basis period containing the renovation expenditure');
  }
  if (asksAboutSpecificTaxCase && hasGst && /\b(?:claim\w*|recover\w*|charge\w*|zero.rate|exempt)\b/i.test(q)) {
    if (!/\b(?:gst.registered|registered for gst|not registered for gst)\b/i.test(q)) {
      missingFacts.push('Supplier and customer GST registration status, where relevant');
    }
    if (!/\b(?:business use|private use|personal use|tax invoice)\b/i.test(q) && /\b(?:input tax|input gst|claim\w*|recover\w*)\b/i.test(q)) {
      missingFacts.push('Business or private use and supporting tax invoice for the GST claim');
    }
    if (/\b(?:meals?|lunch|dinner|dining|entertainment)\b/i.test(q)) {
      if (!/\b(?:business purpose|purpose of (?:the )?meal)\b/i.test(q)) missingFacts.push('Business purpose of the meal or entertainment');
      if (!/\b(?:attendees?|who attended|relationship to (?:the )?company)\b/i.test(q)) missingFacts.push('Who attended and their relationship to the company');
    }
    if (/\b(?:passenger\s+(?:motor\s+)?car|s-plate|motor car)\b/i.test(q) && /\b(?:claim|recover|input tax|input gst)\b/i.test(q)) {
      missingFacts.push('Vehicle registration/use details and whether a specific motor-car exception applies');
      if (!/\b(?:owned|leased|hired|registered under)\b/i.test(q)) missingFacts.push('Vehicle ownership or hire/lease arrangement');
    }
    if (/\bservice\w*\b/i.test(q) && /\b(?:overseas|zero.rated?|out.of.scope)\b/i.test(q)) {
      if (!/\b(?:type|nature|what kind) of service\b/i.test(q)) missingFacts.push('Nature of the services supplied');
      if (!/\b(?:customer|recipient|client)\b/i.test(q)) missingFacts.push('Customer/recipient location and status');
      if (!/\b(?:place of supply|where (?:the )?service|performed in|performed outside)\b/i.test(q)) missingFacts.push('Where the services are performed and the applicable place-of-supply facts');
      if (!/\b(?:section 21\(3\)|qualifying service category|supporting evidence)\b/i.test(q)) {
        missingFacts.push('Which qualifying service category applies and the supporting contractual evidence');
      }
    }
  }
  if (asksAboutSpecificTaxCase && hasGst && /\bservices?\b/i.test(q) &&
      /\b(?:overseas|zero.rated?|out.of.scope)\b/i.test(q) &&
      !missingFacts.some(fact => /services supplied|place.of.supply/i.test(fact))) {
    missingFacts.push('Nature of the services, customer location, and where the service is performed or received');
    missingFacts.push('Which qualifying service category applies and the supporting contractual evidence');
  }
  if (!isPureConceptualQuery && /\bsection\s*13w\b/i.test(q) && /\b(?:dispos\w*|shares?|equity|gains?)\b/i.test(q)) {
    if (!/\b(?:rights|voting|participating|redeemable)\b/i.test(q)) missingFacts.push('Rights and classification of the shares being disposed of');
    if (!/\b\d+(?:\.\d+)?\s*%\b/.test(q) || !/\b(?:months?|years?|continuous holding period)\b/i.test(q)) {
      missingFacts.push('Ownership percentages and continuous holding dates for the company and any eligible group entities');
    }
    if (/\bgroup\b/i.test(q) && !/\b(?:group relationship|aggregation basis|subsidiary relationship)\b/i.test(q)) {
      missingFacts.push('Eligible group relationship and basis for aggregating the holdings');
    }
    if (!/\b(?:property holding|excluded investee|exclusion)\b/i.test(q)) missingFacts.push('Investee activities and any applicable exclusions');
    if (!/\b(?:capital gain|revenue gain|trading)\b/i.test(q)) missingFacts.push('Whether the disposal gain is capital or revenue in nature');
  }
  if (!isPureConceptualQuery && /\bform\s*c-s\s*\(?lite\)?\b/i.test(q) &&
      /\bforeign tax credit\b/i.test(q)) {
    missingFacts.push('Whether the company actually claims a foreign tax credit for this return');
    missingFacts.push('All other eligibility conditions for the stated Year of Assessment and return form');
  }
  if (asksAboutSpecificTaxCase && hasTax && /\b(?:prior|previous|preceding|last)[\s-]+(?:financial\s+|basis\s+|tax\s+)?(?:year|ya)\b/i.test(q) && /\bloss(?:es)?\b/i.test(q)) {
    if (!/\b(?:ya|year of assessment)\s*20\d{2}\b/i.test(q)) missingFacts.push('Year of Assessment in which the loss arose and the YA in which it would be used');
    if (!/\b(?:shareholding|shareholders?|ownership change|same shareholders?)\b/i.test(q)) missingFacts.push('Whether the required shareholding continuity test is met');
    if (!/\b(?:same business|business continuity|continuity of business)\b/i.test(q)) missingFacts.push('Whether the company continues the same business, where the statutory test requires it');
    if (!/\b(?:trade loss|capital allowance|donation)\b/i.test(q)) missingFacts.push('Whether the unutilised amount is a trade loss, capital allowance or another item');
    if (!/\b(?:amount|utilis\w*|utiliz\w*)\b/i.test(q)) missingFacts.push('Amount available after any prior utilisation');
  }
  if (hasGst && /\b2022\b/i.test(q) && /\b2023\b/i.test(q) && /\b(?:invoice|payment|gst rate)\b/i.test(q)) {
    if (!/\b(?:goods|services)\b/i.test(q)) missingFacts.push('Whether the supply is goods or services');
    if (!/\b(?:delivered|performed|supply date|date of supply)\b/i.test(q)) missingFacts.push('Actual delivery/performance date and the portion supplied before or after 1 January 2023');
    if (!/\b(?:part payment|instalment|continuous supply)\b/i.test(q)) missingFacts.push('Whether there were part-payments, instalments or a continuous supply');
  }
  if (asksAboutSpecificTaxCase && /\b(?:withholding tax|\bwht\b)\b/i.test(q)) {
    if (!/\b(?:non.resident|resident in|tax resident in)\b/i.test(q)) {
      missingFacts.push('Recipient tax residence');
    }
    if (!/\b(?:beneficial owner|beneficially owned|beneficial ownership)\b/i.test(q)) {
      missingFacts.push('Whether the overseas recipient is the beneficial owner of the payment');
    }
    if (!/\b(?:treaty|double tax agreement|double taxation agreement|dta|tax convention)\b/i.test(q)) {
      missingFacts.push('Whether treaty relief is available and the residence/beneficial-owner documents supporting it');
    }
    if (!/\b(?:performed in singapore|performed outside singapore|services in singapore|services outside singapore)\b/i.test(q) &&
        /\b(?:service|management|technical|consult)\b/i.test(q)) {
      missingFacts.push('Where the services were physically performed');
    }
    if (/\b(?:service|management|technical|consult)\b/i.test(q) &&
        !/\b(?:scope|nature|description|agreement|contract|deliverables?)\b/i.test(q)) {
      missingFacts.push('Contractual scope and nature of the services actually supplied');
    }
    if (/\b(?:service|management|technical|consult)\b/i.test(q) &&
        !/\b(?:services? (?:were |was )?(?:provided|performed|rendered) (?:in|during) (?:19|20)\d{2}|service (?:year|period) (?:19|20)\d{2})\b/i.test(q)) {
      missingFacts.push('Year or period when the services were provided');
    }
    if (/\b(?:interest|loan|loan interest)\b/i.test(q) &&
        !/\b(?:loan terms|loan agreement|interest-bearing|use of funds|source of the interest|singapore.source)\b/i.test(q)) {
      missingFacts.push('Loan terms and facts relevant to whether the interest is Singapore-sourced');
    }
    if (!/\b(?:paid on|payment date|due on|credited on|deemed paid)\b/i.test(q)) {
      missingFacts.push('Payment or deemed-payment date');
    }
  }
  if (asksAboutSpecificTaxCase && /\bir21\b|tax clearance/i.test(q)) {
    if (!/\b(?:citizen|permanent resident|\bspr\b|foreign employee)\b/i.test(q)) {
      missingFacts.push('Employee citizenship or permanent-resident status');
    }
    if (!/\b(?:departure|departing|leaving singapore|overseas posting|cessation date|last day)\b/i.test(q)) {
      missingFacts.push('Employment cessation, departure or overseas-posting details');
    }
    if (!/\b(?:exempt(?:ion)?|exemption criteria|not required to file|filing exemption)\b/i.test(q)) {
      missingFacts.push('Whether an IR21 filing exemption applies to this employee');
    }
    if (!/\b(?:withhold|withholding|withheld|release of remuneration|release the salary)\b/i.test(q)) {
      missingFacts.push('Whether remuneration must be withheld pending tax clearance and when it may be released');
    }
  }

  // Employment-income reporting for a particular bonus depends on the
  // contractual entitlement and actual payment/credit timing, not only the
  // month shown in payroll. Keep this separate from accounting accrual queries.
  if (!isPureConceptualQuery && /\bbonus(?:es)?\b/i.test(q) &&
      /\b(?:employee|payroll|reported|reporting|ir8a|ais|taxable|year of assessment)\b/i.test(q) &&
      /\b(?:reported|reporting|payroll|ir8a|ais|taxable|which year)\b/i.test(q)) {
    if (!/\b(?:contractual|discretionary|non.contractual|entitlement|became due)\b/i.test(q)) {
      missingFacts.push('Whether the bonus is contractual or discretionary and when contractual entitlement arose');
    }
    if (!/\b(?:paid on|payment date|credited on|date paid|date credited|received on)\b/i.test(q)) {
      missingFacts.push('Exact date the bonus was paid, credited or otherwise made available to the employee');
    }
    if (!/\b(?:ya\s*20\d{2}|year of assessment|reporting year|calendar year|ais|ir8a)\b/i.test(q)) {
      missingFacts.push('Relevant reporting year/Year of Assessment and AIS/IR8A reporting period');
    }
    if (!/\b(?:service period|period of service|relates to|performance period)\b/i.test(q)) {
      missingFacts.push('Service or performance period to which the bonus relates and the applicable payroll period');
    }
  }

  // Lease missing facts (only for active lease scenarios, not conceptual questions like "What is a lease under SFRS(I) 16?")
  if (!isPureConceptualQuery && (q.includes('rental agreement') || q.includes('lease agreement') || /\brenting\b/i.test(q) || (/\bleases?\b/i.test(q) && (/\d+/.test(q) || q.includes('term') || asksForEntries)))) {
    if (!q.includes('discount rate') && !q.includes('borrowing rate') && !q.includes('interest rate') && !q.includes('%')) {
      missingFacts.push('Incremental borrowing rate (IBR) or rate implicit in lease under SFRS(I) 16 §26');
    }
    if (!q.includes('term') && !q.includes('year') && !q.includes('month')) {
      missingFacts.push('Enforceable lease duration / term');
    }
  }

  // Reasoning formulation
  const reasoning = multiAuthority
    ? `Multi-authority question spanning ${authorities.join(' & ')}. Separating financial reporting from statutory tax/regulatory compliance.`
    : `Single-domain ${primaryDomain} question governed by ${authorities[0] || 'Singapore Law'}.`;

  return {
    primaryDomain,
    domains,
    topicIds,
    authorities,
    multiAuthority,
    currentInformationRequired,
    accountingAnalysisRequired: hasAccounting,
    taxAnalysisRequired: hasTax || hasGst,
    regulatoryAnalysisRequired: !irasBasisPeriodOnlyContext && (hasCorporate || hasPayroll || hasEmployment || topicMetadata.some(topic => !topic.domainId.startsWith('ACCOUNTING_'))),
    calculationRequired,
    journalEntryRequired,
    missingFacts,
    ...(missingFactDomains.length ? { missingFactDomains } : {}),
    intent,
    reasoning
  };
}
