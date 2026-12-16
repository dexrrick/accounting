import assert from 'node:assert/strict';
import { UNIFIED_SOURCE_REGISTRY } from '../../src/standards/unifiedSourceModel.ts';
import { IRAS_ORDINARY_INPUT_TAX_CONDITIONS } from '../../src/standards/irasReviewedGstGuidance.ts';
import { REVIEWED_STATUTORY_GUIDANCE } from '../../src/standards/reviewedStatutoryGuidance.ts';
import { tryGenerateGroundedSynthesis } from '../../src/services/evidenceGroundedSynthesis.ts';

const provider = {
  activeProvider: 'openai',
  openai: { apiKey: 'test-key-for-numeric-provenance', model: 'test-model' },
  gemini: {},
  azure: {}
};
const targetDate = '2026-11-03';
const records = {
  mom: UNIFIED_SOURCE_REGISTRY.MOM_SEC21_SALARY_TIMELINES,
  gstRate: UNIFIED_SOURCE_REGISTRY.GST_RATE_9_PERCENT,
  badDebt: UNIFIED_SOURCE_REGISTRY.GST_REG82_90_BAD_DEBT_RELIEF,
  formCsLite: UNIFIED_SOURCE_REGISTRY.IRAS_FORM_CS_LITE_CRITERIA,
  citRate: UNIFIED_SOURCE_REGISTRY.ITA_SUTE_PTE_TAX_EXEMPTION
};

for (const [name, record] of Object.entries(records)) {
  assert.ok(record, name + ' uses an admitted first-party registry record');
  assert.ok(record.sourceText && record.canonicalSourceUrl, name + ' has retained source text and a canonical URL');
}

function makeInput(record, query, domain, authority, quotes = [record.sourceText]) {
  const issueId = 'issue-' + record.id.toLowerCase();
  const population = authority === 'MOM' ? 'EMPLOYEE' : 'COMPANY';
  const sourceClaims = quotes.map(quote => ({
    recordId: record.id,
    quote,
    text: quote,
    supportKind: 'EXACT_SOURCE_QUOTE',
    canonicalUrl: record.canonicalSourceUrl,
    sourceAdmissionOptions: { targetDate }
  }));
  const issue = {
    issueId,
    subject: record.principleSummary || record.ruleTitle || record.id,
    population,
    domain,
    operation: 'EXPLAIN_RULE',
    evidenceRequirement: 'AUTHORITATIVE_SOURCE',
    governingAuthority: authority,
    sourceSections: [],
    lifecycle: {},
    evidenceStatus: 'VERIFIED',
    applicationStatus: 'NOT_REQUIRED',
    verifiedClaims: sourceClaims,
    sources: [record],
    gaps: []
  };
  return {
    query,
    standard: 'SFRS_I',
    provider,
    history: [],
    response: {
      scenarioState: {
        scenarioType: 'EXPENSE', transactionTitle: 'Office expense', amount: 100,
        transactionCurrency: 'SGD', functionalCurrency: 'SGD', transactionDate: '', eventDate: '',
        directGroups: [], missingFacts: [], missingFields: [], isComplete: false
      },
      evidenceQuality: { eligibleRecords: [record], missingFacts: [], targetDate }
    },
    workstreams: {
      query,
      issuePlan: {},
      requestCompletenessContext: {},
      workstreams: [{
        id: 'workstream-' + issueId, authority, domain, sourceSections: [], populations: [population],
        issues: [issue], evidenceStatus: 'VERIFIED', applicationStatus: 'NOT_REQUIRED',
        verifiedClaims: sourceClaims, sources: [record], gaps: []
      }],
      evidenceStatus: 'VERIFIED',
      applicationStatus: 'NOT_REQUIRED',
      status: 'VERIFIED',
      gaps: []
    }
  };
}

function scriptedClaim(text) {
  const calls = [];
  const call = async (prompt, system) => {
    const packet = JSON.parse(prompt);
    calls.push({ system, packet });
    if (system.startsWith('EVIDENCE_GROUNDED_SUPPORT_VERIFICATION')) {
      return JSON.stringify({ verdicts: packet.claims.map(item => ({
        claimId: item.claimId, support: 'SUPPORTED', claimType: 'RULE'
      })) });
    }
    const passage = packet.evidencePassages[0];
    return JSON.stringify({
      claims: [{
        id: 'numeric-claim',
        kind: 'RULE',
        text,
        supportIds: [passage.id],
        factRefs: [],
        issueId: passage.issueId
      }]
    });
  };
  return { call, calls };
}

async function accept(record, query, domain, authority, text) {
  const scripted = scriptedClaim(text);
  const result = await tryGenerateGroundedSynthesis(makeInput(record, query, domain, authority), { call: scripted.call });
  assert.ok(result, 'supported numeric paraphrase should be retained: ' + text);
  assert.equal(result.verification.claimValidation, 'DETERMINISTIC_AND_SELECTIVE_AI_SUPPORT_CHECK');
  assert.equal(scripted.calls.length, 2, 'a paraphrased statutory rule receives one batched support check');
}

async function reject(record, query, domain, authority, text, reason) {
  const scripted = scriptedClaim(text);
  await assert.rejects(
    tryGenerateGroundedSynthesis(makeInput(record, query, domain, authority), { call: scripted.call }),
    /no supportable claims/,
    reason
  );
  assert.equal(scripted.calls.length, 1,
    'unsupported numeric claims fail the deterministic source-provenance check after one generation');
}

// Synthetic allowance passages isolate amount parsing, not statutory eligibility.
// The actual Form C-S Lite sourceText below supports SGD 200,000, not SGD 5 million.
const allowanceFixture = amount => ({ ...records.formCsLite,
  sourceText: `The annual sample allowance is ${amount}.`
});
const allowanceQuery = 'What annual sample allowance is stated in this fixture?';
const magnitudeRecord = allowanceFixture('SGD 5 million');
for (const amount of ['S$5 million', 'S$5mn', 'S$5e6', 'SGD 5,000,000', 'SGD 0.005 billion']) {
  await accept(magnitudeRecord, allowanceQuery, 'IRAS_INCOME_TAX', 'IRAS',
    `The annual sample allowance is ${amount}.`);
}
await reject(magnitudeRecord, allowanceQuery, 'IRAS_INCOME_TAX', 'IRAS',
  'The annual sample allowance is S$5.',
  'the parser must treat S$5 million as five million dollars rather than the partial amount S$5');
await accept(magnitudeRecord, allowanceQuery, 'IRAS_INCOME_TAX', 'IRAS',
  'The annual sample allowance is S$.005 billion.');
