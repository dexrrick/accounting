import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assembleDeterministicResponse } from '../../src/engine/responseAssembler.ts';
import { parseAccountingQuery } from '../../src/engine/scenarioParser.ts';
import { processAccountingQuery } from '../../src/services/geminiService.ts';
import { buildGroundedReasoningContext } from '../../src/services/groundingContextBuilder.ts';
import { interpretSemanticQuestion, validateSemanticQuestionInterpretation } from '../../src/services/semanticQuestionUnderstanding.ts';
import { getDisplayableUncommittedJournalGroups, updateCommittedJournalScenario } from '../../src/services/committedJournal.ts';
import { extractAccountingContext } from '../../src/services/conversationAccountingState.ts';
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

// Reconstruct the observable fields from Groq's live interpretation. The capture
// records the root operation and authorities, so use an unresolved issue here.
const unresolvedRentInterpretation = {
  ...semanticQuestionPayload(novelProposalCases[0]),
  authorityCandidates: [],
  domain: 'UNKNOWN',
  population: 'UNKNOWN',
  primarySubject: 'office rent payment',
  concepts: [{ concept: 'office rent', role: 'PRIMARY' }, { concept: 'rent payment', role: 'PRIMARY' }],
  requestedOperation: 'OTHER',
  issues: [{
    subject: 'office rent payment', population: 'UNKNOWN', domain: 'UNKNOWN', governingAuthorities: ['UNKNOWN'],
    contextualAuthorities: [], operation: 'OTHER', mappedTopicIds: [], evidenceRequirement: 'UNRESOLVED', confidence: 0.95
  }]
};

// Replies captured from the paced Groq run that gave an unsupported rent treatment.
const capturedRentQuestion = {
  "schemaVersion": 2,
  "jurisdiction": [
    "Singapore"
  ],
  "authorityCandidates": [
    "UNKNOWN"
  ],
  "contextualAuthorities": [],
  "domain": "UNKNOWN",
  "population": "UNKNOWN",
  "primarySubject": "office rent payment",
  "concepts": [
    {
      "concept": "office rent",
      "role": "PRIMARY"
    },
    {
      "concept": "rent payment",
      "role": "RELATED"
    }
  ],
  "requestedOperation": "OTHER",
  "factsExplicitlyProvided": [
    "Landlord collected SGD 1,800 for this month's office rent through bank transfer."
  ],
  "confidence": 0.9,
  "issues": []
};
const capturedRentTransaction = {
  "reportingEntity": {
    "type": "company",
    "description": "the company paying rent"
  },
  "counterparty": {
    "role": "supplier",
    "description": "landlord"
  },
  "transactionType": "rent_payment",
  "subject": "office rent",
  "instrument": "bank_transfer",
  "ownershipContext": "not_applicable",
  "paymentStatus": "paid",
  "amount": 1800,
  "currency": {
    "value": "SGD",
    "source": "explicit",
    "confidence": 1.0,
    "rationale": "explicitly stated"
  },
  "transactionDate": null,
  "jurisdiction": "SG",
  "factsMissing": [
    "Transaction date is unspecified"
  ],
  "assumptions": [],
  "confidence": 0.95,
  "measurementBasis": null,
  "isHypothetical": false,
  "followUpAnalysis": {
    "eventType": "new_transaction",
    "isFollowUp": false,
    "targetMeasurementBasis": null,
    "targetOutstandingAccount": null,
    "settlementAmount": null,
    "remainingReceivableOrPayable": null,
    "settlementAccount": null,
    "isHypothetical": false,
    "explanation": "Rent payment to landlord via bank transfer."
  }
};
const capturedRentAnswer = {
  "transactionNature": "Rent payment for office lease",
  "treatment": "Under SFRS(I) 16 Lease, rent expense is recognized on a straight‑line basis over the lease term. The payment is recorded as rent expense and reduces cash/bank.",
  "requiredAccounts": [
    {
      "accountName": "Rent Expense",
      "category": "EXPENSE",
      "debitCredit": "DEBIT",
      "rationale": "Expense incurred for the period"
    },
    {
      "accountName": "Cash/Bank",
      "category": "ASSET",
      "debitCredit": "CREDIT",
      "rationale": "Cash outflow for rent payment"
    }
  ],
  "bifurcateFx": false,
  "tradeDiscountHandling": "none",
  "missingFacts": [
    "Transaction date",
    "Lease classification (operating vs finance)"
  ],
  "assumptions": [],
  "citations": [
    {
      "standard": "SFRS(I) 16 Lease",
      "paragraph": "§16.2",
      "authority": "ASC",
      "officialSourceUrl": "https://www.sbrb.gov.sg/sgsfrs"
    }
  ]
};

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

function rentReplyInterpretation(operation = 'PREPARE_JOURNAL') {
  const accounting = semanticQuestionPayload(novelProposalCases[0]);
  if (operation === 'OTHER') {
    return { ...unresolvedRentInterpretation, factsExplicitlyProvided: [] };
  }
  return {
    ...accounting,
    requestedOperation: operation,
    factsExplicitlyProvided: [],
    issues: [{ ...accounting.issues[0], operation }]
  };
}

function mixedRentInterpretation({ authority, domain, subject }) {
  const accounting = rentReplyInterpretation();
  return {
    ...accounting,
    authorityCandidates: authority === 'UNKNOWN' ? ['ACCOUNTING_STANDARDS'] : ['ACCOUNTING_STANDARDS', authority],
    domain: 'UNKNOWN',
    primarySubject: 'rent payment and regulatory obligations on office closure',
    concepts: [...accounting.concepts, { concept: subject, role: 'PRIMARY' }],
    requestedOperation: 'OTHER',
    issues: [...accounting.issues, {
      subject,
      population: 'COMPANY',
      domain,
      governingAuthorities: [authority],
      contextualAuthorities: [],
      operation: 'DETERMINE_TREATMENT',
      mappedTopicIds: [],
      evidenceRequirement: authority === 'UNKNOWN' ? 'UNRESOLVED' : 'AUTHORITATIVE_SOURCE_AND_CASE_FACTS',
      confidence: 0.95
    }]
  };
}

