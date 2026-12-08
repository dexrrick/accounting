# Phase 5 live Gemini recheck after the IRAS opt-out fix

**Acceptance remains open.** Case 3a recovered from two question-understanding timeouts and completed grounded synthesis and claim verification. Its final answer cited the Regulation 27 restriction but omitted the full Regulation 25(1) exclusions. The batch stopped on that completed case's acceptance failure. Cases 3c and 3e were skipped.

The batch ran on 2026-12-08 Singapore time from clean `origin/main` at `d160944`, with the PR #43 questions and output preferences. The normal `processAccountingQuery` entry point used the default `gemini-3.5-flash-lite` model and the environment's Gemini credential. The application retained its own deadlines, official-source admission, journal checks, strict validators and AUD-01 claim verification. This run supersedes PR #46 as Phase 5 recheck evidence. [PR #43 baseline](../phase3-gemini-baseline-20261207/ACCEPTANCE_REVIEW.md) · [PR #45 fixes](https://github.com/dexrrick/accounting/pull/45) · [PR #46 first recheck](https://github.com/dexrrick/accounting/pull/46) · [PR #47 IRAS opt-out fix](https://github.com/dexrrick/accounting/pull/47)

## Batch controls and observed stop

Gemini used **4 of 12** HTTP attempts. The shortest dispatch gap was **8,188.93 ms** against a **5,100 ms** floor. The application's built-in retry dispatched **8,865.40 ms** after the first attempt. Both question-understanding attempts reached the app's 8-second transport timeout without an HTTP response. The app recorded a single question-understanding fallback and continued. Synthesis and verification returned HTTP 200. No live HTTP error response was observed, so there was no `GeminiProviderDiagnostic` to record. The harness was exercised offline with 503 responses before the live run to verify pacing, retry accounting, and redacted diagnostics. No other provider or case dispatched. [Dispatch ledger](batch-metrics.json)

## PR #43 baseline vs post-PR #45 and #47 recheck

External counts are retrieval requests excluding Gemini. Tokens are input / output. Total recheck latency includes failed attempt durations. A dash indicates unavailable evidence. Journal counts are direct / committed / projected groups.

| Case and run | Case status / `answerPath` / app `providerStatus` | External fetches | Gemini stages | Tokens and transport total | Strict enums | Admitted / withheld synthesis claims | Journals |
|---|---|---:|---|---|---|---|---:|
| 3a · IRAS baseline | `INVALID_RESPONSE` / `AI_GROUNDED_SYNTHESIS_FALLBACK` / `SUCCEEDED` | 54 | Understanding, accounting, synthesis, all HTTP 200 | 10,139 / 2,312 · 7,223.05 ms | Synthesis kind unassessable | — | 0 / 0 / 0 |
| 3a · IRAS recheck | `SYNTHESIS_COMPLETED`, incomplete acceptance / `AI_GROUNDED_SYNTHESIS` / `SUCCEEDED` | 0 · `NOT_NEEDED` | Understanding and retry timed out. Synthesis and verification HTTP 200. | 4,268 / 906 · 32,318.63 ms | Kind 4/4, support 2/2, claimType 2/2. Zero pipe-enum rejections. | `c1`, `c4` / `c2`, `c3` | 0 / 0 / 0 |
| 3c · MOM baseline | `SYNTHESIS_COMPLETED` / `AI_GROUNDED_SYNTHESIS` / `SUCCEEDED` | 8 | Understanding, synthesis, verification, all HTTP 200 | 20,226 / 853 · 4,241.81 ms | Kind 3/3, support 1/1, claimType 1/1. Zero pipe-enum rejections. | `c3` / `c1`, `c2` | 0 / 0 / 0 |
| 3c · MOM recheck | `NOT_RUN` / — / — | — | No dispatch | — | — | — | — |
| 3e · MAS baseline | `OTHER` (unresolved source gap) / `AI_GROUNDED_SYNTHESIS_FALLBACK` / — | 8 | Understanding only, HTTP 200 | 1,660 / 155 · 1,329.52 ms | — | — | 0 / 0 / 0 |
| 3e · MAS recheck | `NOT_RUN` / — / — | — | No dispatch | — | — | — | — |

## Acceptance findings

- **3a · IRAS.** Deterministic fallback was scoped to IRAS GST. Local evidence was sufficient, and retrieval and the accounting-response call were skipped. HTTP 200 synthesis used `GEMINI_SYNTHESIS_RESPONSE_SCHEMA`. The admitted packet increased from two passages to six. It contained the Regulation 27 restriction, the full Regulation 25(1)(a)–(h) list, and the connected-person, chauffeured pay-per-trip and third-party guidance. The final answer delivered the Regulation 27 rule, including the restriction for wholly or partly business use, with the official Motor Vehicles Expenses citation. The proposed exclusions claim `c2` cited `passage-2`, and the case-application claim `c3` cited `passage-1` and `passage-2`. Both were withheld before semantic verification, and the application output did not expose the specific rejection reasons. The final answer omitted the exclusions list and the specific exceptions. [IRAS Motor Vehicles Expenses](https://www.iras.gov.sg/taxes/goods-services-tax-(gst)/claiming-gst-(input-tax)/common-scenarios---do-i-claim-gst/Motor-Vehicles-Expenses) · [Claim and passage records](batch-metrics.json)
- **3c · MOM.** PR #43 added a duplicate unresolved issue and withheld both deadline claims before verification. The single `MAPPED` issue, admitted and verified 7-day ordinary salary and 14-day overtime deadlines, official MOM citation, practical payroll steps and journal counts remain unverified in this recheck. [PR #43 baseline](../phase3-gemini-baseline-20261207/ACCEPTANCE_REVIEW.md)
- **3e · MAS.** PR #43 left the licensing issue unresolved after eight retrieval requests. The mapped recheck issue, local `MAS_FUND_MANAGEMENT_LICENSING_GUIDANCE` record, zero-fetch route, licence and conditional exemption coverage, material-fact requests and journal counts remain unverified. [PR #43 baseline](../phase3-gemini-baseline-20261207/ACCEPTANCE_REVIEW.md)

## AUD-01 and B1-01

The app retained AUD-01 claim verification. The one verification dispatch returned `SUPPORTED` for both selected IRAS claims, which the app admitted. The excluded claims never reached the verifier. This run does not establish readiness for the proposed AUD-01 gate. [Verdicts and validation counts](batch-metrics.json)

Successful timings measure dispatch through response body. The timed-out attempts measure dispatch through failure. All figures exclude pacing. A dash means usage was unavailable. The metrics list every stage, including stages with zero dispatches.

| Case | Stage | Attempts | HTTP | Input | Output | Thinking | Cached input | Transport ms |
|---|---|---:|---|---:|---:|---:|---:|---:|
| 3a · IRAS | `question_understanding` | 2 | No response on either attempt | — | — | — | — | 16,002.74 |
| 3a · IRAS | `grounded_synthesis` | 1 | 200 | 2,726 | 822 | — | — | 10,936.81 |
| 3a · IRAS | `claim_verification` | 1 | 200 | 1,542 | 84 | — | — | 5,379.08 |

## Repository checks

On Node 22.23.5, `npm run lint` passed with 158 warnings and `npm run build` passed with Vite's chunk-size warning. The branch adds only this review and its metrics JSON. [Batch metrics](batch-metrics.json)