await accept(allowanceFixture('SGD 500,000'), allowanceQuery, 'IRAS_INCOME_TAX', 'IRAS',
  'The annual sample allowance is S$.5m.');
await accept(magnitudeRecord, allowanceQuery, 'IRAS_INCOME_TAX', 'IRAS',
  'The annual sample allowance is SGD 5 mm.');
await reject(allowanceFixture('SGD 500'), allowanceQuery, 'IRAS_INCOME_TAX', 'IRAS',
  'The annual sample allowance is SGD 500,000.',
  'a magnitude suffix cannot be dropped when it changes the amount');
await reject(allowanceFixture('SGD 5'), allowanceQuery, 'IRAS_INCOME_TAX', 'IRAS',
  'The annual sample allowance is SGD 5 mmm.',
  'an unsupported contiguous magnitude-like suffix cannot be dropped as ordinary prose');
for (const [sourceAmount, malformed] of [
  ['SGD 5', 'S$5mm'], ['SGD 50', 'S$500 crore'], ['SGD 5,000,000', 'S$5,000,000mm'],
  ['SGD 5', 'S$５mm']
]) {
  await reject(allowanceFixture(sourceAmount), allowanceQuery, 'IRAS_INCOME_TAX', 'IRAS',
    `The annual sample allowance is ${malformed}.`,
    `an unsupported or incomplete currency magnitude cannot be reduced to a matching partial amount: ${malformed}`);
}

const decimalSuffixRecord = {
  ...records.formCsLite,
  sourceText: 'The annual expense allowance is 1.25 million Singapore dollars.'
};
await accept(decimalSuffixRecord, 'What is the annual expense allowance?', 'IRAS_INCOME_TAX', 'IRAS',
  'The annual expense allowance is SGD 1,250,000.');

const signedDecimalRecord = {
  ...records.formCsLite,
  sourceText: 'The annual expense amount is SGD -10.50.'
};
await accept(signedDecimalRecord, 'What annual expense amount is stated?', 'IRAS_INCOME_TAX', 'IRAS',
  'The annual expense amount is negative SGD 10.50.');
await reject(signedDecimalRecord, 'What annual expense amount is stated?', 'IRAS_INCOME_TAX', 'IRAS',
  'The annual expense amount is SGD 10.50.',
  'a decimal currency claim cannot discard the admitted negative sign');

const parenthesizedAmountRecord = {
  ...records.formCsLite,
  sourceText: 'The annual sample expense is SGD (500).'
};
await accept(parenthesizedAmountRecord, 'What annual sample expense is stated?', 'IRAS_INCOME_TAX', 'IRAS',
  'The annual sample expense is (SGD 500).');
await accept(parenthesizedAmountRecord, 'What annual sample expense is stated?', 'IRAS_INCOME_TAX', 'IRAS',
  'The annual sample expense is -SGD 500.');
await reject(parenthesizedAmountRecord, 'What annual sample expense is stated?', 'IRAS_INCOME_TAX', 'IRAS',
  'The annual sample expense is SGD 500.',
  'accounting parentheses preserve the negative currency sign');
for (const text of [
  'The annual sample expense is -(SGD 500).',
  'The annual sample expense is -SGD (500).'
]) {
  await reject(parenthesizedAmountRecord, 'What annual sample expense is stated?', 'IRAS_INCOME_TAX', 'IRAS', text,
    'an explicit sign before accounting parentheses is ambiguous and cannot match an admitted negative amount');
}
const halfMillionParentheticalRecord = allowanceFixture('SGD (500,000)');
await accept(halfMillionParentheticalRecord, allowanceQuery, 'IRAS_INCOME_TAX', 'IRAS',
  'The annual sample allowance is (SGD .5m).');
await reject(halfMillionParentheticalRecord, allowanceQuery, 'IRAS_INCOME_TAX', 'IRAS',
  'The annual sample allowance is -(SGD .5m).',
  'an external sign before a supported magnitude parenthesis is ambiguous');
const fiveMillionParentheticalRecord = allowanceFixture('SGD (5,000,000)');
await accept(fiveMillionParentheticalRecord, allowanceQuery, 'IRAS_INCOME_TAX', 'IRAS',
  'The annual sample allowance is SGD (5 mm).');
await reject(fiveMillionParentheticalRecord, allowanceQuery, 'IRAS_INCOME_TAX', 'IRAS',
  'The annual sample allowance is -SGD (5 mm).',
  'an external sign before a currency parenthesis with supported magnitude is ambiguous');
await reject(allowanceFixture('SGD 500'), 'What annual sample allowance is stated?', 'IRAS_INCOME_TAX', 'IRAS',
  'The annual sample allowance is USD 500.',
  'a currency code cannot change while the numeric amount stays the same');
for (const malformed of ['SGD (500', '(SGD 500', '(500 SGD', 'SGD 500)', '500 SGD)',
  'SGD (-500)', '(SGD -500)', '(-500 SGD)']) {
  await reject(allowanceFixture('SGD 500'), allowanceQuery, 'IRAS_INCOME_TAX', 'IRAS',
    `The annual sample allowance is ${malformed}.`,
    `incomplete accounting parentheses cannot be partially parsed: ${malformed}`);
}

await accept(
  records.mom,
  'When must an employer pay salary and overtime?',
  'MOM_EMPLOYMENT',
  'MOM',
  'Salary must be paid by the end of the seventh day after the salary period ends.'
);
await accept(
  records.mom,
  'When must an employer pay salary and overtime?',
  'MOM_EMPLOYMENT',
  'MOM',
  'Overtime pay is due within fourteen days after the salary period ends.'
);
await accept(
  records.mom,
  'When must an employer pay salary and overtime?',
  'MOM_EMPLOYMENT',
  'MOM',
  'Pay salary within seven days after the end of the salary period.'
);
await reject(
  records.mom,
  'When must an employer pay salary and overtime?',
  'MOM_EMPLOYMENT',
  'MOM',
  'Overtime pay is due on the fourteenth day of each calendar month.',
  'a day-of-month ordinal cannot be substituted for a duration after the salary period'
);
await reject(
  records.mom,
  'When must an employer pay salary and overtime?',
  'MOM_EMPLOYMENT',
  'MOM',
  'Salary must be paid within fourteen days after the salary period ends.',
  'the overtime deadline cannot be transferred to regular salary'
);
await reject(
  records.mom,
  'When must an employer pay salary and overtime?',
  'MOM_EMPLOYMENT',
  'MOM',
  'Overtime pay is due within fourteen days before the salary period ends.',
  'a deadline direction cannot be reversed'
);
await reject(
  records.mom,
  'When must an employer pay salary and overtime?',
  'MOM_EMPLOYMENT',
  'MOM',
  'Overtime pay is due within fourteen days after employment ends.',
  'the deadline cannot be shifted to a different triggering event'
);
await reject(
  records.mom,
  'When must an employer pay salary and overtime?',
  'MOM_EMPLOYMENT',
  'MOM',
  'Salary is due on the first business day after the salary period ends.',
  'the first business day is not supported by the cited salary deadline'
);

