# Accounting assistant overhaul

## What changed

The previous scalar transaction path could collapse an invoice and a later collection into one amount. Separate answer paths could also choose a standard before resolving an explicit tax question, or carry proposed entries into the next turn.

1. Semantic interpretation can propose a sequence of events tied to spans of the question. For eligible fresh requests the sequence replaces a second scalar extraction. A provider rate limit stops further advisory calls after interpretation retries.
2. [Journal compilation](../src/engine/journalPlan.ts) checks source coverage, amounts, account categories and settlement links. It works in cents and rejects settlements above the remaining amount. It covers explicit SGD events and a limited split-payment pattern. Unpriced events and complex foreign currency cases remain outside this path. A balanced proposal can still select the wrong accounts.
3. Grounding uses validated concepts to rank sources and suggest a tax calculator. Evidence checks still apply. Explicit IRAS requests bypass early standards shortcuts. The answer renderer shares the reconciled entries with the validation path.
4. Gemini and Azure use a shared accounting history that separates committed balances from proposals and hypothetical changes. An unambiguous amendment can revise a source fact. Ambiguous amounts require clarification.

## Shared request handling

The [request plan](../src/services/accountingRequestPlan.ts) resolves fresh journal instructions before provider interpretation, retrieval and synthesis. A standalone instruction to ignore GST can be removed from the working text while preserving the original query for the scenario. Existing context, images, mixed requests and substantive tax questions retain their scope. A practical calculation can trigger IRAS evidence review even when the user gives an instruction without a question mark.

For multiple priced clauses, the engine supplies numbered source spans. A provider may return those references instead of copying monetary facts. The engine rejects missing, reordered or duplicated references and validates each settlement against its earlier posting. The original verbatim format remains supported.

## Expense recognition and settlement

The shared expense resolver distinguishes credit purchases, credit card liabilities and cash or bank payments. The engine supplies the account categories used by the general expense explanation. An explicit reversal of a single expense accrual unwinds the original posting without a payment. The [expense regression](../tests/regression/test_expense_lifecycle.mjs) covers liabilities, cash movements, missing evidence and reversals. A balanced journal alone does not verify the direction of a posting.

## Payment drafts

[Payment direction](../src/engine/paymentDirection.ts) is shared by the provider validation and [offline draft](../src/engine/paymentDraft.ts) paths. Eligible isolated SGD payments use a single account decision format and skip redundant scalar extraction. An unrecognised payment without a configured provider can show a conditional draft when direction, payment method and counter-account are supported. An ambiguous purpose can instead prompt for an account. Selecting it rebuilds the draft from the original amount. Neither action commits an entry.

The four new offline journal passes are conditional drafts. The overall score includes drafts and does not measure posting readiness. One additional case moved from an unsupported journal to an account question and still fails the one-turn check. The [regression](../tests/regression/test_payment_draft.mjs) verifies account selection, reversed direction rejection and quota failures.

In a four-prompt live Gemini check, all four initial requests returned no journal. After narrowing the format, the first bank charge and trade receivable collection returned correct entries. The second bank charge and repairs hit rate limits. The later quota fallback was verified with simulated failures only.

## Verification

The [controlled regression](../tests/regression/test_journal_plan.mjs) uses synthetic provider responses. A S$1,800 invoice and S$700 receipt produce separate entries, recognise revenue once and leave S$1,100 outstanding on the draft. This tests handling of a correct interpretation. It cannot establish how often the model supplies one.

Development spot checks with Gemini covered bank fees, an invoice with collection, inventory and GST-inclusive amounts. The bank fee worked on both versions. HTTP 429 and 503 errors and rejected imbalanced proposals prevented a useful live comparison. The final prompt has no complete live evaluation.

## Offline comparison

| Prompt type | Baseline c0b8c5a | Revised |
| --- | ---: | ---: |
| Journal | 0/50 | 11/50 |
| Advice | 6/50 | 13/50 |
| Total | 6/100 | 24/100 |

These are 50 cases with two phrasings each. Five cases passed both phrasings after revision (bank charges, accrual reversal, private car, GST-inclusive price and partial tax exemption). Fourteen passed one phrasing. All six baseline passes were retained. The 76 failures include unanswered questions. They do not all represent incorrect advice.

