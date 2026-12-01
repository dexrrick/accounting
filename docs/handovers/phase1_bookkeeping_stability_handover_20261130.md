# Handover: Phase 1 Bookkeeping-Stability & Multi-Turn Context Batch

> **Handover Target:** ChatGPT / Codex continuation session
> **Repository:** [`dexrrick/accounting`](https://github.com/dexrrick/accounting)
> **Working Branch:** `gemini/phase1-bookkeeping-stability-20261128`
> **Draft PR:** [#31 — feat(bookkeeping): Phase 1 bookkeeping stability, multi-turn context, roadmap & handover](https://github.com/dexrrick/accounting/pull/31)
> **Reviewed Application Commit:** `1fb77b24f1e900e944c0a7e12892546e0deff193` (based on `origin/main` @ `4aa71a9c8e9a826257e16313711db1c1a39d1706`)
> **Independent Review Verdict on `1fb77b2`:** **NO-GO** (CI `197/197` PASS, but **2 High**, **2 Medium**, and **1 Low** verified findings must be addressed before merge)
> **Roadmap Document:** [`docs/roadmap/unified_bookkeeping_and_platform_roadmap_20261128.md`](../roadmap/unified_bookkeeping_and_platform_roadmap_20261128.md)
> **Governing Charter:** [`docs/PROJECT_CHARTER.md`](../PROJECT_CHARTER.md) & [`AGENTS.md`](../../AGENTS.md)

---

## 1. Current State & Stopping Point

Phase 1 (`BK-01`..`04`, `NEW-01`..`03`, `NEW-05`) is implemented on `gemini/phase1-bookkeeping-stability-20261128` (`1fb77b2`), **GitHub Actions CI (`197/197` registered offline suites + lint + build + Cloudflare Workers build) is GREEN**, and an **independent adversarial code review** has completed with a **NO-GO** verdict identifying 5 concrete, source-verified defects (3 introduced/exposed in PR #31 and 2 pre-existing on `main` `4aa71a9`).

Per user direction, work has **stopped cleanly right after pushing the review findings** to GitHub so ChatGPT/Codex can apply the targeted remediation fixes directly on this branch, re-run review & CI, and then continue sequentially through Phases 2–5 of the roadmap.

**Live-testing hold respected:** Zero live AI provider or external official-source calls were executed. No changes were merged to `main` or deployed.

---

## 2. Verification Summary on Reviewed Commit `1fb77b2`

| Check | Result | Evidence |
|---|---|---|
| **GitHub Actions CI (`Build & Regression Test Suite`)** | **PASS (`197/197` registered suites, `333.20s`)** | [Run #46600585279 / Job #142480516046](https://github.com/dexrrick/accounting/actions/runs/46600585279/job/142480516046) — lint, `tsc -b`, Vite, Worker build, and full `npm test` all green. |
| **Cloudflare Workers Build** | **PASS** | `Workers Builds: accounting` succeeded on `1fb77b2`. |
| **Local Targeted Suites (9 suites) + `npm run lint` + `npm run build`** | **PASS** | `test_phase1_bookkeeping_stability.mjs`, `test_share_structure_query.mjs`, `test_basic_bookkeeping.mjs`, `test_double_entry_reliability.mjs`, `test_configured_journal_advisory_boundary.mjs`, `test_step1_payroll_cpf_accuracy.mjs`, `test_step1_ppe_discount_integrity.mjs`, `test_ai_first_advisory_phase1.mjs`, `test_followup_accounting_state.mjs`. |
| **Independent Adversarial Code Review (`1fb77b2`)** | **NO-GO** | Double-entry balancing, `BigInt`/cent precision, `BK-01`/`BK-02`/`BK-03`/`NEW-01`/`NEW-05` core guards, and calendar-date rejection passed; **5 verified defects** recorded below. |

---

## 3. Verified Independent Review Findings on `1fb77b2` (All Confirmed in Source)

### 3.1 PR #31 Blocking Findings (Fix Before Merging PR #31)

#### Finding 1 — [HIGH] `strictFreeFormProposal` in `validateJournalResponse` rejects valid multi-amount/split free-form journals and skips amount verification on no-amount multi-turn follow-ups
- **Location:** `src/services/geminiService.ts:1245-1296` (and `src/services/transactionUnderstandingService.ts:529-531`)
- **Root Cause:**
  1. `extractExplicitMonetaryAmountSync(userInput)` returns only the *first* currency-denominated amount in `userInput`. When `strictFreeFormProposal` is `true` and `amountCents !== undefined`, `explicitAmountEvidence` enforces `debitCents === amountCents && creditCents === amountCents` and `groups.length === 1`.
  2. Conversely, when `amountCents === undefined` on a multi-turn follow-up (`hasPriorContextAmount === true`), `explicitAmountEvidence` is set to `undefined`, so `validateJournalGroups` bypasses Rule 6 without verifying that the AI's proposed total matches the prior turn's established amount.
- **Concrete Reproductions:**
  1. *Single-turn split:* `"Paid SGD 1,200 by bank and SGD 600 in cash for workspace membership. Prepare the journal entry."` → `extractedCurrentAmount` is `1200`, balanced 3-line journal total is `1800` → rejected (`explicitAmountEvidence = false`).
  2. *Multi-turn partial split:* Turn 1 `"We incurred monthly workspace membership of SGD 1,800."` → Turn 2 `"Prepare the journal entry for that expense with SGD 1,200 paid by bank and the rest in cash."` → `amountCents` is `120000` vs `debitCents = 180000`; `amountCents !== undefined` overrides `hasPriorContextAmount` and rejects the valid journal.
  3. *Multi-turn hallucinated amount:* Turn 2 `"Prepare the journal entry for that expense split between bank and cash."` → if the AI hallucinates `SGD 9,999` instead of `SGD 1,800`, `validateJournalGroups` currently accepts it because `hasPriorContextAmount === true` skips Rule 6.
- **Recommended Minimal Fix:** Collect all explicitly stated SGD monetary amounts from current `userInput` and verified same-transaction prior/image facts; accept when proposed `debitCents`/`creditCents` matches a stated amount or valid component sum (and on no-amount multi-turn follow-ups where `activeScenario?.amount` is established, require matching that established amount rather than accepting arbitrary figures).

#### Finding 2b — [HIGH] `App.tsx` passes stale `committedJournalScenario` as `priorScenario`, hiding valid multi-turn uncommitted proposals
- **Location:** `src/App.tsx:123-133`, `src/App.tsx:400-408`, and `src/services/committedJournal.ts:206-216`
- **Root Cause:** `activeUserTexts` / `recallEvidenceTexts` are already scoped to the current analysis boundary (`analysisStartMessageId`), yet `App.tsx` passes `committedJournalScenario` as `priorScenario` to `getDisplayableUncommittedJournalGroups`. When `committedJournalScenario` still holds an *earlier unrelated* committed journal, `sameTransactionPrior` evaluates `false`, so `committedJournal.ts:210` sets `allowContextEvidenceTexts = false` — discarding Turn 2's user text and returning `[]`.
- **Concrete Reproduction:**
  - Turn 1: `"Paid rent of SGD 1,800 by bank transfer."` (commits Turn 1 to `committedJournalScenario`).
  - Turn 2: `"We incurred monthly workspace membership of SGD 1,800."` (not a new committed journal; `committedJournalScenario` stays Turn 1).
  - Turn 3: `"Prepare the journal entry for that expense split between bank and cash."` → `geminiService` returns a valid `AI_PROPOSED` journal, but `App.tsx:403-408` passes `priorScenario = Turn 1` → `allowContextEvidenceTexts = false` → `currentUncommittedGroups = []` → UI shows Turn 1's old rent journal instead of the new proposal.
- **Recommended Minimal Fix:** Pass `null` as `priorScenario` in `App.tsx:127-132` and `403-408` when `evidenceTexts` is already bounded to the current analysis (`analysisStartMessageId`), or distinguish analysis-local user evidence from cross-boundary prior committed journals.

#### Finding 4 — [MEDIUM] Payment-method amendment fails on `"instead of <old>, <new>"` and leaves `actualEvents` stale
- **Location:** `src/engine/basicTransactions.ts:3672` and `src/engine/basicTransactions.ts:3764-3773`
- **Root Cause:**
  1. Line `3672`: `query.replace(/\b(?:instead\s+of|rather\s+than|not)\s+([^.!?;]+)/gi, ' ')` greedily strips everything after `"instead of"` until sentence end, deleting comma-separated replacement clauses.
  2. Lines `3764-3773`: `resolveBasicOwnerDrawingsFollowUp` updates `directGroups` / `committedDirectGroups` without updating or clearing `actualEvents` / `accountingEvents`.
- **Concrete Reproduction:** Turn 1 `"On 26/11/2026, we sold goods to a customer for SGD 850 via PayNow."` → Turn 2 `"Actually, instead of PayNow, the money was kept in the cash till."` → `targetText` strips everything after `instead of`, `targetAccountRes.account` is `undefined`, and the amendment fails.
- **Recommended Minimal Fix:** Stop negated-span stripping at comma/clause boundaries (e.g., `[^.!?;,]+` / clause conjunctions) and update or clear `actualEvents` / `accountingEvents` whenever `resolveBasicOwnerDrawingsFollowUp` amends a `BASIC_BOOKKEEPING` journal.

---

### 3.2 Pre-Existing Defects on `main` (`4aa71a9`) Uncovered During Review (Fix Alongside PR #31 or Immediate Follow-Up)

#### Finding 2a — [HIGH] `hasSameTransactionPriorMonetaryEvidence` leaks prior amounts on unrelated turns
- **Location:** `src/services/committedJournal.ts:103-130` (interacting with `src/services/conversationBoundary.ts:551`)
- **Root Cause & Reproductions:**
  1. Line `104`: `if (!prior.isComplete && (prior.missingFields?.length ?? 0) > 0) return true;` grants `hasPriorContextAmount = true` for *any* query where `assessConversationRelation` returns `'RELATED'` (which `conversationBoundary.ts:551` does whenever `missingFields.length > 0`). An incomplete `prior` that already has `amount` lets an unrelated amountless query (`"Prepare the journal entry for office utilities on 28/11/2026."`) inherit `hasPriorContextAmount = true`.
  2. Lines `122-130`: After a fully settled expense (`"Paid rent of SGD 1,800 by bank transfer."`, `outstandingBalances.length === 0`), `understandTransactionSync` treats `"We remitted the membership fee on 28/11/2026."` as `followUpAnalysis.isFollowUp = true` (because `remitted` is a payment verb and `prior` has `underlyingTransaction`), causing `hasSameTransactionPriorMonetaryEvidence` to return `true`.
- **Recommended Minimal Fix:** Only treat `followUpAnalysis.isFollowUp` as same-transaction when the prior scenario actually has an applicable open balance (`outstandingBalances.length > 0`) or explicit target match (not a settlement verb on an already-settled expense), and require incomplete-prior inheritance to match a pending `missingField` or explicit prior-subject reference.

#### Finding 3 — [MEDIUM] `calculateDoubleEntries` wipes hypothetical `FVOCI`/`FVTPL` projections on `EQUITY_INVESTMENT_FX`
- **Location:** `src/engine/accountingEngine.ts:54-67` & `src/engine/scenarioParser.ts:4927-4956`
- **Root Cause:** On a hypothetical measurement-basis follow-up (`"What if the investment is FVOCI? Show the double entry."`), `scenarioParser.ts:4928` keeps `scenarioType: 'EQUITY_INVESTMENT_FX'` and sets `isHypothetical: true` + `directGroups: proj.projectedGroups`, storing FX details inside `underlyingTransaction` without copying `purchaseDate`, `purchaseAmountForeign`, or `purchaseFxRate` to top-level `scenario`. When `App.tsx:395` calls `calculateDoubleEntries(scenario, 'SFRS_I')`, `hasCompleteFxFacts` evaluates `false` and returns `{ groups: [] }`, blanking out the projected journal in the UI.
- **Recommended Minimal Fix:** Copy top-level FX fields (`purchaseDate`, `purchaseAmountForeign`, `purchaseFxRate`, and disposal fields if present) from `convContext.underlyingTransaction` in `scenarioParser.ts:4928`, or allow `accountingEngine.ts:54` to read fallback FX fields from `scenario.underlyingTransaction` / validated `isHypothetical` `projectedGroups`.

#### Finding 5 — [LOW] Literal `\\n\\n` escape in offline `UNRECOGNIZED` message
- **Location:** `src/services/geminiService.ts:1987`
- **Root Cause:** `'### Unsupported transaction offline\\n\\nThis transaction type...'` renders literal `\n\n` characters instead of line breaks.
- **Recommended Minimal Fix:** Replace `\\n\\n` with `\n\n`.

### 3.3 Non-Blocking Charter Note
- `extractExplicitTransactionDate`, `resolveCashOrBankAccount`, `hasSameTransactionPriorMonetaryEvidence`, and `hasMonetaryEvidence` are narrow deterministic safeguards aligned with `docs/PROJECT_CHARTER.md` §1 and §3. Avoid expanding regex-based NL templates further inside `src/engine/basicTransactions.ts` (`4,129` LOC); keep general natural-language phrasing on AI interpretation + engine validation.

---

## 4. Phase 1 Scope Already Delivered on `1fb77b2`

| Requirement ID | Status | Files Changed |
|---|---|---|
| **BK-01** (+ `CREDIT_SALE` parity) | Implemented & CI-green | `src/engine/basicTransactions.ts` |
| **BK-02** (explicit dates + invalid calendar rejection) | Implemented & CI-green | `src/engine/basicTransactions.ts`, `src/engine/scenarioParser.ts` |
| **BK-03** (cash till vs. bank + temporal `"till"` safety) | Implemented & CI-green | `src/engine/basicTransactions.ts`, `src/engine/scenarioParser.ts` |
| **NEW-01** (payroll COA codes `5010/5020/2060/2050` + individual-employee deferral) | Implemented & CI-green | `src/engine/basicTransactions.ts` |
| **BK-04** (advisory-failure recovery context) | Implemented & CI-green | `src/services/geminiService.ts` |
| **NEW-02** / **NEW-03** (multi-turn free-form validation & uncommitted display) | Implemented — **needs Findings 1 & 2b fixes above** | `src/services/geminiService.ts`, `src/services/committedJournal.ts`, `src/App.tsx` |
| **Basic follow-up amendments & open-balance settlements** | Implemented — **needs Finding 4 fix above** | `src/engine/basicTransactions.ts`, `src/services/factAmendmentService.ts`, `src/engine/scenarioParser.ts`, `src/services/conversationAccountingState.ts` |
| **NEW-05** (`shareTransferQuery.ts` fix + suite registration) | Implemented & CI-green | `src/engine/shareTransferQuery.ts`, `tests/regression/test_share_structure_query.mjs`, `scripts/run_all_tests.mjs` |

---

## 5. Exact Next Steps for Continuation (ChatGPT / Codex)

1. **Remediate the Review Findings on `gemini/phase1-bookkeeping-stability-20261128` (PR #31):**
   - Fix **Finding 1** (`geminiService.ts:1245-1296`), **Finding 2b** (`App.tsx:123-133, 400-408`), **Finding 4** (`basicTransactions.ts:3672, 3764-3773`), plus pre-existing **Finding 2a** (`committedJournal.ts:103-130`), **Finding 3** (`accountingEngine.ts:54-67` / `scenarioParser.ts:4927-4956`), and **Finding 5** (`geminiService.ts:1987`).
   - Add regression tests reproducing every finding above into `tests/regression/test_phase1_bookkeeping_stability.mjs` (and `test_followup_fvoci_classification.mjs` for Finding 3).
   - Re-verify `npm run lint`, `npm run build`, targeted suites, full CI (`197/197` green), and independent adversarial re-review (**PASS**), then mark PR #31 ready for user merge approval.
2. **Proceed to Phase 2 (`Batch 1A` → `Batch 1B` + `NEW-04`)** per [`docs/roadmap/unified_bookkeeping_and_platform_roadmap_20261128.md`](../roadmap/unified_bookkeeping_and_platform_roadmap_20261128.md):
   - **Batch 1A (Strictly Behaviour-Preserving):** `B1-01` (`onUsage` token + cached-token telemetry in `aiTransport.ts`, `telemetry.ts`, `geminiService.ts`, `azureOpenAiService.ts` — note: stop `profiler.setTokenCounts(0, 0, 0)` on deterministic early returns in `geminiService.ts` from wiping accumulated `interpretSemanticQuestion` tokens!), `B1-02` (remove dead `authorityEvidenceMessage` at `geminiService.ts:1428` and deduplicate fallback rendering), `B1-03` + repo hygiene (delete `FinancialImpact.tsx` + 3 dead exports, `.oxlintrc.json` ignores, `codeSplitting: false` in `build_cloudflare_worker.mjs`).
   - **Batch 1B + `NEW-04`:** OpenAI/Azure `AccountingGuardrailValidator` parity, early non-Gemini image rejection, fail-fast `4xx`/`429` SSE handling, `formatGroundedSystemPrompt` static prefix order, and OpenAI/Azure history condensation + `evidenceQuality` assistant-turn stripping.
3. **Then Phase 3 (Authorized Bounded Live-Gemini Acceptance)** → **Phase 4 (`Batch 2`: `AUD-01..03`)** → **Phase 5 (`Batches 3 & 4`)**.