const reversedRateRoleRecord = {
  ...records.citRate,
  sourceText: 'The employee contribution rate is 20%. The employer contribution rate is 17%.'
};
await reject(
  reversedRateRoleRecord,
  'What are the employee and employer contribution rates?',
  'IRAS_CORPORATE_TAX',
  'IRAS',
  'The employer contribution rate is 20% for each employee.',
  'an employee rate cannot be transferred to the employer'
);
const sameSentenceRateRoleRecord = {
  ...records.citRate,
  sourceText: 'The employee contribution rate is 20% and the employer contribution rate is 17%.'
};
await reject(
  sameSentenceRateRoleRecord,
  'What are the employee and employer contribution rates?',
  'IRAS_CORPORATE_TAX',
  'IRAS',
  'The employer contribution rate is 20% for each employee.',
  'a following employer role cannot be attributed to the preceding employee rate'
);
const reversedCurrencyRoleRecord = {
  ...records.citRate,
  sourceText: 'The employee contribution cap is SGD 500. The employer contribution cap is SGD 1,000.'
};
await reject(
  reversedCurrencyRoleRecord,
  'What are the employee and employer contribution caps?',
  'IRAS_CORPORATE_TAX',
  'IRAS',
  'The employer contribution cap is SGD 500 per employee.',
  'an employee currency cap cannot be transferred to the employer'
);

await accept(
  records.citRate,
  'What is the corporate income tax rate in Singapore?',
  'IRAS_CORPORATE_TAX',
  'IRAS',
  'The headline corporate income tax rate is a flat 17% in Singapore.'
);

await accept(
  records.gstRate,
  'What is the standard GST rate and when did it take effect?',
  'IRAS_GST',
  'IRAS',
  'The standard GST rate is nine percent from and including January 1, 2024.'
);
await reject(
  records.gstRate,
  'What is the standard GST rate and when did it take effect?',
  'IRAS_GST',
  'IRAS',
  'The standard GST rate is not nine percent from January 1, 2024.',
  'a negated numeric equality cannot reuse support for the positive rate'
);
await reject(
  records.gstRate,
  'What is the standard GST rate and when did it take effect?',
  'IRAS_GST',
  'IRAS',
  'The Singapore standard GST rate has been nine percent since January 1, 2025.',
  'a paraphrased rate sentence cannot shift its effective date'
);
await reject(
  records.gstRate,
  'What is the standard GST rate and when did it take effect?',
  'IRAS_GST',
  'IRAS',
  'The standard GST rate was nine percent until January 1, 2024.',
  'an effective-start date cannot be relabelled as an effective-end date'
);
await reject(
  records.gstRate,
  'What is the standard GST rate and when did it take effect?',
  'IRAS_GST',
  'IRAS',
  'Businesses with turnover of SGD nine hundred must register for GST.',
  'a spelled-out SGD amount cannot bypass numeric provenance'
);

await accept(
  records.badDebt,
  'What GST amount can be claimed for the registered bad-debt relief example?',
  'IRAS_GST',
  'IRAS',
  'The debt must remain unpaid for twelve months beginning with the supply date, unless the debtor becomes insolvent sooner.'
);
await reject(
  records.badDebt,
  'What GST amount can be claimed for the registered bad-debt relief example?',
  'IRAS_GST',
  'IRAS',
  'The company can claim SGD nine hundred back as bad-debt relief.',
  'an unsupported spelled-out currency amount cannot bypass numeric provenance'
);
await reject(
  records.badDebt,
  'What GST amount can be claimed for the registered bad-debt relief example?',
  'IRAS_GST',
  'IRAS',
  'The company can claim SGD a hundred back as bad-debt relief.',
  'the article form in a spelled-out currency amount cannot bypass numeric provenance'
);
for (const amountText of [
  'The company can claim $nine hundred back as bad-debt relief.',
  'The company can claim $ nine hundred back as bad-debt relief.'
]) {
  await reject(
    records.badDebt,
    'What GST amount can be claimed for the registered bad-debt relief example?',
    'IRAS_GST',
    'IRAS',
    amountText,
    'an ambiguous dollar symbol is detected as a currency without being assumed to mean SGD'
  );
}

await accept(
  records.formCsLite,
  'What annual revenue cap applies to Form C-S Lite for YA 2026?',
  'IRAS_INCOME_TAX',
  'IRAS',
  'Companies with annual revenue of SGD two hundred thousand or less that satisfy the Form C-S conditions may choose Form C-S Lite.'
);
await accept(
  records.formCsLite,
  'What annual revenue cap applies to Form C-S Lite for YA 2026?',
  'IRAS_INCOME_TAX',
  'IRAS',
  'For Form C-S Lite, annual revenue must not exceed SGD two hundred thousand.'
);
await reject(
  records.formCsLite,
  'What annual revenue cap applies to Form C-S Lite for YA 2026?',
  'IRAS_INCOME_TAX',
  'IRAS',
  'For YA 2026, the annual revenue ceiling for Form C-S Lite is -SGD 200,000.',
  'a negative signed cap cannot reuse support for the positive revenue threshold'
);
await reject(
  records.formCsLite,
  'What annual revenue cap applies to Form C-S Lite for YA 2026?',
  'IRAS_INCOME_TAX',
  'IRAS',
  'For YA 2026, the annual revenue ceiling for Form C-S Lite is minus SGD two hundred thousand.',
  'a spelled-out negative sign before currency cannot bypass numeric provenance'
);

