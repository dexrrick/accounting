import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { JournalTable } from '../../src/components/JournalTable.tsx';
import { parseAccountingQuery } from '../../src/engine/scenarioParser.ts';
import { processAccountingQuery } from '../../src/services/geminiService.ts';
import { getDisplayableUncommittedJournalGroups, updateCommittedJournalScenario } from '../../src/services/committedJournal.ts';
import { extractAccountingContext } from '../../src/services/conversationAccountingState.ts';
import { defaultTransactionUnderstandingService, validateAndNormalizeUnderstanding } from '../../src/services/transactionUnderstandingService.ts';
import { createChatPreview, extractOfficialAnswerLinks } from '../../src/utils/chatPresentation.ts';
import { InputHandlerPanel } from '../../src/components/InputHandlerPanel.tsx';
import { ComplianceRationale } from '../../src/components/ComplianceRationale.tsx';

const initialQuery = 'currently the company has one singaporean employees earning 60k a month he is 60 years old for September 2026 show me the relevant double entries';
const resignationQuery = 'what if the employee resigned on 15/10/2026 what will be his pro-rated payroll and CPF';
const initial = await parseAccountingQuery(initialQuery);
assert.equal(initial.scenarioType, 'PAYROLL_CPF_SALARY');
assert.equal(initial.amount, 60000);

const understanding = defaultTransactionUnderstandingService.understandTransactionSync(
  resignationQuery, 'SGD', 'SG', extractAccountingContext(initial)
);
assert.notEqual(understanding.followUpAnalysis?.eventType, 'settlement',
  'payroll is not a payment action');
const invalidAiRoute = validateAndNormalizeUnderstanding({
  ...understanding,
  followUpAnalysis: { eventType: 'settlement', isFollowUp: true, isHypothetical: true }
}, 'SG', 'ai', extractAccountingContext(initial), resignationQuery);
assert.equal(invalidAiRoute.isValid, false, 'an AI settlement label requires payment evidence in the query');

const followUp = await processAccountingQuery(resignationQuery, initial, 'SFRS_I');
const state = followUp.scenarioState;
assert.equal(state.scenarioType, 'PAYROLL_CPF_SALARY');
assert.equal(state.amount, 30000);
assert.equal(state.isHypothetical, true);
assert.equal(state.committedDirectGroups?.length, 1);
assert.equal(state.projectedGroups?.length, 1);
assert.equal(state.projectedGroups?.[0]?.isBalanced, true);
assert.equal(state.directGroups?.length, 2);
assert.equal(state.committedDirectGroups?.[0]?.totalDebit, initial.directGroups?.[0]?.totalDebit,
  'original payroll journal remains unchanged');
const committedJournal = updateCommittedJournalScenario(null, initial, 'SFRS_I');
assert.ok(committedJournal, 'the completed payroll produces a committed journal snapshot');
const journalAfterProjection = updateCommittedJournalScenario(committedJournal, state, 'SFRS_I');
assert.equal(journalAfterProjection?.amount, initial.amount,
  'a what-if result cannot replace actual payroll facts in the committed snapshot');
assert.deepEqual(journalAfterProjection?.directGroups, committedJournal.directGroups,
  'a what-if result cannot replace the committed journal lines');
assert.equal(journalAfterProjection?.directGroups?.some(group => group.isHypothetical), false,
  'the committed journal contains actual groups only');
const projectedJournalMarkup = renderToStaticMarkup(React.createElement(JournalTable, {
  groups: state.directGroups || [], standard: 'SFRS_I', functionalCurrency: state.functionalCurrency
}));
assert.match(projectedJournalMarkup, /Hypothetical projection/,
  'the current what-if journal visibly identifies its projected group as hypothetical');

const missingDate = await processAccountingQuery(
  'what if the employee resigned; can you calculate prorated payroll and CPF?', initial, 'SFRS_I'
);
assert.equal(missingDate.scenarioState.missingFields?.[0]?.fieldKey, 'resignationDate');
assert.equal(missingDate.scenarioState.directGroups?.length, 0);
const resumed = await processAccountingQuery('15/10/2026', missingDate.scenarioState, 'SFRS_I');
assert.equal(resumed.scenarioState.amount, 30000);
assert.equal(resumed.scenarioState.projectedGroups?.length, 1);
assert.equal(resumed.scenarioState.committedDirectGroups?.length, 1);

const invalidDate = await processAccountingQuery(
  'what if the employee resigned on 31/02/2026; calculate prorated payroll', initial, 'SFRS_I'
);
assert.equal(invalidDate.scenarioState.missingFields?.[0]?.fieldKey, 'resignationDate');
assert.equal(invalidDate.scenarioState.committedDirectGroups?.length, 1);
const correctedDate = await processAccountingQuery('15/10/2026', invalidDate.scenarioState, 'SFRS_I');
assert.equal(correctedDate.scenarioState.amount, 30000);
assert.equal(correctedDate.scenarioState.committedDirectGroups?.length, 1);