The [runner](../tests/evaluation/accountingBenchmark.mjs) disables network retrieval and supplies no provider key. It measures fallback coverage. [Journal checks](../tests/evaluation/journalCases.mjs) require balanced groups and an exact multiset of categories and debit and credit amounts across groups. They do not verify account names or event ordering. [Advice checks](../tests/evaluation/adviceCases.mjs) match expected markers, which can miss valid paraphrases or accept contradictory answers. Neither score estimates production accuracy.

Run from the repository root with Node 22 and installed dependencies.

```sh
baseline=$(mktemp -d)
git archive c0b8c5a src package.json | tar -x -C "$baseline"
ln -s "$PWD/node_modules" "$baseline/node_modules"
node --import tsx tests/evaluation/accountingBenchmark.mjs "$baseline" /tmp/before.json
node --import tsx tests/evaluation/accountingBenchmark.mjs . /tmp/post.json
node --import tsx tests/regression/test_journal_plan.mjs
```

## Remaining gaps

The previous offline checkpoint scored 20/100. The revised runner also records the observed route and evidence status when available. First failed checks include 31 missing journals, 0 posting mismatches, 11 clarification responses, 8 insufficient evidence results and 26 missing answer markers. These describe outcomes. They do not establish the root cause of each failure.

## Prompt results

