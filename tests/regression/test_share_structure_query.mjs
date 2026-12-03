import assert from 'node:assert/strict';
import { answerShareStructureQuery } from '../../src/engine/shareTransferQuery.ts';
import { processAccountingQuery } from '../../src/services/geminiService.ts';

const answer = answerShareStructureQuery("company A holds 49%, 500 units of company B's share; company A holds 100% 1000 units of company C's share; company A trade company 500 units of company C's share for 300 units of company B's share for a total of 75% control company B");
assert.ok(answer);
assert.match(answer.messageText, /800 shares \(78\.40%\)/);
assert.match(answer.messageText, /500 shares \(50\.00%\)/);
assert.match(answer.messageText, /Input inconsistency/);
assert.equal(answer.scenarioState.scenarioType, 'GROUP_SHARE_TRANSFER_ANALYSIS');

const directTransfer = answerShareStructureQuery("company A hold 1000 units of company B's share, transfer 500 units of company B's share to company C now company A holds 500 units of company B and 500 units of company C");
assert.ok(directTransfer);
assert.match(directTransfer.messageText, /Counterparty leg is missing/);
assert.equal(directTransfer.scenarioState.shareTransferAnalysis.rows[0].afterShares, 500);
assert.equal(directTransfer.scenarioState.shareTransferAnalysis.rows[1].afterShares, 500);

const continued = answerShareStructureQuery("company A then trade 500 units of company B's share for 1000 units of company D's share", directTransfer.scenarioState);
assert.ok(continued);
assert.match(continued.messageText, /Follow-up Applied/);
assert.equal(continued.scenarioState.shareTransferAnalysis.rows.find(row => row.company === 'Company B').afterShares, 0);
assert.equal(continued.scenarioState.shareTransferAnalysis.rows.find(row => row.company === 'Company D').afterShares, 1000);

// Finding 10: Non-100% Company C ownership denominator & dynamic prose interpolation
const nonFixture = answerShareStructureQuery("company A holds 40%, 400 units of company B's share; company A holds 50%, 200 units of company C's share; company A trade 40 units of company C's share for 75 units of company B's share for a total of 49% control company B");
assert.ok(nonFixture);
const rowB = nonFixture.scenarioState.shareTransferAnalysis.rows.find(row => row.company === 'Company B');
const rowC = nonFixture.scenarioState.shareTransferAnalysis.rows.find(row => row.company === 'Company C');
assert.equal(rowB.afterShares, 475);
assert.ok(Math.abs(rowB.afterPercent - 47.5) < 0.01, `Expected 47.50% for Company B, got ${rowB.afterPercent}`);
assert.equal(rowC.afterShares, 160);
assert.ok(Math.abs(rowC.afterPercent - 40.0) < 0.01, `Expected 40.00% for Company C (160/400), got ${rowC.afterPercent}`);
assert.match(nonFixture.messageText, /400 ÷ 40%/);
assert.match(nonFixture.messageText, /40% = 400 units/);
assert.match(nonFixture.messageText, /475 units/);
assert.match(nonFixture.messageText, /160 shares \(40\.00%\)/);
assert.equal(nonFixture.messageText.includes('500 ÷ 49%'), false, 'Must not hardcode 500 ÷ 49%');
assert.equal(nonFixture.messageText.includes('800 units'), false, 'Must not hardcode 800 units');
assert.equal(nonFixture.scenarioState.shareTransferAnalysis.notes.some(n => n.includes('Stated 49% control conflicts')), true);
assert.equal(nonFixture.scenarioState.shareTransferAnalysis.notes.some(n => n.includes('Stated 75%')), false);
const reconciledExchange = answerShareStructureQuery(nonFixture.scenarioState.rawQuery.replace('49% control', '47.5% control'));
assert.ok(reconciledExchange?.scenarioState.isComplete);

