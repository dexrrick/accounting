# Phase 5 live Gemini recheck after PR #49

**Acceptance remains open.** Case 3a ended in a Gemini provider failure at synthesis, triggering the batch hard-stop. Cases 3c and 3e were skipped under that rule. The run left nine attempts available and produced no live claim verification evidence.

The batch ran on 2026-12-08 Singapore time from clean `origin/main` at `f919d45504f9f`. It used the exact PR #43 prompts and `outputPreference` values, the environment's Gemini credential, and `gemini-3.5-flash-lite` through `processAccountingQuery`. Application deadlines, the built-in retry, official-source admission, journal checks, strict validators and AUD-01 selection stayed active. [PR #43 baseline](../phase3-gemini-baseline-20261207/ACCEPTANCE_REVIEW.md) · [PR #45](https://github.com/dexrrick/accounting/pull/45) · [PR #47](https://github.com/dexrrick/accounting/pull/47) · [PR #48](../phase5-gemini-recheck-20261208/ACCEPTANCE_REVIEW.md) · [PR #49](https://github.com/dexrrick/accounting/pull/49)

## Batch controls and provider outcome

Gemini used **3 of 12** attempts. The shortest dispatch gap was **5,104.64 ms**, above the 5,100 ms floor. Question understanding returned HTTP 503. The app's built-in retry waited 3,016.31 ms in the pacing wrapper, then spent 4,988.26 ms in transport before the app's 8-second attempt deadline expired without an HTTP response. The dispatch ledger recorded one retry. The application's aggregate telemetry reported zero retries and one timeout.

Synthesis dispatched using `GEMINI_SYNTHESIS_RESPONSE_SCHEMA` and returned HTTP 503. Both 503s yielded a redacted `GeminiProviderDiagnostic` with provider code 503 and provider status `UNAVAILABLE`. The final application result reported `GeminiResponse.providerStatus = NOT_ATTEMPTED` on `AI_GROUNDED_SYNTHESIS_FALLBACK`. The distinct HTTP ledger recorded `503 / no response / 503`. No other LLM provider or case dispatched. An offline 503 → 400 check verified the retry, spacing, redaction, and stop before the next case. [Dispatch ledger](batch-metrics.json)

## PR #43 baseline and recheck

Source counts exclude Gemini. Stage times run from dispatch through receipt of the response body or failure and exclude pacing. A dash marks unavailable data.

| Case | PR #43 baseline | PR #49 recheck | Journals, baseline → recheck |
|---|---|---|---|
| 3a · IRAS | 54 external fetches. Understanding, accounting and synthesis returned 200. Synthesis contract failed before verification. | Zero external fetches and accounting-response calls. Understanding returned 503 and the retry timed out. Native-schema synthesis returned 503. | 0 / 0 / 0 → 0 / 0 / 0 |
| 3c · MOM | Eight external fetches. Understanding, synthesis and verification returned 200. A duplicate issue remained unresolved and both deadline claims were withheld. | Skipped after the 3a provider hard-stop. | 0 / 0 / 0 → — |
| 3e · MAS | Eight external fetches. Understanding returned 200. The unresolved source gap prevented synthesis and verification. | Skipped after the 3a provider hard-stop. | 0 / 0 / 0 → — |

- **3a · IRAS.** The reviewed local route was `NOT_NEEDED` for external retrieval. Six admitted passages reached the native-schema synthesis request, including the complete Regulation 25(1)(a)–(h) source list. The deterministic fallback cited the Regulation 27 restriction, showed all eight exclusion markers and included connected-person, chauffeured pay-per-trip and third-party guidance. The output check did not establish an exact match to the full exclusion fixture. HTTP 200 synthesis, strict enums, AUD-01 and the complete exclusions and exceptions in a verified live answer remain open. PR #48 reached both synthesis and verification, but withheld two claims before verification and omitted the full list from the final answer. This run yielded no candidate with which to assess the two PR #49 provenance fixes. [IRAS Motor Vehicles Expenses](https://www.iras.gov.sg/taxes/goods-services-tax-(gst)/claiming-gst-(input-tax)/common-scenarios---do-i-claim-gst/Motor-Vehicles-Expenses) · [PR #48 review](../phase5-gemini-recheck-20261208/ACCEPTANCE_REVIEW.md)
- **3c · MOM.** Live acceptance remains unmeasured for the single `MAPPED` `mom-salary-payment` issue, HTTP 200 synthesis and verification with strict enums, admission and citation of the 7-day ordinary salary and 14-day overtime deadlines, practical payroll steps, and zero journals. [PR #45 offline coverage](https://github.com/dexrrick/accounting/pull/45)
- **3e · MAS.** Live acceptance remains unmeasured for the `MAPPED` `mas-fund-management-exemptions` issue, reviewed local `MAS_FUND_MANAGEMENT_LICENSING_GUIDANCE` without external MAS fetches, HTTP 200 synthesis and verification with strict enums, the CMS licence duty and conditional class exemptions, material fact requests without assumed eligibility, and zero journals. [PR #45 offline coverage](https://github.com/dexrrick/accounting/pull/45)

PR #45 added the local IRAS and MAS evidence routes, corrected the MOM mapping and provenance, and hardened the Gemini synthesis schema. PR #47 repaired the IRAS journal opt-out during question-understanding fallback. The zero-fetch, zero-accounting-response IRAS path was observed again in this batch. [PR #45](https://github.com/dexrrick/accounting/pull/45) · [PR #47](https://github.com/dexrrick/accounting/pull/47)

## B1-01 telemetry and AUD-01

| Case | Stage | Attempts | HTTP | Input / output / thinking / cached input | Transport ms |
|---|---|---:|---|---|---:|
| 3a · IRAS | `question_understanding` | 2 | 503, no response | — / — / — / — | 6,206.78 |
| 3a · IRAS | `grounded_synthesis` | 1 | 503 | — / — / — / — | 1,147.34 |
| 3a · IRAS | `claim_verification` | 0 | — | — / — / — / — | — |

Total measured Gemini transport time was **7,354.12 ms**. The metrics list all five stages per case, including stages with zero attempts. AUD-01 remained enabled and did not dispatch. The app returned no synthesis claim decisions, so PR #49's static `withheldReason` codes were not assessable. PR #43's AUD-01 gate verdict remains blocked. [Batch metrics](batch-metrics.json) · [PR #43 AUD-01 review](../phase3-gemini-baseline-20261207/ACCEPTANCE_REVIEW.md#aud-01-verifier-observations)

## Repository checks

On Node 22.23.5, `npm run lint` passed with 158 warnings and `npm run build` passed with Vite native-config and chunk-size warnings. The Codex usage lookup returned no allowance data. The branch adds only this review and its redacted metrics. [Batch metrics](batch-metrics.json)
