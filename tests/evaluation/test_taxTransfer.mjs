import assert from 'node:assert/strict';
import cases from './taxTransferCases.mjs';
import {admittedTaxCalculation} from '../../src/services/evidenceGroundedSynthesis.ts';
import {evaluateSingaporeTaxPractical} from '../../src/services/singaporeTaxCalculator.ts';
import {UNIFIED_SOURCE_REGISTRY as registry} from '../../src/standards/unifiedSourceModel.ts';

for (const {id,query,expect} of cases) {
  const record = registry[id.startsWith('gst') ? 'IRAS_GST_COMPULSORY_REGISTRATION_TIMELINE' :
    id.startsWith('sute') ? 'ITA_SUTE_PTE_TAX_EXEMPTION' : 'IRAS_FORM_CS_REVENUE_YA2025'];
  const claim = {recordId:record.id,quote:record.sourceText,text:record.sourceText,
    canonicalUrl:record.canonicalSourceUrl,supportKind:'REVIEWED_EDITORIAL_SUMMARY'};
  const issue = {issueId:id,subject:query,governingAuthority:'IRAS',domain:record.domain,
    sources:[record],verifiedClaims:[claim]};
  const streams = {query,workstreams:[{authority:'IRAS',issues:[issue]}]};
  const result = admittedTaxCalculation(query,streams);
  assert.ok(result?.includes(record.canonicalSourceUrl),id);
  for(const re of expect) assert.match(result,re,id);
  assert.equal(admittedTaxCalculation(query+' Updated.',streams),undefined);
  issue.verifiedClaims=[];
  assert.equal(admittedTaxCalculation(query,streams),undefined);
}
for(const query of [
  'Taxable turnover did not exceed S$1 million in 2025. GST registration deadline?',
  'Taxable turnover was exactly SGD 1,000,000 in 2025. GST registration deadline?',
  'Taxable turnover was USD 2 million in 2025. GST registration deadline?',
  'YA 2025 SUTE: our company is ineligible. Chargeable income SGD 48,000. How much is exempt?',
  'YA 2025 SUTE: revenue SGD 90,000. How much is exempt?',
  'YA 2025 SUTE: chargeable income SGD 90,000 or SGD 100,000. How much is exempt?',
  'YA 2025 revenue SGD 5,000,000. Form C-S?',
  'YA 2024 revenue SGD 6,000,000. Form C-S?'
]) assert.deepEqual(evaluateSingaporeTaxPractical(query,[registry.IRAS_FORM_CS_REVENUE_YA2025]),[],query);