// R3-F11a: Follow-up trade recomputes afterPercent from established total issued shares instead of reusing stale percentages
const nonFixtureFollowUp = answerShareStructureQuery(
  "company A then trade 50 units of company C's share for 25 units of company B's share",
  reconciledExchange.scenarioState
);
assert.ok(nonFixtureFollowUp);
assert.match(nonFixtureFollowUp.messageText, /Follow-up Applied/);
const followRowB = nonFixtureFollowUp.scenarioState.shareTransferAnalysis.rows.find(row => row.company === 'Company B');
const followRowC = nonFixtureFollowUp.scenarioState.shareTransferAnalysis.rows.find(row => row.company === 'Company C');
assert.equal(followRowB.afterShares, 500);
assert.ok(Math.abs(followRowB.afterPercent - 50.0) < 0.01, `Expected 50.00% for Company B (500/1000), got ${followRowB.afterPercent}`);
assert.equal(followRowC.afterShares, 110);
assert.ok(Math.abs(followRowC.afterPercent - 27.5) < 0.01, `Expected 27.50% for Company C (110/400), got ${followRowC.afterPercent}`);
assert.equal(
  nonFixtureFollowUp.scenarioState.shareTransferAnalysis.notes.some(n => n.includes('Company C 27.50%') && n.includes('Company B 50.00%')),
  true,
  'R3-F11a: follow-up notes must report updated percentages 27.50% and 50.00%'
);

// R3-F11b: Cross-holder mismatch (Company A holds B, Company D holds C, Company A trades C for B) must fail closed
const crossHolder = answerShareStructureQuery(
  "company A holds 40%, 400 units of company B's share; company D holds 50%, 200 units of company C's share; company A trade 40 units of company C's share for 75 units of company B's share"
);
assert.ok(crossHolder);
assert.equal(crossHolder.scenarioState.isComplete, false, 'R3-F11b: cross-holder share trade must not complete');
assert.equal(crossHolder.scenarioState.missingFields.some(f => f.fieldKey === 'shareholderIdentity'), true);
const crossRowB = crossHolder.scenarioState.shareTransferAnalysis.rows.find(r => r.company === 'Company B');
const crossRowC = crossHolder.scenarioState.shareTransferAnalysis.rows.find(r => r.company === 'Company C');
assert.equal(crossRowB.holder, 'Company A');
assert.equal(crossRowB.afterShares, 400, 'R3-F11b: Company A B-shares must remain unmutated at 400');
assert.equal(crossRowC.holder, 'Company D', 'R3-F11b: Company C shares must remain attributed to Company D, not reassigned to Company A');
assert.equal(crossRowC.afterShares, 200, 'R3-F11b: Company D C-shares must remain unmutated at 200');
assert.match(crossHolder.messageText, /Company A/);
assert.match(crossHolder.messageText, /Company D/);

// R4-F11a: Initial exchange pushing Company B ownership above 100% (1,150 / 1,000 = 115%) must fail closed
const over100Initial = answerShareStructureQuery(
  "company A holds 40%, 400 units of company B's share; company A holds 50%, 200 units of company C's share; company A trade 40 units of company C's share for 750 units of company B's share"
);
assert.ok(over100Initial);
assert.equal(over100Initial.scenarioState.isComplete, false, 'R4-F11a: >100% initial share exchange must fail closed');
assert.equal(over100Initial.scenarioState.missingFields.some(f => f.fieldKey === 'issuedShares'), true);
assert.equal(
  over100Initial.scenarioState.shareTransferAnalysis.rows.find(r => r.company === 'Company B').afterShares,
  400,
  'R4-F11a: must not apply >100% acquisition leg without new-issuance confirmation'
);

// R4-F11b: Follow-up acquisition pushing Company B ownership above 100% (1,475 / 1,000 = 147.5%) must fail closed
const over100FollowUp = answerShareStructureQuery(
  "company A then trade 50 units of company C's share for 1000 units of company B's share",
  reconciledExchange.scenarioState
);
assert.ok(over100FollowUp);
assert.equal(over100FollowUp.scenarioState.isComplete, false, 'R4-F11b: >100% follow-up share acquisition must fail closed');
assert.equal(over100FollowUp.scenarioState.missingFields.some(f => f.fieldKey === 'issuedShares'), true);
assert.equal(
  over100FollowUp.scenarioState.shareTransferAnalysis.rows.find(r => r.company === 'Company B').afterShares,
  475,
  'R4-F11b: must preserve prior 475 Company B shares when follow-up exceeds 100%'
);

