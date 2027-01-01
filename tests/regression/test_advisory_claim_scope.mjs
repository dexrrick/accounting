import assert from 'node:assert/strict';
import { hasUnsupportedAccountingCitation } from '../../src/verification/citationVerifier.ts';
import { generateOptionAPracticalGuidance } from '../../src/services/practicalAdvisorySynthesis.ts';

const passage = {instrument:'SFRS(I) 1-16',sourceTitle:'Plant and equipment',section:'Paragraph 16(a)',verifiedQuote:'Cost includes purchase price.'};
const sources = [passage, {...passage,instrument:'IAS 16',section:'17'}];
for(const text of ['IAS 16.16(a)', 'SFRS(I) 16', 'SFRS(I) 1-16 paragraph 17', 'IAS 160', 'paragraph 16 of IAS 16', 'IAS 16 and IFRS 16']){
  assert.equal(hasUnsupportedAccountingCitation(text,sources),true,text);
}
assert.equal(hasUnsupportedAccountingCitation('SFRS(I) 1–16 paragraph 16(a) and IAS 16.17',sources),false);
assert.equal(hasUnsupportedAccountingCitation('IAS 16',[]),true);

const result=await generateOptionAPracticalGuidance({
  query:'Calculate tax on a GST-inclusive price of SGD 3,270.',standard:'IFRS',provider:'mock-for-testing',history:[]
},{call:async payload=>{
  assert.equal(JSON.parse(payload).deterministicPracticalTaxCalculations,undefined);
  return JSON.stringify({directAnswer:'GST is $300.',keyPoints:['IAS 16 requires this.','Check the invoice.', 'Expenses are generally disallowed.'],
    conditionsToVerify:['File within thirty days.'],relatedSourceIds:['invented']});
}});
assert.equal(result.withheldHighRiskClaims,4);
assert.deepEqual(result.officialAnswerLinks,[]);
assert.match(result.messageText,/Check the invoice/);
assert.doesNotMatch(result.messageText,/300|IAS 16|thirty|disallowed/);

import { UNIFIED_SOURCE_REGISTRY } from '../../src/standards/unifiedSourceModel.ts';
const GST_CASE_CHECKLIST = 'Nature and business purpose of the purchase or supply, parties’ GST status, and supporting tax invoice where relevant.';
import { tryGenerateGroundedSynthesis } from '../../src/services/evidenceGroundedSynthesis.ts';

const record=UNIFIED_SOURCE_REGISTRY.GST_RATE_9_PERCENT;
const query='Our Singapore standard-rated invoice totals SGD 2180 including 9% GST. Split net and tax.';
const issue={issueId:'gst',domain:'IRAS_GST',governingAuthority:'AGC',subject:'Output GST',
  operation:'CALCULATE',population:'BUSINESS',evidenceRequirement:'APPLICATION',gaps:[],
  sources:[record],verifiedClaims:[{recordId:record.id,quote:record.sourceText,text:record.sourceText,
    supportKind:'EXACT_SOURCE_QUOTE',canonicalUrl:record.canonicalSourceUrl,sourceAdmissionOptions:{targetDate:'2026-11-03'}}]};
for(const mixed of [false,true]){
  let packet;
  const answer=await tryGenerateGroundedSynthesis({
    query,standard:'SFRS_I',provider:'mock-for-testing',history:[],
    response:{claimVerification:{accepted:issue.verifiedClaims},scenarioState:{directGroups:[],missingFields:[],missingFacts:[GST_CASE_CHECKLIST,'Confirm the payment date.']},
      evidenceQuality:{eligibleRecords:[record],targetDate:'2026-11-03',missingFacts:[]}},
    context:{authorityIssue:{authority:'AGC',issue:{...issue,id:'gst',governingAuthorities:['AGC']}}},
    workstreams:{query,issuePlan:{issues:mixed?[{id:'other',subject:'Registration',operation:'EXPLAIN_RULE'}]:[]},
      workstreams:[{authority:'AGC',issues:[issue],gaps:[],sources:[record]}],gaps:[]}
  },{call:async prompt=>{
    packet=JSON.parse(prompt);
    return JSON.stringify({claims:[]});
  }});
  assert.ok(packet);
  assert.equal(JSON.stringify(packet.missingFactsAndEvidenceGaps).includes(GST_CASE_CHECKLIST),mixed);
  assert.match(JSON.stringify(packet.missingFactsAndEvidenceGaps),/payment date/);
  assert.match(answer.messageText,/180\.00/);
  assert.match(answer.messageText,/2,000\.00/);
}

