import assert from 'assert';
import { parseAccountingQuery } from '../../src/engine/scenarioParser.ts';
import { processAccountingQuery } from '../../src/services/geminiService.ts';
import { SINGAPORE_STATUTORY_REPOSITORY } from '../../src/standards/singaporeStatutesKnowledge.ts';
import { sanitizeStatutoryLinks, buildSsoUrl } from '../../src/utils/statutoryLinkResolver.ts';
import { loadStatutoryKnowledgeSources } from '../../scripts/load_statutory_knowledge_sources.mjs';
import { OFFICIAL_SOURCE_DISCOVERY_PROVIDERS } from '../../src/retrieval/officialSitemapDiscovery.ts';
import { fileURLToPath } from 'node:url';

const originalFetch = globalThis.fetch;
globalThis.fetch = async () => { throw new Error('EXTERNAL_FETCH_BLOCKED_BY_TEST'); };

async function runTests() {
  console.log('=== STARTING SINGAPORE STATUTORY ENGINE VERIFICATION ===\n');

  // TEST 1: ACRA Small Company Audit Exemption Query
  console.log('Test 1: ACRA Small Company Audit Exemption Query');
  const acraAuditRule = SINGAPORE_STATUTORY_REPOSITORY.ACRA_SEC205C_SMALL_COMPANY_AUDIT_EXEMPTION;
  assert.ok(acraAuditRule, 'The curated ACRA audit-exemption record must remain available for review');
  assert.strictEqual(acraAuditRule.sourceStatus, undefined, 'The ACRA record is not marked as verified source material');
  assert.strictEqual(acraAuditRule.verbatimStatuteText, undefined, 'The ACRA record contains no verified verbatim statutory passage');
  assert.strictEqual(acraAuditRule.evidenceTier, undefined, 'The ACRA record has no admitted evidence tier');
  const acraRes = await processAccountingQuery(
    'What are the ACRA requirements for small company audit exemption?',
    null,
    'SFRS_I'
  );
  assert(acraRes.scenarioState.queryIntent === 'STATUTORY_ADVISORY', 'Must be classified as STATUTORY_ADVISORY');
  const acraPresentation = acraRes.scenarioState.authorityEvidencePresentation;
  assert.ok(acraPresentation, 'ACRA statutory response must carry a query-bound authority evidence presentation');
  assert.strictEqual(acraPresentation.query, 'What are the ACRA requirements for small company audit exemption?');
  assert.strictEqual(acraPresentation.applicationStatus, 'UNRESOLVED',
    'Reviewed general guidance does not determine a company-specific exemption.');
  assert.ok(acraPresentation.workstreams.some(workstream => workstream.issues.some(issue => issue.evidenceStatus === 'VERIFIED')),
    'The retained official ACRA page establishes the general scope.');
  assert.match(acraRes.messageText, /revenue of S\$10 million or less[\s\S]*50 or fewer/i);
  assert.doesNotMatch(acraRes.messageText, /Section 205C|sso\.agc\.gov\.sg\/Act\/CoA1967/i,
    'The unverified curated statute and its link cannot support a section-level assertion.');
  assert.ok(acraPresentation.workstreams.flatMap(workstream => workstream.sources).some(source =>
    source.provenance === 'LOCAL_STATIC' && source.officialUrl ===
      'https://www.acra.gov.sg/manage/companies/legal-requirements-common-offences/preparing-financial-statements/audit-exemptions/' &&
    source.claims.some(claim => claim.supportKind === 'EXACT_SOURCE_QUOTE')),
  'The reviewed official ACRA page remains available offline.');
  console.log('✓ Reviewed ACRA audit-exemption guidance remains available offline with case eligibility unresolved.\n');

  // TEST 2: CPF 2026 Wage Ceilings Query
  console.log('Test 2: CPF 2026 Wage Ceilings Query');
  const cpfRes = await processAccountingQuery(
    'What is the 2026 CPF Ordinary Wage ceiling and monthly contribution rate?',
    null,
    'SFRS_I'
  );
  assert.equal(cpfRes.scenarioState.authorityEvidencePresentation?.evidenceStatus, 'INSUFFICIENT',
    'Unavailable official sources cannot establish CPF rates or ceilings.');
  assert.doesNotMatch(cpfRes.messageText, /8,000|102,000|Central Provident Fund Act 1953/i,
    'An offline evidence gap must not be filled with unadmitted CPF statutory details.');

  const cpfPages = await loadStatutoryKnowledgeSources(fileURLToPath(new URL('../fixtures/statutoryKnowledge20261027b', import.meta.url)));
  const cpfFixtures = new Map(cpfPages.filter(page => page.authority === 'CPF').map(page => [page.sourceUrl, page]));
  const blockedFetch = globalThis.fetch;
  let sourcedCpfRes;
  const cpfOfficialFetch = async input => {
    const url = input && typeof input === 'object' && typeof input.url === 'string' ? input.url : String(input);
    const page = cpfFixtures.get(url);
    if (page) return new Response(page.body, { headers: { 'content-type': page.contentType } });
    if (OFFICIAL_SOURCE_DISCOVERY_PROVIDERS.CPF.sitemapUrls.includes(url)) {
      return new Response('<urlset>' + [...cpfFixtures.keys()].map(sourceUrl =>
        `<url><loc>${sourceUrl.replaceAll('&', '&amp;')}</loc></url>`).join('') + '</urlset>',
      { headers: { 'content-type': 'application/xml' } });
    }
    return new Response('Unavailable in frozen official-source fixtures', { status: 404 });
  };
  globalThis.fetch = cpfOfficialFetch;
  try {
    sourcedCpfRes = await processAccountingQuery(
      'For a Singapore citizen employee aged below 55 earning more than S$750 a month in 2026, what are the CPF contribution rates and monthly Ordinary Wage ceiling?', null, 'SFRS_I');
  } finally {
    globalThis.fetch = blockedFetch;
  }
  assert.match(sourcedCpfRes.messageText, /8,000/, 'The retained official CPF source establishes the 2026 OW ceiling.');
  const cpfSources = sourcedCpfRes.scenarioState.authorityEvidencePresentation?.workstreams.flatMap(stream => stream.sources) || [];
  assert.ok(cpfSources.some(source => source.provenance === 'LIVE_EXTERNAL' &&
    source.claims.some(claim => claim.supportKind === 'EXACT_SOURCE_QUOTE' && /8,000/.test(claim.text))),
  'The ceiling is backed by an issue-bound official excerpt, rather than a local summary.');
  assert.equal(sourcedCpfRes.scenarioState.isComplete, false,
    'Source proof alone does not upgrade the complete-question issue plan.');
  console.log('✓ CPF missing-source rejection and source-backed 2026 wage ceiling verified.\n');

  // TEST 3: Passenger Car (Blocked Input GST & Non-Deductible Depreciation)
  console.log('Test 3: Passenger Motor Car Purchase (Hybrid Query)');
  const carRes = await processAccountingQuery(
    'The company bought an S-plate passenger car for own use by employees for SGD 120k with bank. How to record double entries and can I claim 9% GST under IRAS?',
    null,
    'SFRS_I'
  );
  assert(carRes.scenarioState.queryIntent === 'HYBRID', 'Must be classified as HYBRID');
  assert.ok(carRes.scenarioState.statutoryAdvisory.some(advisory =>
    (advisory.sectionOrSchedule === 'Regulation 26 & 27' || advisory.sectionOrSchedule === 'GST on Motor Vehicles') &&
    /motor car|input tax/i.test(advisory.summary) && advisory.officialUrl?.startsWith('https://www.iras.gov.sg/')
  ), 'Relevant IRAS motor-car/input-tax evidence remains visible without requiring a particular summary label.');
  assert.doesNotMatch(carRes.messageText, /15\(1\)\(k\)|Section 14ZA\(8\)/i,
    'Unadmitted income-tax rules must not leak into the GST answer.');
  assert.match(carRes.messageText, /cannot establish the tax treatment|information still needed/i);
  assert.equal(carRes.scenarioState.isComplete, false, 'Missing GST-specific facts remain unresolved.');
  assert.doesNotMatch(carRes.messageText, /no tax deduction or Section 19\/19A Capital Allowances are granted on passenger motor cars/i);
  assert.doesNotMatch(carRes.messageText, /Petrol, parking, road tax, and maintenance expenses.*also non-deductible/i);
  assert(carRes.scenarioState.directGroups?.length === 1, 'Must have 1 journal group');
  const grp = carRes.scenarioState.directGroups[0];
  assert(grp.isBalanced === true, 'Journal entry must be strictly balanced');
  assert(grp.totalDebit === 120000, 'Debit must be 120,000');
  assert(grp.totalCredit === 120000, 'Credit must be 120,000');
  // Verify GST input tax is NOT claimed in journal
  const gstLine = grp.lines.find(l => l.accountCode === '1190');
  assert(!gstLine, 'Input GST line must NOT exist because it is blocked under Regulation 27');
  assert.ok(carRes.scenarioState.statutoryAdvisory.every(advisory => advisory.officialUrl?.startsWith('https://www.iras.gov.sg/')),
    'Only verified IRAS citations may be emitted by the evidence-bound answer.');
  console.log('✓ Passenger Car Hybrid Entry verified successfully.\n');

  const thirdPartyReplacementCar = await parseAccountingQuery(
    'Can we claim input GST? The company bought an S-plate passenger car as a replacement vehicle for an insurance policyholder. Please check Regulation 27.'
  );
  assert.notEqual(thirdPartyReplacementCar?.scenarioType, 'CAR_PURCHASE_STATUTORY', 'A policyholder replacement car is not assumed to be the company’s own passenger car.');
  const thirdPartyGstAdvisory = thirdPartyReplacementCar?.statutoryAdvisory?.find(advisory => advisory.sectionOrSchedule === 'Regulation 26 & 27');
  assert.ok(thirdPartyGstAdvisory, 'The third-party scenario retains general IRAS blocked-input-tax guidance.');
  assert.equal(thirdPartyGstAdvisory.isGstClaimable, undefined, 'Recipient and use facts are required before deciding third-party motor-car input-tax recovery.');
  console.log('✓ Third-party replacement car remains conditional on IRAS use and recipient facts.\n');

  const contractorUseCar = await parseAccountingQuery(
    "Can we claim input GST? The company bought an S-plate passenger company car for an unrelated contractor to use. Please check Regulation 27."
  );
  assert.notEqual(contractorUseCar?.scenarioType, 'CAR_PURCHASE_STATUTORY', 'The words “company car” alone do not establish company or employee own-use when an unrelated contractor uses it.');
  const contractorGstAdvisory = contractorUseCar?.statutoryAdvisory?.find(advisory => advisory.sectionOrSchedule === 'Regulation 26 & 27');
  assert.equal(contractorGstAdvisory?.isGstClaimable, undefined, 'Third-party contractor use remains conditional instead of receiving an unconditional GST block.');
  console.log('✓ A company car used by an unrelated contractor remains outside the own-use fast path.\n');

  const consultantUseCar = await parseAccountingQuery(
    "Can we claim input GST? The company bought its own S-plate passenger company car exclusively for an unrelated consultant's use."
  );
  assert.notEqual(consultantUseCar?.scenarioType, 'CAR_PURCHASE_STATUTORY', 'Company ownership alone does not establish own-use when an unrelated consultant exclusively uses the car.');
  const consultantGstAdvisory = consultantUseCar?.statutoryAdvisory?.find(advisory => advisory.sectionOrSchedule === 'Regulation 26 & 27');
  assert.equal(consultantGstAdvisory?.isGstClaimable, undefined, 'An unrelated consultant-use case does not receive an unconditional GST block.');
  console.log('✓ Company ownership alone does not trigger the car GST block for consultant-only use.\n');

  // TEST 4: Canonical SSO URL Builder
  console.log('Test 4: Canonical SSO URL Builder');
  const itaUrl = buildSsoUrl('ITA', '14(1)');
  assert.strictEqual(itaUrl, '');
  const caUrl = buildSsoUrl('CA', '205C');
  assert.strictEqual(caUrl, '');
  const gstUrl = buildSsoUrl('GSTA', '21');
  assert.strictEqual(gstUrl, '');
  console.log('✓ Canonical SSO URL Builder verified successfully.\n');

  // TEST 5: Link Sanitizer (Anti-hallucination)
  console.log('Test 5: Link Sanitizer (Anti-hallucination)');
  const textWithFakeLink = 'Refer to [Section 14(1) Income Tax Act](https://example.com/fake-iras-pdf-1234.pdf) for deductibility.';
  const sanitized = sanitizeStatutoryLinks(textWithFakeLink);
  assert.strictEqual(sanitized, 'Refer to Section 14(1) Income Tax Act for deductibility.', 'Unverified registry URLs are not substituted into model text.');
  console.log('✓ Link Sanitizer verified successfully.\n');

  // TEST 6: Existing Double Entry Journal (Entertainment 3k)
  console.log('Test 6: Existing General Expense Double Entry (Entertainment 3k)');
  const entRes = await processAccountingQuery(
    'i pay for entertainment expenses 3k with bank',
    null,
    'SFRS_I'
  );
  assert(entRes.scenarioState.scenarioType === 'GENERAL_EXPENSE', 'Must match GENERAL_EXPENSE');
  assert(entRes.messageText.includes('IAS 1') || entRes.messageText.includes('SFRS(I) 1-1'), 'Must cite IAS 1 / SFRS(I) 1-1');
  console.log('✓ Existing double entry engine intact.\n');

  // TEST 7: Capitalisation of Software Development Expenditure (SFRS(I) 1-38 §57 vs IRAS S14 / EIS)
  console.log('Test 7: Software Development Capitalisation (SFRS(I) 1-38 vs S14/EIS)');
  const capRes = await processAccountingQuery(
    'Can software development expenditure be capitalised under SFRS(I) 1-38, and how does IRAS treat it for tax deduction?',
    null,
    'SFRS_I'
  );
  assert(capRes.scenarioState.scenarioType === 'CAPITALISATION_SFRS138', 'Must match CAPITALISATION_SFRS138 scenario');
  assert(capRes.scenarioState.primaryDomain === 'ACCOUNTING_SFRS', 'Must be primaryDomain ACCOUNTING_SFRS');
  assert(capRes.messageText.includes('SFRS(I) 1-38'), 'Must cite SFRS(I) 1-38');
  assert(capRes.messageText.includes('54'), 'Must mention §54 research phase expensing');
  assert(capRes.messageText.includes('57'), 'Must mention §57 6 capitalisation criteria');
  assert.doesNotMatch(capRes.messageText, /Enterprise Innovation Scheme|\bEIS\b|Section 14C/i,
    'Tax incentives without admitted supporting evidence must be withheld.');
  assert(capRes.scenarioState.accountingTreatmentSummary, 'accountingTreatmentSummary must be populated');
  assert.equal(capRes.scenarioState.singaporeTaxTreatmentSummary, undefined,
    'The old deterministic tax summary must not bypass IRAS evidence admission.');
  assert.equal(capRes.scenarioState.isComplete, false, 'Accounting criteria and tax evidence gaps remain unresolved.');
  console.log('✓ Software Development Capitalisation query verified.\n');

  // TEST 8: GST Compulsory Registration Threshold
  console.log('Test 8: GST Compulsory Registration Threshold ($1M Turnover)');
  const gstRes = await processAccountingQuery(
    'Does our company need to register for GST if annual taxable turnover reaches SGD 1.2 million?',
    null,
    'SFRS_I'
  );
  assert(gstRes.scenarioState.queryIntent === 'STATUTORY_ADVISORY', 'Must be STATUTORY_ADVISORY');
  assert(gstRes.messageText.includes('1,000,000') || gstRes.messageText.includes('1 million'), 'Must cite $1M threshold');
  assert.match(gstRes.messageText, /end of any calendar year/i, 'Admitted registration evidence must state the calendar-year test');
  assert.match(gstRes.messageText, /reasonable grounds for believing/i, 'Admitted registration evidence must state the forward-looking test');
  console.log('✓ GST Compulsory Registration query verified.\n');

  // TEST 9: MOM Statutory Leave Entitlements
  console.log('Test 9: MOM Annual and Outpatient Sick Leave Entitlements');
  const momRes = await processAccountingQuery(
    'What are MOM statutory annual leave and outpatient sick leave entitlements, and overtime calculation rules?',
    null,
    'SFRS_I'
  );
  assert(momRes.scenarioState.queryIntent === 'STATUTORY_ADVISORY', 'Must be STATUTORY_ADVISORY');
  const momPresentation = momRes.scenarioState.authorityEvidencePresentation;
  assert.ok(momPresentation, 'MOM statutory response must carry a query-bound authority evidence presentation');
  assert.strictEqual(momPresentation.query, 'What are MOM statutory annual leave and outpatient sick leave entitlements, and overtime calculation rules?');
  assert.strictEqual(momPresentation.status, 'INSUFFICIENT', 'Offline MOM sources cannot establish the requested entitlements');
  assert.strictEqual(momPresentation.evidenceStatus, 'INSUFFICIENT');
  assert.ok(momPresentation.gaps.length > 0, 'Unresolved MOM evidence gaps must remain visible');
  assert.deepStrictEqual(momPresentation.workstreams.flatMap(workstream => workstream.sources), [],
    'Offline unverified MOM material must not be presented as an admitted source');
  assert.doesNotMatch(momRes.messageText, /Employment Act 1968|14 days|Section 89/i,
    'Unadmitted MOM provisions and leave amounts must not be asserted');
  console.log('✓ MOM statutory leave query correctly reports insufficient evidence offline.\n');

  // TEST 10: CPF Tiered Rates by Age & $8,000 Ceiling
  console.log('Test 10: CPF Tiered Contribution Rates by Age');
  const cpfAgeRes = await processAccountingQuery(
    'What is the 2026 CPF Ordinary Wage ceiling and monthly contribution rates by employee age?',
    null,
    'SFRS_I'
  );
  assert(cpfAgeRes.scenarioState.queryIntent === 'STATUTORY_ADVISORY', 'Must be STATUTORY_ADVISORY');
  assert.equal(cpfAgeRes.scenarioState.authorityEvidencePresentation?.evidenceStatus, 'INSUFFICIENT');
  assert.deepEqual(cpfAgeRes.scenarioState.authorityEvidencePresentation.workstreams.flatMap(stream => stream.sources), [],
    'Age-tier amounts must not be fabricated when every official source is unavailable.');
  let sourcedCpfAgeRes;
  globalThis.fetch = cpfOfficialFetch;
  try {
    sourcedCpfAgeRes = await processAccountingQuery(
      'For Singapore citizen employees earning more than S$750 a month in 2026, what are the CPF employer and employee contribution rates by age and Ordinary Wage ceiling?',
      null, 'SFRS_I');
  } finally {
    globalThis.fetch = blockedFetch;
  }
  assert.match(sourcedCpfAgeRes.messageText, /8,000/, 'Official rate-table evidence includes the 2026 OW ceiling.');
  assert.match(sourcedCpfAgeRes.messageText, /55/, 'Official rate-table evidence supplies the age tiers.');
  assert.ok(sourcedCpfAgeRes.scenarioState.authorityEvidencePresentation?.workstreams.some(stream =>
    stream.sources.some(source => source.provenance === 'LIVE_EXTERNAL' &&
      source.claims.some(claim => claim.supportKind === 'EXACT_SOURCE_QUOTE' && /55/.test(claim.text)))),
  'Age tiers require verified, issue-bound official evidence.');
  console.log('✓ CPF source-backed age tiers and missing-source rejection verified.\n');

  console.log('====================================================');
  console.log('All 10 statutory-engine regression groups passed.');
  console.log('====================================================');
}

runTests().catch(err => {
  console.error('Test execution failed:', err);
  process.exitCode = 1;
}).finally(() => {
  globalThis.fetch = originalFetch;
});