// R5-F11a: Impossible starting source percentage (120% of C) must fail closed instead of reporting 117.5% complete
const impossible120Source = answerShareStructureQuery(
  "company A holds 40%, 400 units of company B's share; company A holds 120%, 240 units of company C's share; company A trade 5 units of company C's share for 75 units of company B's share"
);
assert.ok(impossible120Source);
assert.equal(impossible120Source.scenarioState.isComplete, false, 'R5-F11a: 120% starting holding must fail closed');
assert.equal(impossible120Source.scenarioState.missingFields.some(f => f.fieldKey === 'ownershipPercentage'), true);

// R5-F11b: Initial positive holding at 0% must fail closed instead of dividing by zero
const impossibleZeroPct = answerShareStructureQuery(
  "company A holds 40%, 400 units of company B's share; company A holds 0%, 200 units of company C's share; company A trade 40 units of company C's share for 75 units of company B's share"
);
assert.ok(impossibleZeroPct);
assert.equal(impossibleZeroPct.scenarioState.isComplete, false, 'R5-F11b: 0% starting holding with positive units must fail closed');
assert.equal(impossibleZeroPct.scenarioState.missingFields.some(f => f.fieldKey === 'ownershipPercentage'), true);

// R5-F11c: Follow-up ceiling honors established issuer total from another holder's row
const crossHolderIssuerState = {
  ...reconciledExchange.scenarioState,
  shareTransferAnalysis: {
    eventSummary: 'Multi-holder group structure',
    rows: [
      { company: 'Company B', holder: 'Company A', beforeShares: 400, afterShares: 400, beforePercent: 40, afterPercent: 40 },
      { company: 'Company C', holder: 'Company A', beforeShares: 200, afterShares: 200, beforePercent: 50, afterPercent: 50 },
      { company: 'Company D', holder: 'Company E', beforeShares: 500, afterShares: 500, beforePercent: 50, afterPercent: 50 }
    ],
    notes: []
  }
};
const crossIssuerOver100 = answerShareStructureQuery(
  "company A then trade 50 units of company C's share for 600 units of company D's share",
  crossHolderIssuerState
);
assert.ok(crossIssuerOver100);
assert.equal(crossIssuerOver100.scenarioState.isComplete, false, 'R5-F11c: cross-holder issuer ceiling (500 + 600 > 1,000) must fail closed');
assert.equal(crossIssuerOver100.scenarioState.missingFields.some(f => f.fieldKey === 'issuedShares'), true);

// R6-F11a: Contradictory implied denominators for the same issuer (Company B: 40%=400 => 1,000 vs 50%=200 => 400) must fail closed
const inconsistentIssuerInitial = answerShareStructureQuery(
  "Company A holds 40%, 400 units of Company B's shares; Company A holds 50%, 200 units of Company B's shares; Company A trade 40 units of Company B's shares for 75 units of Company B's shares."
);
assert.ok(inconsistentIssuerInitial);
assert.equal(inconsistentIssuerInitial.scenarioState.isComplete, false, 'R6-F11a: contradictory issuer totals must fail closed');
assert.equal(inconsistentIssuerInitial.scenarioState.missingFields.some(f => f.fieldKey === 'issuedShares'), true);

// R6-F11b: Follow-up trade against prior rows with conflicting issuer denominators must also fail closed
const conflictingIssuerFollowUpState = {
  ...reconciledExchange.scenarioState,
  shareTransferAnalysis: {
    eventSummary: 'Conflicting issuer totals',
    rows: [
      { company: 'Company B', holder: 'Company A', beforeShares: 400, afterShares: 400, beforePercent: 40, afterPercent: 40 },
      { company: 'Company B', holder: 'Company D', beforeShares: 200, afterShares: 200, beforePercent: 50, afterPercent: 50 },
      { company: 'Company C', holder: 'Company A', beforeShares: 200, afterShares: 200, beforePercent: 50, afterPercent: 50 }
    ],
    notes: []
  }
};
const conflictingFollowUpRes = answerShareStructureQuery(
  "Company A then trade 20 units of Company C's shares for 50 units of Company B's shares",
  conflictingIssuerFollowUpState
);
assert.ok(conflictingFollowUpRes);
assert.equal(conflictingFollowUpRes.scenarioState.isComplete, false, 'R6-F11b: follow-up against conflicting issuer totals must fail closed');
assert.equal(conflictingFollowUpRes.scenarioState.missingFields.some(f => f.fieldKey === 'issuedShares'), true);

