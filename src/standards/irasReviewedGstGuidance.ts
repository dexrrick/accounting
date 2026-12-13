import type { AuthoritativeSourceRecord } from './unifiedSourceModel';

const motorTopics = ['iras-gst-blocked-input-tax', 'iras-gst-motor-vehicles'];
// The numbered conditions below omit the expandable examples between list items.
export const IRAS_ORDINARY_INPUT_TAX_CONDITIONS = [
  'You can claim input tax incurred on your purchases only if all the following conditions are met:',
  '1. You are GST-registered;',
  '2. The goods or services are supplied to you or imported by you;',
  '3. The goods or services are used or will be used for the purpose of your business;',
  '4. Local purchases are supported by valid tax invoices addressed to you, or simplified tax invoices, at the time of claiming of the input tax;',
  "5. Imports are supported by import permits that show that you are the importer of the goods and other supporting documents such as the supplier's invoices and relevant transport documents;",
  '6. The input tax is directly attributable to taxable supplies (i.e. standard-rated supplies and zero-rated supplies), or out-of-scope supplies (e.g. third country sale of goods), that would be taxable supplies if made in Singapore;',
  '7. The input tax claims are not disallowed under Regulations 26 and 27 of the GST (General) Regulations; and',
  '8. You have taken reasonable steps to ascertain and concluded that the goods or services were not part of a Missing Trader Fraud arrangement and the conclusion is one that a reasonable person would have made.'
].join('\n\n');

const officialGuidance = {
  authority: 'IRAS', authorityName: 'Inland Revenue Authority of Singapore',
  sourceAuthority: 'IRAS', sourcePublisher: 'Inland Revenue Authority of Singapore',
  legalOrStandardInstrument: 'IRAS Administrative Guidance', standardOrActCode: 'IRAS',
  jurisdiction: 'Singapore', domain: 'IRAS_GST', provenance: 'LOCAL_STATIC', lifecycleState: 'ACTIVE',
  sourceStatus: 'VERIFIED', sourceType: 'OFFICIAL_GUIDANCE', evidenceTier: 'OFFICIAL_GUIDANCE',
  isVerbatimText: true, extractionStatus: 'PARTIAL', recordRole: 'EVIDENCE', groundingEligible: true,
  verificationMethod: 'CURATED_EDITORIAL_REVIEW', reviewAuditCycleDays: 90
} as const;