import { evaluateSingaporeTaxPractical } from '../../src/services/singaporeTaxCalculator.ts';
import { evaluateIrasApplications } from '../../src/services/irasApplicationEvaluator.ts';

const form = 'A Singapore company claims a foreign tax credit. Can it file Form C-S?';
const criteria = [UNIFIED_SOURCE_REGISTRY.IRAS_FORM_CS_LITE_CRITERIA];
for (const evaluate of [evaluateSingaporeTaxPractical, evaluateIrasApplications]) {
  assert.equal(evaluate(form + ' YA 2025', criteria, '2026-12-27').length, 0);
  assert.equal(evaluate(form, criteria, '2025-12-31').length, 0);
  assert.ok(evaluate(form + ' YA 2026', criteria, '2026-12-27').length);
}
const registration = 'Taxable turnover exceeded SGD 1 million for calendar year 2025. When must we apply for GST registration?';
const [timeline] = evaluateSingaporeTaxPractical(registration);
assert.match(timeline.directAnswer, /30 January 2026.*1 March 2026/);
for (const text of [timeline.summaryText, UNIFIED_SOURCE_REGISTRY.IRAS_GST_COMPULSORY_REGISTRATION_TIMELINE.sourceText]) {
  assert.match(text, /31st day/);
  assert.match(text, /2 months/);
  assert.match(text, /on or after 1 July 2025/);
}
const [retrospective] = evaluateSingaporeTaxPractical(registration + ' Retrospective only.');
assert.doesNotMatch(retrospective.summaryText, /forecast/);
assert.doesNotMatch(retrospective.conditionsAndAssumptions.join(' '), /forecast/);
assert.match(retrospective.conditionsAndAssumptions.join(' '), /zero-rated/);
assert.match(timeline.conditionsAndAssumptions.join(' '), /forecast/);
assert.deepEqual(evaluateSingaporeTaxPractical(registration.replace('2025','2018')), []);

const medical = 'Staff medical expenses SGD 7,000 and qualifying remuneration SGD 400,000. Ordinary 1% cap. What is deductible?';
assert.deepEqual(evaluateSingaporeTaxPractical(medical)[0].derivedNumericValues.slice(-2), [4000,3000]);
for (const special of ['Additional MediSave contributions','portable shield plan rider premiums']) {
  assert.deepEqual(evaluateSingaporeTaxPractical(medical + ' Includes ' + special), []);
}

import { findRecordEligibilityRejection } from '../../src/verification/claimEvidenceVerifier.ts';
for (const id of ['GST_REG26_BLOCKED_INPUT_TAX', 'ITA_SEC15_PROHIBITED_DEDUCTIONS']) {
  const verified = UNIFIED_SOURCE_REGISTRY[id];
  assert.equal(findRecordEligibilityRejection(verified, '2026-11-03', '2026-12-28'), undefined);
  assert.equal(findRecordEligibilityRejection(verified, '2026-09-25', '2026-12-28'), 'SOURCE_NOT_IN_EFFECT_ON_TARGET_DATE');
  assert.ok(findRecordEligibilityRejection(verified, '2026-11-03', '2027-04-01'), 'Audit expiry still applies');
}

