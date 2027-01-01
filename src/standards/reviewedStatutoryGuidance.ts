import type { AuthoritativeSourceRecord } from './unifiedSourceModel';

const publisherNames = {
  MOM: 'Ministry of Manpower',
  ACRA: 'Accounting and Corporate Regulatory Authority',
  MAS: 'Monetary Authority of Singapore',
  CPF: 'Central Provident Fund Board',
  IRAS: 'Inland Revenue Authority of Singapore'
} as const;

function reviewedGuidance(
  id: string,
  authority: keyof typeof publisherNames,
  domain: AuthoritativeSourceRecord['domain'],
  documentTitle: string,
  relatedTopicIds: string[],
  officialSourceUrl: string,
  sourceText: string,
  lastVerifiedDate: string,
  capture?: { retrievedAt: string; documentHash: string }
): AuthoritativeSourceRecord {
  return {
    id, authority, authorityName: publisherNames[authority], sourceAuthority: authority,
    sourcePublisher: publisherNames[authority], domain, documentTitle, relatedTopicIds, requiresTopicMatch: true,
    legalOrStandardInstrument: documentTitle, standardOrActCode: authority,
    sourceText, principleSummary: documentTitle, paragraphOrSection: documentTitle,
    officialSourceUrl, canonicalSourceUrl: officialSourceUrl, jurisdiction: 'Singapore',
    tags: relatedTopicIds, sourceStatus: 'VERIFIED', sourceType: 'OFFICIAL_GUIDANCE',
    evidenceTier: 'OFFICIAL_GUIDANCE', isVerbatimText: true, lastVerifiedDate,
    reviewAuditCycleDays: 90, ...capture, provenance: 'LOCAL_STATIC',
    lifecycleState: 'ACTIVE', verificationMethod: 'CURATED_EDITORIAL_REVIEW',
    urlVerificationStatus: 'VERIFIED', urlVerifiedDate: lastVerifiedDate,
    recordRole: 'EVIDENCE', groundingEligible: true, extractionStatus: 'PARTIAL'
  };
}

// Visible excerpts and capture identity from the October 2026 reviews in
// docs/evaluation/statutory-coverage-development-20261026/source-manifest.json.
// The CPF enforcement excerpt was independently read; there is no retained raw-body hash.
// IRAS Quick Links > Calculators > Basic Corporate Income Tax Calculator.
// Selected cells only. Keep each row with its column heading so that a
// retrieval match cannot silently substitute another category of expense.
export const YA2025_TRADING_EXPENSES = [
  { row: 35, label: 'Depreciation', terms: ['depreciation'] },
  { row: 39, label: 'Motor vehicle expenses applicable to S-plate cars', terms: ['s plate', 's plated'] },
  { row: 40, label: 'Penalties and fines', terms: ['fine', 'fines', 'penalty', 'penalties'] }
].map(item => ({ ...item, id: 'IRAS_BTC_YA2025_D' + item.row }));