const preview = createChatPreview(followUp.messageText, state);
assert.match(preview, /prorated gross salary/i);
assert.doesNotMatch(preview, /Official Statutory & Regulatory Verification Sources|Employment Act 1968 — Section 22/);
const incompleteWithBalancedJournal = {
  ...state,
  rawQuery: 'An incomplete non-IRAS accounting scenario',
  primaryDomain: 'GENERAL',
  queryIntent: 'TRANSACTION',
  isComplete: false,
  missingFields: [{ fieldKey: 'period', fieldName: 'Period', prompt: 'Which reporting period applies?', whyNeeded: 'Needed to determine the period.' }]
};
assert.match(createChatPreview('A balanced journal already exists.', incompleteWithBalancedJournal),
  /^I need one detail to continue: Which reporting period applies\?$/,
  'An incomplete non-IRAS answer asks for its missing fact before showing an existing balanced journal preview.');
const links = extractOfficialAnswerLinks(followUp.messageText);
assert.deepEqual(links, [], 'Payroll and CPF calculations remain local while their unverified statutory URLs stay unlinked.');
const citationsMarkup = renderToStaticMarkup(React.createElement(ComplianceRationale, {
  citations: [], advisories: [], standard: 'SFRS_I', officialAnswerLinks: links
}));
assert.match(citationsMarkup, /Singapore Statutes Online/,
  'The statutory panel remains available for navigation when an answer has no verified source links.');
assert.doesNotMatch(citationsMarkup, /Official links supplied with this answer|Employment Act 1968 — Section 22/,
  'The citations panel does not invent an answer-specific link when no URL has verified provenance.');

const factsMarkup = renderToStaticMarkup(React.createElement(InputHandlerPanel, {
  scenario: state, onResetToDefaults: () => {}
}));
assert.match(factsMarkup, /Show facts/);
assert.match(factsMarkup, /aria-expanded="false"/);
assert.doesNotMatch(factsMarkup, /Basic Monthly Salary/,
  'facts grid is hidden until the user expands it');

const rent = await parseAccountingQuery('Pay SGD 1,800 rent in cash');
const rentAssumption = {
  id: 'rent-premises-use', field: 'Property use', assumedValue: 'Business premises',
  basisOrRationale: 'The question identifies the payment as monthly office rent.', materiality: 'MEDIUM'
};
const conditionalRent = {
  ...rent,
  isComplete: false,
  missingFacts: undefined,
  assumptions: [rentAssumption],
  directGroups: rent.directGroups.map(group => ({
    ...group,
    authorityStatus: 'CONDITIONAL',
    lines: group.lines.map((line, index) => index === 0 ? { ...line, assumptionId: rentAssumption.id } : line)
  }))
};
assert.equal(getDisplayableUncommittedJournalGroups(conditionalRent, 'SFRS_I').length, 1,
  'a valid conditional journal without unresolved facts remains visible as a proposal');
const conditionalRentMarkup = renderToStaticMarkup(React.createElement(JournalTable, {
  groups: getDisplayableUncommittedJournalGroups(conditionalRent, 'SFRS_I'),
  standard: 'SFRS_I', functionalCurrency: 'SGD', assumptions: conditionalRent.assumptions
}));
assert.match(conditionalRentMarkup, /Property use/i);
assert.match(conditionalRentMarkup, /assumed Business premises/i,
  'the conditional journal panel states the assumption attached to its entry');
const rentWithUnresolvedFact = {
  ...conditionalRent,
  missingFacts: ['Reporting entity perspective is unspecified']
};
assert.deepEqual(getDisplayableUncommittedJournalGroups(rentWithUnresolvedFact, 'SFRS_I'), [],
  'a balanced conditional journal stays hidden while a material fact has no explicit assumption');
assert.match(createChatPreview('Rent entry prepared.', rentWithUnresolvedFact),
  /confirm these facts before showing a usable journal: Reporting entity perspective is unspecified/i,
  'the chat explains the material fact that blocks a usable journal');
const rentFactsMarkup = renderToStaticMarkup(React.createElement(InputHandlerPanel, {
  scenario: rentWithUnresolvedFact, onResetToDefaults: () => {}, defaultExpanded: true
}));
assert.match(rentFactsMarkup, /1 fact to confirm/,
  'an unresolved assembler fact is not shown with the Facts Synchronized badge');
assert.match(rentFactsMarkup, /Reporting entity perspective is unspecified/,
  'the expanded transaction panel states the fact to confirm');

const priorJournalMarkup = renderToStaticMarkup(React.createElement(JournalTable, {
  groups: rent.directGroups, standard: 'SFRS_I', functionalCurrency: 'SGD', previousJournal: true
}));
assert.match(priorJournalMarkup, /previously confirmed journal/i,
  'a retained journal from an earlier request is labeled as previous');

console.log('✓ conversational payroll routing, clarification, projection, compact chat, source retention, and collapsed facts passed');