const annualReturn = 'YA 2025 company revenue SGD 5,000,001. May we file Form C-S?';
const dated = [UNIFIED_SOURCE_REGISTRY.IRAS_FORM_CS_REVENUE_YA2025];
assert.equal(findRecordEligibilityRejection(dated[0], '2025-12-31', '2026-12-28'), undefined);
const [historical] = evaluateSingaporeTaxPractical(annualReturn, dated, '2025-12-31');
assert.match(historical.directAnswer, /file Form C\./);
assert.equal(historical.sourceRecordId, dated[0].id);
assert.deepEqual(evaluateSingaporeTaxPractical(annualReturn,criteria,'2025-12-31'),[]);
for(const question of [
  annualReturn.replace('5,000,001','5,000,000'),
  annualReturn.replace('SGD','USD'),
  annualReturn.replace('SGD ','US$'),
  annualReturn.replace('company','FY 2025 company'),
  annualReturn.replace('2025','2024'),
  annualReturn.replace('revenue','profit'),
  annualReturn.replace('company','dormant company')
]) assert.deepEqual(evaluateSingaporeTaxPractical(question,dated,'2025-12-31'),[],question);
assert.equal(evaluateSingaporeTaxPractical(annualReturn.replace('company','FY 2024 company'),dated,'2025-12-31')[0]?.sourceRecordId,dated[0].id);

import { conflatesReturnAmounts, supplementAdvisoryFallback } from '../../src/services/advisoryReferences.ts';

assert.ok(conflatesReturnAmounts('Recognise a liability for the expected cost of those returns.'));
assert.ok(conflatesReturnAmounts('The liability is measured at the present value of the expected costs of returning the goods.'));
assert.equal(conflatesReturnAmounts('Measure the refund liability at expected refunds and reduce the recovery asset by recovery costs.'), false);

const turnoverQuestion = 'Which supplies do I include in Singapore GST registration turnover, zero-rated exports or exempt sales? Explain both.';
const carQuestion = 'Does 100% business use let a Singapore consulting firm deduct running costs for its own S-plate private car for income tax?';
for (const [question, expected] of [
  ['IAS 8 revised remaining useful life of a machine due to new information, no error. Retrospective or prospective?', /prospective/i],
  [turnoverQuestion, /zero-rated/i],
  [carQuestion, /non-deductible/i],
  ['For YA 2023, ' + carQuestion, null],
  ['Can I claim GST input tax on an S-plate private car?', null]
]) {
  const result = { messageText: 'Original limitation', scenarioState: { directGroups: [], isComplete: false } };
  supplementAdvisoryFallback(result, question, 'SFRS_I', false);
  if (expected) {
    assert.match(result.messageText, expected);
    if (!question.startsWith('IAS')) {
      assert.match(result.scenarioState.officialAnswerLinks[0].url, /^https:\/\/(www\.)?iras\.gov\.sg\//);
    }
  } else assert.equal(result.messageText, 'Original limitation');
  assert.ok(result.messageText.endsWith('Original limitation'));
  assert.equal(result.scenarioState.isComplete, false);
  assert.deepEqual(result.scenarioState.directGroups, []);
  const once = structuredClone(result);
  supplementAdvisoryFallback(result, question, 'SFRS_I', false);
  assert.deepEqual(result, once);
}

for (const [question,expected] of [
  ['General model loan in stage 2 after credit deterioration. What horizon?',/lifetime expected credit losses/i],
  ['IAS 37 assurance warranty on past sales, probable outflow and reliable estimate.',/provision shall be recognised/i],
  ['Singapore YA 2025 qualifying employee remuneration S$400,000, staff medical expenses S$7,000. Ordinary 1% cap applies. Deduction and add-back?',/assumptions only.*4,000.*3,000/is],
  ['Does a separately priced extended warranty create a provision?',null],
  ['Singapore staff medical expenses S$7,000. Which cap applies?',null]
]) {
  const result = {messageText:'Evidence incomplete',scenarioState:{isComplete:false}};
  supplementAdvisoryFallback(result,question,'IFRS',false);
  if (expected) assert.match(result.messageText,expected);
  else assert.equal(result.messageText,'Evidence incomplete');
  assert.equal(result.scenarioState.isComplete,false);
}
