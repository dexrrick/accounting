import assert from 'node:assert/strict';
import { parseAccountingQuery } from '../../src/engine/scenarioParser.ts';
import { processAccountingQuery } from '../../src/services/geminiService.ts';
import { validateSemanticQuestionInterpretation } from '../../src/services/semanticQuestionUnderstanding.ts';
import { getDisplayableUncommittedJournalGroups, updateCommittedJournalScenario } from '../../src/services/committedJournal.ts';
import { FREE_PROVIDER_OPTIONS } from '../../src/types/provider.ts';

const provider = {
  activeProvider: 'openai',
  openai: { apiKey: 'test-openai-key-123456', model: 'gpt-test' },
  azure: {},
  gemini: {}
};

const cases = [
  {
    question: 'An owner transfers SGD 20,000 from a personal bank account into the business bank account to start operations—what is the double entry to record this capital injection?',
    amount: 20000,
    debit: 'Cash at Bank',
    credit: 'Owner Contributions'
  },
  {
    question: 'A business buys SGD 3,500 of inventory from a supplier on 30-day credit terms—which accounts should be debited and credited?',
    amount: 3500,
    debit: 'Inventory',
    credit: 'Trade Payables'
  },
  {
    question: 'A customer buys goods for SGD 850 and pays immediately via PayNow into the business bank account—how should you record this cash sale?',
    amount: 850,
    debit: 'Cash at Bank',
    credit: 'Revenue'
  },
  {
    question: 'A business provides consulting services worth SGD 2,400 to a client and issues an invoice payable next month—what journal entry records this credit sale?',
    amount: 2400,
    debit: 'Trade Receivables',
    credit: 'Revenue'
  },
  {
    question: 'A business pays its monthly office rent of SGD 1,800 by bank transfer—what is the required double entry?',
    amount: 1800,
    debit: 'Rent Expense',
    credit: 'Cash at Bank'
  },
  {
    question: 'We transferred SGD 375 from our current account to our savings account. How do the bank balances change?',
    amount: 375,
    debit: 'Savings Account',
    credit: 'Current Account',
    journalOutput: false
  }
];

const novelProposalCases = [
  {
    question: "Our landlord collected SGD 1,800 this morning for this month's office rent through bank transfer.",
    amount: 1800,
    explicitAmount: 1800,
    amountEvidence: true,
    expected: 'proposal',
    population: 'COMPANY',
    useRequiredAccounts: true,
    debit: 'Rent Expense',
    debitCategory: 'EXPENSE',
    credit: 'Cash at Bank',
    creditCategory: 'ASSET',
    proposal: true
  },
  {
    question: 'Our landlord collected the office rent we remitted 28/11/2026 through bank transfer.',
    amount: 28,
    amountEvidence: false,
    expected: 'missing-amount',
    population: 'COMPANY',
    debit: 'Rent Expense',
    debitCategory: 'EXPENSE',
    credit: 'Cash at Bank',
    creditCategory: 'ASSET',
    proposal: true
  },
  {
    question: 'Our landlord collected the office rent we remitted SGD 1,750 through bank transfer.',
    amount: 1900,
    explicitAmount: 1750,
    amountEvidence: true,
    expected: 'amount-mismatch',
    population: 'COMPANY',
    debit: 'Rent Expense',
    debitCategory: 'EXPENSE',
    credit: 'Cash at Bank',
    creditCategory: 'ASSET',
    proposal: true
  }
];

function journalPayload(testCase) {
  if (testCase.useRequiredAccounts) {
    return {
      transactionNature: 'Monthly office rent payment',
      treatment: 'Recognize the monthly office rent and bank payment.',
      requiredAccounts: [
        { accountName: testCase.debit, category: testCase.debitCategory, debitCredit: 'DEBIT' },
        { accountName: testCase.credit, category: testCase.creditCategory, debitCredit: 'CREDIT' }
      ]
    };
  }
  return {
    directAnswer: `Prepare the ${testCase.amount} SGD journal using ${testCase.debit} and ${testCase.credit}.`,
    accountingTreatmentSummary: 'The transaction is recorded through the stated debit and credit accounts.',
    transactionTitle: 'Transaction journal',
    directGroups: [{
      id: 'scripted-provider-journal',
      eventDate: '28/11/2026',
      title: 'Transaction journal',
      summary: `Transaction journal — SGD ${testCase.amount.toFixed(2)}`,
      lines: [
        { id: 'scripted-debit', accountName: testCase.debit, category: testCase.debitCategory || (testCase.debit === 'Rent Expense' ? 'EXPENSE' : 'ASSET'), debit: testCase.amount, credit: 0 },
        { id: 'scripted-credit', accountName: testCase.credit, category: testCase.creditCategory || (testCase.credit === 'Revenue' ? 'REVENUE' : testCase.credit === 'Trade Payables' ? 'LIABILITY' : 'EQUITY'), debit: 0, credit: testCase.amount }
      ],
      rationalePoints: []
    }]
  };
}