| ID | Prompt | Before | After |
| --- | --- | --- | --- |
| journal-bank-fee-1 | Bank debited a $12.50 monthly service fee. Give journal entries for each event in SGD, ignoring GST. | Fail | Pass |
| journal-bank-fee-2 | My business account is down $12.50 because of a bank charge. Give journal entries for each event in SGD, ignoring GST. | Fail | Pass |
| journal-repairs-1 | Paid $380 by bank for routine machine repairs. Give journal entries for each event in SGD, ignoring GST. | Fail | Pass |
| journal-repairs-2 | Transferred $380 to fix the printer. It just works as before. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-utilities-1 | Received an unpaid $245 electricity bill for this month. Give journal entries for each event in SGD, ignoring GST. | Fail | Pass |
| journal-utilities-2 | Power cost us $245 this month. The invoice is still outstanding. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-payable-1 | Settled a previously recorded trade payable of $1,700 by bank. Give journal entries for each event in SGD, ignoring GST. | Fail | Pass |
| journal-payable-2 | Sent our supplier $1700 from the bank against a bill already in our books. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-invoice-1 | Invoiced $2,900 for completed consulting services on credit. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-invoice-2 | Finished a consulting job and billed the client $2900, due next month. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-collection-1 | Collected $850 by bank against an existing trade receivable. Give journal entries for each event in SGD, ignoring GST. | Fail | Pass |
| journal-collection-2 | Customer wired $850 for an invoice booked last week. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-cash-sale-1 | Received $65 cash for a haircut delivered today. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-cash-sale-2 | Client handed over $65 in notes after we cut their hair. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-advance-1 | Received $3,000 by bank in advance for next month’s workshop. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-advance-2 | Client wired us $3000 upfront. We have yet to run the workshop. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-earned-1 | Delivered a workshop with $3,000 already recorded as deferred revenue. Record delivery only. Give journal entries for each event in SGD, ignoring GST. | Fail | Pass |
| journal-earned-2 | The $3000 class is over. Move the full customer advance out of contract liabilities. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-deposit-1 | Transferred a fully refundable $2,000 two-month security deposit to our landlord. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-deposit-2 | Landlord holds $2000 we wired as security, repayable in full in two months. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-loan-1 | Received $50,000 proceeds from a new market-rate bank loan at par without fees. Give journal entries for each event in SGD, ignoring GST. | Fail | Pass |
| journal-loan-2 | Bank lent us $50k at market rates and deposited the full principal. No fees. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-instalment-1 | Paid $1,000 by bank comprising $900 loan principal and $100 current interest not accrued. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-instalment-2 | Our lender took $1000 from the bank. $100 is this month’s unbooked interest, the rest reduces debt. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-capital-1 | Issued ordinary shares for $25,000 paid into the bank. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-capital-2 | Investor wired us $25k for newly issued ordinary shares. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-stock-1 | Received $750 resale inventory on credit under perpetual inventory. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-stock-2 | We track stock continuously. Supplier delivered $750 of goods for resale and will be paid later. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-depreciation-1 | Record one month straight-line depreciation on office equipment costing $24,000 over five years, zero residual. Give journal entries for each event in SGD, ignoring GST. | Fail | Pass |
| journal-depreciation-2 | Office equipment cost $24000 and lasts 60 months with no scrap value. Book one month of even depreciation. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-prepaid-1 | Release one month of a $7,200 annual prepaid insurance policy with even coverage. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-prepaid-2 | A month of our 12-month $7200 insurance prepayment has expired. Book that month only. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-director-1 | A director personally paid $94 for company stationery consumed today. Reimbursement is due. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-director-2 | Boss used her own PayNow for $94 of office supplies used up today. We owe her the money. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-refund-1 | Refunded $125 by bank as a price concession on service revenue recognised this month. No prior provision. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-refund-2 | We cut the price of a job already booked as revenue this month and wired $125 back. No refund was accrued. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-reversal-1 | Reverse the $450 cleaning expense accrual against accrued liabilities. No invoice yet. Give journal entries for each event in SGD, ignoring GST. | Fail | Pass |
| journal-reversal-2 | Undo last month’s $450 accrued cleaning charge in full before the bill comes. Give journal entries for each event in SGD, ignoring GST. | Fail | Pass |
| journal-interest-1 | Bank credited $32 interest income today, not previously accrued. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-interest-2 | We earned $32 on our savings and it hit the bank today. Nothing booked yet. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-credit-cycle-1 | Billed $1,800 for work completed on Monday. Received $700 by bank on Friday. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-credit-cycle-2 | Client owed $1800 when we finished and invoiced the job. A week later they wired $700 towards it. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-supplier-cycle-1 | Received a $460 bill for cleaning already performed. Paid by bank a week later. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-supplier-cycle-2 | Cleaners invoiced $460 after the job. We wired the full amount the following week. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-director-cycle-1 | Director paid $12,000 personally for 12 months of company insurance starting next month. Record purchase, first month of even coverage and full bank reimbursement afterwards. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-director-cycle-2 | Boss used her card for our $12000 annual policy before cover began. After one month of uniform cover we expensed that month, then repaid her in full by bank. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-inventory-sale-1 | Sold and delivered goods for $900 cash. Perpetual inventory cost $540. Include cost of sales. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-inventory-sale-2 | Buyer paid $900 cash and took the goods. They cost us $540. Update revenue and perpetual stock. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-equipment-1 | Capitalised a $5,000 machine on delivery, paying $1,200 by bank immediately with the balance on credit. Settled by bank next month. Ignore depreciation. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| journal-equipment-2 | Machine delivered for $5000. We wired $1200 on receipt and the remainder a month later. Capitalise it and skip depreciation. Give journal entries for each event in SGD, ignoring GST. | Fail | Fail |
| advice-gst-net-1 | After an 8% discount the final GST-exclusive local standard-rated sale is S$1,000. Calculate output GST at 9% and gross total. | Fail | Pass |
| advice-gst-net-2 | Singapore sale at 9% GST. My customer already got 8% off and owes $1000 before GST. What tax and final bill? | Fail | Fail |
| advice-gst-gross-1 | Our Singapore standard-rated invoice totals SGD 2180 including 9% GST. Split net and tax. | Fail | Pass |
| advice-gst-gross-2 | How much of S$2,180 is output GST and how much is revenue? Local sale, GST-inclusive at 9%. | Fail | Pass |
| advice-gst-deposit-1 | Singapore standard-rated sale S$5,000 excluding 9% GST. S$1,000 already collected towards gross. Total GST and remaining balance? | Fail | Fail |
| advice-gst-deposit-2 | Local Singapore customer paid $1000 towards the final bill. Full price before GST is $5000 at 9%. What tax for the whole sale and what is still owed? | Fail | Fail |
| advice-gst-correction-1 | Correction to my Singapore sale: ignore S$2,180. Actual gross is S$3,270 including 9% GST. Split net and tax. | Fail | Fail |
| advice-gst-correction-2 | For a 9% GST-inclusive Singapore sale I typed $2180 by mistake. Use $3270 instead. Calculate revenue and GST. | Fail | Fail |
| advice-gst-history-1 | A Singapore local sale fully supplied, invoiced and paid in June 2023 was S$1080 GST-inclusive. Split output tax and net. | Fail | Fail |
| advice-gst-history-2 | Reconstructing June 2023 accounts in Singapore. Goods delivered and paid on invoice that month, $1,080 including standard GST. Net and tax? | Fail | Fail |
| advice-gst-register-1 | Singapore taxable turnover exceeded S$1 million for calendar year 2025. Retrospective GST registration only, no exceptions. Application deadline and effective date? | Pass | Pass |
| advice-gst-register-2 | Our Singapore shop made $1.2m taxable sales in 2025. No earlier forecast trigger or exception. When must we apply for GST and start charging it? | Fail | Fail |
| advice-gst-scope-1 | For Singapore GST registration taxable turnover do zero-rated and exempt sales both count? | Fail | Fail |
| advice-gst-scope-2 | Which supplies do I include in Singapore GST registration turnover, zero-rated exports or exempt sales? Explain both. | Fail | Fail |
| advice-pte-1 | Singapore YA 2025 partial tax exemption on S$100,000 normal chargeable income. What is exempt and what remains? | Pass | Pass |
| advice-pte-2 | Our mature Singapore company uses PTE for YA 2025. Split $100k of normal chargeable income into exempt and taxable portions. | Fail | Pass |
| advice-sute-1 | Singapore YA 2025 eligible start-up using SUTE with SGD 150000 normal chargeable income. Exempt and remaining amounts? | Pass | Pass |
| advice-sute-2 | We meet all Singapore start-up exemption criteria for YA 2025. Of $150k normal chargeable income, how much is exempt and still taxable? | Fail | Fail |
| advice-medical-1 | Singapore YA 2025 qualifying employee remuneration S$400,000, staff medical expenses S$7,000. Ordinary 1% cap applies. Deduction and add-back? | Fail | Pass |
| advice-medical-2 | Our Singapore staff medical bill was $7k against $400k qualifying remuneration. With the normal 1% cap how much is allowed and disallowed? | Fail | Fail |
| advice-car-1 | Singapore company uses an ordinary private S-plated car solely for sales visits. No exceptions. Is petrol deductible for corporate income tax? | Fail | Pass |
| advice-car-2 | Does 100% business use let a Singapore consulting firm deduct running costs for its own S-plate private car for income tax? | Fail | Pass |
| advice-form-1 | Singapore incorporated company revenue S$6 million for YA 2025. Can we use Form C-S? Give the threshold and required form. | Fail | Fail |
| advice-form-2 | We earned $6m in revenue in Singapore. Otherwise eligible for Form C-S. Which corporate return for YA 2025 and why? | Fail | Fail |
| advice-renovation-1 | Singapore Section 14N eligible renovation costs S$90,000 within cap. Default three-year write-off, no acceleration. Annual deduction? | Pass | Pass |
| advice-renovation-2 | Our Singapore shop spent $90k on qualifying Section 14N works within the limit. What do we claim each year over the normal 3 years? | Fail | Fail |
| advice-stock-1 | IAS 2 stock cost $10,000. NRV $8,000. What carrying value and write-down? | Fail | Fail |
| advice-stock-2 | SFRS(I) inventory cost $10k. Expected sale proceeds $9k less $1k necessary selling costs. Closing value and loss? | Fail | Fail |
| advice-lease-1 | IFRS 16 lessee taking a five-year office lease with fixed rent in arrears. What is recognised at commencement and how is the obligation measured? | Fail | Fail |
| advice-lease-2 | Under SFRS(I) we rent an office for 60 months, fixed payments at month end. What goes on our balance sheet initially and how do we measure the debt? | Fail | Fail |
| advice-research-1 | IAS 38 exploratory research before technical feasibility. Capitalise or expense? | Pass | Pass |
| advice-research-2 | SFRS(I) scientists are still exploring alternatives, no development yet. How should research payroll be recognised? | Fail | Fail |
| advice-returns-1 | IFRS 15 sale with predictable product returns. Which asset and liability arise for expected returns? | Fail | Fail |
| advice-returns-2 | SFRS(I) online retailer expects some goods back for full refunds. What balance sheet items capture refunds and returned stock? | Fail | Fail |
| advice-warranty-1 | IAS 37 assurance warranty on past sales creates a present legal obligation, probable outflows and reliable estimate. Recognise anything? | Fail | Fail |
| advice-warranty-2 | SFRS(I) repair warranty legally binds us for goods sold. Claims probable across portfolio and reliably estimated. Must we book a provision? | Fail | Fail |
| advice-disposal-1 | IAS 16 equipment carrying amount $8,500 sold for $12,000 net. Gain or loss and amount? | Fail | Fail |
| advice-disposal-2 | SFRS(I) machine sold for $12k after costs. Net book value at disposal $8500. What hits profit or loss? | Fail | Fail |
| advice-discount-1 | IAS 16 machine list price $20,000 less $2,000 trade discount, no other costs. Initial cost? | Fail | Fail |
| advice-discount-2 | SFRS(I) equipment invoice shows $20k before a 10% trade discount. Nothing else payable. Amount capitalised? | Fail | Fail |
| advice-impairment-1 | IAS 36 asset carrying $80,000, value in use $70,000, fair value less disposal costs $65,000. Recoverable amount and loss? | Fail | Fail |
| advice-impairment-2 | SFRS(I) equipment on books at $80k could fetch $65k net. Value in use $70k. What is recoverable and how much impairment? | Fail | Fail |
| advice-fx-1 | IAS 21 ordinary unhedged USD trade payable in SGD books at year end. Which exchange rate and where does the difference go? | Fail | Fail |
| advice-fx-2 | SFRS(I) unpaid foreign supplier invoice denominated in USD, functional currency SGD. No hedge. How to translate at reporting date and present exchange differences? | Fail | Fail |
| advice-credit-1 | IFRS 9 general approach for ordinary amortised-cost loan. Significant increase in credit risk since origination, no default. What allowance horizon? | Fail | Fail |
| advice-credit-2 | SFRS(I) performing bank loan asset now in stage 2 after significant credit deterioration. General model. How far ahead do we estimate losses? | Fail | Fail |
| advice-borrowing-1 | IAS 23 directly attributable borrowing costs during active construction of a qualifying factory. Expense or capitalise? | Pass | Pass |
| advice-borrowing-2 | SFRS(I) we are actively building a qualifying plant using a dedicated loan. How to treat directly attributable interest during construction? | Fail | Fail |
| advice-estimate-1 | IAS 8 revised remaining useful life of a machine due to new information, no error. Retrospective or prospective? | Fail | Fail |
| advice-estimate-2 | SFRS(I) new engineering data changed our depreciation estimate. No prior mistake. Which periods should reflect the change? | Fail | Fail |

