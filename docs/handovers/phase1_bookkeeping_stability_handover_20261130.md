# Handover: Phase 1 Bookkeeping-Stability & Multi-Turn Context Batch

> **Handover Target:** ChatGPT / Codex continuation session
> **Repository:** [`dexrrick/accounting`](https://github.com/dexrrick/accounting)
> **Working Branch:** `gemini/phase1-bookkeeping-stability-20261128`
> **Base Commit (`origin/main`):** `4aa71a9c8e9a826257e16313711db1c1a39d1706` (*Merge PR #30: Generalize journal routing and validation*)
> **Roadmap Document:** [`docs/roadmap/unified_bookkeeping_and_platform_roadmap_20261128.md`](../roadmap/unified_bookkeeping_and_platform_roadmap_20261128.md)
> **Governing Charter:** [`docs/PROJECT_CHARTER.md`](../PROJECT_CHARTER.md) & [`AGENTS.md`](../../AGENTS.md)

---

## 1. Current State & Reason for Handover

Phase 1 implementation was completed locally on `gemini/phase1-bookkeeping-stability-20261128` and passed targeted regression suites, lint, and production builds. The prior Gemini session paused near its usage limit during independent adversarial code review; we have since applied **3 supervisor adversarial hardening fixes** (detailed in Section 3), verified targeted suites + lint + build, and pushed everything cleanly to GitHub so ChatGPT/Codex can complete final independent review, full-suite CI/local verification, and proceed cleanly through the roadmap.

**Live-testing hold respected:** Zero live AI provider or external official-source calls were executed. No changes were pushed to `main`, and no deployments or merges were performed.

---

## 2. Phase 1 Scope Delivered on `gemini/phase1-bookkeeping-stability-20261128`

| Requirement ID | Status | Files Changed | Behaviour Delivered |
|---|---|---|---|
| **BK-01** (+ `CREDIT_SALE` parity) | Implemented | `src/engine/basicTransactions.ts` | Added `hasCompletedImmediateSettlement(query)` with negated/future/scheduled payment exclusions. `INVENTORY_PURCHASE_ON_CREDIT` and `CREDIT_SALE` now post immediate full payment directly to `Cash` (`1000`) or `Cash at Bank` (`1010`) with zero remaining payable/receivable, emit `paymentMethod` clarification if rail is missing/conflicting, fail closed (`paymentTerms`) on partial/deposit cues, and keep unpaid credit terms on `Trade Payables` / `Trade Receivables`. |
| **BK-02** | Implemented | `src/engine/basicTransactions.ts`, `src/engine/scenarioParser.ts` | Exported `extractExplicitTransactionDate(query)` supporting `DD/MM/YYYY`, `DD-MM-YYYY`, `YYYY-MM-DD`, and written month dates (`15 November 2026`, `5 Nov 2026`), ignoring due/payable/maturity/expiry dates (`payable on ...`, `due by ...`), and rejecting invalid calendar dates (`31/02/2026`, `29/02/2026`, `31 April 2026`) via strict `isValidYmd`. Replaced the `OFFICE_EQUIPMENT_PURCHASE`-only date check across all basic-bookkeeping templates and follow-up open-balance settlements (`scenarioParser.ts`). |
| **BK-03** | Implemented | `src/engine/basicTransactions.ts`, `src/engine/scenarioParser.ts` | Exported `resolveCashOrBankAccount(query, defaultMode)` unifying cash-vs-bank selection across `CASH_SALE`, `CUSTOMER_RECEIPT`, `SUPPLIER_PAYMENT`, `CURRENT_TAX_PAYMENT`, `OFFICE_EQUIPMENT_PURCHASE`, `expenseAccounts`, and open-balance settlements (`scenarioParser.ts`). Maps explicit physical cash custody (`cash till`, `in/into/from/to/out of the till`, `cash register`, `cash drawer`, `cash box`, `cash on hand`, `physical cash`, `petty cash`) to `1000 Cash`, PayNow/GIRO/cheque/bank transfer to `1010 Cash at Bank`, and emits conflict/clarification when both appear. |
| **NEW-01** | Implemented | `src/engine/basicTransactions.ts` | Aligned payroll account codes across `basicTransactions.ts` to match `scenarioParser.ts` (`5100→5010`, `5110→5020`, `2110→2060`, `2120→2050`) while preserving all existing `accountName` strings. Expanded `hasStatutoryPayrollCalcCues` so individual-employee salary prompts (*"paid monthly salary of SGD 5,000 to our employee by bank transfer"*) defer to `PAYROLL_CPF_SALARY`'s residency/age/pay-period gate rather than committing CPF/SDL-free entries. |
| **Follow-up Amendments & Open-Balance Settlements** | Implemented | `src/engine/basicTransactions.ts`, `src/services/factAmendmentService.ts`, `src/engine/scenarioParser.ts`, `src/services/conversationAccountingState.ts` | 1. Scoped single-group `BASIC_BOOKKEEPING` follow-up amendments (date, cash/till vs. bank switch stripping `instead of` / `rather than` / `not`, and single-amount update) in `resolveBasicOwnerDrawingsFollowUp` with `factAmendments` provenance.<br>2. Stripped date tokens in `factAmendmentService.ts:parseAmount` so dates (`27/11/2026`) are never parsed as replacement monetary amounts.<br>3. Prevented `matchBasicTransaction` from hijacking open-balance follow-up settlements (`calculateAccountingDelta`), and mapped `Trade Receivables`→`customer` / `Trade Payables`→`supplier` in `deriveAccountingStateFromEvents`. |
| **BK-04** | Implemented | `src/services/geminiService.ts` | Threaded `currentScenario` and user `evidenceTexts` into `createGroundedSynthesisFailureResponse` → `createCurrentDeterministicJournalScenario` → `updateCommittedJournalScenario`, preserving valid same-transaction follow-up settlements (*"settle the remaining balance"*) when a separate statutory answer fails. |
| **NEW-02** | Implemented | `src/services/geminiService.ts` | Updated `validateJournalResponse` to evaluate `hasPriorContextAmount` / `hasImageEvidence` before `explicitAmountEvidence`, support balanced multi-line (`>=2` lines) SGD free-form proposals, and allow prior-turn/image monetary evidence when current `amountCents === undefined` while keeping single-turn unstated/date-only and mismatched-amount proposals rejected. |
| **NEW-03** | Implemented | `src/services/committedJournal.ts`, `src/App.tsx` | Added optional `priorScenario` parameter to `getDisplayableUncommittedJournalGroups` and passed current-analysis user `evidenceTexts` + `committedJournalScenario` from both call sites in `src/App.tsx`. |
| **NEW-05** | Implemented | `src/engine/shareTransferQuery.ts`, `tests/regression/test_share_structure_query.mjs`, `scripts/run_all_tests.mjs` | Fixed falsy index-`0` bug (`holdingB?.index !== undefined`) and greedy unit-capture regex in `shareTransferQuery.ts`, updated `test_share_structure_query.mjs` assertions to match current accurate output (`800 shares (78.40%)` / `500 shares (50.00%)`), and registered both `test_share_structure_query.mjs` and `test_phase1_bookkeeping_stability.mjs` as `smoke` suites in `scripts/run_all_tests.mjs`. |

---

## 3. Supervisor Adversarial Fixes Applied Prior to Handover

During supervisor diff review before push, three edge-case defects were identified and fixed immediately (with regression tests added to `tests/regression/test_phase1_bookkeeping_stability.mjs`):
1. **Removed bare `\btill\b` collision** in `resolveCashOrBankAccount` and `CASH_SALE.patterns` (`src/engine/basicTransactions.ts`), so temporal English `"till"` (meaning *"until"*, e.g. *"Paid rent till 30/11/2026 by bank transfer"* or *"payment deferred till next month"*) never triggers `Cash` (`1000`) or `CASH_SALE`.
2. **Hardened `hasCompletedImmediateSettlement`** (`src/engine/basicTransactions.ts`) against negated bare verbs (*"did not pay immediately by bank transfer"*) and future/scheduled passive wording (*"will be settled by bank transfer next month"*, *"payable by bank transfer within 30 days"*).
3. **Scoped deterministic `BASIC_BOOKKEEPING` amendments strictly to `directGroups.length === 1`** (`src/engine/basicTransactions.ts:resolveBasicOwnerDrawingsFollowUp`) so date/account corrections cannot silently rewrite historical purchase dates in multi-group cumulative settlement histories.

---

## 4. Verification Performed vs. Remaining Checks

### Verified Locally on Final Commit
- Targeted regression suites:
  - `tests/regression/test_phase1_bookkeeping_stability.mjs` — **PASS**
  - `tests/regression/test_share_structure_query.mjs` — **PASS**
  - `tests/regression/test_basic_bookkeeping.mjs` — **PASS**
  - `tests/regression/test_double_entry_reliability.mjs` — **PASS**
  - `tests/regression/test_configured_journal_advisory_boundary.mjs` — **PASS**
  - `tests/regression/test_step1_payroll_cpf_accuracy.mjs` — **PASS**
  - `tests/regression/test_step1_ppe_discount_integrity.mjs` — **PASS**
  - `tests/regression/test_ai_first_advisory_phase1.mjs` — **PASS**
  - `tests/regression/test_followup_accounting_state.mjs` — **PASS**
- `npm run lint` (`oxlint`) — **PASS** (`0` errors)
- `npm run build` (`tsc -b && vite build && build_cloudflare_worker.mjs`) — **PASS**

### Pending Before Merging Phase 1 to `main`
1. **Full `npm test` (`197/197` offline suites) & GitHub Actions CI green** on this branch / PR.
2. **Independent adversarial code review (PASS / NO-GO)** on the final diff of `gemini/phase1-bookkeeping-stability-20261128`, checking in particular:
   - Whether `NEW-02` (`src/services/geminiService.ts:validateJournalResponse`) should additionally cross-check that a multi-turn `UNRECOGNIZED` AI proposal's total matches `activeScenario.amount` (when `amountCents === undefined` and `activeScenario?.amount > 0`) so an AI cannot hallucinate a different dollar figure on Turn 2.
   - Multi-amount partial immediate payment on credit terms (e.g., *"buys SGD 3,500 of inventory on 30-day credit terms, paid SGD 1,000 immediately by bank transfer"*) — confirm fail-closed behavior produces a clear `paymentTerms` clarification rather than silent omission.
   - Browser/UI replay of the full workflow (*Dated credit purchase → partial settlement → cash-till final settlement → standalone sale + date/till correction → journal recall → unrelated new transaction → failed/cancelled request*).
3. **Merge Phase 1 only after #1 and #2 pass.**

---

## 5. Exact Next Steps for ChatGPT / Codex

1. **Finish Phase 1 Gate (`gemini/phase1-bookkeeping-stability-20261128`):**
   - Run independent adversarial diff review on this branch + verify GitHub Actions CI (`197/197` suites) passes.
   - Fix any review findings cleanly, record commit SHA & acceptance summary, and await user merge approval.
2. **Proceed to Phase 2 (`Batch 1A` → `Batch 1B` + `NEW-04`)** per [`docs/roadmap/unified_bookkeeping_and_platform_roadmap_20261128.md`](../roadmap/unified_bookkeeping_and_platform_roadmap_20261128.md):
   - Start with strictly behaviour-preserving **Batch 1A** (`B1-01` `onUsage` token & cached-token telemetry, `B1-02` dead authority rendering removal, `B1-03` dead-code & `.oxlintrc.json` / Worker build cleanup).
   - Follow with **Batch 1B + `NEW-04`** (OpenAI/Azure `AccountingGuardrailValidator` parity, early non-Gemini image rejection, fail-fast `4xx`/`429` SSE handling, `formatGroundedSystemPrompt` static-prefix ordering, OpenAI/Azure history condensation & `evidenceQuality` filtering).
3. **Then Phase 3 (Authorized Live-Gemini Acceptance)** → **Phase 4 (`Batch 2`: `AUD-01..03`)** → **Phase 5 (`Batches 3 & 4`)**, keeping live-provider calls gated on explicit user authorization and budget caps.