// R7-F11: Follow-up trade after an exchange that failed due to invalid 150% starting holding must fail closed without mutating holdings
const failed150Initial = answerShareStructureQuery(
  "Company A holds 40%, 400 units of Company B's shares; Company A holds 150%, 200 units of Company C's shares; Company A trade 40 units of Company C's shares for 75 units of Company B's shares."
);
assert.ok(failed150Initial);
assert.equal(failed150Initial.scenarioState.isComplete, false, 'R7-F11: initial 150% exchange must fail closed');
const followUpAfter150 = answerShareStructureQuery(
  "Company A then trade 50 units of Company B's shares for 25 units of Company C's shares.",
  failed150Initial.scenarioState
);
assert.ok(followUpAfter150);
assert.equal(followUpAfter150.scenarioState.isComplete, false, 'R7-F11: follow-up after unresolved 150% issuer total must fail closed');
assert.equal(followUpAfter150.scenarioState.shareTransferAnalysis?.rows?.find(r => r.company === 'Company B')?.afterShares, 400, 'R7-F11: Company B holdings must remain unmutated');
assert.equal(followUpAfter150.scenarioState.shareTransferAnalysis?.rows?.find(r => r.company === 'Company C')?.afterShares, 200, 'R7-F11: Company C holdings must remain unmutated');

const validFollowUp = "Company A then trade 50 units of Company C's shares for 25 units of Company B's shares.";
const retriedTrade = answerShareStructureQuery(validFollowUp, over100FollowUp.scenarioState);
assert.ok(retriedTrade);
assert.equal(retriedTrade.scenarioState.isComplete, true);
assert.deepEqual(retriedTrade.scenarioState.missingFields, []);
assert.deepEqual(retriedTrade.scenarioState.shareTransferAnalysis.rows.map(row => row.afterShares), [500, 110]);

const projectedTrade = answerShareStructureQuery(
  "What if Company A trades 50 units of Company C's shares for 25 units of Company B's shares?",
  reconciledExchange.scenarioState
);
assert.ok(projectedTrade);
assert.match(projectedTrade.messageText, /110 Company C shares and 500 Company B shares/);
assert.equal(projectedTrade.scenarioState, reconciledExchange.scenarioState);
const postedTrade = answerShareStructureQuery(validFollowUp, projectedTrade.scenarioState);
assert.deepEqual(postedTrade.scenarioState.shareTransferAnalysis.rows.map(row => row.afterShares), [500, 110]);

const restatedTrade = answerShareStructureQuery(
  "Company A holds 60%, 600 units of Company B's shares; Company A holds 75%, 300 units of Company C's shares; Company A trade 40 units of Company C's shares for 75 units of Company B's shares.",
  failed150Initial.scenarioState
);
assert.ok(restatedTrade);
assert.equal(restatedTrade.scenarioState.isComplete, true);
assert.deepEqual(restatedTrade.scenarioState.shareTransferAnalysis.rows.map(row => row.afterShares), [675, 260]);

assert.equal(nonFixture.scenarioState.isComplete, false);
assert.equal(nonFixture.scenarioState.missingFields[0]?.fieldKey, 'targetControlPercent');
for (const prior of [nonFixture.scenarioState, { ...nonFixture.scenarioState, missingFields: [] }]) {
  const before = structuredClone(prior.shareTransferAnalysis.rows);
  const blockedTrade = await processAccountingQuery(validFollowUp, prior, 'SFRS_I', undefined, undefined, [],
    { journal: false, statutory: false, shareStructure: true });
  assert.equal(blockedTrade.scenarioState.isComplete, false);
  assert.deepEqual(blockedTrade.scenarioState.shareTransferAnalysis.rows, before);
  assert.match(blockedTrade.messageText, /requested control percentage disagree/);
}

console.log('PASS | Share-structure query calculates holdings and flags contradictory control percentage');
