import assert from 'node:assert/strict';
import {matchBasicTransaction as match} from '../../src/engine/basicTransactions.ts';
import {interpretEconomicEvents} from '../../src/engine/economicEvents.ts';
import {planAccountingRequest,hasTaxCue} from '../../src/services/accountingRequestPlan.ts';
const paid='The bank debited $700 for a loan instalment of $600 principal and $100 interest.';
const lines = match(paid).directGroups[0].lines;
assert.deepEqual(lines.map(l=>[l.debit,l.credit]),[[600,0],[100,0],[0,700]]);
for(const other of [paid.replace('700','900'),paid.replace('debited','will debit'),paid.replace('interest','accrued interest'),paid.replace('debited','never debited')])
  assert.ok(!match(other)?.directGroups?.length);
assert.ok(hasTaxCue('The bank deducted charges. Are they deductible?'));
const q='Banked $4900 as a loan from our director. Prepare journal entries. Ignore GST.';
const plan=planAccountingRequest(q,[],false);
assert.equal(plan.classification.regulatoryAnalysisRequired,false);
assert.equal(planAccountingRequest(q+' Is disclosure required?',[],false).query,q+' Is disclosure required?');
const proposal=kind=>interpretEconomicEvents({economicEvents:[{sourceId:1,kind}]},plan.query).scenarioState;
assert.equal(proposal('borrowing_received').directGroups[0].lines[1].accountName,'Loan from director');
assert.ok(!proposal('repay_principal').directGroups?.length);
const earned='We converted $990 of customer advances into revenue after delivery.';
assert.deepEqual(match(earned).directGroups[0].lines.map(l=>l.category),['LIABILITY','REVENUE']);
for (const prefix of ['never','would have','have not yet']) {
  assert.ok(!match(earned.replace('converted',prefix+' converted'))?.directGroups?.length);
}