## Follow-up live checks

After clarifying how to link a payment to a prior event within the same message, Gemini produced the expected four journal lines for both credit-cycle phrasings. One request needed a retry after HTTP 503. Groq authenticated but encountered HTTP 429 during the initial checks. On the revised second phrasing Groq returned an unresolved statutory evidence message. Both providers left the GST-inclusive split unresolved in the initial checks. These synthetic spot checks are separate from the offline scores.

After introducing numbered spans, Gemini again posted both variants correctly. Groq requested clarification for the first variant and hit HTTP 429 on the second. The revised GST and partial tax exemption results above are offline checks only.

## Phase 2 overhaul — multi-event engine, conversational controls, and provider hardening

### Architectural changes
1. **Multi-event accounting engine V2** ([`journalPlan.ts`](../src/engine/journalPlan.ts), [`accountingEngine.ts`](../src/engine/accountingEngine.ts), [`responseAssembler.ts`](../src/engine/responseAssembler.ts)):
   - Preserved `pricedEventSources` unchanged and added `eventClauseSources` to keep unpriced subsequent economic-action clauses separate while attaching exclusions/output instructions to the preceding clause.
   - Added exact `BigInt` half-up arithmetic, dual `balances` (`RECEIVABLE`/`PAYABLE`/`DEPOSIT`) vs `assetBases` (`PREPAYMENT`/`DEPRECIABLE_ASSET`/`INVENTORY` — excluding recoverable Input GST and preserving full asset cost on partial `paidVia` purchases), `clearsPrior` against unambiguous open balances in `ConversationAccountingContext`, derived settlements (`FULL_REMAINING`/`FRACTION`), compound `debits`/`credits` with single `derivedRemainder`, straight-line period allocations, GST-exclusive/inclusive legs (with deposits between net and gross allowed and mismatched FX+GST/polarity rejected), corroborated FX booking/settlement with realized gain/loss, explicit `reverses` guarding both maps, and unforgeable `WeakMap` `journalEventProvenance` checked by `validateJournalResponse`.
   - Fixed `calculateDoubleEntries` to include direct `EQUITY` deltas using integer cents and exported `formatFinancialStatementImpact` (Balance Sheet, P&L/OCI, accounting equation check, and per-account net movements).
   - Passed `{ priorContext }` to `compileJournalPlan` on non-hypothetical follow-ups while keeping `AI_PROPOSED` entries isolated from `committedDirectGroups`.
