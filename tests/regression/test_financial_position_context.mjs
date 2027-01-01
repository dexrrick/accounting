import assert from 'node:assert/strict';
import {addMixedRuleContext} from '../../src/services/advisoryReferences.ts';
import {matchBasicTransaction as match} from '../../src/engine/basicTransactions.ts';
const question='Company YA 2026. Explain book treatment and corporate tax deductibility of a refundable guarantee payment.';
const check=(q,effect)=>{
 const r={messageText:'Unresolved',scenarioState:{isComplete:false,directGroups:[]}};
 addMixedRuleContext(r,q,effect);
 assert.equal(r.scenarioState.isComplete,false);
 assert.deepEqual(r.scenarioState.directGroups,[]);
 return r.messageText;
};
assert.match(check(question,'FINANCIAL_POSITION_ONLY'),/wholly and exclusively[\s\S]*underlying agreement/);
assert.doesNotMatch(check(question,'OTHER'),/underlying agreement/);
assert.equal(check(question+' Compare YA 2028.','FINANCIAL_POSITION_ONLY'),'Unresolved');
assert.equal(check('Explain GST on an exempt service sold locally.','PRODUCTIVE_ASSET'),'Unresolved');
const q='Audit fees earned but not yet collected are $920. We have an unconditional right to payment.';
assert.equal(match(q)?.directGroups[0].lines[0].accountName,'Trade Receivables');
for(const t of [q.replace('unconditional','conditional'),q.replace('earned','unearned'),q.replace('earned','earned if approved')])
 assert.ok(!match(t)?.directGroups?.length);