function semanticQuestionPayload(testCase) {
  const population = testCase.population || 'UNKNOWN';
  return {
    schemaVersion: 2,
    jurisdiction: ['Singapore'],
    authorityCandidates: ['ACCOUNTING_STANDARDS'],
    contextualAuthorities: [],
    domain: 'ACCOUNTING',
    population,
    primarySubject: testCase.proposal ? 'rent payment journal' : 'transaction journal',
    concepts: [{ concept: testCase.proposal ? 'journal entry' : 'double-entry accounting', role: 'PRIMARY' }],
    requestedOperation: 'PREPARE_JOURNAL',
    factsExplicitlyProvided: testCase.amountEvidence === false ? [] : [`SGD ${testCase.explicitAmount ?? testCase.amount}`],
    confidence: 0.95,
    issues: [{
      subject: testCase.proposal ? 'rent payment journal' : 'transaction journal',
      population,
      domain: 'ACCOUNTING',
      governingAuthorities: ['ACCOUNTING_STANDARDS'],
      contextualAuthorities: [],
      operation: 'PREPARE_JOURNAL',
      mappedTopicIds: [],
      evidenceRequirement: 'CASE_FACTS',
      confidence: 0.95
    }]
  };
}

function transactionFactsPayload(testCase) {
  return {
    reportingEntity: testCase.proposal ? { type: 'company' } : { type: 'other', description: 'Business' },
    ...(testCase.proposal ? { counterparty: { role: 'supplier', description: 'landlord' }, transactionType: 'expense_payment', subject: 'office rent' } : {}),
    currency: testCase.amountEvidence === false
      ? { value: null, source: 'unknown', confidence: 0 }
      : { value: 'SGD', source: 'explicit', confidence: 1 },
    ...(testCase.amountEvidence === false ? {} : { amount: testCase.explicitAmount ?? testCase.amount }),
    ownershipContext: 'not_applicable',
    paymentStatus: 'paid',
    factsMissing: testCase.amountEvidence === false ? ['Currency is not specified', 'Transaction amount is unspecified'] : [],
    assumptions: [],
    confidence: 0.95
  };
}

const originalFetch = globalThis.fetch;
const providerRequests = [];
const freeProviderEndpoints = new Set(Object.values(FREE_PROVIDER_OPTIONS).map(option => `${option.baseUrl}/chat/completions`));
const providerDestinations = [];
globalThis.fetch = async (input, init) => {
  const url = String(input);
  const request = init?.body ? JSON.parse(init.body) : {};
  if (!url.includes('api.openai.com') && !freeProviderEndpoints.has(url)) return new Response('', { status: 404 });

  const prompt = request.messages?.at(-1)?.content || '';
  providerRequests.push(prompt);
  providerDestinations.push(url);
  const testCase = [...cases, ...novelProposalCases].reverse().find(candidate => prompt.includes(candidate.question));
  let answer;
  if (prompt.includes('Interpret this question:')) {
    answer = testCase
      ? semanticQuestionPayload(testCase)
      : { schemaVersion: 2, jurisdiction: ['Singapore'], authorityCandidates: ['IRAS'], contextualAuthorities: [], domain: 'IRAS_GST', population: 'COMPANY', primarySubject: 'GST applicability', concepts: [{ concept: 'GST applicability', role: 'PRIMARY' }], requestedOperation: 'DETERMINE_TREATMENT', factsExplicitlyProvided: [], confidence: 0.95, issues: [{ subject: 'GST applicability', population: 'COMPANY', domain: 'IRAS_GST', governingAuthorities: ['IRAS'], contextualAuthorities: [], operation: 'DETERMINE_TREATMENT', mappedTopicIds: [], evidenceRequirement: 'AUTHORITATIVE_SOURCE_AND_CASE_FACTS', confidence: 0.95 }] };
  } else if (prompt.includes('Analyze the following commercial query and extract structured economic facts:')) {
    answer = testCase ? transactionFactsPayload(testCase) : {
      reportingEntity: { type: 'company' },
      currency: { value: 'SGD', source: 'explicit', confidence: 1 },
      subject: 'GST applicability',
      ownershipContext: 'not_applicable',
      factsMissing: [], assumptions: [], confidence: 0.95
    };
  } else if (request.messages?.[0]?.content?.includes('EVIDENCE_GROUNDED_SYNTHESIS')) {
    answer = { claims: [] };
  } else if (testCase) {
    answer = journalPayload(testCase);
  } else {
    answer = { directAnswer: 'GST treatment depends on the applicable facts.' };
  }

  return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  });
};