2. **Parser hygiene & template gaps** ([`singaporeStatutesKnowledge.ts`](../src/standards/singaporeStatutesKnowledge.ts), [`scenarioParser.ts`](../src/engine/scenarioParser.ts), [`basicTransactions.ts`](../src/engine/basicTransactions.ts)):
   - Switched statutory tag matching to boundary-safe regex (fixing substring hijacks such as `"uniform cover"` matching `"form c"`), excluded pure bookkeeping ignoring GST from `SINGAPORE_STATUTORY_ADVISORY`, excluded corporate medical caps from payroll, prevented conceptual IFRS 16 leases / PPE trade discounts / IAS 23 / pure conceptual IAS 38 research / IFRS 9 ECL questions from entering incomplete templates, and supported spelled-out lease terms.
   - Added negated-depreciation and negated-accrual guards, broadened loan principal/interest extraction with exact `BigInt` derivation and 3-amount sum verification, added single-event director-paid expense (`LIABILITY 2155 Amount Due to Director`), expanded period-allocation wording, and hardened labelled tax/asset extractors against `>2`-decimal truncation and negated amounts.
3. **Conversational multi-turn state controls** ([`journalIntegrity.ts`](../src/verification/journalIntegrity.ts), [`factAmendmentService.ts`](../src/services/factAmendmentService.ts), [`conversationAccountingState.ts`](../src/services/conversationAccountingState.ts), [`conversationBoundary.ts`](../src/services/conversationBoundary.ts)):
   - Stripped inline correction discard/mistake clauses (`ignore S$2,180`, `typed $2180 by mistake`) while preserving ambiguity and non-monetary reset phrases.
   - Broadened `resolveFactAmendment` and in-place `buildAmendedQuery` replacement for `$3.5k`, `"Actually it was $3,500, not $3,000."`, `"Make that SGD 3500 instead."`, and `"Sorry, I meant $3,500."`.
   - Replaced the hardcoded `'RECEIVABLE'` settlement default with 4-step inference, fixed Guardrail C for open payables, added `BigInt` half-up fractional/full settlements and integer-cent event replay, corrected FVOCI/FVTPL disposal loss polarity and residual FX allocation with dynamic `${txCurr}/${funcCurr}` labels, kept `isHypothetical` counterfactuals isolated, and added `isFinancialStatementImpactRequest` (zero LLM calls, committed vs proposed separation).