export const IRAS_REVIEWED_GST_GUIDANCE: readonly AuthoritativeSourceRecord[] = [
  {
    // Reviewed native capture: tests/fixtures/statutoryKnowledge20261027b/iras-mas-input-tax-native.html.
    ...officialGuidance,
    id: 'IRAS_GST_MOTOR_CAR_CLAIM_CONDITIONS',
    documentTitle: 'Conditions for Claiming Input Tax',
    paragraphOrSection: 'Motor Vehicles Expenses',
    principleSummary: 'IRAS guidance on motor vehicle expenses and the conditions for claiming input tax.',
    sourceText: [
      "Input tax claims on purchase and running expenses of motor cars are disallowed under Regulation 27 of the GST (General) Regulations unless the car is excluded from the definition of a ‘motor car’ in Regulation 25(1). In addition, input tax incurred for specific scenarios is also excluded from the scope of Regulation 27. The input tax incurred in such specific scenarios will be claimable, subject to the conditions for input tax claim.",
      "Item | Can I claim input tax?",
      "Purchase of private hire car transportation services",
      "Yes, from 1 Apr 2022 onwards, you can claim input tax incurred on the purchase of services to transport passengers from point A to point B (pay-per-trip) in a chauffeured private hire car (e.g. airport transfer services), if the conditions for claiming input tax are met. This includes ensuring that your purchases are supported by valid tax invoices or simplified tax invoices with GST charged to you. For example, for limousine services, you will need to keep an invoice from the GST-registered business showing that GST has been charged on the services.",
      "Expenses on motor car used by a third party | Yes, from 1 Jan 2023, where you incur expenses on a motor car that is used by a third party, you will be allowed input tax claims on the cost and running expenses of the motor car incurred, if the conditions for claiming input tax are met (e.g. parking fees charged to you when your customers park their motor cars while visiting your business premises; or repair cost of your customer’s motor car which was damaged by faulty lighting at your carpark).",
      "Input tax claims on motor car expenses for cars used by you or your employees are disallowed under Regulation 27 of the GST (General) Regulations. Use of the motor car includes both:",
      "physical use (e.g. motor car driven by your company staff or chauffeur to transport your company directors or business associates); and",
      "economic use (i.e., use of the car to generate income or make supplies e.g. a consultancy firm uses its motor car to transport its preferred clients for a fee).",
      "Expenses on motor car used by a connected person | No, from 1 Jan 2023, where you incur expenses on a motor car used by a person connected to you (e.g. your subsidiary), you cannot claim input tax on the cost and running expenses of the motor car, unless you satisfy both of the following conditions (in addition to the conditions for claiming input tax):",
      "1. You recover the motor car expenses from the connected person. Where you recover only a portion of the motor car expenses incurred, you can only claim input tax to the extent of the portion recovered; and.",
      "2. The recovery is not ancillary to any primary supply made by you to the connected person.",
      "To determine whether the recovery is considered as ancillary to a supply made by you, please refer to “GST: Guide on Reimbursement and Disbursement of Expenses” (PDF, 584KB).",
      "In instances where both conditions (1) and (2) are met, the connected person will not be able to claim input tax on the motor car expenses recharged by you. Where the connected person is GST- registered, the input tax claims are disallowed under Regulation 27 of the GST (General) Regulations.",
      "Other motor vehicles",
      "Yes, input tax claims are allowed on motor vehicles (e.g. lorry, van, motorcycle) that do not fall under the definition of a 'motor car'*, if the conditions for claiming input tax are met.",
      "*Constructed or adapted for the carriage of not more than seven passengers excluding the driver, and the weight of which unladen does not exceed 3,000 kilograms.",
      IRAS_ORDINARY_INPUT_TAX_CONDITIONS
    ].join('\n\n'),
    officialSourceUrl: 'https://www.iras.gov.sg/taxes/goods-services-tax-(gst)/claiming-gst-(input-tax)/conditions-for-claiming-input-tax',
    canonicalSourceUrl: 'https://www.iras.gov.sg/taxes/goods-services-tax-(gst)/claiming-gst-(input-tax)/conditions-for-claiming-input-tax',
    tags: ['iras-gst-input-tax', 'iras-gst-blocked-input-tax', 'iras-gst-motor-vehicles'],
    validFrom: '2023-01-01',
    documentHash: '261cbe8d471c494011bb02dd54e67810720421dcc3162e4d6b73e7655f943cdc',
    lastVerifiedDate: '2026-10-26',
    sourceLocator: { heading: 'Motor Vehicles Expenses' }
  },
  {
    // Reviewed capture: artifacts/advisory-quality-review-20261110/answers/iras-private-car.json.
    ...officialGuidance,
    id: 'IRAS_GST_MOTOR_CAR_DEFINITION_EXCLUSIONS',
    documentTitle: 'Motor Vehicles Expenses',
    paragraphOrSection: 'Claiming input tax on motor cars and related expenses',
    principleSummary: 'IRAS guidance on the motor car restriction and the Regulation 25(1) definition and exclusions.',
    sourceText: [
      "Input tax claims on motor car expenses for cars used by you or your employees are disallowed under Regulation 27 of the GST (General) Regulations. Use of the motor car includes both:",
      "• Physical use, such as when the motor car is driven by your staff or chauffeur to transport your company directors or business associates; and",
      "• Economic use, where the motor car is used to generate income or make supplies (e.g. a consultancy firm uses its motor car to transport its preferred clients for a fee).",
      "This input tax restriction applies regardless of whether the motor car is used wholly or partly for business purposes, unless the car is excluded from the definition of a ‘motor car’ under Regulation 25(1).",
      "Motor cars excluded from restrictions",
      "A “motor car” is defined as a motor car which is constructed or adapted for the carriage of not more than 7 passengers exclusive of the driver and the weight of which unladen does not exceed 3,000 kilograms but does not include —",
      "(a) a motor car registered before 1st April 1998 as a business service passenger vehicle for the purposes of the Road Traffic Act (Cap. 276);",
      "(b) a taxi;",
      "(c) a motor car registered as a private car (school transport);",
      "(d) an unused motor car which has not been previously registered under the Road Traffic Act supplied or imported for the purpose of being let on hire or sold;",
      "(e) a motor car supplied to a financial institution for the purposes of making a supply of that motor car by the financial institution under a hire purchase contract;",
      "(f) a motor car supplied to or imported by a taxable person for the purposes of being let on hire or sold by that taxable person who is a dealer of motor cars;",
      "(g) a used motor car supplied or imported for the purpose of being let on hire; and",
      "(h) a motor car used for instructional purposes for reward and registered under paragraph 9(1) of the Second Schedule to the Road Traffic (Motor Vehicles, Registration and Licensing) Rules (R 5) by a person who holds a driving school licence issued under the Road Traffic Act."
    ].join('\n\n'),
    officialSourceUrl: 'https://www.iras.gov.sg/taxes/goods-services-tax-(gst)/claiming-gst-(input-tax)/common-scenarios---do-i-claim-gst/Motor-Vehicles-Expenses',
    canonicalSourceUrl: 'https://www.iras.gov.sg/taxes/goods-services-tax-(gst)/claiming-gst-(input-tax)/common-scenarios---do-i-claim-gst/Motor-Vehicles-Expenses',
    tags: motorTopics,
    documentHash: '75ada356c6e8a6472cadd018dc7862eb772cb46008e6f7fb14d278527dd31a95',
    retrievedAt: '2026-11-10T04:34:29.184Z',
    lastVerifiedDate: '2026-11-10',
    sourceLocator: { heading: 'Motor Vehicles Expenses' }
  }
];