{
  // Separate the cited provision, the visible list, and the two figures so
  // each number and provision must bind to its own admitted source passage.
  const provision = 'Regulation 25(1) defines a motor car for the input tax restriction.';
  const restriction = 'Regulation 27 blocks input tax on a private motor car. Regulation 25(1) excludes qualifying vehicles from the motor car definition.';
  const count = 'A motor car carries not more than 7 passengers exclusive of the driver.';
  const weight = 'A motor car has an unladen weight of not more than 3,000 kilograms.';
  const list = '(f) A car supplied to or imported by a taxable motor car dealer for hire or resale.\n\n(h) A registered driving-school car used for paid instruction.';
  const unrelated = 'A footnote refers to the text (z) in a sentence.';
  const ordinaryRestriction = IRAS_ORDINARY_INPUT_TAX_CONDITIONS.split('\n')
    .find(line => line.includes('Regulations 26 and 27')).replace(/^7\. /, '');
  const otherQuantity = 'The boat has 2 masts.';
  const quotes = [provision, restriction, count, weight, list, unrelated, ordinaryRestriction, otherQuantity];
  const record = { ...records.formCsLite, sourceText: quotes.join('\n\n') };
  const input = makeInput(record, 'What criteria and exclusions apply to the motor car definition?', 'IRAS_GST', 'IRAS', quotes);
  const supported = 'A motor car carries no more than 7 passengers exclusive of the driver and weighs no more than 3,000 kg unladen.';
  async function verifyRules(entries, supportedIds) {
    const sentToVerifier = [];
    const result = await tryGenerateGroundedSynthesis(input, {
      call: async (prompt, system) => {
        const packet = JSON.parse(prompt);
        if (system.startsWith('EVIDENCE_GROUNDED_SUPPORT_VERIFICATION')) {
          sentToVerifier.push(...packet.claims.map(claim => claim.claimId));
          return JSON.stringify({ verdicts: packet.claims.map(claim => ({
            claimId: claim.claimId, support: 'SUPPORTED', claimType: 'RULE'
          })) });
        }
        const idOf = quote => {
          const passage = packet.evidencePassages.find(item => item.completeAdmittedPassage === quote);
          assert.ok(passage, 'the fixture passage was independently admitted: ' + quote);
          return passage.id;
        };
        return JSON.stringify({ claims: entries.map(([id, text, sources]) => ({
          id, kind: 'RULE', text, supportIds: sources.map(idOf), factRefs: []
        })) });
      }
    });
    assert.deepEqual(sentToVerifier, supportedIds);
    assert.deepEqual(result.verification.admittedClaimIds, supportedIds.filter(id => id !== 'supported-subparagraphs'));
    for (const decision of result.verification.claims) {
      if (decision.outcome === 'ADMITTED') assert.ok(!Object.hasOwn(decision, 'withheldReason'));
      else if (decision.claimId === 'supported-subparagraphs') assert.equal(decision.withheldReason, 'INCOMPLETE_ATOMIC_LIST');
      else assert.equal(decision.withheldReason, 'UNSUPPORTED_NUMERIC_OR_PROVISION', decision.claimId);
    }
  }
  await verifyRules([
    ['combined-figures', supported, [count, weight]],
    ['weight-without-comma', 'A motor car carries not more than 7 passengers (excluding the driver) with unladen weight not exceeding 3,000 kg.', [count, weight]],
    ['weight-after-comma', 'Cars carrying up to 7 passengers, with unladen weight up to 3,000 kg, are covered.', [count, weight]],
    ['articles-after-regulations', 'Under Regulation 27, a private motor car is blocked, and under Regulation 25(1), an excluded vehicle may qualify.', [restriction]],
    ['article-after-conjunction', 'Input tax is blocked under Regulation 27 and a motor car exclusion may apply under Regulation 25(1).', [restriction]],
    ['regulation-only-26', 'The input tax claim must not be disallowed under Regulation 26.', [ordinaryRestriction]],
    ['regulation-only-27', 'The input tax claim must not be disallowed under Regulation 27.', [ordinaryRestriction]],
    ['regulation-list-reordered', 'The input tax claim must not be disallowed under Regulations 27 and 26.', [ordinaryRestriction]],
    ['wrong-regulation-25', 'The input tax claim must not be disallowed under Regulation 25.', [ordinaryRestriction]],
    ['wrong-regulation-28', 'The input tax claim must not be disallowed under Regulation 28.', [ordinaryRestriction]],
    ['wrong-provision-type', 'The input tax claim must not be disallowed under Section 26.', [ordinaryRestriction]],
    ['partly-unsupported-regulation-list', 'The input tax claim must not be disallowed under Regulations 26 and 28.', [ordinaryRestriction]],
    ['supported-subparagraphs', 'Regulation 25(1)(f) and 25(1)(h) set out exclusions for qualifying dealer and driving-school vehicles.', [provision, list]],
    ['uncited-provision', 'Regulation 25(1) sets out motor car exclusions.', [list]],
    ['uncited-parent', 'Regulation 25(1)(f) sets out a dealer exclusion.', [list]],
    ['uncited-list', 'Regulation 25(1)(f) sets out a dealer exclusion.', [provision]],
    ['invented-marker', 'Regulation 25(1)(z) sets out a dealer exclusion.', [provision, list, unrelated]],
    ['invented-parent', 'Regulation 99(1)(f) sets out a dealer exclusion.', [provision, list]],
    ['wrong-weight', supported.replace('3,000', '30,000'), [count, weight]],
    ['wrong-unit', supported.replace('kg', 'pounds'), [count, weight]],
    ['wrong-sign', supported.replace('3,000', '-3,000'), [count, weight]],
    ['wrong-subject', supported.replace('and weighs', 'and the cargo weighs'), [count, weight]],
    ['uncited-weight', supported, [count]]
  ], [
    'combined-figures', 'weight-without-comma', 'weight-after-comma', 'articles-after-regulations', 'article-after-conjunction',
    'regulation-only-26', 'regulation-only-27', 'regulation-list-reordered', 'supported-subparagraphs'
  ]);
  await verifyRules([
    ['inline-paren-markers', '(1) GST-registered; (2) goods supplied to you; (3) business use; (4) valid tax invoices; (5) directly attributable to taxable supplies; (6) not disallowed under Reg 26 and 27.', [ordinaryRestriction]],
    ['inline-consecutive-markers', '(1) GST registration (2) business use (3) valid tax invoices (4) not disallowed under Reg 26 and 27.', [ordinaryRestriction]],
    ['inline-dot-markers', 'Input tax conditions include: 1. GST registration, 2. goods supplied to you, 6. directly attributable to taxable supplies, 7. not disallowed under Regs. 26 and 27.', [ordinaryRestriction]],
    ['real-count', 'All 8 conditions must be satisfied.', [ordinaryRestriction]],
    ['standalone-parens', 'The next rule is (5).', [ordinaryRestriction]],
    ['loss-of-five', '(1) GST registration; (2) business use; loss of (5) this period.', [ordinaryRestriction]],
    ['loss-of-five-hundred', '(1) GST registration; (2) business use; loss of (500) this period.', [ordinaryRestriction]],
    ['parenthesized-percent', '(1) GST registration; (2) business use; fees increased by (7) percent.', [ordinaryRestriction]],
    ['parenthesized-dollars', '(1) GST registration; (2) business use; operating expenses rose by (7) dollars.', [ordinaryRestriction]],
    ['parenthesized-singapore-dollars', '(1) GST registration; (2) business use; expenses fell (7) Singapore dollars.', [ordinaryRestriction]],
    ['parenthesized-amount-after-list', '(1) GST registration; (2) business use; revenue decreased (7) this period.', [ordinaryRestriction]],
    ['parenthesized-amount-mid-sentence', '(1) GST registration (2) business use operating expenses (3) this period.', [ordinaryRestriction]],
    ['parenthesized-days', '(1) GST registration; (2) business use; (7) days notice applies.', [ordinaryRestriction]],
    ['parenthesized-kilograms', '(1) GST registration; (2) business use; (7) kilograms is the weight limit.', [ordinaryRestriction]],
    ['real-decimal', 'Input tax conditions include: 1. GST registration, 2. business use, 6.5 additional conditions apply.', [ordinaryRestriction]],
    ['abbreviated-regulation', 'The input tax claim must not be disallowed under Reg. 26.', [ordinaryRestriction]],
    ['abbreviated-regulation-tight', 'The input tax claim must not be disallowed under Reg.27.', [ordinaryRestriction]],
    ['abbreviated-regulations', 'The input tax claim must not be disallowed under Regs. 27 and 26.', [ordinaryRestriction]],
    ['abbreviated-wrong-regulation', 'The input tax claim must not be disallowed under Reg 28.', [ordinaryRestriction]],
    ['abbreviated-uncited-regulation', 'The input tax claim must not be disallowed under Reg. 25.', [ordinaryRestriction]],
    ['vehicle-parenthesis', 'Other motor vehicles may qualify (if not a motor car under Regulation 25(1), i.e., not constructed for <= 7 passengers and <= 3,000 kg unladen weight).', [provision, count, weight]],
    ['vehicle-parenthesis-wrong-count', 'Other motor vehicles may qualify (if not a motor car under Regulation 25(1), i.e., not constructed for <= 8 passengers and <= 3,000 kg unladen weight).', [provision, count, weight]],
    ['cross-sentence-vehicle-subject', 'A motor car cannot exceed 7 passengers. A boat weighs 3,000 kg.', [count, weight]],
    ['coordinated-cargo-subject', 'A motor car may carry goods and the cargo weighs not more than 3,000 kilograms.', [weight]],
    ['separate-cargo-predicate', 'A motor car may carry goods but the cargo has an unladen weight not more than 3,000 kilograms.', [weight]],
    ['subordinate-cargo-subject', 'A motor car carrying cargo weighing not more than 3,000 kilograms qualifies.', [weight]],
    ['conditional-cargo-subject', 'A motor car qualifies if the cargo weighs no more than 3,000 kilograms.', [weight]],
    ['vehicle-as-cargo-location', 'In a motor car the cargo has an unladen weight not more than 3,000 kilograms.', [weight]],
    ['vehicle-intervening-quantity', 'A motor car carries no more than 7 passengers, the boat has 2 masts, and weighs no more than 3,000 kg.', [count, weight, otherQuantity]]
  ], [
    'inline-paren-markers', 'inline-consecutive-markers', 'inline-dot-markers', 'abbreviated-regulation', 'abbreviated-regulation-tight',
    'abbreviated-regulations', 'vehicle-parenthesis'
  ]);
}