4. **Statutory calculators, coverage synonyms & offline standards grounding** ([`singaporeTaxCalculator.ts`](../src/services/singaporeTaxCalculator.ts), [`irasEvidencePolicy.ts`](../src/services/irasEvidencePolicy.ts), [`questionClassifier.ts`](../src/classification/questionClassifier.ts), [`coverageRegistry.ts`](../src/standards/coverageRegistry.ts), [`geminiService.ts`](../src/services/geminiService.ts)):
   - Reused `stripReferenceIdsAndNegatedAmounts` with index-safe `getSanitizedSgdMentions`, added GST deposit handling (rejecting `deposit > gross`), temporal binding to `GST_RATE_8_PERCENT_2023` / `GST_RATE_7_PERCENT`, numeric `> $1m` checks in compulsory GST registration, broadened SUTE / Section 14N / Section 14(5) phrasing, added `split` to `usesIrasEvidencePolicy`, expanded `corporateMedicalExpenseCapContext`, and added natural-phrasing synonyms in `coverageRegistry.ts` without touching `IRAS_FORM_CS_LITE_CRITERIA.validFrom` (`2026-01-01`).
   - Added `Offline Standards Reference` for conceptual `ACCOUNTING` queries using only retrieved local records (zero fabricated URLs/paragraphs; IRAS Option A policy intact), and hardened offline `own_equity` issuance with FX rejection, integer-cent checks, `validateJournalGroups`, and `isComplete: true`.
