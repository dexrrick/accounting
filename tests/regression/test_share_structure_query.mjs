import assert from 'node:assert/strict';
import { answerShareStructureQuery } from '../../src/engine/shareTransferQuery.ts';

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

console.log('PASS | Share-structure query calculates holdings and flags contradictory control percentage');