assert.ok(validateSemanticQuestionInterpretation(semanticQuestionPayload(cases[0]), cases[0].question),
  'the scripted provider interpretation satisfies the configured question-understanding contract');

try {
  let history = [];
  let currentScenario = null;
  for (const testCase of cases) {
    let groundedContext;
    const response = await processAccountingQuery(
      testCase.question,
      currentScenario,
      'SFRS_I',
      provider,
      undefined,
      history,
      { journal: testCase.journalOutput !== false, statutory: false },
      { onGroundedContext: context => {
        if (!groundedContext || context.questionUnderstanding?.interpretation) groundedContext = context;
      } }
    );

    if (groundedContext?.questionUnderstanding?.interpretation) assert.equal(groundedContext.questionUnderstanding.interpretation.requestedOperation, 'PREPARE_JOURNAL', testCase.question);
    assert.notEqual(response.advisoryFailureStatus, 'OTHER', testCase.question);
    assert.doesNotMatch(response.messageText, /Statutory evidence unresolved/i, testCase.question);

    const group = response.scenarioState.directGroups?.[0];
    assert.ok(group, `a journal is available for the current request: ${testCase.question}`);
    assert.equal(group.authorityStatus, 'DETERMINISTIC', `the accounting engine owns the journal: ${testCase.question}`);
    assert.deepEqual(group.lines.map(line => [line.accountName, line.debit, line.credit]), [
      [testCase.debit, testCase.amount, 0],
      [testCase.credit, 0, testCase.amount]
    ], testCase.question);
    assert.equal(group.totalDebit, testCase.amount, testCase.question);
    assert.equal(group.totalCredit, testCase.amount, testCase.question);
    assert.equal(group.isBalanced, true, testCase.question);
    assert.equal(response.scenarioState.rawQuery, testCase.question,
      'the result remains bound to the current prompt after earlier turns');

    currentScenario = response.scenarioState;
    const userIndex = history.length;
    history = [...history,
      { id: `user-${userIndex}`, sender: 'user', timestamp: '', text: testCase.question },
      { id: `assistant-${userIndex}`, sender: 'assistant', timestamp: '', text: response.messageText, fullText: response.messageText }
    ];
  }

  const orderedNovelCases = [
    ...novelProposalCases.filter(testCase => testCase.expected === 'proposal'),
    ...novelProposalCases.filter(testCase => testCase.expected === 'amount-mismatch'),
    ...novelProposalCases.filter(testCase => testCase.expected === 'missing-amount')
  ];
  for (const testCase of orderedNovelCases) {
    const offlineParse = await parseAccountingQuery(testCase.question, null);
    assert.equal(offlineParse.scenarioType, 'UNRECOGNIZED',
      'the paraphrase must reach the general AI proposal path rather than a deterministic template');
    const response = await processAccountingQuery(
      testCase.question,
      null,
      'SFRS_I',
      provider,
      undefined,
      [],
      { journal: true, statutory: false }
    );
    assert.ok(providerRequests.some(prompt => prompt.includes(testCase.question)),
      `the configured provider receives the original free-form question: ${testCase.question}`);
    const groups = response.scenarioState.directGroups || [];
    if (testCase.expected === 'proposal') {
      assert.equal(groups.length, 1, 'the unfamiliar transaction reaches the configured-provider proposal path');
      assert.equal(response.scenarioState.queryIntent, 'TRANSACTION',
        'a pure journal request remains classified as transactional accounting');
      assert.equal(groups[0].authorityStatus, 'AI_PROPOSED',
        'the model-created journal remains explicitly unconfirmed');
      assert.deepEqual(groups[0].lines.map(line => [line.accountName, line.debit, line.credit]), [
        ['Rent Expense', 1800, 0],
        ['Cash at Bank', 0, 1800]
      ], 'a valid free-form proposal preserves the provider accounts and stated amount');
      assert.equal(groups[0].totalDebit, 1800);
      assert.equal(groups[0].totalCredit, 1800);
      assert.equal(groups[0].isBalanced, true);
      assert.deepEqual(getDisplayableUncommittedJournalGroups(response.scenarioState, 'SFRS_I'), groups,
        'the validated free-form journal is eligible for display as an uncommitted proposal');
      assert.equal(updateCommittedJournalScenario(null, response.scenarioState, 'SFRS_I'), null,
        'an AI-proposed free-form journal never becomes a committed journal');
    } else {
      assert.deepEqual(groups, [],
        testCase.expected === 'missing-amount'
          ? 'a date-only amount prefix does not authorize a provider-invented journal amount'
          : 'a provider journal whose amount differs from the stated amount is rejected');
      assert.match(response.messageText, /amount|detail|confirm/i,
        'the rejected free-form proposal asks the user to clarify its monetary amount');
      assert.ok(response.scenarioState.missingFields?.some(field => field.fieldKey === 'amount'),
        'the missing amount is preserved as a clarification rather than assumed');
    }
  }

  for (const [id, preset] of Object.entries(FREE_PROVIDER_OPTIONS)) {
    const start = providerRequests.length;
    const { question } = novelProposalCases[0];
    const response = await processAccountingQuery(
      question, null, 'SFRS_I', { ...provider, activeProvider: id, freeProviderKeys: { [id]: 'synthetic-offline-key' } },
      undefined, [], { journal: true, statutory: false }
    );
    const prompts = providerRequests.slice(start);
    assert.ok(prompts.some(prompt => prompt.includes('Interpret this question:')), id);
    assert.ok(prompts.some(prompt => prompt.includes('extract structured economic facts:')), id);
    assert.ok(prompts.some(prompt => prompt.includes('[USER QUERY / FOLLOW-UP]')), id);
    assert.ok(providerDestinations.slice(start).every(url => url === `${preset.baseUrl}/chat/completions`), id);
    const [group] = getDisplayableUncommittedJournalGroups(response.scenarioState, 'SFRS_I');
    assert.deepEqual(group.lines.map(line => [line.accountName, line.debit, line.credit]),
      [['Rent Expense', 1800, 0], ['Cash at Bank', 0, 1800]], id);
    assert.equal(group.authorityStatus, 'AI_PROPOSED', id);
    assert.equal(updateCommittedJournalScenario(null, response.scenarioState, 'SFRS_I'), null, id);
  }

  const statutoryQuestion = 'Does this Singapore business need to register for GST based on its current taxable turnover?';
  const statutoryResponse = await processAccountingQuery(
    statutoryQuestion, null, 'SFRS_I', provider, undefined, [], { journal: false, statutory: true }
  );
  assert.ok(/unresolved|could not be verified|evidence/i.test(statutoryResponse.messageText),
    'a statutory treatment question remains fail-closed when no verified official evidence is admitted');
  assert.deepEqual(statutoryResponse.scenarioState.directGroups, [],
    'a statutory-only question cannot acquire a journal from the provider response');
  assert.ok(providerRequests.length > 0, 'the configured provider path is exercised by the regression');
  for (const testCase of cases) {
    assert.ok(providerRequests.some(prompt => prompt.includes(testCase.question)),
      `the configured provider receives the original question: ${testCase.question}`);
  }
} finally {
  globalThis.fetch = originalFetch;
}

console.log('Configured-provider journal independence and statutory fail-closed regressions passed.');