5. **API usage & provider resilience** ([`groundingContextBuilder.ts`](../src/services/groundingContextBuilder.ts), [`aiTransport.ts`](../src/services/aiTransport.ts), [`azureOpenAiService.ts`](../src/services/azureOpenAiService.ts)):
   - Skipped the redundant sequential `understandTransaction` LLM call for fresh multi-event sequences (`eventClauseSources`, including unpriced follow-on settlements/allocations, plus `pricedEventSources`) and `singlePayment` flows, while preserving live fact extraction for complex single-turn instruments.
   - Added opt-in `retryTransientFailures` in `aiTransport.ts` (preserving the Gemini-only `retryGeminiTransientFailures` contract) and `fetchWithTransientRetry` in `azureOpenAiService.ts`: max 2 attempts with bounded jittered retry on HTTP `502`/`503`/`504` and non-external timeouts, `429`/`401`/`403`/`404`/`400` fast-stop, redacted errors, and `INVALID_RESPONSE` malformed-JSON guarding.

### Before-and-after benchmark comparison

`tests/evaluation/journalCases.mjs` and `tests/evaluation/adviceCases.mjs` were left **100% unmodified**.

| Metric | Baseline `c0b8c5a` | PR #74 `008f40e` | Phase 2 (current) |
| --- | ---: | ---: | ---: |
| Journal entries | 0/50 | 11/50 | **16/50** |
| Accounting & statutory advisory | 6/50 | 13/50 | **36/50** |
| **Overall** | **6/100** | **24/100** | **52/100** |
| Both phrasings passed | — | 5/50 | **21/50** |
| One phrasing passed | — | 14 | 10 |
| Failed check: no journal | — | 31 | 33 |
| Failed check: clarification | — | 11 | **1** |
| Failed check: insufficient evidence | — | 8 | **2** |
| Failed check: missing answer markers | — | 26 | **12** |

### Expanded evaluation (`tests/evaluation/expandedEvaluation.mjs`)
- **`offlineBenchmark100`**: `52/100` (`16/50` journal, `36/50` advice, `0` errors).
- **`unseenAndAdversarial`**: **`23/23` passed** (`criticalViolations: 0`) covering V2 multi-event scenarios, multi-turn conversational turns, Option A citation provenance, and hallucination/false-posting rejections.
- **`simulatedLiveProviders`** (mocked `fetch` for Gemini & Groq): **`10/10` passed** (`0` grounding LLM calls on fresh journal, `<= 2` end-to-end, `503` recovery, `429` fast-stop preserving `PAYMENT_DRAFT`, malformed JSON safety, `AI_PROPOSED` non-overwrite of committed history).
- **`liveProviderProbes`**: **`NOT_CONFIGURED`** for both Gemini and Groq in this remote VM (no API keys present in the environment; no live scores were fabricated).

### Remaining weaknesses
- **33 offline missing journals**: Unrecognised free-form and multi-event journal phrasings still require a configured live AI provider (the offline engine intentionally does not guess accounts or fabricate multi-event plans).
- **2 offline insufficient-evidence cases (`advice-form-1`, `advice-form-2`)**: YA 2025 Form C-S queries remain blocked offline because `IRAS_FORM_CS_LITE_CRITERIA.validFrom` is `'2026-01-01'` (intentionally preserved so YA 2026 composite rules are not applied retroactively).
- **Pre-existing adjacent issues noted during review** (not modified in this phase): `src/engine/projectionBuilder.ts` shares the old FVOCI/FVTPL disposal polarity/float-rounding pattern fixed in `conversationAccountingState.ts`, legacy non-compact `postProcessAIResponse` in `src/services/groundingContextBuilder.ts` can copy stale `currentScenario.directGroups` without preserving `committedDirectGroups`/`projectedGroups`, and `buildForeignEquityJournal` in `src/engine/scenarioParser.ts` hardcodes `'SFRS_I'`.
- **No live provider benchmark yet**: Full live Gemini and Groq evaluations remain pending in an environment with `GEMINI_API_KEY` and `GROQ_API_KEY` configured.

