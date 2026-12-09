# Phase 5 live Gemini recheck after PR #53

**The batch stopped during 3c · MOM after an unrecovered HTTP 503 from grounded synthesis.** MOM reached a single mapped salary-payment issue and sent both deadline passages to synthesis. AUD-01 did not dispatch. The remaining cases, 3e · MAS and 3a · IRAS, were not run. [Batch metrics](batch-metrics.json)

The batch started on 9 December 2026 Singapore time from a clean checkout of `origin/main` at `44eb5f6`. The runner scheduled MOM, MAS, and IRAS in that order and used the exact PR #43 questions and output preferences with the real `processAccountingQuery` entry point, `gemini-3.5-flash-lite`, and the environment's Gemini credential. The app retained its deadlines, built-in retries, evidence admission, journal checks, claim validation, and AUD-01. [PR #43 baseline](../phase3-gemini-baseline-20261207/ACCEPTANCE_REVIEW.md) · [PR #52 recheck](../phase5-gemini-recheck-20261209-pr51/ACCEPTANCE_REVIEW.md) · [PR #53](https://github.com/dexrrick/accounting/pull/53)

## Dispatch controls and B1-01

The run used **2 of 12** Gemini attempts. The observed dispatch gap was **5,748.99 ms**, above the 5,100 ms floor. MOM started with 12 attempts available, above the minimum of three. The app made no retry after the synthesis 503. The runner stopped before starting another case and left ten attempts unused. The separate offline self-check exercised the app's built-in 503 retry, pacing, the redacted diagnostic, and a mock 429 hard stop before the next scheduled case. [Attempt ledger](batch-metrics.json)

| Live case and stage | HTTP status | Provider HTTP ms | Input / output tokens | Thinking / cached input tokens |
| --- | ---: | ---: | ---: | ---: |
| 3c · Question understanding | 200 | 1,874.34 | 1,656 / 371 | — / — |
| 3c · Grounded synthesis | 503 | 936.98 | — / — | — / — |

The HTTP 200 latency extends through the response body. The HTTP 503 latency extends through response headers. The redacted synthesis diagnostic contained HTTP and provider code 503 and provider status `UNAVAILABLE`. The application returned `AI_GROUNDED_SYNTHESIS_FALLBACK` with `advisoryFailureStatus: OTHER` and an unset `GeminiResponse.providerStatus`. [Transport and application telemetry](batch-metrics.json)

## Acceptance by case

- **3c · MOM.** One `MAPPED` `mom-salary-payment` issue, zero `UNROUTED_MATERIAL_CONCEPT` gaps, and zero synthetic `issue-plan` gaps. The sent packet had neither an `[Issue issue-plan]` marker nor an `issue-plan` issue ID. The live V2 interpretation used “ordinary salary payment deadline” and “overtime payment deadline” as primary concepts and “practical payroll steps” as context. The issue retained one coverage gap for `semantic_overtime_payment_deadline` even with the 7-day ordinary salary and 14-day overtime passages in the packet. The fallback quoted both deadlines and cited Paying salary after eight MOM HTTP fetches. It contained no practical payroll steps. Journals were 0 / 0 / 0. The 503 interrupted synthesis before any proposed claims, so AUD-01 support and strict enums remain unassessed. There were no withheld-claim decisions to record. [MOM Paying salary](https://www.mom.gov.sg/employment-practices/salary/paying-salary)
- **3e · MAS.** The provider hard stop prevented the case from starting. PR #43 and PR #52 both ended before synthesis with unresolved source coverage. This batch leaves the single mapped issue, local reviewed record, zero external fetches, licence and exemption guidance, material-facts questions, eligibility qualification, journal counts, and AUD-01 unverified for this case. [PR #43 baseline](../phase3-gemini-baseline-20261207/ACCEPTANCE_REVIEW.md) · [PR #52 recheck](../phase5-gemini-recheck-20261209-pr51/ACCEPTANCE_REVIEW.md)
- **3a · IRAS.** The provider hard stop prevented the case from starting. PR #52 remains the most recent live result for this case. It recorded `NOT_NEEDED`, zero external fetches and accounting-response calls, Regulation 27 and the full Regulation 25(1)(a)–(h) list, registration and use checks, an official citation, all three AUD-01 claims supported, and zero journal groups. This batch supplies no new IRAS result. [PR #52 recheck](../phase5-gemini-recheck-20261209-pr51/ACCEPTANCE_REVIEW.md)

## Synthesis input comparison

| Case | PR #43 provider input tokens | PR #52 provider input tokens | Post-PR #53 provider input tokens | Post-PR #53 estimated binding savings |
| --- | ---: | ---: | --- | ---: |
| 3c · MOM | 15,127 | 2,679 | Unreported on HTTP 503 | 746 |
| 3e · MAS | — | — | Case not run | — |
| 3a · IRAS | 1,619 | 2,455 | Case not run | — |

MOM sent ten passages with three bindings and `GEMINI_SYNTHESIS_RESPONSE_SCHEMA`. The repository's byte-based estimate was **2,536 tokens** for the actual input and **3,282** after lossless expansion, a saving of **746**. The comparable PR #52 compact estimate was **2,937** tokens, so the estimated input fell by **401**. Binding savings were **810** in PR #52. The historical provider-reported 15,127 and 2,679 token counts cannot be compared directly with the failed request's local estimate. [Packet and token data](batch-metrics.json)

## Validation

`npm run lint` and `npm run build` passed on Node.js 22.23.5. This evidence records the routing and request observed before the failure and the fallback that followed it. Live acceptance for the three-case batch remains open.
