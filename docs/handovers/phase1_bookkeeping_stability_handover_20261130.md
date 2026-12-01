# Handover: Phase 1 Bookkeeping-Stability & Multi-Turn Context Batch (Remediated)

> **Handover Target:** ChatGPT / Codex continuation or final merge sign-off
> **Repository:** [`dexrrick/accounting`](https://github.com/dexrrick/accounting)
> **Working Branch:** `gemini/phase1-bookkeeping-stability-20261128`
> **Draft PR:** [#31 — feat(bookkeeping): Phase 1 bookkeeping stability, multi-turn context, roadmap & handover](https://github.com/dexrrick/accounting/pull/31)
> **Base Commit (`origin/main`):** `4aa71a9c8e9a826257e16313711db1c1a39d1706` (*Merge PR #30: Generalize journal routing and validation*)
> **Prior NO-GO Commits:** `1fb77b2` (6 findings fixed in `0274868`) and `0274868` (10 findings from second independent review — **all 10 findings are now FIXED in the latest commit on this branch**)
> **Roadmap Document:** [`docs/roadmap/unified_bookkeeping_and_platform_roadmap_20261128.md`](../roadmap/unified_bookkeeping_and_platform_roadmap_20261128.md)
> **Governing Charter:** [`docs/PROJECT_CHARTER.md`](../PROJECT_CHARTER.md) & [`AGENTS.md`](../../AGENTS.md)

---

## 1. Current State

Both rounds of independent adversarial review on **PR #31** (`gemini/phase1-bookkeeping-stability-20261128`) have been remediated:
- **Round 1 (`1fb77b2` → `0274868`):** All 6 findings fixed; GitHub Actions CI passed `197/197` suites ([Run #46759389100](https://github.com/dexrrick/accounting/actions/runs/46759389100/job/143043635869)).
- **Round 2 (`0274868` → latest HEAD):** All **10 actionable findings** (7 High, 3 Medium) from the second external independent review have been reproduced, fixed with shared deterministic helpers (avoiding regex bloat per `PROJECT_CHARTER.md`), covered by regression tests in `tests/regression/test_phase1_bookkeeping_stability.mjs` and `tests/regression/test_share_structure_query.mjs`, and verified locally (`npm run lint` `0` errors, `npm run build` PASS, 12+ targeted regression suites PASS).

**Live-testing hold respected:** Zero live AI provider or external official-source calls were executed. No changes were merged to `main` or deployed.

---

## 2. Round-2 Remediation Matrix (All 10 Review Findings on `0274868` Resolved)

| Finding | Severity | Status | Files Changed | Fix & Regression Coverage |
|---|---|---|---|---|
| **R2-F1** (Credit terms collapsing separately dated or partial settlements / missing immediate till receipt) | HIGH | **FIXED** | `src/engine/basicTransactions.ts` | Added `extractAllExplicitTransactionDates`, `getSeparateLaterSettlementEvent`, `PARTIAL_OR_SPLIT_SETTLEMENT_REGEX`, and `DELAYED_SETTLEMENT_CUE_REGEX`. Credit purchases/sales with separately dated later payment emit **2 balanced, separately dated groups** (recognition on Date 1 preserving Trade Payables/Receivables + settlement on Date 2). Partial/split wording (`paid half`, `balance due next month`) fails closed to `paymentTerms` clarification. `hasCompletedImmediateSettlement` now also recognises immediate receipt/collection (`received the payment immediately` into cash till). Covered by `R2-F1a..d`. |
| **R2-F2** (Future/negated follow-up settlements committing or recovering cash) | HIGH | **FIXED** | `src/services/transactionUnderstandingService.ts`, `src/engine/scenarioParser.ts`, `src/services/geminiService.ts`, `src/engine/basicTransactions.ts` | Exported shared `hasAffirmativeCompletedSettlement(query)` rejecting negated (`did not settle`, `unpaid`) and future/planned/modal (`will settle next month`, `should settle`) wording. Reused across `DeterministicSemanticExtractor.extract`, open-balance follow-up settlements in `scenarioParser.ts`, synthesis-failure recovery (`createCurrentDeterministicJournalScenario`), and `SUPPLIER_PAYMENT` / `CUSTOMER_RECEIPT`. Covered by `R2-F2a..c`. |
| **R2-F3** (Free-form amount gate accepting invented splits, understated totals, and 3-turn pooled sums) | HIGH | **FIXED** | `src/services/geminiService.ts` | Replaced flat subset-sum pooling with per-turn `analyzeTurnAmounts` and `areLineAllocationsSupported`. Never sums amounts across separate prior turns (blocks 3-turn `1,800 + 1,200 = 3,000`), requires additive single-turn totals (`1,200 + 600 = 1,800`, rejecting understated `1,200`), and verifies every line allocation against stated parts and derived remainders (rejecting invented `1,700 / 100`). Covered by `R2-F3a..d`. |
| **R2-F4** (Compact `SGD1k` truncated to `1`; reference IDs & negated values accepted as monetary evidence) | HIGH | **FIXED** | `src/verification/journalIntegrity.ts`, `src/services/transactionUnderstandingService.ts`, `src/engine/basicTransactions.ts` | Exported shared `stripReferenceIdsAndNegatedAmounts` (strips `invoice SGD2026-11-27`, `invoice SGD12345`, hyphenated currency-glued codes, and negated amounts like `not SGD 250`) and applied it BEFORE monetary regexes in `hasMonetaryEvidence`, `extractAllExplicitMonetaryAmounts`, `extractAmount`, and `getAllAmounts`. Updated `getAllAmounts` to parse `k`/`m`/`thousand`/`million` magnitudes with exact BigInt cents (`SGD1k` → `SGD 1,000.00`). Covered by `R2-F4a..e`. |
| **R2-F5** (Negated/hypothetical amendments overwriting committed facts; bare contrast missed; ordinal date `27th` → `SGD 27`) | HIGH | **FIXED** | `src/engine/basicTransactions.ts`, `src/services/factAmendmentService.ts`, `src/services/conversationBoundary.ts` | Isolated `what if` / `suppose` / `assuming` / `if instead` as `isHypothetical: true` projections without mutating `committedDirectGroups`. Extracted date, account, and amount solely from affirmative `targetText` (failing closed when no unique replacement exists). Added multi-word `not ... but` bare contrast to `isAmendmentQuery`, `CORRECTION_MARKER`, and `assessConversationRelation`. Updated `factAmendmentService.parseAmount` and `extractAllExplicitTransactionDates` to handle ordinal dates (`27th November 2026`) cleanly. Covered by `R2-F5a..e`. |
| **R2-F6** (Conflicting payment rails defaulting to bank; till missed on loan/salary; `deferred to till after` triggering `CASH_SALE`) | HIGH | **FIXED** | `src/engine/basicTransactions.ts`, `src/engine/scenarioParser.ts` | Tightened `PHYSICAL_CASH_CUSTODY_REGEX` and `CASH_SALE` pattern so `deferred to till after delivery` never matches cash custody. Propagated `resolveCashOrBankAccount().conflict` into `missingFields` across `SUPPLIER_PAYMENT`, `CUSTOMER_RECEIPT`, `CURRENT_TAX_PAYMENT`, `OFFICE_EQUIPMENT_PURCHASE`, `LOAN_REPAYMENT`, `PAYROLL_NET_PAY_SETTLEMENT`, `SALARY_PAYMENT`, `CPF_REMITTANCE`, and open-balance settlements in `scenarioParser.ts`. Unified `LOAN_REPAYMENT` (including `loanSplit`), `PAYROLL_NET_PAY_SETTLEMENT`, and `SALARY_PAYMENT` on `resolveCashOrBankAccount`. Covered by `R2-F6a..f`. |
| **R2-F7** (Named individual monthly salary bypassing CPF/SDL via `SALARY_PAYMENT`) | HIGH | **FIXED** | `src/engine/basicTransactions.ts`, `src/engine/scenarioParser.ts` | Exported `hasNamedIndividualPayrollRecipient(query)` (matches singular monthly salary addressed to an individual such as `to Alice` while preserving aggregate staff salaries and casual wages) and wired it into both `hasStatutoryPayrollCalcCues` and `scenarioParser.ts` `hasPayrollPersonnel` so it routes to `PAYROLL_CPF_SALARY`. Covered by `R2-F7`. |
| **R2-F8** (Date role `30/11/2026 is the due date` booked & invalid date `31/02/2026` falling through to conditional equipment route) | MEDIUM | **FIXED** | `src/engine/basicTransactions.ts`, `src/engine/scenarioParser.ts` | Added `dueSuffixPattern` and `eventRolePrefixPattern` priority in `extractAllExplicitTransactionDates` (`recorded on 15/11/2026` wins over `30/11/2026 is the due date`). Added a universal invalid-date post-guard on `parseAccountingQuery` so any route returning `isComplete` or non-empty `directGroups` on an invalid explicit calendar date fails closed with `eventDate` clarification while preserving domain-specific date checks in Payroll/Lease/FX. Covered by `R2-F8a..b`, `test_step1_lease_dates.mjs`, and `test_fx_missing_fact_integrity.mjs`. |
| **R2-F9** (Prior evidence too broad on interrogative/fully-paid queries & dropped on `"Show the journal entry"` recall) | MEDIUM | **FIXED** | `src/services/committedJournal.ts`, `src/services/geminiService.ts` | Blocked interrogative standalone journal requests (`What are the journal entries for...`) from incomplete-prior inheritance, enforced `outstandingBalances.length > 0` before Step 2 for settlement inquiries targeting fully paid transactions, and passed bounded `relevantChatHistory` user `evidenceTexts` (with `priorScenario: null`) to `getDisplayableUncommittedJournalGroups` at journal recall (`geminiService.ts:1140`). Covered by `R2-F9a..c`. |
| **R2-F10** (Company C post-transfer % denominator wrong & hardcoded fixture literals in `shareTransferQuery.ts`) | MEDIUM | **FIXED** | `src/engine/shareTransferQuery.ts` | Computed `cTotal = cBeforeUnits / (cBeforePct / 100)` and `cAfterPct = (cAfterUnits / cTotal) * 100`, and interpolated parsed operands instead of hardcoded `500`, `49%`, `800`, and `75%` literals. Covered in `tests/regression/test_share_structure_query.mjs`. |

---

## 3. Round-1 Remediation Matrix (6 Findings from `1fb77b2`, Fixed in `0274868`)

- **Finding 1** (+ `hasExclusiveAccountingJournalScope` `'ACRA'` ASC mapping): multi-amount free-form proposal gating and `UNRECOGNIZED` demonstrative prior reference.
- **Finding 2a & 2b:** narrowed incomplete-prior monetary inheritance and fixed `App.tsx` uncommitted display `priorScenario: null`.
- **Finding 3** (+ `USD300k` compact currency regex): propagated top-level FX fields onto FVOCI/FVTPL projections.
- **Finding 4:** comma-separated `instead of` amendment handling and clearing stale `actualEvents`/`accountingEvents`.
- **Finding 5:** fixed literal `'\\n\\n'` in offline `UNRECOGNIZED` fallback message.

---

## 4. Local Verification on Latest Remediated Tree

All targeted regression suites, `npm run lint`, and `npm run build` passed after Round-2 fixes:
- `tests/regression/test_phase1_bookkeeping_stability.mjs` — **PASS** (Round 1 + all Round 2 `R2-F1..F9`)
- `tests/regression/test_share_structure_query.mjs` — **PASS** (including `R2-F10`)
- `tests/regression/test_step1_lease_dates.mjs` — **PASS**
- `tests/regression/test_fx_missing_fact_integrity.mjs` — **PASS**
- `tests/regression/test_followup_accounting_state.mjs` — **PASS** (`17/17`)
- `tests/regression/test_followup_fvoci_classification.mjs` — **PASS** (`12/12`)
- `tests/regression/test_basic_bookkeeping.mjs` — **PASS**
- `tests/regression/test_double_entry_reliability.mjs` — **PASS**
- `tests/regression/test_step1_ppe_discount_integrity.mjs` — **PASS**
- `tests/regression/test_step1_payroll_cpf_accuracy.mjs` — **PASS**
- `tests/regression/test_configured_journal_advisory_boundary.mjs` — **PASS**
- `tests/regression/test_ai_first_advisory_phase1.mjs` — **PASS**
- `npm run lint` (`oxlint`) — **PASS** (`0` errors)
- `npm run build` (`tsc -b && vite build && build_cloudflare_worker.mjs`) — **PASS**

---

## 5. Next Steps

1. **Close Phase 1 (PR #31):** Confirm GitHub Actions full CI (`197/197` offline suites) is green on the pushed Round-2 commit and complete a fresh independent review, then merge PR #31 only upon explicit user approval.
2. **Start Phase 2 (`Batch 1A` → `Batch 1B` + `NEW-04`)** per [`docs/roadmap/unified_bookkeeping_and_platform_roadmap_20261128.md`](../roadmap/unified_bookkeeping_and_platform_roadmap_20261128.md).
3. **Phase 3 (Authorized Bounded Live-Gemini Acceptance)** → **Phase 4 (`Batch 2`: `AUD-01..03`)** → **Phase 5 (`Batches 3 & 4`)**.