function rentReplyTransaction(transactionType) {
  const { amount: _amount, instrument: _instrument, ...transaction } = capturedRentTransaction;
  return {
    ...transaction,
    transactionType,
    currency: { value: null, source: 'unknown', confidence: 0 },
    factsMissing: [],
    followUpAnalysis: { ...transaction.followUpAnalysis, eventType: 'other', isFollowUp: true }
  };
}

const resolvedRentReply = 'This payment is a direct rent expense.';
const phase3RentCapture = JSON.parse(readFileSync(new URL(
  '../../artifacts/phase3-batch1-20261205/rent-semantic-replies.json', import.meta.url
), 'utf8'))['1a'];
const originalFetch = globalThis.fetch;
const providerRequests = [];
const freeProviderEndpoints = new Set(Object.values(FREE_PROVIDER_OPTIONS).map(option => `${option.baseUrl}/chat/completions`));
const providerDestinations = [];
const unsupportedRentClaim = 'The company can claim GST input tax on this rent.';
const cpfEmployerQuestion = 'We are hiring a Singapore citizen employee on a contract of service. Who is responsible for paying CPF contributions, and what employee and pay details should payroll collect before calculating them? Do not calculate a contribution or create a journal.';
let rentResponse = 'standard';
let scriptedRent;
globalThis.fetch = async (input, init) => {
  const url = String(input);
  const request = init?.body ? JSON.parse(init.body) : {};
  if (!url.includes('api.openai.com') && !freeProviderEndpoints.has(url)) return new Response('', { status: 404 });

  const prompt = request.messages?.at(-1)?.content || '';
  providerRequests.push(prompt);
  providerDestinations.push(url);
  if (url.startsWith(FREE_PROVIDER_OPTIONS.groq.baseUrl) && prompt.includes(cpfEmployerQuestion)) {
    return Response.json({ error: { code: 'json_validate_failed' } }, { status: 400 });
  }
  const isResolvedRentReply = rentResponse === 'resolved';
  const testCase = isResolvedRentReply ? novelProposalCases[0] :
    [...cases, ...novelProposalCases].reverse().find(candidate => prompt.includes(candidate.question));
  const unresolvedGroqRent = testCase === novelProposalCases[0] && url.startsWith(FREE_PROVIDER_OPTIONS.groq.baseUrl);
  let answer;
  if (prompt.includes('Interpret this question:')) {
    answer = scriptedRent?.question ?? (isResolvedRentReply ? semanticQuestionPayload(testCase) : unresolvedGroqRent ? (rentResponse.startsWith('captured') ? capturedRentQuestion : unresolvedRentInterpretation) : testCase
      ? semanticQuestionPayload(testCase)
      : { schemaVersion: 2, jurisdiction: ['Singapore'], authorityCandidates: ['IRAS'], contextualAuthorities: [], domain: 'IRAS_GST', population: 'COMPANY', primarySubject: 'GST applicability', concepts: [{ concept: 'GST applicability', role: 'PRIMARY' }], requestedOperation: 'DETERMINE_TREATMENT', factsExplicitlyProvided: [], confidence: 0.95, issues: [{ subject: 'GST applicability', population: 'COMPANY', domain: 'IRAS_GST', governingAuthorities: ['IRAS'], contextualAuthorities: [], operation: 'DETERMINE_TREATMENT', mappedTopicIds: [], evidenceRequirement: 'AUTHORITATIVE_SOURCE_AND_CASE_FACTS', confidence: 0.95 }] });
  } else if (prompt.includes('Analyze the following commercial query and extract structured economic facts:')) {
    answer = scriptedRent?.transaction ?? (unresolvedGroqRent && rentResponse.startsWith('captured')
      ? rentResponse === 'captured-with-date'
        ? { ...capturedRentTransaction, transactionDate: '2026-12-04', factsMissing: [] }
        : capturedRentTransaction
      : testCase ? transactionFactsPayload(testCase) : {
      reportingEntity: { type: 'company' },
      currency: { value: 'SGD', source: 'explicit', confidence: 1 },
      subject: 'GST applicability',
      ownershipContext: 'not_applicable',
      factsMissing: [], assumptions: [], confidence: 0.95
    });
  } else if (request.messages?.[0]?.content?.includes('EVIDENCE_GROUNDED_SYNTHESIS')) {
    answer = { claims: [] };
  } else if (scriptedRent) {
    answer = capturedRentAnswer;
  } else if (unresolvedGroqRent && request.messages[0]?.content.includes('COMPACT STATUTORY DECISION SCHEMA')) {
    answer = { directAnswer: 'The landlord collected the monthly office rent by bank transfer.' };
  } else if (testCase) {
    answer = unresolvedGroqRent && rentResponse.startsWith('captured') ? capturedRentAnswer : journalPayload(testCase);
    if (unresolvedGroqRent && rentResponse === 'unsupported-tax') answer.treatment = unsupportedRentClaim;
    if (unresolvedGroqRent && rentResponse === 'conditional-payable') {
      answer.missingFacts = ['Receipt from landlord'];
      answer.requiredAccounts[1] = { accountName: 'Trade Payables', category: 'LIABILITY', debitCredit: 'CREDIT' };
    }
  } else {
    answer = { directAnswer: 'GST treatment depends on the applicable facts.' };
  }

  const content = typeof answer === 'string' ? answer : JSON.stringify(answer);
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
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

  let rentGroundedContext;
  for (const [id, preset] of Object.entries(FREE_PROVIDER_OPTIONS)) {
    const start = providerRequests.length;
    const { question } = novelProposalCases[0];
    let groundedContext;
    const response = await processAccountingQuery(
      question, null, 'SFRS_I', { ...provider, activeProvider: id, freeProviderKeys: { [id]: 'synthetic-offline-key' } },
      undefined, [{ id: 'rent', sender: 'user', text: question }], { journal: true, statutory: false },
      { onGroundedContext: context => { groundedContext = context; } }
    );
    if (id === 'groq') {
      rentGroundedContext = groundedContext;
      assert.equal(groundedContext?.questionUnderstanding?.interpretation?.requestedOperation, 'OTHER');
      assert.equal(groundedContext?.classification.intent, 'TRANSACTION',
        'the selected journal output is honored when valid transaction facts resolve an otherwise unknown request');
    }
    assert.doesNotMatch(response.messageText, /Statutory evidence unresolved/i, id);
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
    assert.deepEqual(response.scenarioState.committedDirectGroups ?? [], [], id);
    assert.deepEqual(extractAccountingContext(response.scenarioState).actualEvents, [], id);
  }

  const rentQuestion = novelProposalCases[0].question;
  const rentInvoice = {
    id: 'invoice', transactionId: 'invoice-tx', documentReference: 'INV-0001',
    title: 'Invoice recognition', eventDate: '02/12/2026',
    totalDebit: 300, totalCredit: 300, isBalanced: true, authorityStatus: 'DETERMINISTIC', citations: [],
    lines: [
      { accountName: 'Rent Expense', accountCode: '5000', category: 'EXPENSE', debit: 300, credit: 0 },
      { accountName: 'Trade Payables', accountCode: '2000', category: 'LIABILITY', debit: 0, credit: 300 }
    ]
  };
  const partialSettlement = {
    id: 'settlement', transactionId: 'payment-tx', targetTransactionId: 'invoice-tx',
    title: 'Partial settlement', eventDate: '03/12/2026',
    totalDebit: 100, totalCredit: 100, isBalanced: true, authorityStatus: 'DETERMINISTIC',
    lines: [
      { accountName: 'Trade Payables', accountCode: '2000', category: 'LIABILITY', debit: 100, credit: 0 },
      { accountName: 'Cash at Bank', accountCode: '1000', category: 'ASSET', debit: 0, credit: 100 }
    ]
  };
  const legacyGroups = [rentInvoice, partialSettlement];
  const legacyScenario = {
    scenarioType: 'BASIC_BOOKKEEPING', rawQuery: 'Invoice recognition and partial settlement',
    transactionTitle: 'Rent invoice', functionalCurrency: 'SGD', transactionCurrency: 'SGD',
    directGroups: legacyGroups, committedDirectGroups: legacyGroups, isComplete: true, missingFields: []
  };
  const legacyContext = extractAccountingContext(legacyScenario);
  assert.equal(legacyContext.outstandingBalances[0]?.documentReference, 'INV-0001');
  assert.equal(legacyContext.outstandingBalances[0]?.remainingAmount, 200);
  for (const [historyFormat, priorScenario] of [
    ['explicit committed groups', legacyScenario],
    ['legacy journal groups', { ...legacyScenario, committedDirectGroups: undefined }],
    ['legacy groups with no actual events', { ...legacyScenario, committedDirectGroups: undefined, actualEvents: [] }],
    ['legacy groups with actual events', {
      ...legacyScenario, committedDirectGroups: undefined, actualEvents: legacyContext.actualEvents
    }]
  ]) {
    const proposedAfterInvoice = assembleDeterministicResponse(
      journalPayload(novelProposalCases[0]), rentQuestion, priorScenario, rentGroundedContext,
      { scenarioType: 'UNRECOGNIZED' }, 'SFRS_I'
    ).scenarioState;
    assert.ok(proposedAfterInvoice.directGroups.some(group => group.authorityStatus === 'AI_PROPOSED'), historyFormat);
    assert.deepEqual(proposedAfterInvoice.committedDirectGroups, legacyGroups, historyFormat);
    assert.deepEqual(proposedAfterInvoice.actualEvents, legacyContext.actualEvents,
      `a new draft preserves the legacy invoice reference and linked settlement (${historyFormat})`);
    assert.deepEqual(extractAccountingContext(proposedAfterInvoice).outstandingBalances, legacyContext.outstandingBalances,
      `a new draft cannot alter the invoice balance (${historyFormat})`);
  }

  const deterministicInvoice = { ...legacyScenario, directGroups: [rentInvoice], committedDirectGroups: [rentInvoice] };
  for (const actualEvents of [[], legacyContext.actualEvents.slice(0, 1)]) {
    const emptyEventHistory = { ...legacyScenario, directGroups: [], committedDirectGroups: [], actualEvents, accountingEvents: [] };
    const assembledInvoice = assembleDeterministicResponse(
      {}, rentQuestion, emptyEventHistory, { ...rentGroundedContext, semanticUnderstanding: undefined },
      deterministicInvoice, 'SFRS_I'
    ).scenarioState;
    assert.deepEqual(assembledInvoice.actualEvents?.map(event => event.id), [rentInvoice.id]);
    assert.deepEqual(assembledInvoice.accountingEvents, assembledInvoice.actualEvents);
  }

  rentResponse = 'unsupported-tax';
  const groq = { ...provider, activeProvider: 'groq', freeProviderKeys: { groq: 'synthetic-offline-key' } };
  const rentWithUnsupportedClaim = await processAccountingQuery(
    rentQuestion, null, 'SFRS_I', groq, undefined, [], { journal: true, statutory: false }
  );
  assert.equal(rentWithUnsupportedClaim.answerPath, 'AI_GROUNDED_SYNTHESIS_FALLBACK');
  assert.ok(!rentWithUnsupportedClaim.messageText.includes(unsupportedRentClaim));
  assert.equal(updateCommittedJournalScenario(null, rentWithUnsupportedClaim.scenarioState, 'SFRS_I'), null);

  rentResponse = 'conditional-payable';
  const wrongRail = await processAccountingQuery(
    rentQuestion, null, 'SFRS_I', groq, undefined, [], { journal: true, statutory: false }
  );
  assert.equal(wrongRail.answerPath, 'ACCOUNTING_JOURNAL_VALIDATION_REJECTION',
    'a conditional proposal must honor the stated bank payment');
  assert.deepEqual(wrongRail.scenarioState.directGroups, []);
  assert.deepEqual(wrongRail.scenarioState.committedDirectGroups ?? [], []);
  assert.deepEqual(extractAccountingContext(wrongRail.scenarioState).actualEvents, []);

  let pendingRent;
  let pendingRentMessage;
  for (rentResponse of ['captured', 'captured-with-date']) {
    const replayStart = providerRequests.length;
    let replayContext;
    const replay = await processAccountingQuery(
      rentQuestion, null, 'SFRS_I', groq, undefined, [{ id: 'rent', sender: 'user', text: rentQuestion }],
      { journal: true, statutory: false }, { onGroundedContext: context => { replayContext = context; } }
    );
    assert.equal(replayContext?.questionUnderstanding?.interpretation?.issues?.[0]?.evidenceRequirement, 'UNRESOLVED');
    assert.equal(replayContext?.semanticUnderstanding?.transactionType, 'rent_payment');
    assert.equal(replayContext?.classification.intent, 'TRANSACTION');
    assert.equal(replayContext.missingFacts.includes('Transaction date is unspecified'), rentResponse === 'captured');
    assert.ok(replayContext.missingFacts.some(fact => fact.includes('recognized lease liability')));
    assert.match(replay.messageText, /existing lease liability or.*direct rent expense/i,
      'the visible answer asks for the accounting treatment before preparing a journal');
    assert.doesNotMatch(replay.messageText, /straight.line basis|Cash\/Bank|Lease classification \(operating vs finance\)/i);
    assert.equal(replay.clarifications?.[0]?.fieldKey, 'rentPaymentTreatment');
    assert.equal(replay.scenarioState.amount, 1800);
    pendingRent = replay.scenarioState;
    pendingRentMessage = replay.messageText;
    assert.deepEqual(replay.scenarioState.directGroups ?? [], []);
    assert.equal(providerRequests.length - replayStart, 2, 'only the two interpretation calls are needed');
    assert.deepEqual(getDisplayableUncommittedJournalGroups(replay.scenarioState, 'SFRS_I'), [],
      'the journal stays out of the display tab until its missing facts are resolved');
    assert.equal(updateCommittedJournalScenario(null, replay.scenarioState, 'SFRS_I'), null);
    assert.deepEqual(extractAccountingContext(replay.scenarioState).actualEvents, []);
  }

  rentResponse = 'resolved';
  const resolvedRent = await processAccountingQuery(
    resolvedRentReply, pendingRent, 'SFRS_I', groq, undefined, [
      { id: 'rent', sender: 'user', text: rentQuestion },
      { id: 'clarify', sender: 'assistant', text: pendingRentMessage },
      { id: 'resolved', sender: 'user', text: resolvedRentReply }
    ], { journal: true, statutory: false }
  );
  assert.doesNotMatch(resolvedRent.messageText, /clarification required|journal rejected/i);
  assert.deepEqual(resolvedRent.scenarioState.directGroups[0]?.lines.map(line => [line.accountName, line.debit, line.credit]),
    [['Rent Expense', 1800, 0], ['Cash at Bank', 0, 1800]]);
  assert.equal(updateCommittedJournalScenario(null, resolvedRent.scenarioState, 'SFRS_I')?.directGroups[0]?.authorityStatus,
    'DETERMINISTIC', 'an explicitly confirmed expense can use the amount and bank transfer already supplied');
  for (const distinctReply of [
    'This payment is not a direct rent expense.',
    'Also record our office utilities payment.',
    'This payment is a separate direct rent expense.',
    'This payment is a direct rent expense. Determine whether the regulator’s consent is required before closing the office.'
  ]) {
    const distinctRent = await processAccountingQuery(
      distinctReply, pendingRent, 'SFRS_I', groq, undefined,
      [{ id: 'rent', sender: 'user', text: rentQuestion }, { id: 'distinct', sender: 'user', text: distinctReply }],
      { journal: true, statutory: false }
    );
    assert.equal(updateCommittedJournalScenario(null, distinctRent.scenarioState, 'SFRS_I'), null, distinctReply);
    assert.ok((distinctRent.scenarioState.directGroups ?? []).every(group => group.totalDebit === 0), distinctReply);
  }

  rentResponse = 'standard';
  for (const followUp of [
    'Do we need the regulator’s consent before closing the office?',
    'Determine whether the regulator’s consent is required before closing the office.'
  ]) {
    let mixedClassification;
    const mixedResult = await processAccountingQuery(
      `${rentQuestion} ${followUp}`, null, 'SFRS_I', groq, undefined, [], { journal: true, statutory: false },
      { onGroundedContext: context => { mixedClassification = context.classification; } }
    );
    assert.notEqual(mixedClassification?.intent, 'TRANSACTION',
      'an omitted compliance question does not become a transaction-only request');
    assert.equal(mixedResult.answerPath, 'AI_GROUNDED_SYNTHESIS_FALLBACK');
  }

  const rentTreatment = {
    ...rentReplyInterpretation('DETERMINE_TREATMENT'),
    primarySubject: 'office rent payment',
    concepts: [{ concept: 'office rent', role: 'PRIMARY' }],
    factsExplicitlyProvided: ['SGD 1,800'],
    issues: [{
      ...rentReplyInterpretation('DETERMINE_TREATMENT').issues[0],
      subject: 'office rent payment',
      population: 'COMPANY'
    }],
    population: 'COMPANY'
  };
  // Include the default mode and the statutory toggle. Selecting both outputs
  // cannot make an otherwise unsupported lease treatment definitive.
  for (const [preference, question] of [
    [{ journal: true, statutory: true }, rentReplyInterpretation()],
    [undefined, capturedRentQuestion],
    ...[{ journal: true, statutory: false }, { journal: true, statutory: true }, undefined]
      .map(preference => [preference, rentTreatment])
  ]) {
    const start = providerRequests.length;
    scriptedRent = { question, transaction: capturedRentTransaction };
    let operation;
    const response = await processAccountingQuery(
      rentQuestion, null, 'SFRS_I', groq, undefined,
      [{ id: 'rent', sender: 'user', text: rentQuestion }], preference, {
        onGroundedContext: context => { operation = context.questionUnderstanding?.interpretation?.requestedOperation; }
      }
    );
    if (question === rentTreatment) assert.equal(operation, 'DETERMINE_TREATMENT');
    assert.equal(response.scenarioState.amount, 1800);
    assert.equal(providerRequests.length - start, 2, JSON.stringify(preference ?? 'default output'));
    assert.match(response.messageText, /existing lease liability or.*direct rent expense/i);
    assert.doesNotMatch(response.messageText, /straight.line basis|Statutory evidence unresolved/i);
    assert.equal(response.clarifications?.[0]?.fieldKey, 'rentPaymentTreatment');
    assert.deepEqual(response.scenarioState.directGroups ?? [], []);
  }

  const [phase3QuestionReply, phase3TransactionReply] = phase3RentCapture.replies.map(reply => reply.providerMessageContent);
  const phase3Question = JSON.parse(phase3QuestionReply);
  let phase3PendingRent;
  let phase3RentHistory;
  for (const preference of [phase3RentCapture.outputPreference, { journal: true, statutory: true }, undefined]) {
    scriptedRent = { question: phase3QuestionReply, transaction: phase3TransactionReply };
    const start = providerRequests.length;
    const history = [{ id: 'rent', sender: 'user', text: phase3RentCapture.question }];
    const context = `Phase 3 case 1a, ${JSON.stringify(preference ?? 'default output')}`;
    const response = await processAccountingQuery(
      phase3RentCapture.question, null, 'SFRS_I', groq, undefined, history, preference
    );
    assert.equal(providerRequests.length - start, 2, context);
    assert.equal(response.clarifications?.[0]?.fieldKey, 'rentPaymentTreatment', context);
    assert.equal(response.scenarioState.amount, 1800, context);
    assert.deepEqual(response.scenarioState.directGroups, [], context);
    assert.deepEqual(response.scenarioState.semanticUnderstanding?.counterparty, { role: 'other', description: 'landlord' }, context);
    assert.match(response.messageText, /existing lease liability or.*direct rent expense/i, context);
    assert.doesNotMatch(response.messageText, /straight.line basis|Statutory evidence unresolved|recorded as rent expense/i, context);
    phase3PendingRent ??= response.scenarioState;
    phase3RentHistory ??= [...history, { id: 'clarify', sender: 'assistant', text: response.messageText }];
  }

  // Reconstruct the Batch 2 issue projection. The raw reply was not retained.
  const batch2JournalIssue = { ...rentReplyInterpretation().issues[0], subject: 'expense journal entry' };
  const batch2TaxIssue = {
    ...batch2JournalIssue, subject: 'rent expense deductibility', domain: 'IRAS_INCOME_TAX',
    governingAuthorities: ['IRAS'], operation: 'CHECK_ELIGIBILITY', evidenceRequirement: 'AUTHORITATIVE_SOURCE_AND_CASE_FACTS'
  };
  const batch2RentInterpretation = {
    ...capturedRentQuestion,
    concepts: [
      { concept: 'office rent', role: 'RELATED' },
      { concept: 'expense accounting', role: 'PRIMARY' },
      { concept: 'tax deductibility', role: 'PRIMARY' }
    ],
    issues: [batch2JournalIssue, batch2TaxIssue]
  };
  assert.equal(validateSemanticQuestionInterpretation(batch2RentInterpretation, rentQuestion)?.issues?.length, 2);
  const batch2Preference = { journal: true, statutory: false };
  scriptedRent = { question: batch2RentInterpretation, transaction: capturedRentTransaction };
  const beforeBatch2Replay = providerRequests.length;
  const batch2Response = await processAccountingQuery(rentQuestion, null, 'SFRS_I', groq, undefined, [], batch2Preference);
  assert.equal(providerRequests.length - beforeBatch2Replay, 2, 'Batch 2 reaches clarification within its original call ceiling');
  assert.match(providerRequests[beforeBatch2Replay], /The user selected journal output/);
  assert.match(batch2Response.messageText, /existing lease liability or.*direct rent expense/i);
  assert.equal(batch2Response.clarifications?.[0]?.fieldKey, 'rentPaymentTreatment');
  assert.deepEqual(batch2Response.scenarioState.directGroups, []);
  assert.equal(updateCommittedJournalScenario(null, batch2Response.scenarioState, 'SFRS_I'), null);

  const requestedTaxQuery = `${rentQuestion.slice(0, -1)} and advise whether this rent is tax deductible.`;
  let requestedTaxIssues = [];
  const requestedTaxResponse = await processAccountingQuery(requestedTaxQuery, null, 'SFRS_I', groq, undefined, [], batch2Preference, {
    onAuthorityWorkstreams: result => { requestedTaxIssues = result.issuePlan.issues; }
  });
  assert.ok(requestedTaxIssues.some(issue => issue.governingAuthorities.includes('IRAS')),
    'the journal toggle preserves an explicit tax question in the same sentence');
  assert.doesNotMatch(requestedTaxResponse.messageText, /existing lease liability or.*direct rent expense/i);

  const gstIssue = { ...phase3Question.issues[0], subject: 'GST applicability', domain: 'IRAS_GST',
    governingAuthorities: ['IRAS'], operation: 'DETERMINE_TREATMENT' };
  for (const [label, invalid] of [
    ['statutory root', { ...phase3Question, primarySubject: gstIssue.subject, domain: 'IRAS_GST', issues: [gstIssue] }],
    ['mixed child issues', { ...phase3Question, issues: [...phase3Question.issues, gstIssue] }],
    ['statutory root context', { ...phase3Question, contextualAuthorities: ['IRAS'] }],
    ['statutory child context', { ...phase3Question, issues: [{ ...phase3Question.issues[0], contextualAuthorities: ['IRAS'] }] }]
  ]) {
    assert.equal(validateSemanticQuestionInterpretation(invalid, phase3RentCapture.question), undefined, label);
    const rejected = await interpretSemanticQuestion(phase3RentCapture.question, groq, async () => JSON.stringify(invalid));
    assert.equal(rejected.mode, 'DETERMINISTIC_FALLBACK', label);
    assert.equal(rejected.failureReason, 'CONTRADICTORY_FIELDS', label);
  }

  for (const [question, counterparty, paymentStatus, reportingEntity] of [
    ['Our landlord sent us an unpaid office rent bill for SGD 1,800.', { role: 'supplier', description: 'landlord' }, 'unpaid'],
    ['Our tenant sent us SGD 1,800 by bank transfer for this month’s office rent.', { role: 'customer', description: 'tenant' }, 'paid'],
    [phase3RentCapture.question, { role: 'other', description: 'tenant' }, 'paid'],
    [phase3RentCapture.question, { role: 'other', description: 'counterparty' }, 'paid'],
    [phase3RentCapture.question, { role: 'other', description: 'landlord' }, 'unpaid'],
    [phase3RentCapture.question, { role: 'other', description: 'landlord and tenant' }, 'paid'],
    [phase3RentCapture.question, { role: 'other', description: 'landlord' }, 'paid', { type: 'company', description: 'lessor' }]
  ]) {
    scriptedRent = {
      question: rentReplyInterpretation(),
      transaction: { ...capturedRentTransaction, counterparty, paymentStatus, ...(reportingEntity ? { reportingEntity } : {}) }
    };
    const response = await processAccountingQuery(
      question, null, 'SFRS_I', groq, undefined, [], { journal: true, statutory: false }
    );
    assert.ok(!(response.clarifications ?? []).some(field => field.fieldKey === 'rentPaymentTreatment'), question);
    assert.doesNotMatch(response.messageText, /existing lease liability or.*direct rent expense/i, question);
  }

  const priorRentHistory = [
    { id: 'rent', sender: 'user', text: rentQuestion },
    { id: 'clarify', sender: 'assistant', text: pendingRentMessage }
  ];
  const confirmationCases = [
    'This payment is a direct rent expense',
    'This payment is a direct rent expense.',
    'Yes, this payment is a direct rent expense.',
    'It is a direct rent expense.',
    'Direct rent expense.'
  ].flatMap(reply => ['PREPARE_JOURNAL', 'OTHER', 'DETERMINE_TREATMENT'].map(operation => [reply, operation]));
  for (const [reply, operation, prior = pendingRent, history = priorRentHistory] of [
    ...confirmationCases,
    [resolvedRentReply, 'OTHER', phase3PendingRent, phase3RentHistory]
  ]) {
    const context = `${operation}: ${reply}`;
    scriptedRent = { question: rentReplyInterpretation(operation), transaction: rentReplyTransaction('expense_payment') };
    assert.ok(validateSemanticQuestionInterpretation(scriptedRent.question, reply), context);
    const relevantHistory = [...history, { id: 'reply', sender: 'user', text: reply }];
    const response = await processAccountingQuery(
      reply, prior, 'SFRS_I', groq, undefined, relevantHistory, { journal: true, statutory: false }
    );
    assert.equal(response.displayFullAnswer, true, context);
    assert.doesNotMatch(response.messageText, /Clarification Required|Journal Rejected|Statutory evidence unresolved/i, context);
    const commitCandidate = response.deterministicJournalScenario ?? response.scenarioState;
    const committed = updateCommittedJournalScenario(legacyScenario, commitCandidate, 'SFRS_I', false, {
      rawQuery: reply,
      clarificationScenario: prior,
      evidenceTexts: relevantHistory.filter(message => message.sender === 'user').map(message => message.text)
    });
    assert.notEqual(committed, legacyScenario, context);
    const rentGroup = committed?.directGroups.find(group => group.totalDebit === 1800);
    assert.equal(rentGroup?.authorityStatus, 'DETERMINISTIC', context);
    assert.equal(rentGroup?.isBalanced, true, context);
    assert.equal(rentGroup.totalDebit, rentGroup.totalCredit, context);
    assert.deepEqual(rentGroup.lines.map(line => [line.accountName, line.debit, line.credit]),
      [['Rent Expense', 1800, 0], ['Cash at Bank', 0, 1800]], context);
  }

  // Confirming a relative-date payment on another day keeps its original date.
  scriptedRent = { question: rentReplyInterpretation(), transaction: rentReplyTransaction('expense_payment') };
  const earlierRent = {
    ...pendingRent,
    semanticUnderstanding: { ...pendingRent.semanticUnderstanding, transactionDate: '31/12/2025' }
  };
  const confirmedEarlier = await processAccountingQuery(
    resolvedRentReply, earlierRent, 'SFRS_I', groq, undefined,
    [...priorRentHistory, { id: 'reply', sender: 'user', text: resolvedRentReply }], { journal: true, statutory: false }
  );
  assert.equal(confirmedEarlier.scenarioState.directGroups[0]?.eventDate, '31/12/2025');
  assert.equal(updateCommittedJournalScenario(legacyScenario, confirmedEarlier.scenarioState, 'SFRS_I', false, {
    rawQuery: resolvedRentReply, clarificationScenario: earlierRent
  })?.directGroups[0]?.eventDate, '31/12/2025');

  for (const [reply, transactionType, relevantOutput] of [
    ['This payment settles an existing lease liability.', 'lease_payment', /principal.*interest|interest.*principal/is],
    ['Yes, this payment settles an existing lease liability.', 'lease_payment', /principal.*interest|interest.*principal/is],
    ['We have a 2-year lease and a lease liability was already recognized.', 'lease_payment', /principal.*interest|interest.*principal/is],
    ['The lease term is 6 months and no lease liability was recognized.', 'rent_payment', /short.term lease (?:recognition )?exemption/i],
    ['No lease liability was recognized, and the lease term is 6 months.', 'rent_payment', /short.term lease (?:recognition )?exemption/i]
  ]) {
    scriptedRent = { question: rentReplyInterpretation('DETERMINE_TREATMENT'), transaction: rentReplyTransaction(transactionType) };
    const response = await processAccountingQuery(
      reply, pendingRent, 'SFRS_I', groq, undefined,
      [...priorRentHistory, { id: 'reply', sender: 'user', text: reply }], { journal: true, statutory: false }
    );
    assert.equal(response.scenarioState.amount, 1800, reply);
    assert.match(response.messageText, relevantOutput, reply);
    assert.doesNotMatch(response.messageText, /Statutory evidence unresolved|Statutory Compliance & Legal Authority/i, reply);
    assert.equal(updateCommittedJournalScenario(null, response.scenarioState, 'SFRS_I'), null, reply);
    for (const group of response.scenarioState.directGroups ?? []) {
      assert.equal(group.totalDebit, group.totalCredit, reply);
      if (transactionType === 'lease_payment') {
        assert.ok(!group.lines.some(line => /rent expense/i.test(line.accountName) && line.debit > 0), reply);
      }
    }
  }

  const regulatoryQuestions = [
    { reply: 'Determine whether the regulator’s consent is required before closing the office.',
      subject: 'regulator consent before closing the office', authority: 'UNKNOWN', domain: 'UNKNOWN' },
    { reply: 'Do we need ACRA approval before closing the office?',
      subject: 'ACRA approval before closing the office', authority: 'ACRA', domain: 'ACRA_CORPORATE' },
    { reply: 'Do we need MAS consent before closing the office?',
      subject: 'MAS consent before closing the office', authority: 'MAS', domain: 'MAS_FUNDS' },
    { reply: 'Do we need to notify MOM before closing the office?',
      subject: 'MOM notification before closing the office', authority: 'MOM', domain: 'MOM_EMPLOYMENT' }
  ];
  const mixedRequests = [
    ...regulatoryQuestions.map(regulatory => ({
      ...regulatory, text: `This payment is a direct rent expense. ${regulatory.reply}`, prior: pendingRent
    })),
    {
      ...regulatoryQuestions[0], text: `${resolvedRentReply} ${regulatoryQuestions[0].reply}`,
      prior: phase3PendingRent, history: phase3RentHistory
    },
    { ...regulatoryQuestions[0], text: `${regulatoryQuestions[0].reply} ${resolvedRentReply}`, prior: pendingRent },
    ...[
      'Please advise whether the regulator’s consent is required before closing the office.',
      'Check if we need the regulator’s consent before closing the office.'
    ].map(advisory => ({
      ...regulatoryQuestions[0],
      text: `${resolvedRentReply} ${advisory}`,
      prior: pendingRent
    })),
    ...['determine whether', 'advise whether'].map(directive => ({
      ...regulatoryQuestions[0],
      text: `${rentQuestion.slice(0, -1)} and ${directive} the regulator's consent is required before closing the office`,
      prior: null
    }))
  ];
  for (const request of mixedRequests) {
    for (const recognizedIssue of [true, false]) {
      const context = `${recognizedIssue ? 'two-issue' : 'unknown'} interpretation: ${request.text}`;
      const question = recognizedIssue ? mixedRentInterpretation(request) : capturedRentQuestion;
      const transaction = request.prior ? rentReplyTransaction('expense_payment') : capturedRentTransaction;
      if (recognizedIssue) assert.equal(validateSemanticQuestionInterpretation(question, request.text)?.issues?.length, 2, context);
      scriptedRent = { question, transaction };
      const intents = [];
      const plannedSubjects = [];
      const response = await processAccountingQuery(
        request.text, request.prior, 'SFRS_I', groq, undefined,
        [...(request.prior ? request.history ?? priorRentHistory : []), { id: 'mixed', sender: 'user', text: request.text }],
        { journal: true, statutory: false }, {
          onGroundedContext: grounded => intents.push(grounded.classification.intent),
          onAuthorityWorkstreams: result => plannedSubjects.push(...result.issuePlan.issues.map(issue => issue.subject))
        }
      );
      assert.doesNotMatch(response.messageText, /existing lease liability or.*direct rent expense|closing the office\.\./i, context);
      assert.ok((response.scenarioState.directGroups ?? []).every(group => group.totalDebit === 0), context);
      if (request.history) {
        assert.deepEqual(response.scenarioState.directGroups, [], context);
        assert.match(response.messageText, /(?:regulat.*consent|consent.*regulat)/i, context);
        assert.match(response.messageText, /unresolved|could not be verified/i, context);
      }
      if (request.prior) assert.notEqual(response.scenarioState.amount, 1800, context);
      assert.equal(updateCommittedJournalScenario(null, response.scenarioState, 'SFRS_I'), null, context);
      const regulatoryTopic = /regulat|consent|approval|notif|\b(?:ACRA|MAS|MOM)\b/i;
      assert.ok(regulatoryTopic.test(response.messageText) ||
        (/evidence unresolved|could not be verified/i.test(response.messageText) &&
          (plannedSubjects.some(subject => regulatoryTopic.test(subject)) || intents.some(intent => intent !== 'TRANSACTION'))),
      `the regulatory question remains visible or routed as unresolved (${context}): ${response.messageText}`);
    }
  }

  const leaseFacts = 'We signed a 3-year office lease commencing 01/01/2026 paying SGD 3,000 per month with an incremental borrowing rate of 5% p.a.';
  const leaseJournal = semanticQuestionPayload({ amount: 3000, population: 'COMPANY' });
  const unknownLease = {
    ...capturedRentQuestion,
    primarySubject: 'office lease',
    concepts: [{ concept: 'office lease', role: 'PRIMARY' }],
    factsExplicitlyProvided: ['3-year office lease']
  };
  for (const [completeLease, question, preference] of [
    [leaseFacts + ' Prepare the journal entries.', leaseJournal, { journal: true, statutory: false }],
    [leaseFacts, leaseJournal, { journal: true, statutory: false }],
    [leaseFacts, unknownLease, undefined]
  ]) {
    scriptedRent = { question, transaction: rentReplyTransaction('lease_contract') };
    const leaseResponse = await processAccountingQuery(
      completeLease, null, 'SFRS_I', groq, undefined, [], preference
    );
    assert.equal(leaseResponse.displayFullAnswer, true, completeLease);
    assert.doesNotMatch(leaseResponse.messageText, /Statutory (?:evidence unresolved|Compliance & Legal Authority)|Unverified proposed account/i);
    const leaseCandidate = leaseResponse.deterministicJournalScenario ?? leaseResponse.scenarioState;
    assert.equal(leaseCandidate.scenarioType, 'LEASE_IFRS16');
    assert.ok(!leaseResponse.scenarioState.singaporeTaxTreatmentSummary && !leaseResponse.scenarioState.regulatoryMandatesSummary,
      'the accounting-only lease answer omits unverified statutory treatment');
    assert.equal(leaseCandidate.directGroups?.length, 3);
    for (const group of leaseCandidate.directGroups) {
      assert.equal(group.authorityStatus, 'DETERMINISTIC');
      assert.equal(group.totalDebit, group.totalCredit);
      assert.ok(group.isBalanced && group.totalDebit > 0);
    }
    const [commencement, payment, depreciation] = leaseCandidate.directGroups;
    assert.ok(commencement.lines.some(line => /Right-of-Use \(ROU\) Asset/.test(line.accountName) && line.debit > 0));
    assert.ok(commencement.lines.some(line => line.accountName === 'Lease Liability' && line.credit > 0));
    assert.equal(payment.totalCredit, 3000);
    assert.ok(depreciation.lines.some(line => /Accumulated Depreciation/i.test(line.accountName) && line.credit > 0));
    const committedLease = updateCommittedJournalScenario(null, leaseCandidate, 'SFRS_I', false, { rawQuery: completeLease });
    assert.equal(committedLease?.directGroups.length, 3);
    assert.ok(committedLease.directGroups.every(group => group.authorityStatus === 'DETERMINISTIC'));
  }
  const cpfQuestion = 'What is the CPF Ordinary Wage ceiling in Singapore?';
  const cpfIssue = {
    ...phase3Question.issues[0], subject: 'CPF Ordinary Wage ceiling', domain: 'CPF_PAYROLL',
    population: 'EMPLOYEE', operation: 'EXPLAIN_RULE', governingAuthorities: ['CPF'],
    mappedTopicIds: ['cpf-ordinary-wages'], evidenceRequirement: 'AUTHORITATIVE_SOURCE'
  };
  scriptedRent = { question: {
    ...phase3Question, domain: cpfIssue.domain, population: cpfIssue.population, authorityCandidates: ['CPF'],
    primarySubject: cpfIssue.subject, concepts: [{ concept: cpfIssue.subject, role: 'PRIMARY' }],
    requestedOperation: cpfIssue.operation, factsExplicitlyProvided: [], issues: [cpfIssue]
  } };
  for (const [scenario, journalRequested, hasImages, expectedCalls] of [
    [null, false, false, 1],
    [null, true, false, 2],
    [null, false, true, 2],
    [phase3PendingRent, false, false, 2]
  ]) {
    const start = providerRequests.length;
    const context = await buildGroundedReasoningContext(cpfQuestion, scenario, undefined, provider, {
      localOnly: true, journalRequested, hasImages
    });
    assert.equal(context.classification.intent, 'STATUTORY_ADVISORY');
    assert.equal(context.classification.primaryDomain, 'PAYROLL');
    assert.equal(providerRequests.length - start, expectedCalls, 'only pure statutory grounding skips transaction inference');
  }
  scriptedRent = { question: {} };
  const fallbackStart = providerRequests.length;
  const fallbackContext = await buildGroundedReasoningContext(cpfQuestion, null, undefined, provider, { localOnly: true });
  assert.equal(fallbackContext.classification.intent, 'STATUTORY_ADVISORY');
  assert.ok(fallbackContext.classification.authorities.includes('CPF'));
  assert.equal(fallbackContext.questionUnderstanding.mode, 'DETERMINISTIC_FALLBACK');
  assert.equal(fallbackContext.questionUnderstanding.interpretation, undefined);
  assert.equal(providerRequests.slice(fallbackStart).filter(prompt =>
    prompt.includes('Analyze the following commercial query and extract structured economic facts:')).length, 1,
  'a failed statutory interpretation still runs transaction understanding');
  scriptedRent = undefined;

  let cpfFallbackContext;
  const cpfFallback = await processAccountingQuery(
    cpfEmployerQuestion, null, 'SFRS_I', groq, undefined, [], { journal: false, statutory: false },
    { onGroundedContext: context => { cpfFallbackContext = context; } }
  );
  assert.equal(cpfFallbackContext.questionUnderstanding.mode, 'DETERMINISTIC_FALLBACK');
  assert.equal(cpfFallbackContext.classification.intent, 'STATUTORY_ADVISORY');
  assert.equal(cpfFallback.providerStatus, 'FAILED');
  assert.deepEqual(cpfFallback.scenarioState.directGroups, []);
  assert.deepEqual(cpfFallback.scenarioState.committedDirectGroups, []);
  assert.equal(cpfFallback.deterministicJournalScenario, undefined);
  assert.doesNotMatch(cpfFallback.messageText, /journal entr|double.entry|\|\s*debit\s*\|/i);

  const statutoryQuestion = 'Does this Singapore business need to register for GST based on its current taxable turnover?';
  const statutoryResponse = await processAccountingQuery(
    statutoryQuestion, null, 'SFRS_I', provider, undefined, [], { journal: false, statutory: true }
  );
  assert.ok(/unresolved|could not be verified|evidence/i.test(statutoryResponse.messageText),
    'a statutory treatment question remains fail-closed when no verified official evidence is admitted');
  assert.deepEqual(statutoryResponse.scenarioState.directGroups, [],
    'a statutory-only question cannot acquire a journal from the provider response');
  const statutoryWithJournalSelected = await processAccountingQuery(
    statutoryQuestion, null, 'SFRS_I', provider, undefined, [], { journal: true, statutory: false }
  );
  assert.match(statutoryWithJournalSelected.messageText, /unresolved|could not be verified|evidence/i,
    'selecting the journal output does not authorize advice without applicable GST evidence');
  assert.ok(!statutoryWithJournalSelected.scenarioState.directGroups?.some(group =>
    group.lines.some(line => line.debit > 0 || line.credit > 0)), 'a statutory request gains no monetary journal');
  assert.ok(providerRequests.length > 0, 'the configured provider path is exercised by the regression');
  for (const testCase of cases) {
    assert.ok(providerRequests.some(prompt => prompt.includes(testCase.question)),
      `the configured provider receives the original question: ${testCase.question}`);
  }
} finally {
  globalThis.fetch = originalFetch;
}

console.log('Configured-provider journal independence and statutory fail-closed regressions passed.');
