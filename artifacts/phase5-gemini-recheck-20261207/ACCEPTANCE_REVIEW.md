# Phase 5 Gemini recheck

**Acceptance remains open.** The first request for 3a returned HTTP 503 during `question_understanding`. The app returned `PROVIDER_FAILURE`. The batch stopped after **1 of 12** authorized Gemini HTTP attempts. Cases 3c and 3e were skipped under the stop-on-case-failure rule.

The batch ran on 2026-12-07 Singapore time against main at `952db8da9cc3` with the app's default `gemini-3.5-flash-lite` model. It used the exact PR #43 prompts and output preferences, the environment's Gemini credential, and the normal `processAccountingQuery` entry point. The app retained its deadlines, official-source admission, journal checks, strict validators, and AUD-01 claim verification. No other LLM providers or cases were dispatched. [PR #43 baseline](../phase3-gemini-baseline-20261207/ACCEPTANCE_REVIEW.md) · [PR #45](https://github.com/dexrrick/accounting/pull/45)

The temporary harness enforced a **5,100 ms minimum dispatch gap** using a 5,110 ms pacing target. The observed minimum is **unmeasurable** because the batch had a single dispatch. The request recorded zero timeouts. [Dispatch ledger](batch-metrics.json)

## PR #43 baseline vs PR #45 recheck

Source counts include the application's external retrieval requests and exclude provider requests. Totals show input / output tokens and summed HTTP latency. A dash indicates unavailable evidence. Journal groups are shown as direct / committed / projected.

| Case and run | Status / `answerPath` | External source fetches | Gemini stages | Input / output tokens and HTTP total | Strict enum checks | Admitted / withheld synthesis claims | Journal groups |
|---|---|---:|---|---|---|---|---:|
| 3a · IRAS baseline | `INVALID_RESPONSE` / `AI_GROUNDED_SYNTHESIS_FALLBACK` | 54 | Understanding → accounting → synthesis, all HTTP 200 | 10,139 / 2,312 · 7,223.05 ms | Synthesis failed validation. Kind unassessable. Verifier skipped. | — | 0 / 0 / 0 |
| 3a · IRAS recheck | HTTP 503 / `PROVIDER_FAILURE` | 0 · `NOT_NEEDED` | Understanding only | — / — · 3,514.97 ms to headers | Synthesis and verifier never dispatched | — | 0 / 0 / 0 |
| 3c · MOM baseline | `SYNTHESIS_COMPLETED` / `AI_GROUNDED_SYNTHESIS` | 8 | Understanding → synthesis → verification, all HTTP 200 | 20,226 / 853 · 4,241.81 ms | Kind 3/3, support 1/1, claimType 1/1. Zero pipe-enum rejections. | `c3` / `c1`, `c2`. Both deadline claims withheld before verification. | 0 / 0 / 0 |
| 3c · MOM recheck | `NOT_RUN` / — | — | No dispatch | — | — | — | — |
| 3e · MAS baseline | `OTHER` (unresolved source gap) / `AI_GROUNDED_SYNTHESIS_FALLBACK` | 8 | Understanding only, HTTP 200 | 1,660 / 155 · 1,329.52 ms | Synthesis and verifier never dispatched | — | 0 / 0 / 0 |
| 3e · MAS recheck | `NOT_RUN` / — | — | No dispatch | — | — | — | — |

## Live failure and outstanding checks

- **3a · IRAS.** The sole HTTP attempt received status **503** after **3,514.97 ms** at the response-header boundary. The harness recorded the status and timing. The response body and responding component are unconfirmed. The application recorded `DETERMINISTIC_FALLBACK` for question understanding and `NOT_NEEDED` for official-source fallback, with `LOCAL_VERIFIED / SUFFICIENT`. It returned a provider-failure message with local evidence after 4,605.42 ms wall time. There were zero external source fetches, zero `accounting_response` dispatches and zero journal groups. The early stop leaves the accounting-call count on the successful route unverified. The baseline's two-passage synthesis packet has no recheck counterpart. HTTP 200 with `GEMINI_SYNTHESIS_RESPONSE_SCHEMA`, the strict enum checks, AUD-01 verification, and complete Regulation 27 and Regulation 25(1) coverage in the final answer remain unverified.
- **3c · MOM.** The single `MAPPED` `mom-salary-payment` issue and both deadline claims remain unverified. The missing evidence includes admission and verification of the 7-day ordinary salary and 14-day overtime deadlines, their official MOM citation in the final answer, and the practical payroll steps.
- **3e · MAS.** The `MAPPED` `mas-fund-management-exemptions` issue, local `MAS_FUND_MANAGEMENT_LICENSING_GUIDANCE` record and external-fetch count remain unverified. The live answer still needs to establish the CMS licence duty, explain conditional class exemptions, ask for material facts, and avoid assuming eligibility.

No request using the synthesis schema reached Gemini and no HTTP 400 was observed. The batch therefore yielded no schema-rejection `GeminiProviderDiagnostic`.

## B1-01 provider telemetry

Baseline HTTP times measure through response-body receipt and exclude pacing. The recheck HTTP 503 measures through response headers and excludes pacing. The recheck produced no B1-01 usage values. The JSON includes all five stages per case, with zero dispatches distinguished from unavailable measurements.

| Run | Case | Stage | Attempts | HTTP | Input | Output | Thinking | Cached input | HTTP ms |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|
| Baseline | 3a · IRAS | `question_understanding` | 1 | 200 | 1,660 | 363 | — | — | 1,799.30 |
| Baseline | 3a · IRAS | `accounting_response` | 1 | 200 | 6,860 | 1,218 | — | — | 3,401.21 |
| Baseline | 3a · IRAS | `grounded_synthesis` | 1 | 200 | 1,619 | 731 | — | — | 2,022.54 |
| Recheck | 3a · IRAS | `question_understanding` | 1 | 503 | — | — | — | — | 3,514.97 |
| Baseline | 3c · MOM | `question_understanding` | 1 | 200 | 1,656 | 318 | — | — | 1,640.99 |
| Baseline | 3c · MOM | `grounded_synthesis` | 1 | 200 | 15,127 | 488 | — | — | 1,838.43 |
| Baseline | 3c · MOM | `claim_verification` | 1 | 200 | 3,443 | 47 | — | — | 762.39 |
| Baseline | 3e · MAS | `question_understanding` | 1 | 200 | 1,660 | 155 | — | — | 1,329.52 |

## Repository checks

On Node 22.23.5, `npm run lint` passed with 158 warnings and `npm run build` passed with Vite's chunk-size warning. The branch diff from `952db8da9cc3` consists of this review and its metrics JSON. [Metrics](batch-metrics.json)
