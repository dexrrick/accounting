# Unified Bookkeeping & Platform Roadmap (`main` @ `4aa71a9`)

> **Governance & Baseline**
> - **Repository:** [`dexrrick/accounting`](https://github.com/dexrrick/accounting)
> - **Baseline Commit:** `origin/main` @ `4aa71a9c8e9a826257e16313711db1c1a39d1706` (*Merge PR #30: Generalize journal routing and validation*; CI `195/195` PASS)
> - **Governing Architecture:** [`docs/PROJECT_CHARTER.md`](../PROJECT_CHARTER.md) & [`AGENTS.md`](../../AGENTS.md)
> - **Prior Plan & Audit Provenance:** Branch `gemini/code-simplification-audit-20261127` (`docs/code-simplification-audit-20261127/accounting_audit_report.md` & `pre_implementation_verification_20261127.md`), [`docs/multi_authority_workstreams_plan.md`](../multi_authority_workstreams_plan.md), and [`artifacts/phase2-acceptance-20261111/ACCEPTANCE_REVIEW.md`](../../artifacts/phase2-acceptance-20261111/ACCEPTANCE_REVIEW.md)
> - **Status Date:** 28–30 November 2026

---

## 1. Synthesis of Independent Reviews on `4aa71a9`

With **PR #26** (Phase 3 bookkeeping templates), **PR #28** (Step 1 accounting accuracy `ACC-01`, `ACC-02`, `ACC-04`, `ACC-05`, `ACC-06`), **PR #29** (`ACC-03` FX evidence + `requestDeadline.ts`), and **PR #30** (generalized journal routing) merged into `main`, two independent reviews (peer bookkeeping audit + supervisor architectural/AI-pipeline audit) converged on the same immediate priority and complementary defects:

| Finding ID | Severity | Area | Summary | Target Phase |
|---|---|---|---|---|
| **BK-01** | HIGH | `src/engine/basicTransactions.ts` | Paid purchase/sale despite credit terms (*"on 30-day credit terms, but pays immediately by bank transfer"*) recorded as unpaid `Trade Payables` / `Trade Receivables`. | **Phase 1 (Implemented on branch)** |
| **BK-02** | MEDIUM | `src/engine/basicTransactions.ts` | Explicit transaction dates (`15/11/2026`, ISO, written dates) ignored outside `OFFICE_EQUIPMENT_PURCHASE` and replaced with today's date (`new Date()`). | **Phase 1 (Implemented on branch)** |
| **BK-03** | MEDIUM | `src/engine/basicTransactions.ts` | Physical cash custody (*"cash till"*, *"cash register"*, *"cash drawer"*) posted to `Cash at Bank` across inconsistent inline cash checks. | **Phase 1 (Implemented on branch)** |
| **BK-04** | MEDIUM | `src/services/geminiService.ts` | Advisory-failure journal recovery (`createCurrentDeterministicJournalScenario`) revalidated with `previous = null`, dropping valid same-transaction follow-up settlements (*"settle the remaining balance"*). | **Phase 1 (Implemented on branch)** |
| **NEW-01** | HIGH | `src/engine/basicTransactions.ts` vs `src/engine/scenarioParser.ts` | `SALARY_PAYMENT` / `SALARY_ACCRUAL` intercepted individual employee salary queries before `PAYROLL_CPF_SALARY`, committing CPF/SDL-free entries and using conflicting payroll COA codes (`5100/5110/2110/2120` vs `5010/5020/2060/2050`). | **Phase 1 (Implemented on branch)** |
| **NEW-02** | MEDIUM–HIGH | `src/services/geminiService.ts` | `validateJournalResponse` forced `explicitAmountEvidence = false` on valid multi-turn or multi-line (>2-line) free-form `UNRECOGNIZED` proposals. | **Phase 1 (Implemented on branch)** |
| **NEW-03** | MEDIUM | `src/App.tsx` & `src/services/committedJournal.ts` | `getDisplayableUncommittedJournalGroups` called in `App.tsx` without conversation `evidenceTexts` / `priorScenario`, hiding valid multi-turn `AI_PROPOSED`/`CONDITIONAL` journals. | **Phase 1 (Implemented on branch)** |
| **NEW-05** | LOW | `src/engine/shareTransferQuery.ts` | Pre-existing `test_share_structure_query.mjs` failure due to `holdingB?.index ? ... : 0` (falsy at index `0`) and greedy `([a-z0-9]+)?` matching `"50"` out of `"500 units"`. | **Phase 1 (Implemented on branch)** |
| **NEW-04** | MEDIUM | `src/services/azureOpenAiService.ts` vs `src/services/geminiService.ts` | `AccountingGuardrailValidator` (SFRS(I) 1-32 own-equity, unjustified/functional-currency FX, unpaid share capital) runs only in `callGeminiAPI`, not OpenAI or Azure OpenAI. | **Phase 2 (Batch 1B)** |
| **B1-01..03** | MEDIUM | `aiTransport.ts`, `telemetry.ts`, `geminiService.ts`, `FinancialImpact.tsx` | Missing `onUsage` token & cached-token telemetry across stages, dead `renderAuthorityEvidenceResponseText`, and 4 verified zero-reference dead artifacts. | **Phase 2 (Batch 1A)** |
| **B1-04..07** | MEDIUM | `geminiService.ts`, `groundingContextBuilder.ts`, `azureOpenAiService.ts` | Late non-Gemini image rejection (burns 1–2 LLM calls), blind SSE→REST retries on `4xx`/`429`, broken static prefix caching in `formatGroundedSystemPrompt`, and OpenAI/Azure 8-turn uncondensed history lacking `evidenceQuality` assistant-turn stripping. | **Phase 2 (Batch 1B)** |
| **AUD-01..03** | HIGH (Cost/Latency) | `evidenceGroundedSynthesis.ts`, `geminiService.ts`, `semanticQuestionUnderstanding.ts` | Mandatory 2nd-stage `verifySelectedClaimSupport` LLM call (Charter conflict), redundant pre-routing/discarded middle calls, and `8,235`-char duplicated prose `RESPONSE_SCHEMA`. | **Phase 4 (Batch 2)** |
| **AUD-06..11** | HIGH (Maintainability) | `semanticQuestionUnderstanding.ts`, `conversationBoundary.ts`, `src/retrieval/*`, `src/engine/*`, `wrangler.jsonc`, Vite bundle | 5-layer overlapping regex classification, `18` chronological retrieval rule packs (`9,006` LOC), statutory evaluators inside `src/engine/`, `2.86 MB` client bundle, `/api/official-source` Worker rate-limit parity, and serial test runner. | **Phase 5 (Batches 3 & 4)** |

---

## 2. Five-Phase Execution Sequence

### Phase 1 — Bounded Bookkeeping-Stability & Multi-Turn Context Batch *(Implemented on `gemini/phase1-bookkeeping-stability-20261128` — Ready for Independent Review & Full Verification)*
- **Objective (Charter #3):** Guarantee confirmed and recovered journals agree with stated payment status, explicit transaction dates (`DD/MM/YYYY`), cash/till vs. bank custody, Singapore payroll/CPF gates, and same-transaction follow-up history.
- **Items:** `BK-01` (+ `CREDIT_SALE` parity), `BK-02`, `BK-03`, `BK-04`, `NEW-01`, `NEW-02`, `NEW-03`, `NEW-05`.
- **Exit Gate:** Dedicated regression suite (`tests/regression/test_phase1_bookkeeping_stability.mjs`) covering all items + complete lifecycle workflow (*Dated credit purchase → partial settlement → remaining cash-till settlement → standalone sale + date/till corrections → journal recall → unrelated new transaction → cancelled/failed request*), `npm run lint`, `npm run build`, full `npm test` (`197/197` suites), and independent adversarial review PASS. **Hard stop before Phase 2.**

### Phase 2 — Telemetry, Provider Guardrail Parity & Low-Risk Call Hygiene *(Batch 1A + Batch 1B + `NEW-04`)*
- **Why before Live Acceptance:** Captures real per-stage input, output, thinking, and cached tokens (`B1-01`) during Phase 3 live runs at zero extra provider cost.
- **Tier 1A (Strictly Behaviour-Preserving):**
  - `B1-01`: Add optional `onUsage` callback to `StructuredLlmOptions` (`src/services/aiTransport.ts`), surface `usageMetadata` / `usage` (including cached & thinking/reasoning tokens) across Gemini, OpenAI, Azure OpenAI, `extractEventSequenceWithGemini`, and `extractImageEvidenceWithGemini` into `src/services/telemetry.ts`.
  - `B1-02`: Remove overwritten `renderAuthorityEvidenceResponseText` (`src/services/geminiService.ts`) and reuse presentation in `createGroundedSynthesisFailureResponse`.
  - `B1-03` + Repo Hygiene: Delete `src/components/FinancialImpact.tsx` + 3 verified zero-reference exports (`hasSemanticQueryContractContradiction`, `renderCpfPayrollCalculation`, `OFFICIAL_SOURCE_ENDPOINTS`); add `ignorePatterns: ["artifacts/**", "dist/**", ".tmp-ci/**"]` to `.oxlintrc.json`; replace deprecated `inlineDynamicImports` with `codeSplitting: false` in `scripts/build_cloudflare_worker.mjs`.
- **Tier 1B (Behaviour-Affecting Low-Risk — Separate PR / Approval):**
  - `NEW-04`: Run `AccountingGuardrailValidator` uniformly on OpenAI & Azure OpenAI responses (matching Gemini).
  - `B1-04`: Reject `hasImages && active !== 'gemini'` before `interpretSemanticQuestion` / `buildGroundedReasoningContext` (`0` wasted LLM calls).
  - `B1-05`: Fail fast without `:generateContent` retry on HTTP `400`/`401`/`403`/`404`/`413`/`429` in `callGeminiAPI` (preserve `500/502/503/504` fallback).
  - `B1-06`: Reorder `formatGroundedSystemPrompt` in `src/services/groundingContextBuilder.ts` to place static preamble + schema contiguously (`≥1,050` est. tokens) before dynamic sections `[1]`–`[7]`.
  - `B1-07`: Align `src/services/azureOpenAiService.ts` `buildAccountingMessages` with Gemini (`4`-turn condensation, strip prior assistant turns under `evidenceQuality`, eliminate trailing duplicate user turn).

### Phase 3 — Authorized Bounded Live-Gemini Acceptance Gate *(Separate Explicit Authorization Required)*
- **Strict Rules:** No live calls without explicit user authorization; cap at `≤24` provider attempts per paced batch (`≥5,100 ms` spacing), preserving product timeouts and stop rules.
- **Batches:**
  1. Everyday bookkeeping, PR #30 unfamiliar wording proposals, and Phase 1 multi-turn lifecycle replay against commit-matched Gemini build (capturing `B1-01` token/cache baselines).
  2. Invoice fixtures (`invoice-simple.png`, `invoice-with-gst.png`) and 5-authority statutory acceptance (`IRAS`, `CPF`, `MOM`, `ACRA`, `MAS`) per `artifacts/phase2-acceptance-20261111/ACCEPTANCE_REVIEW.md` and `codex/phase2-overall-review-4c782e5`.

### Phase 4 — Single-Generation Synthesis & Call Consolidation *(Batch 2: `AUD-01`..`AUD-03`)*
- Guided by Phase 3 real token/latency telemetry:
  - `AUD-01`: Gate `verifySelectedClaimSupport` (`src/services/evidenceGroundedSynthesis.ts`) strictly to `passage.needsSemanticSupport === true` (upon Charter sign-off) → **−1 sequential LLM call** and **~45–50% fewer synthesis tokens** on ordinary statutory questions.
  - `AUD-02`: Skip `AISemanticExtractor.extract` on pure statutory/image-only turns, eliminate discarded verbatim-IRAS `callGeminiAPI` middle call before synthesis, and gate `extractEventSequenceWithGemini` to multi-event cues or post-deterministic misses.
  - `AUD-03`: Wire native `response_format: { type: 'json_schema' }` for OpenAI/Azure in `src/services/aiTransport.ts` and condense the redundant `8,235`-char prose `RESPONSE_SCHEMA` in `src/services/semanticQuestionUnderstanding.ts` (preserving JSON schema wire fingerprints).

### Phase 5 — Demand-Driven Statutory Coverage, Structural Simplification & Hardening *(Batches 3 & 4)*
- Expand statutory coverage strictly for real unsupported questions surfaced in Phase 3 live acceptance.
- **Batch 3 (`AUD-06`, `AUD-07`, `AUD-09`, `AUD-10`):** Move per-issue `concepts`/`topicIds` into V2 schema, relocate pure statutory evaluators (`irasApplicationEvaluator.ts`, `acraAnnualReturnApplication.ts`, meal-GST guard) out of `src/engine/`, deduplicate `evaluateEvidenceQuality` / `verifyEvidenceClaims`, align `CitationVerifier` to `defaultAdvancedSourceRetriever`, and simplify `conversationBoundary.ts` once pending Codex boundary work settles.
- **Batch 4 (`AUD-08`, `AUD-11`, Frontend & Worker):** Consolidate the 18 chronological `src/retrieval/*` rule packs authority-by-authority (`MAS → ACRA → MOM → CPF → IRAS`) into 5 declarative modules; code-split `pdfjs-dist`, `ShareTransferCalculator`, and heavy retrieval packs (`2.86 MB` → `<500 kB` initial bundle); add Cloudflare per-IP rate limiting to `/api/official-source`; add bounded concurrency to `scripts/run_all_tests.mjs`.
