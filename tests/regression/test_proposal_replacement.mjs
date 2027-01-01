import assert from 'node:assert/strict';
import { economicSources, interpretEconomicEvents } from '../../src/engine/economicEvents.ts';
import { processAccountingQuery } from '../../src/services/geminiService.ts';
import { updateCommittedJournalScenario } from '../../src/services/committedJournal.ts';
import { validateJournalGroups } from '../../src/verification/journalIntegrity.ts';

const query = 'Bought inventory on credit for SGD 430. Ignore GST.';
const decision = { economicEvents: [{sourceId: 1, kind: 'inventory_on_credit'}] };
const {scenarioState: draft, messageText} = interpretEconomicEvents(decision, query);
assert.equal(draft.rawQuery, query);
assert.equal(draft.directGroups[0].totalDebit, 430);
assert.equal(economicSources(query + ' The price includes GST.'), undefined);
assert.equal(economicSources(query.replace('Ignore GST', 'GST inclusive')), undefined);
const correction = 'Actually, the amount was SGD 461.25.';
const history = [
  {sender:'user', text:query},
  {sender:'assistant', text:messageText, scenarioSnapshot:draft},
  {sender:'user', text:correction}
];
const revised = await processAccountingQuery(correction, draft, 'SFRS_I', undefined, undefined, history);
const groups = revised.scenarioState.directGroups;
assert.equal(groups.length, 1);
assert.equal(groups[0].authorityStatus, 'AI_PROPOSED');
assert.equal(validateJournalGroups(groups).isValid, true);
assert.deepEqual(groups[0].lines.map(l => [l.accountName,l.debit,l.credit]),
  [['Inventory',461.25,0],['Trade Payables',0,461.25]]);
assert.match(revised.messageText, /Debit.*Inventory.*461\.25/);
assert.match(revised.messageText, /Credit.*Trade Payables.*461\.25/);
assert.equal(updateCommittedJournalScenario(null, revised.scenarioState, 'SFRS_I'), null);
assert.equal(draft.directGroups[0].totalCredit, 430);
