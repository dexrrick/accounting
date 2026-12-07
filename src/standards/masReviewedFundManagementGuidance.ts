import { MAS_LICENSING_HTML_URL } from './masLicensingComparisonPolicy';
import type { AuthoritativeSourceRecord } from './unifiedSourceModel';

// Visible excerpts from the 25 October 2026 MAS capture reviewed in
// docs/evaluation/statutory-coverage-development-20261026/source-manifest.json.
export const MAS_REVIEWED_FUND_MANAGEMENT_GUIDANCE: AuthoritativeSourceRecord = {
  id: 'MAS_FUND_MANAGEMENT_LICENSING_GUIDANCE',
  authority: 'MAS',
  authorityName: 'Monetary Authority of Singapore',
  sourceAuthority: 'MAS',
  sourcePublisher: 'Monetary Authority of Singapore',
  legalOrStandardInstrument: 'MAS Fund Management Licensing Guidance',
  documentTitle: 'Fund Management Licensing',
  standardOrActCode: 'MAS',
  paragraphOrSection: 'Who needs to apply; class exemptions',
  sourceText: [
    'If your company wishes to conduct fund management activities regulated under the Securities and Futures Act 2001 (SFA), it must apply to be a licensed fund management company (LFMC) that holds a capital markets services (CMS) licence.',
    'If your company is able to operate under an existing class exemption, it does not require a licence. Examples of companies that may be eligible for exemption include those that:',
    '• Manage assets for related corporations or related family members;',
    '• Manage a pool of immovable assets for accredited and institutional investors; or',
    '• Manage a pool of non-capital markets products for accredited and institutional investors.',
    'You can find more information on exemptions under section 99 of the SFA and paragraph 5 of the Second Schedule to the Securities and Futures (Licensing and Conduct of Business) Regulations.'
  ].join('\n\n'),
  principleSummary: 'MAS guidance on the general fund management licensing requirement and conditional class exemptions.',
  officialSourceUrl: MAS_LICENSING_HTML_URL,
  canonicalSourceUrl: MAS_LICENSING_HTML_URL,
  domain: 'MAS_FUNDS',
  jurisdiction: 'Singapore',
  tags: ['mas-fund-management-exemptions'],
  sourceStatus: 'VERIFIED',
  sourceType: 'OFFICIAL_GUIDANCE',
  evidenceTier: 'OFFICIAL_GUIDANCE',
  isVerbatimText: true,
  lastVerifiedDate: '2026-10-25',
  reviewAuditCycleDays: 90,
  retrievedAt: '2026-10-25T13:11:49.8224280Z',
  documentHash: 'a5dd14813f8e7865465dfc356409be002c74ca4ad91852113d3c60a46d068d7e',
  provenance: 'LOCAL_STATIC',
  lifecycleState: 'ACTIVE',
  verificationMethod: 'CURATED_EDITORIAL_REVIEW',
  urlVerificationStatus: 'VERIFIED',
  urlVerifiedDate: '2026-10-25',
  recordRole: 'EVIDENCE',
  groundingEligible: true,
  extractionStatus: 'PARTIAL'
};
