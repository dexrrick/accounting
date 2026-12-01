# Handover: Phase 1 Bookkeeping-Stability & Multi-Turn Context Batch (Remediated)

> **Handover Target:** ChatGPT / Codex continuation or final merge sign-off
> **Repository:** [`dexrrick/accounting`](https://github.com/dexrrick/accounting)
> **Working Branch:** `gemini/phase1-bookkeeping-stability-20261128`
> **Draft PR:** [#31 — feat(bookkeeping): Phase 1 bookkeeping stability, multi-turn context, roadmap & handover](https://github.com/dexrrick/accounting/pull/31)
> **Base Commit (`origin/main`):** `4aa71a9c8e9a826257e16313711db1c1a39d1706` (*Merge PR #30: Generalize journal routing and validation*)
> **Prior NO-GO Commit:** `1fb77b2` (handover `8ee7a25`) — **All 6 NO-GO findings + 2 additional discovered edge cases are now FIXED in the latest commit on this branch**
> **Roadmap Document:** [`docs/roadmap/unified_bookkeeping_and_platform_roadmap_20261128.md`](../roadmap/unified_bookkeeping_and_platform_roadmap_20261128.md)
> **Governing Charter:** [`docs/PROJECT_CHARTER.md`](../PROJECT_CHARTER.md) & [`AGENTS.md`](../../AGENTS.md)

---

## 1. Current State

All **6 independent-review findings** from the NO-GO review of `1fb77b2` (plus two related edge cases uncovered during remediation: `hasExclusiveAccountingJournalScope` `'ACRA'` ASC mapping and `journalIntegrity.ts` compact `USD300k` regex) have been fixed, covered by targeted regression tests, verified locally across 12 targeted regression suites + `npm run lint` + `npm run build`, and pushed to **PR #31** (`gemini/phase1-bookkeeping-stability-20261128`).

> **Independent Re-Review Note:** A Flash adversarial re-reviewer subagent hit platform quota (`generic::resource_exhausted: Individual quota reached`) before returning; supervisor adversarial inspection verified the entire `git diff` directly (including tightening cross-turn candidate amount separation so Turn 1 + Turn 2 amounts cannot sum). An independent re-review in a fresh session (or by ChatGPT/Codex) plus GitHub Actions CI (`197/197` suites) on this remediated commit completes the Phase 1 merge gate.

**Live-testing hold respected:** Zero live AI provider or external official-source calls were executed. No changes were merged to `main` or deployed.

---

## 2. Remediation Matrix (All 6 Review Findings Resolved)

| Finding | Severity | Status | Files Changed | Fix & Regression Coverage |
|---|---|---|---|---|
| **Finding 1** (+ `hasExclusiveAccountingJournalScope` & cross-turn separation) | HIGH | **FIXED** | `src/services/transactionUnderstandingService.ts`, `src/services/geminiService.ts`, `src/services/committedJournal.ts` | Added `extractAllExplicitMonetaryAmounts[Sync]` and bounded integer-cent subset-sum check `isAmountSupportedByCandidates` evaluating `currentAmountCents` and `priorAmountCents` **separately** (accepting single-turn splits like `1,200 + 600 = 1,800` and multi-turn partial splits matching `1,800`, while rejecting hallucinated `9,999` and cross-turn sums `1,800 + 1,200 = 3,000`). Updated `hasExclusiveAccountingJournalScope` to allow `'ACRA'` in `classification.authorities` only when `!taxAnalysisRequired && !regulatoryAnalysisRequired && !domains.includes('ACRA_COMPANIES')` (while `issues.every(...)` continues enforcing `ACCOUNTING` + `PREPARE_JOURNAL` + `ACCOUNTING_STANDARDS`/`IFRS_FOUNDATION`), and recognized `hasDemonstrativePriorReference` on incomplete `UNRECOGNIZED` priors. Covered by Findings 1a–1d in `test_phase1_bookkeeping_stability.mjs`. |
| **Finding 2a** | HIGH | **FIXED** | `src/services/committedJournal.ts` | Guarded incomplete-prior monetary inheritance against unrelated standalone `"prepare the journal entry for ..."` requests lacking demonstrative/explicit prior references or matching `scenarioType`, and required `priorContext.outstandingBalances.length > 0` for `settlement`/`partial_settlement` follow-ups (`isSupportedFollowUp`). Covered by Finding 2a assertions in `test_phase1_bookkeeping_stability.mjs`. |
| **Finding 2b** | HIGH | **FIXED** | `src/App.tsx` | Passed `null` instead of stale `committedJournalScenario` as `priorScenario` to `getDisplayableUncommittedJournalGroups` at both `recallEvidenceTexts` (`L126-132`) and `activeUserTexts` (`L403-408`) call sites, since both evidence arrays are already strictly bounded by `buildAnalysisConversationHistory`. Covered by Finding 2b in `test_phase1_bookkeeping_stability.mjs`. |
| **Finding 3** (+ `USD300k` monetary regex fix) | MEDIUM | **FIXED** | `src/engine/scenarioParser.ts`, `src/verification/journalIntegrity.ts` | Propagated `purchaseDate`, `purchaseAmountForeign`, `purchaseFxRate`, `saleDate`, `saleAmountForeign`, `saleFxRate`, `assetName`, and `quantity` onto hypothetical `FVOCI`/`FVTPL` projections so `calculateDoubleEntries(fvociProjection, 'SFRS_I')` returns both projected groups. Also fixed `CURRENCY_PREFIXED_AMOUNT_REGEX` in `journalIntegrity.ts:164` using `(?=\s*\d)` lookahead so compact amounts (`USD300k`, `USD400k`, `SGD5,000`) pass `hasMonetaryEvidence` while non-currency tokens (`form10`) remain `false`. Covered in both `test_phase1_bookkeeping_stability.mjs` and `test_followup_fvoci_classification.mjs` (`12/12` PASS). |
| **Finding 4** | MEDIUM | **FIXED** | `src/engine/basicTransactions.ts` | Stopped `targetText` negated-span stripping at commas and contrast clauses (`instead of PayNow, the money was kept in the cash till`, `not in cash but by bank transfer`), and cleared stale `actualEvents` / `accountingEvents` (`undefined`) on amended `BASIC_BOOKKEEPING` scenarios so `extractAccountingContext` rebuilds fresh events from the amended groups. Covered by Finding 4 in `test_phase1_bookkeeping_stability.mjs`. |
| **Finding 5** | LOW | **FIXED** | `src/services/geminiService.ts` | Replaced literal `'\\n\\n'` with `'\n\n'` in offline `UNRECOGNIZED` fallback message (`renderStructuredOfflineResponse`). Covered by Finding 5 in `test_phase1_bookkeeping_stability.mjs`. |

---

## 3. Local Verification on Remediated Tree

All 12 targeted regression suites, `npm run lint`, and `npm run build` passed on the final remediated tree:
- `tests/regression/test_phase1_bookkeeping_stability.mjs` — **PASS**
- `tests/regression/test_followup_fvoci_classification.mjs` — **PASS** (`12/12`)
- `tests/regression/test_configured_journal_advisory_boundary.mjs` — **PASS**
- `tests/regression/test_basic_bookkeeping.mjs` — **PASS**
- `tests/regression/test_double_entry_reliability.mjs` — **PASS**
- `tests/regression/test_step1_ppe_discount_integrity.mjs` — **PASS**
- `tests/regression/test_step1_payroll_cpf_accuracy.mjs` — **PASS**
- `tests/regression/test_fx_missing_fact_integrity.mjs` — **PASS**
- `tests/regression/test_followup_accounting_state.mjs` — **PASS**
- `tests/regression/test_ai_first_advisory_phase1.mjs` — **PASS**
- `tests/regression/test_share_structure_query.mjs` — **PASS**
- `tests/regression/test_semantic_question_understanding.mjs` — **PASS**
- `npm run lint` (`oxlint`) — **PASS** (`0` errors)
- `npm run build` (`tsc -b && vite build && build_cloudflare_worker.mjs`) — **PASS**

---

## 4. Next Steps

1. **Close Phase 1 (PR #31):** Confirm GitHub Actions full CI (`197/197` offline suites) is green on the latest remediated commit and perform a quick independent re-review of the remediation diff (since the Flash re-reviewer hit quota), then merge PR #31 upon user approval.
2. **Start Phase 2 (`Batch 1A` → `Batch 1B` + `NEW-04`)** per [`docs/roadmap/unified_bookkeeping_and_platform_roadmap_20261128.md`](../roadmap/unified_bookkeeping_and_platform_roadmap_20261128.md):
   - **Batch 1A (Strictly Behaviour-Preserving):** `B1-01` (`onUsage` token & cached-token telemetry in `aiTransport.ts`, `telemetry.ts`, `geminiService.ts`, `azureOpenAiService.ts` — ensuring deterministic early returns do not zero out accumulated `interpretSemanticQuestion` tokens), `B1-02` (remove dead `authorityEvidenceMessage` at `geminiService.ts:1428` and deduplicate fallback rendering), `B1-03` + repo hygiene (`FinancialImpact.tsx` + 3 zero-reference exports, `.oxlintrc.json` ignores, `codeSplitting: false` in `build_cloudflare_worker.mjs`).
   - **Batch 1B + `NEW-04`:** OpenAI/Azure `AccountingGuardrailValidator` parity, early non-Gemini image rejection, fail-fast `4xx`/`429` SSE handling, `formatGroundedSystemPrompt` contiguous static prefix, and OpenAI/Azure history condensation + `evidenceQuality` assistant-turn stripping.
3. **Phase 3 (Authorized Bounded Live-Gemini Acceptance)** → **Phase 4 (`Batch 2`: `AUD-01..03`)** → **Phase 5 (`Batches 3 & 4`)**.