// 1. Singapore official $ <-> SGD/S$ equivalence + USD negative controls
{
  const acraRecord = {
    ...records.badDebt,
    id: 'ACRA_SMALL_COMPANY_TEST',
    authority: 'ACRA',
    sourceAuthority: 'ACRA',
    authorityName: 'ACRA',
    sourcePublisher: 'ACRA',
    documentTitle: 'Audit Exemptions',
    legalOrStandardInstrument: 'Companies Act 1967',
    officialSourceUrl: 'https://www.acra.gov.sg/manage/companies/legal-requirements-common-offences/preparing-financial-statements/audit-exemptions/',
    canonicalSourceUrl: 'https://www.acra.gov.sg/manage/companies/legal-requirements-common-offences/preparing-financial-statements/audit-exemptions/'
  };
  const acraRev = 'Total annual revenue of $10 million or less, based on your financial statements prepared in accordance with the accounting standards.';
  const acraEmployees = '50 employees or fewer, based on the number of full-time employees at the end of your financial year.';
  const acraCriteria1 = 'Your company meets at least two of these quantitative criteria for the immediate past two consecutive financial years.';
  const acraCriteria2 = 'You do not meet at least two out of three criteria for the immediate past two consecutive financial years.';
  const iasbRecord = {
    ...records.badDebt,
    id: 'IASB_GENERIC_TEST',
    authority: 'IFRS',
    sourceAuthority: 'IFRS',
    authorityName: 'IFRS Foundation',
    sourcePublisher: 'IFRS Foundation',
    domain: 'ACCOUNTING',
    documentTitle: 'IASB Standard',
    legalOrStandardInstrument: 'IFRS',
    officialSourceUrl: 'https://www.ifrs.org/issued-standards/list-of-standards/',
    canonicalSourceUrl: 'https://www.ifrs.org/issued-standards/list-of-standards/'
  };
  const cpfRecord = {
    ...records.badDebt,
    id: 'CPF_LATE_INTEREST_TEST',
    authority: 'CPF',
    sourceAuthority: 'CPF',
    authorityName: 'CPF Board',
    sourcePublisher: 'Central Provident Fund Board',
    domain: 'CPF_BOARD',
    documentTitle: 'Enforcement and penalties for non-compliance',
    legalOrStandardInstrument: 'CPF Act',
    officialSourceUrl: 'https://www.cpf.gov.sg/employer/compliance-and-rectifications/enforcement-and-penalties-for-non-compliance',
    canonicalSourceUrl: 'https://www.cpf.gov.sg/employer/compliance-and-rectifications/enforcement-and-penalties-for-non-compliance'
  };
  const cpfInterest = 'The CPF Board charges late payment interest at 1.5% per month, starting from the day after the due date, subject to a minimum amount of $5.';
  const momRecord = {
    ...records.badDebt,
    id: 'MOM_FINAL_SALARY_TEST',
    authority: 'MOM',
    sourceAuthority: 'MOM',
    authorityName: 'Ministry of Manpower',
    sourcePublisher: 'Ministry of Manpower',
    domain: 'MOM_EMPLOYMENT',
    documentTitle: 'Paying Salary',
    legalOrStandardInstrument: 'Employment Act',
    officialSourceUrl: 'https://www.mom.gov.sg/employment-practices/salary/paying-salary',
    canonicalSourceUrl: 'https://www.mom.gov.sg/employment-practices/salary/paying-salary'
  };
  const momNoNotice = 'Employee resigns and does not serve the notice period | Within 7 days of the last day of employment.';

  const makeSgInput = (rec, quotes) => ({
    query: 'Explain Singapore statutory rules.',
    standard: 'SFRS_I',
    provider: { activeProvider: 'openai', openai: { apiKey: 'test-key-for-mocked-synthesis', model: 'test-model' }, gemini: {}, azure: {} },
    history: [],
    response: {
      scenarioState: { directGroups: [] },
      evidenceQuality: { eligibleRecords: [rec], missingFacts: [], targetDate: '2026-10-27' }
    },
    workstreams: {
      query: 'Explain Singapore statutory rules.',
      issuePlan: { issues: [] },
      workstreams: [{
        id: 'ws-sg', authority: rec.authority, domain: rec.domain, sourceSections: [], populations: ['COMPANY'],
        issues: [{
          issueId: 'issue-sg', subject: 'Statutory rule', population: 'COMPANY', domain: rec.domain,
          operation: 'EXPLAIN_RULE', evidenceRequirement: 'AUTHORITATIVE_SOURCE', governingAuthority: rec.authority,
          sourceSections: [], lifecycle: {}, evidenceStatus: 'VERIFIED', applicationStatus: 'NOT_REQUIRED',
          verifiedClaims: quotes.map(q => ({ recordId: rec.id, quote: q, text: q, supportKind: 'EXACT_SOURCE_QUOTE', canonicalUrl: rec.canonicalSourceUrl })),
          sources: [rec], gaps: []
        }],
        evidenceStatus: 'VERIFIED', applicationStatus: 'NOT_REQUIRED', verifiedClaims: [], sources: [rec], gaps: []
      }],
      evidenceStatus: 'VERIFIED', applicationStatus: 'NOT_REQUIRED', status: 'VERIFIED', gaps: []
    }
  });

  // ACRA: S$10M/SGD 10 million, bare 50 employees, spelled-out two/three cardinals, plus counterfactuals
  const acraRes = await tryGenerateGroundedSynthesis(makeSgInput(acraRecord, [acraRev, acraEmployees, acraCriteria1, acraCriteria2]), {
    call: async (prompt, system) => {
      const packet = JSON.parse(prompt);
      if (system.startsWith('EVIDENCE_GROUNDED_SUPPORT_VERIFICATION')) {
        return JSON.stringify({ verdicts: packet.claims.map(c => ({ claimId: c.claimId, support: 'SUPPORTED', claimType: 'RULE' })) });
      }
      const idOf = q => packet.evidencePassages.find(p => p.completeAdmittedPassage === q).id;
      return JSON.stringify({ claims: [
        { id: 'sgd-10m', kind: 'RULE', text: 'Total annual revenue of S$10M or less is required.', supportIds: [idOf(acraRev)], factRefs: [], issueId: 'issue-sg' },
        { id: 'sgd-word-10m', kind: 'RULE', text: 'Total annual revenue of SGD 10 million or less is required.', supportIds: [idOf(acraRev)], factRefs: [], issueId: 'issue-sg' },
        { id: 'usd-10m', kind: 'RULE', text: 'Total annual revenue of USD 10 million or less is required.', supportIds: [idOf(acraRev)], factRefs: [], issueId: 'issue-sg' },
        { id: 'emp-50-fewer', kind: 'RULE', text: '50 or fewer full-time employees are required.', supportIds: [idOf(acraEmployees)], factRefs: [], issueId: 'issue-sg' },
        { id: 'emp-no-more-50', kind: 'RULE', text: 'No more than 50 full-time employees are allowed.', supportIds: [idOf(acraEmployees)], factRefs: [], issueId: 'issue-sg' },
        { id: 'emp-wrong-noun', kind: 'RULE', text: '50 directors are required.', supportIds: [idOf(acraEmployees)], factRefs: [], issueId: 'issue-sg' },
        { id: 'criteria-2-of-3', kind: 'RULE', text: 'A company must meet at least 2 of 3 criteria for the immediate past 2 consecutive financial years.', supportIds: [idOf(acraCriteria1), idOf(acraCriteria2)], factRefs: [], issueId: 'issue-sg' },
        { id: 'criteria-wrong-1-of-3', kind: 'RULE', text: 'A company must meet at least 1 of 3 criteria for the immediate past 2 consecutive financial years.', supportIds: [idOf(acraCriteria1), idOf(acraCriteria2)], factRefs: [], issueId: 'issue-sg' },
        { id: 'criteria-wrong-4-years', kind: 'RULE', text: 'A company must meet at least 2 of 3 criteria for the immediate past 4 consecutive financial years.', supportIds: [idOf(acraCriteria1), idOf(acraCriteria2)], factRefs: [], issueId: 'issue-sg' }
      ] });
    }
  });
  assert.deepEqual(acraRes.verification.admittedClaimIds, ['sgd-10m', 'sgd-word-10m', 'emp-50-fewer', 'emp-no-more-50', 'criteria-2-of-3']);
  for (const withheldId of ['usd-10m', 'emp-wrong-noun', 'criteria-wrong-1-of-3', 'criteria-wrong-4-years']) {
    const decision = acraRes.verification.claims.find(c => c.claimId === withheldId);
    assert.equal(decision?.withheldReason, 'UNSUPPORTED_NUMERIC_OR_PROVISION', `${withheldId} must fail AUD-01 numeric provenance`);
  }

  // Non-Singapore passage: bare $10 million cannot be rewritten as SGD 10 million
  await assert.rejects(
    tryGenerateGroundedSynthesis(makeSgInput(iasbRecord, [acraRev]), {
      call: async (prompt, system) => {
        const packet = JSON.parse(prompt);
        if (system.startsWith('EVIDENCE_GROUNDED_SUPPORT_VERIFICATION')) {
          return JSON.stringify({ verdicts: packet.claims.map(c => ({ claimId: c.claimId, support: 'SUPPORTED', claimType: 'RULE' })) });
        }
        return JSON.stringify({ claims: [
          { id: 'non-sg-sgd', kind: 'RULE', text: 'Total annual revenue of SGD 10 million or less is required.', supportIds: [packet.evidencePassages[0].id], factRefs: [], issueId: 'issue-sg' }
        ] });
      }
    }),
    /no supportable claims/,
    'Non-Singapore source $ must not silently become SGD'
  );

  // CPF: comma-delimited trailing clause + S$5 equivalence + counterfactual
  const cpfRes = await tryGenerateGroundedSynthesis(makeSgInput(cpfRecord, [cpfInterest]), {
    call: async (prompt, system) => {
      const packet = JSON.parse(prompt);
      if (system.startsWith('EVIDENCE_GROUNDED_SUPPORT_VERIFICATION')) {
        return JSON.stringify({ verdicts: packet.claims.map(c => ({ claimId: c.claimId, support: 'SUPPORTED', claimType: 'RULE' })) });
      }
      const pId = packet.evidencePassages[0].id;
      return JSON.stringify({ claims: [
        { id: 'cpf-interest-ok', kind: 'RULE', text: 'The CPF Board charges late payment interest at 1.5% per month starting from the day after the due date, subject to a minimum amount of S$5.', supportIds: [pId], factRefs: [], issueId: 'issue-sg' },
        { id: 'cpf-interest-wrong', kind: 'RULE', text: 'The CPF Board charges late payment interest at 1.5% per month compounded daily.', supportIds: [pId], factRefs: [], issueId: 'issue-sg' }
      ] });
    }
  });
  assert.deepEqual(cpfRes.verification.admittedClaimIds, ['cpf-interest-ok']);
  assert.equal(cpfRes.verification.claims.find(c => c.claimId === 'cpf-interest-wrong')?.withheldReason, 'UNSUPPORTED_NUMERIC_OR_PROVISION');

  // Situational and trailing qualifiers bind to the same deadline as a leading "if".
  const momRegularSalary = 'For employees covered by the Employment Act, salary must be paid at least once a month and within 7 days after the end of the salary period.';
  const momRes = await tryGenerateGroundedSynthesis(makeSgInput(momRecord, [momNoNotice, momRegularSalary]), {
    call: async (prompt, system) => {
      const packet = JSON.parse(prompt);
      if (system.startsWith('EVIDENCE_GROUNDED_SUPPORT_VERIFICATION')) {
        return JSON.stringify({ verdicts: packet.claims.map(c => ({ claimId: c.claimId, support: 'SUPPORTED', claimType: 'RULE' })) });
      }
      const idOf = quote => packet.evidencePassages.find(passage => passage.completeAdmittedPassage === quote).id;
      const claims = [
        ['mom-if', 'If an employee resigns without serving the notice period, final salary must be paid within 7 days of the last day of employment.', momNoNotice],
        ['mom-compound-if', 'If an employee resigns and does not serve the notice period, final salary must be paid within 7 days of the last day of employment.', momNoNotice],
        ['mom-compound-when', 'When an employee resigns and does not serve the notice period, final salary must be paid within 7 days of the last day of employment.', momNoNotice],
        ['mom-transition', 'However, if an employee resigns without serving the notice period, final salary must be paid within 7 days of the last day of employment.', momNoNotice],
        ['mom-transition-compound', 'By contrast, if an employee resigns and does not serve the notice period, final salary must be paid within 7 days of the last day of employment.', momNoNotice],
        ['mom-for', 'For an employee who resigns without serving the notice period, final salary must be paid within 7 days of the last day of employment.', momNoNotice],
        ['mom-case', 'In the case of an employee who resigns without serving the notice period, final salary must be paid within 7 days of the last day of employment.', momNoNotice],
        ['mom-trailing-if', 'Final salary must be paid within 7 days of the last day of employment if an employee resigns without serving the notice period.', momNoNotice],
        ['mom-termination', 'For an employee who resigns without serving the notice period, final salary must be paid within 7 days of termination.', momNoNotice],
        ['mom-trailing-termination', 'Final salary must be paid within 7 days of termination if the employee resigns from employment without serving the notice period.', momNoNotice],
        ['mom-working-days', 'For an employee who resigns without serving the notice period, final salary must be paid within 7 working days of the last day of employment.', momNoNotice],
        ['mom-before', 'For an employee who resigns without serving the notice period, final salary must be paid within 7 days before the last day of employment.', momNoNotice],
        ['mom-overtime', 'For regular salary, overtime must be paid within 7 days after the salary period.', momRegularSalary]
      ];
      return JSON.stringify({ claims: claims.map(([id, text, quote]) => ({
        id, kind: 'RULE', text, supportIds: [idOf(quote)], factRefs: [], issueId: 'issue-sg'
      })) });
    }
  });
  assert.deepEqual(momRes.verification.admittedClaimIds, [
    'mom-if', 'mom-compound-if', 'mom-compound-when', 'mom-transition', 'mom-transition-compound',
    'mom-for', 'mom-case', 'mom-trailing-if'
  ]);
  for (const id of ['mom-termination', 'mom-trailing-termination', 'mom-working-days', 'mom-before', 'mom-overtime']) {
    assert.equal(momRes.verification.claims.find(claim => claim.claimId === id)?.withheldReason,
      'UNSUPPORTED_NUMERIC_OR_PROVISION', id);
  }

  // A qualifier belongs to the sentence containing its deadline.
  const momMultiSentenceRes = await tryGenerateGroundedSynthesis(makeSgInput(momRecord, [momRegularSalary, momNoNotice]), {
    call: async (prompt, system) => {
      const packet = JSON.parse(prompt);
      if (system.startsWith('EVIDENCE_GROUNDED_SUPPORT_VERIFICATION')) {
        return JSON.stringify({ verdicts: packet.claims.map(c => ({ claimId: c.claimId, support: 'SUPPORTED', claimType: 'RULE' })) });
      }
      const idOf = q => packet.evidencePassages.find(p => p.completeAdmittedPassage === q).id;
      return JSON.stringify({ claims: [
        {
          id: 'mom-multi-cond-ok',
          kind: 'RULE',
          text: 'Salary must be paid within 7 days after the end of the salary period. If an employee resigns without serving the notice period, final salary must be paid within 7 days of the last day of employment.',
          supportIds: [idOf(momRegularSalary), idOf(momNoNotice)],
          factRefs: [],
          issueId: 'issue-sg'
        },
        {
          id: 'mom-contrastive-cond-ok',
          kind: 'RULE',
          text: 'Salary must be paid within 7 days after the end of the salary period, whereas if an employee resigns without serving the notice period, final salary must be paid within 7 days of the last day of employment.',
          supportIds: [idOf(momRegularSalary), idOf(momNoNotice)],
          factRefs: [],
          issueId: 'issue-sg'
        },
        {
          id: 'mom-multi-cond-wrong',
          kind: 'RULE',
          text: 'Salary must be paid within 7 days after the end of the salary period. If an employee resigns without serving the notice period, final salary must be paid within 7 days of termination.',
          supportIds: [idOf(momRegularSalary), idOf(momNoNotice)],
          factRefs: [],
          issueId: 'issue-sg'
        }
      ] });
    }
  });
  assert.deepEqual(momMultiSentenceRes.verification.admittedClaimIds, ['mom-multi-cond-ok', 'mom-contrastive-cond-ok']);
  assert.equal(
    momMultiSentenceRes.verification.claims.find(c => c.claimId === 'mom-multi-cond-wrong')?.withheldReason,
    'UNSUPPORTED_NUMERIC_OR_PROVISION'
  );
}