export const REVIEWED_STATUTORY_GUIDANCE: AuthoritativeSourceRecord[] = [
  ...YA2025_TRADING_EXPENSES.map(({ id, row, label }): AuthoritativeSourceRecord => ({
    ...reviewedGuidance(id, 'IRAS', 'IRAS_TAX',
      'IRAS Basic Corporate Income Tax Calculator, Form C-S, YA 2025',
      ['iras-cit-disallowed-expenses'],
      'https://www.iras.gov.sg/docs/default-source/uploadedfiles/xls/btc-form-cs-ya2025.xlsm?sfvrsn=ff413a31_11',
      'The BTC is to help trading companies prepare their tax computations for YA 2025.\nAdd: Non-Tax Deductible Expenses\n' + label,
      '2026-12-30', { retrievedAt: '2026-12-30T00:48:24Z', documentHash: '1916373f2d234dd77c5c1c2103a8fb0bd3abbc6fe84aba27bca6120f1f49eee4' }),
    paragraphOrSection: 'Introduction B31 and Tax Computation D34, D' + row,
    sourceStatus: 'HISTORICAL', validFrom: '2025-01-01', validTo: '2025-12-31',
    tags: ['iras-cit-disallowed-expenses', label, 'YA 2025']
  })),
  {
    ...reviewedGuidance('IRAS_FORM_CS_REVENUE_YA2025', 'IRAS', 'IRAS_TAX',
      'YA 2025 corporate income tax filing options, 16 October 2025',
      ['iras-cit-returns'], 'https://www.iras.gov.sg/news-events/newsroom/corporate-income-tax-season--more-than-90--on-time-filing-rate-achieved-for-first-time-in-ya-2024',
      `Form C-S: For companies with revenue of $5 million or below in financial year 2024, only earned income taxable at the CIT rate of 17%, and are not claiming specified reliefs;

Form C-S (Lite) (comprising only six essential fields): For companies with revenue of $200,000 or below in financial year 2024;`,
      '2026-12-28', { retrievedAt: '2026-12-28T06:31:52Z', documentHash: 'ca8288b44ada1f39de3003d8bfd2e758ce744202e49459000d58719b833218f8' }),
    sourceStatus: 'HISTORICAL', validFrom: '2025-01-01', validTo: '2025-12-31',
    tags: ['iras-cit-returns', 'form c-s', 'form c-s lite', 'annual revenue', 'YA 2025'],
    supersededByRecordId: 'IRAS_FORM_CS_LITE_CRITERIA'
  },
  reviewedGuidance("MOM_REVIEWED_SALARY_PAYMENT", "MOM", "MOM_EMPLOYMENT", "Paying Salary",
    ["mom-salary-payment"],
    "https://www.mom.gov.sg/employment-practices/salary/paying-salary",
    `If you are covered by the Employment Act, your employer must pay your salary at least once a month.

Your final salary payment could vary depending on the following situations:

In this situation | Your final salary must be paid

Employee resigns and serves the required notice period | On the last day of employment.

Employee resigns and does not serve the notice period | Within 7 days of the last day of employment.

Dismissal on grounds of misconduct | On the last day of employment. If this is not possible, then within 3 working days from date of dismissal.

Employer terminates the contract | On the last day of employment. If this is not possible, then within 3 working days from date of termination.

If your contract involves commission, how and when the commission is paid depends on what is in your employment contract or existing policies or practices.

If you’re a foreign employee who is leaving your employment, your employer is required to withhold all your monies due to you for tax clearance for up to 30 days upon giving notice of the cessation of your employment to the Comptroller of Income Tax. The monies include your salary, leave pay, etc.`,
    "2026-10-25", { retrievedAt: "2026-10-25T13:11:49.2488019Z", documentHash: "aa4edd3d719d1f9ca062be624f0b96a886e9fce64ae4c5f51325af217230cadd" }),
  reviewedGuidance("ACRA_REVIEWED_SMALL_COMPANY_AUDIT", "ACRA", "ACRA_CORP", "Audit Exemptions",
    ["acra_small_company", "acra_audit-requirements"],
    "https://www.acra.gov.sg/manage/companies/legal-requirements-common-offences/preparing-financial-statements/audit-exemptions/",
    `Learn when your private company qualifies for audit exemption under the small company concept. This exemption applies to financial years beginning on or after 1 July 2015.
Last updated on 3 February 2026
On this page
Who qualifies for audit exemption
Maintaining your exemption status
Frequently asked questions (FAQs)
Who qualifies for audit exemption
To qualify for audit exemption as a small company, you need to meet both of these criteria:
Your company is a private company in the financial year; and
Your company meets at least two of these quantitative criteria for the immediate past two consecutive financial years:
Total annual revenue of $10 million or less, based on your financial statements prepared in accordance with the accounting standards
Total assets of $10 million or less, based on your financial statements prepared in accordance with the accounting standards
50 employees or fewer, based on the number of full-time employees at the end of your financial year
Detailed exemption criteria
If your company is newly incorporated (less than two years old)
You qualify for audit exemption if you meet the criteria in the current financial year.
Example:
First financial year: Check if you are a private company and meet two out of three quantitative criteria that year.
Second financial year: If you did not qualify in the first year, check again using the same requirements for the second year.
If your company is part of a group
You need to meet both of these conditions to qualify for audit exemption:
Your Singapore company or subsidiary qualifies as a small company; and
Your entire group (including foreign entities) meets at least two of these quantitative criteria for the immediate past two consecutive financial years:
Total annual revenue of $10 million or less, based on your holding company's consolidated financial statements prepared in accordance with the accounting standards
Total assets of $10 million or less, based on your holding company's consolidated financial statements prepared in accordance with the accounting standards
50 employees or fewer, based on the number of full-time employees at the end of your financial year
Note: The audit exemption applies to financial years beginning on or after 1 July 2015.
Maintaining your exemption status
Once your company qualifies as a small company, you remain qualified in subsequent financial years unless:
You cease to be a private company at any time during a financial year; or
You do not meet at least two out of three criteria for the immediate past two consecutive financial years
Once your group qualifies as a small group, it remains qualified for subsequent financial years. This applies until it does not meet at least two out of three criteria for the immediate past two consecutive financial years.
Frequently asked questions (FAQs)
Can companies with corporate shareholders get audit exemption?
Yes, you can qualify for audit exemption even if you have corporate shareholders.
Unlike the previous criteria, you do not need to be an exempt private company to qualify for audit exemption.
Does the small company criteria affect financial statement filing?
No, it does not change your financial statement filing requirements.`,
    "2026-10-25", { retrievedAt: "2026-10-25T13:11:49.5320094Z", documentHash: "494cead2038e83671b472d42636597a1cb8bd32cf56b9e8db00dc08a8205cff3" }),
  reviewedGuidance("MAS_REVIEWED_VCFM_LICENSING", "MAS", "MAS_FUNDS", "Fund Management Licensing",
    ["mas-vcfm", "mas-lfmc"],
    "https://www.mas.gov.sg/regulation/capital-markets/apply-for-licensing-or-registration-of-capital-market-entities/fund-management-licensing",
    `If your company wishes to conduct fund management activities regulated under the Securities and Futures Act 2001 (SFA), it must apply to be a licensed fund management company (LFMC) that holds a capital markets services (CMS) licence.

If your company solely manages venture capital funds, it may apply to be an LFMC that operates under the simplified venture capital fund manager (VCFM) regime.

Individuals performing key functions in a fund management company, such as portfolio construction and allocation, research and advisory, business development and marketing or client servicing are required to be representatives. You can find out more about fund management activity and the differences between an LFMC and VCFM here.

When we assess your company to be an LFMC or VCFM, MAS considers factors such as:

Credibility and substantiveness of the business model and plan, and the associated risks;

Effectiveness of risk management and compliance controls;

Fund management track record and expertise of an LFMC applicant's management, parent company and major shareholders;

Fitness and propriety of the applicant, its shareholders and directors; and

Ability to meet the relevant minimum financial requirements prescribed under the SFA.

In addition, your company needs to operate from a dedicated and secure office space that is accessible only by your company’s directors and staff.

VCFMs are subject to a simplified set of admission criteria – please refer to Appendix 4 of the aforementioned guidelines.

If your company is able to operate under an existing class exemption, it does not require a licence.`,
    "2026-10-25", { retrievedAt: "2026-10-25T13:11:49.8224280Z", documentHash: "a5dd14813f8e7865465dfc356409be002c74ca4ad91852113d3c60a46d068d7e" }),
  reviewedGuidance("CPF_REVIEWED_CONTRIBUTION_ENFORCEMENT", "CPF", "CPF_BOARD", "Enforcement and penalties for non-compliance",
    ["cpf-contribution-due-dates"],
    "https://www.cpf.gov.sg/employer/compliance-and-rectifications/enforcement-and-penalties-for-non-compliance",
    `The CPF Board takes a serious view on employers who fail to pay CPF contributions correctly and promptly (the due date for CPF contributions is on the last day of the calendar month). Enforcement action will be taken against employers who fail to pay by the 14th of the following month (or the next working day if the 14th falls on a Saturday, Sunday or public holiday).

The CPF Board charges late payment interest at 1.5% per month, starting from the day after the due date, subject to a minimum amount of $5.`,
    "2026-10-26"),
  reviewedGuidance("IRAS_REVIEWED_WHT_SERVICES", "IRAS", "IRAS_TAX", "Payments that are subject to withholding tax",
    ["iras-withholding-tax", "iras-withholding-tax-management-fees", "iras-withholding-tax-interest-royalties", "iras-wht-treaty-relief"],
    "https://www.iras.gov.sg/taxes/withholding-tax/payments-to-non-resident-company/payments-that-are-subject-to-withholding-tax",
    `The following types of payment are subject to withholding tax when paid to non-resident companies:
Interest, commissions or fees in connection with any loan or indebtedness
Royalties or other payments for the use of or the right to use any movable property
Payments for the use of or the right to use scientific, technical, industrial or commercial knowledge or information or for the rendering of assistance or service in connection with the application or use of such knowledge or information
Payments of management fees
Rent or other payments for the use of any movable property
Payments for the purchase of real property from a non-resident property trader
Payments made from structured products (other than payments which qualify for tax exemption under Section 13(1)(zj) of the Income Tax Act 1947)
Distributions from a real estate investment trust (REIT)
You may refer to this flowchart (PDF, 101KB) for an overview of the withholding tax implications for such payments.
Learn more through our e-Learning video on What is Withholding Tax.

Where payment is made to a non-resident company for the installation of equipment, technical support services, training, consultancy or other services provided by the non-resident company in connection with the application or use of scientific, technical, industrial or commercial knowledge or information, withholding tax is applicable on the service fees attributable to the work done in Singapore .

Similarly, where payment is made to a non-resident company for the management or assistance in the management of any trade, business or profession, withholding tax is applicable on the management fees attributable to the work done in Singapore.

However, if the non-resident company provides the services via electronic means from overseas (e.g. internet presentation, email and telephone) without sending staff to Singapore, the services are rendered outside Singapore and withholding tax is not applicable.

Where cost reimbursement payment is made on or before 31 Oct 2022 to a non-resident related party for services rendered in Singapore under a cost-pooling arrangement, and the cost-pooling conditions stated in the e-Tax Guide on Transfer Pricing Guidelines (PDF, 1.6MB) have been satisfied, withholding tax is not applicable on such payment. With effect from 1 Nov 2022, this administrative concession will be withdrawn. Withholding tax will be applicable to any cost reimbursement payment liable to be made on or after 1 Nov 2022 to a non-resident related party, even if the payment is made under a cost-pooling arrangement.

For services performed in Singapore, withholding tax is to be imposed at the prevailing Corporate Income Tax rate of 17% on the gross service fees. This is not the final tax. If the non-resident company wishes to claim deduction for the expenses incurred in deriving the service income, it must submit the certified accounts and tax computation for IRAS' examination. When the net income and tax have been determined, any tax withheld in excess of the tax on the net income will be refunded.

If the company is a resident of a jurisdiction with which Singapore has an Avoidance of Double Tax Agreement (DTA) , the DTA may provide for relief from double taxation, depending on the provision of the DTA.

if the services are rendered wholly or partly outside Singapore, only the payment attributable to the services rendered in Singapore is subject to withholding tax.

If the non-resident company resides in a jurisdiction that has concluded a DTA with Singapore, the provisions under the DTA apply.

For DTAs which contain a separate Article on Technical Services (e.g. the Singapore-Malaysia DTA), the tax to be withheld depends on the tax rate stated in this Article. However, if the non-resident company has a permanent establishment in Singapore, the provisions of the Business Profits Article apply instead.

This rate may be reduced if relief is available under an applicable tax treaty.`,
    "2026-10-27", { retrievedAt: "2026-10-27T13:14:33.8137279Z", documentHash: "b4c249e8e76f33be676994c41443d9883818d1f78c1e5efb6a3aabb1d2f0a286" }),
  reviewedGuidance("IRAS_REVIEWED_WHT_DEADLINE", "IRAS", "IRAS_TAX", "Withholding Tax (WHT) filing and payment due date",
    ["iras-wht-filing-payment-due-date", "iras-wht-deemed-payment-date", "iras-wht-treaty-relief"],
    "https://www.iras.gov.sg/taxes/withholding-tax/withholding-tax-filing/withholding-tax-filing-and-payment-due-date",
    `WHT must be filed even if the payment to a non-resident is exempted under the Avoidance of Double Taxation Agreement (DTA) or Approved Royalties Incentive (ARI).

As a payer, you must file and pay WHT to IRAS by the 15 th of the second month from the date of payment to the non-resident .

The date of payment is defined as the earliest of the following dates: For all payments except director's fees When the payment is due and payable based on the agreement or contract, or the date of the invoice in the absence of any agreement or contract (credit terms should not be taken into consideration). When payment is credited to the account of the non-resident or any other account(s) designated by the non-resident The date of actual payment

For director's fees When the payment is due and payable under the following scenarios: Director's fees approved in arrears For director's fees approved in arrears, the director has already rendered the requisite services for the accounting year concerned. However, the director's fees must be disclosed to and approved by members of the company before they can be paid to him. Hence, the earliest date on which the director is entitled to the director's fees, is the date the fees are voted and approved at the company's AGM. Director's fees approved in advance For director's fees approved in advance, the director may not have rendered the requisite services for the accounting year concerned when the fees are approved at the company's AGM. Hence, the earliest date on which the director can be entitled to the director's fees, is as and when he renders his services.

If you are on GIRO for WHT payment, the GIRO deduction date is on the 25th of the month the tax is due. If the GIRO deduction date falls on a weekend or public holiday, the deduction will be made on the next working day.

If you have made multiple payments to the same non-resident professional or non-resident public entertainer for the same engagement within a 60-day period, you can consolidate the various payments into 1 filing and declare the last payment date as the date of payment to the non-resident professional or public entertainer.`,
    "2026-10-27", { retrievedAt: "2026-10-27T13:14:34.1671122Z", documentHash: "dd21cb5953d1726d80b0633e27e2f18f4c62fe9c960f5e335a4e7e91aee95acf" }),
];
