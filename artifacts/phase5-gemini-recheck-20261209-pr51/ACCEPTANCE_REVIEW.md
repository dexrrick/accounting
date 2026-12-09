# Phase 5 live Gemini recheck after PR #51

**Acceptance remains open.** Case 3a delivered Regulation 27 and the full Regulation 25(1)(a)–(h) exclusions, with additional exception scenarios absent from the answer. Case 3c delivered both salary deadlines and their official citation, with practical payroll steps absent. Case 3e remained unresolved before synthesis. All three cases ran. [Batch metrics](batch-metrics.json)

The recheck ran on 9 December 2026 Singapore time from clean `origin/main` at `6a01af6`. It used the exact PR #43 questions and output preferences with `processAccountingQuery`, `gemini-3.5-flash-lite`, and the environment's Gemini credential. The app retained its deadlines, built-in retries, source admission, strict validators, journal checks, and AUD-01 verification. The temporary harness observed the application and paced Gemini HTTP dispatches. It sent no other cases or LLM providers. [PR #43 baseline](../phase3-gemini-baseline-20261207/ACCEPTANCE_REVIEW.md) · [PR #45](https://github.com/dexrrick/accounting/pull/45) · [PR #47](https://github.com/dexrrick/accounting/pull/47) · [PR #49](https://github.com/dexrrick/accounting/pull/49) · [PR #51](https://github.com/dexrrick/accounting/pull/51)

## Dispatch controls

The batch used **7 of 12** attempts. The shortest gap between consecutive Gemini requests was **5,100.57 ms**, against a **5,100 ms** minimum. Each case started with at least three attempts remaining. Every Gemini response was HTTP 200, so no live retry, hard-stop condition, or `GeminiProviderDiagnostic` was observed. Before the batch, an offline check exercised the built-in retry after a mock 503, the same pacing, collection through the app's redaction routine, and the hard stop on a mock 429. The live harness kept the existing eight-second question-understanding attempt timeout. [Dispatch ledger](batch-metrics.json)

| Case | App provider status | Gemini HTTP statuses | External source fetches | Journal groups |
| --- | --- | --- | ---: | --- |
| 3a · IRAS | `SUCCEEDED` | 200 / 200 / 200 | 0 · `NOT_NEEDED` | 0 / 0 / 0 |
| 3c · MOM | `SUCCEEDED` | 200 / 200 / 200 | 8 MOM | 0 / 0 / 0 |
| 3e · MAS | Unset | 200 for understanding | 3 MAS | 0 / 0 / 0 |

## Acceptance by case

- **3a · IRAS.** Gemini returned a single V2 motor-car eligibility issue. It stayed on reviewed IRAS evidence, with no external fetches or `accounting_response` calls. `GEMINI_SYNTHESIS_RESPONSE_SCHEMA` returned HTTP 200 and AUD-01 supported all three claims. The cited final answer included Regulation 27 for wholly or partly business use, every exclusion from (a) through (h), and registration and use checks for this case. Connected-person use, third-party use, and chauffeured pay-per-trip services were available in the admitted packet and omitted from the answer. No claims were withheld. [IRAS Motor Vehicles Expenses](https://www.iras.gov.sg/taxes/goods-services-tax-(gst)/claiming-gst-(input-tax)/common-scenarios---do-i-claim-gst/Motor-Vehicles-Expenses)
- **3c · MOM.** The issue plan contained one `MAPPED` issue at `mom-salary-payment`. Synthesis used the Gemini schema, and synthesis and verification returned HTTP 200. AUD-01 supported the 7-day ordinary salary and 14-day overtime claims. The application admitted both and cited Paying salary. No practical payroll steps appeared. The draft limitation `c3` used `issue-plan` as its issue ID while citing passages owned by the salary issue. The app withheld it before AUD-01 with `CROSS_ISSUE_EVIDENCE`. [MOM Paying salary](https://www.mom.gov.sg/employment-practices/salary/paying-salary)
- **3e · MAS.** Gemini returned a `FUND` issue titled “MAS licensing requirements and exemptions.” The plan left it unresolved and showed a second unresolved entry for the recognized `mas-fund-management-exemptions` topic. The reviewed `MAS_FUND_MANAGEMENT_LICENSING_GUIDANCE` record did not reach admission. Three MAS fetches returned HTTP 200. The app returned an evidence-gap fallback with `advisoryFailureStatus: OTHER`. It made no synthesis or verification request and reported no provider status. CMS licence duty, conditional exemptions, and material facts were absent, and the fallback made no eligibility assumption. [Routing and source ledger](batch-metrics.json)

## B1-01 synthesis input and bindings

| Case | PR #43 input tokens | Post-PR #51 input tokens | Change | Passages, before → after | Bindings | Estimated tokens saved by bindings in this run |
| --- | ---: | ---: | ---: | --- | ---: | ---: |
| 3a · IRAS | 1,619 | 2,455 | +836 | 2 → 6 | 2 | 254 |
| 3c · MOM | 15,127 | 2,679 | −12,448 (82.29%) | 65 → 10 | 3 | 810 |
| 3e · MAS | — | — | — | — | — | — |

PR #43 and post-PR #51 input counts are provider-reported. Binding savings use the repository's byte-based estimate and compare each actual packet with a losslessly expanded copy. The PR #43 comparison also reflects differences in routing, evidence, and passage selection. It does not isolate the effect of the document budget. Across all three cases, provider-reported input fell from **32,025 to 14,010** tokens. For 3a, synthesis input grew as more evidence reached the packet, while total case input fell from **10,139 to 6,643** because the earlier 6,860-token accounting-response stage no longer ran. [PR #43 stage data](../phase3-gemini-baseline-20261207/batch-metrics.json) · [Recheck stage data](batch-metrics.json)

| Case | Stage | HTTP attempts | Input / output tokens | Provider HTTP ms |
| --- | --- | ---: | --- | ---: |
| 3a · IRAS | Question understanding | 1 | 1,660 / 356 | 1,839.29 |
| 3a · IRAS | Grounded synthesis | 1 | 2,455 / 483 | 2,548.27 |
| 3a · IRAS | Claim verification | 1 | 2,528 / 118 | 931.56 |
| 3c · MOM | Question understanding | 1 | 1,656 / 358 | 1,857.23 |
| 3c · MOM | Grounded synthesis | 1 | 2,679 / 389 | 1,592.72 |
| 3c · MOM | Claim verification | 1 | 1,372 / 37 | 809.72 |
| 3e · MAS | Question understanding | 1 | 1,660 / 281 | 1,613.52 |

The HTTP durations measure dispatch through completion of the response body and exclude the pacing wait. Gemini reported no thinking-token or cached-input-token counts. [Stage timings and app wall times](batch-metrics.json)

## AUD-01 and validation

All six assessable synthesis `kind` values and all five verifier `support` and `claimType` values matched the strict enums. AUD-01 returned `SUPPORTED` for all five selected claims. The one withheld claim was rejected by the deterministic issue-evidence check before verification. All admitted claims omitted `withheldReason`. The batch does not establish AUD-01 readiness for MAS because that case never reached the verifier. [Claim and verdict ledger](batch-metrics.json)

`npm run lint` and `npm run build` passed on Node.js 22.23.5. The evidence includes selected semantic labels, claim IDs and outcomes, official citations, and telemetry. Raw provider payloads and request bodies are excluded.