{
  const wht = REVIEWED_STATUTORY_GUIDANCE.find(record => record.id === 'IRAS_REVIEWED_WHT_SERVICES');
  const rate = wht.sourceText.split('\n\n').find(paragraph => paragraph.startsWith(
    'For services performed in Singapore, withholding tax is to be imposed at the prevailing Corporate Income Tax rate of 17%'));
  assert.ok(rate, 'the official non-resident company rate passage is retained');
  const [rateSentence, , companySentence] = rate.split(/(?<=\.)\s+/);
  const query = 'How does withholding tax apply to service fees paid to a non-resident company?';
  const sentToVerifier = [];
  const result = await tryGenerateGroundedSynthesis(makeInput(wht, query, 'IRAS_INCOME_TAX', 'IRAS', [rate]), {
    call: async (prompt, system) => {
      const packet = JSON.parse(prompt);
      if (system.startsWith('EVIDENCE_GROUNDED_SUPPORT_VERIFICATION')) {
        sentToVerifier.push(...packet.claims.map(claim => claim.claimId));
        return JSON.stringify({ verdicts: packet.claims.map(claim => ({
          claimId: claim.claimId, support: 'SUPPORTED', claimType: 'RULE'
        })) });
      }
      const passage = packet.evidencePassages[0];
      const claims = [
        ['scoped-wht', 'For a non-resident company with services provided in Singapore, WHT is 17% on the gross service fees.'],
        ['scoped-wht-previous-sentence', 'The payee is a non-resident company. WHT is 17% on gross service fees for services provided in Singapore.'],
        ['scoped-overseas-provider', 'If the overseas service provider is a non-resident company, WHT is 17% on gross service fees for services performed in Singapore.'],
        ['scoped-overseas-provider-previous-sentence', 'If the overseas service provider is a non-resident company, withholding tax applies to services performed in Singapore. For services performed in Singapore, withholding tax is imposed at the prevailing Corporate Income Tax rate of 17% on the gross service fees.'],
        ['company-follows-rate', rateSentence + ' ' + companySentence],
        ['singapore-rendered', 'For Singapore-rendered services by a non-resident company, withholding tax is imposed at the prevailing corporate income tax rate of 17% on the gross service fees.'],
        ['services-performed-within', 'For services performed within Singapore by a non-resident company, withholding tax is imposed at the prevailing corporate income tax rate of 17% on the gross service fees.'],
        ['rate-without-company', 'For services performed in Singapore, withholding tax is imposed at the prevailing Corporate Income Tax rate of 17% on the gross service fees.'],
        ['negated-company-follows-rate', 'For services performed in Singapore, WHT is 17% on the gross service fees. The payee is not a non-resident company.'],
        ['individual-follows-rate', 'For a non-resident company, WHT is 17% on gross fees for services provided in Singapore. This also applies to non-resident individuals.'],
        ['outside-within-singapore', 'For a non-resident company, WHT is 17% on gross fees for Singapore-rendered services even if not performed within Singapore.'],
        ['provider-alone', 'For an overseas service provider supplying services in Singapore, WHT is 17% on the gross service fees.'],
        ['scope-broken-by-overseas-provider', 'WHT may apply to a non-resident company. For an overseas service provider, WHT is 17% on fees for services provided in Singapore.'],
        ['company-or-overseas-provider', 'For a non-resident company or an overseas service provider, WHT is 17% on fees for services provided in Singapore.'],
        ['overseas-provider-or-company', 'For an overseas service provider or a non-resident company, WHT is 17% on fees for services provided in Singapore.'],
        ['companies-and-foreign-consultants', 'For non-resident companies and foreign consultants, WHT is 17% on fees for services provided in Singapore.'],
        ['foreign-company-alone', 'For a foreign company supplying services in Singapore, WHT is 17% on gross service fees.'],
        ['provider-previous-sentence', 'The payee is an overseas service provider. WHT is 17% on gross fees for services provided in Singapore.'],
        ['unscoped-wht', 'WHT is 17%.'],
        ['no-corporate-payee', 'For non-resident corporate tax, WHT is 17% on fees for services provided in Singapore.'],
        ['broadened-scope-wht', 'WHT may apply to a non-resident company. For any recipient, WHT is 17% on fees for services provided in Singapore.'],
        ['mixed-scope-wht', 'The payees are non-resident companies and individuals. WHT is 17% on gross fees for services provided in Singapore.']
      ];
      return JSON.stringify({ claims: claims.map(([id, text]) => ({
        id, text, kind: 'RULE', factRefs: [], supportIds: [passage.id], issueId: passage.issueId
      })) });
    }
  });
  assert.deepEqual(sentToVerifier, [
    'scoped-wht', 'scoped-wht-previous-sentence', 'scoped-overseas-provider', 'scoped-overseas-provider-previous-sentence',
    'company-follows-rate', 'singapore-rendered', 'services-performed-within'
  ]);
  assert.deepEqual(result.verification.admittedClaimIds, sentToVerifier);
  for (const id of [
    'provider-alone', 'provider-previous-sentence', 'unscoped-wht', 'no-corporate-payee', 'broadened-scope-wht', 'mixed-scope-wht',
    'scope-broken-by-overseas-provider', 'company-or-overseas-provider', 'overseas-provider-or-company',
    'companies-and-foreign-consultants', 'foreign-company-alone', 'rate-without-company',
    'individual-follows-rate', 'negated-company-follows-rate', 'outside-within-singapore'
  ]) {
    assert.equal(result.verification.claims.find(claim => claim.claimId === id)?.withheldReason,
      'UNSUPPORTED_NUMERIC_OR_PROVISION', id);
  }
}

console.log('PASS: typed numeric provenance covers ordinal deadlines, spelled amounts, currency, rates, dates and faithful paraphrases');
