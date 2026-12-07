# Phase 3 five-authority Gemini baseline

**AUD-01 blocked.** The proposed gate would skip the ACRA verifier judgments that caused the app to withhold claims `c4` and `c5`.

The batch ran on 2026-12-07 Singapore time with the application's default `gemini-3.5-flash-lite` model. The code-fix checkout was `562cc07dca24`. The application used its original deadlines, journal checks, official-source admission, and claim and verdict validation. [Code-fix PR](https://github.com/dexrrick/accounting/pull/42) · [Retest 3](../phase3-batch2-retest3-20261206/ACCEPTANCE_REVIEW.md)

Gemini used **13 of 24** HTTP attempts. Every attempt returned HTTP 200, and the app recorded zero request timeouts. The shortest gap was **5,111.32 ms** against the 5,100 ms floor. The batch skipped Case 1a after its prior Groq pass. Invoice vision is **PENDING** because the repository has no committed PNG invoice fixture. [Dispatch ledger](batch-metrics.json)

## Case outcomes

| Case | Application outcome | Provider status | Direct / committed / projected journal groups | Review |
|---|---|---|---:|---|
| 3b · CPF | AI_GROUNDED_SYNTHESIS | SUCCEEDED | 0 / 0 / 0 | Partial. The answer identified employer payment and employee-share recovery. It listed some relevant payroll facts, and the broader checklist remained unresolved. |
| 3c · MOM | AI_GROUNDED_SYNTHESIS | SUCCEEDED | 0 / 0 / 0 | Incomplete. The answer gave itemised pay-slip and recordkeeping guidance. It omitted the ordinary salary and overtime deadlines. |
| 3d · ACRA | AI_GROUNDED_SYNTHESIS | SUCCEEDED | 0 / 0 / 0 | Partial. The answer cited the sole-director restriction, the six-month appointment deadline and the vacancy limit. The full appointment procedure remained unresolved. |
| 3e · MAS | AI_GROUNDED_SYNTHESIS_FALLBACK | — | 0 / 0 / 0 | Source gap. The MAS issue remained unresolved after eight retrieval requests. The case reached neither synthesis nor verification. |
| 3a · IRAS | AI_GROUNDED_SYNTHESIS_FALLBACK | SUCCEEDED | 0 / 0 / 0 | Synthesis validation failed after HTTP 200. The response did not supply an assessable kind enum, and the verifier did not dispatch. |

## B1-01 provider telemetry

Provider HTTP time runs from dispatch through receipt of the response body and excludes pacing. Gemini reports candidate and thinking tokens separately. Cached input is a subset of input. A dash means the provider did not report the field or the stage had no dispatch. The table lists baseline stages with dispatches. The JSON lists all five stages for every case, including stages without dispatches and any gated replay. [Per-stage records](batch-metrics.json)

| Case | Stage | Attempts | Input | Output | Thinking | Cached input | Provider HTTP ms |
|---|---|---:|---:|---:|---:|---:|---:|
| 3b · CPF | `question_understanding` | 1 | 1654 | 448 | — | — | 2109.4 |
| 3b · CPF | `grounded_synthesis` | 1 | 8312 | 241 | — | — | 1097.21 |
| 3b · CPF | `claim_verification` | 1 | 4114 | 115 | — | — | 944.26 |
| 3c · MOM | `question_understanding` | 1 | 1656 | 318 | — | — | 1640.99 |
| 3c · MOM | `grounded_synthesis` | 1 | 15127 | 488 | — | — | 1838.43 |
| 3c · MOM | `claim_verification` | 1 | 3443 | 47 | — | — | 762.39 |
| 3d · ACRA | `question_understanding` | 1 | 1650 | 405 | — | — | 1829.22 |
| 3d · ACRA | `grounded_synthesis` | 1 | 13056 | 603 | — | — | 1786.6 |
| 3d · ACRA | `claim_verification` | 1 | 2899 | 189 | — | — | 1016.43 |
| 3e · MAS | `question_understanding` | 1 | 1660 | 155 | — | — | 1329.52 |
| 3a · IRAS | `question_understanding` | 1 | 1660 | 363 | — | — | 1799.3 |
| 3a · IRAS | `accounting_response` | 1 | 6860 | 1218 | — | — | 3401.21 |
| 3a · IRAS | `grounded_synthesis` | 1 | 1619 | 731 | — | — | 2022.54 |

## V2 issue recall and precision

The review matches each requested issue to at most one validated V2 issue with the correct governing authority. Recall divides matches by expected issues. Precision divides matches by validated issues. These scores measure issue detection after the 20.1% question-prompt reduction. [PR #39](https://github.com/dexrrick/accounting/pull/39)

| Case | Matched / expected / predicted | Recall | Precision |
|---|---:|---:|---:|
| 3b · CPF | 2 / 2 / 2 | 100.0% | 100.0% |
| 3c · MOM | 1 / 2 / 1 | 50.0% | 100.0% |
| 3d · ACRA | 2 / 2 / 2 | 100.0% | 100.0% |
| 3e · MAS | 1 / 2 / 1 | 50.0% | 100.0% |
| 3a · IRAS | 1 / 2 / 1 | 50.0% | 100.0% |
| **Total** | **7 / 10 / 7** | **70.0%** | **100.0%** |

The one-to-one rubric credits a joint issue once. MOM named both salary deadlines in one issue, and MAS named licensing and exemptions in one issue. [Match details](batch-metrics.json)

## Strict claim and verdict enums

| Case | Synthesis `kind` | Verifier `support` | Verifier `claimType` | Full verdict contract |
|---|---|---|---|---|
| 3b · CPF | 3/3 valid, 0 pipe rejections | 3/3 valid, 0 pipe rejections | 3/3 valid, 0 pipe rejections | Passed |
| 3c · MOM | 3/3 valid, 0 pipe rejections | 1/1 valid, 0 pipe rejections | 1/1 valid, 0 pipe rejections | Passed |
| 3d · ACRA | 5/5 valid, 0 pipe rejections | 5/5 valid, 0 pipe rejections | 5/5 valid, 0 pipe rejections | Passed |
| 3e · MAS | — | — | — | — |
| 3a · IRAS | — | — | — | — |

The three completed synthesis cases had zero pipe-enum rejections. IRAS returned HTTP 200 for synthesis, but its response failed validation before the app could dispatch claim verification.

## AUD-01 verifier observations

The proposed gate keeps a claim in verification only when at least one of its cited passages has `needsSemanticSupport === true`. Ordinary-passage observations include claims that also cite a marked passage. The JSON identifies which claims the gate would skip. Verifier share uses input, candidate output and reported thinking tokens across synthesis and verification. Removing a whole verifier batch saves its observed tokens and provider round-trip time. Dropping only some claims requires a paired verifier measurement. The timing comparison excludes pacing and source retrieval. [Passage and verdict records](batch-metrics.json)

| Case | Ordinary-passage verifier claims | Unsupported verdict IDs | IDs withheld after verification | All IDs withheld by app | Verifier share | Gated token / HTTP ms savings |
|---|---:|---|---|---|---:|---:|
| 3b · CPF | 0 | None | None | None | 33.1% | 0 / 0 |
| 3c · MOM | 1 | None | None | `c1`, `c2` | 18.3% | 0 / 0 |
| 3d · ACRA | 5 | None | `c4`, `c5` | `c4`, `c5` | 18.4% | 3088 / 1016.43 |
| 3e · MAS | — | — | — | — | — | — |
| 3a · IRAS | — | — | — | — | — | — |

Both withheld ACRA claims cited only ordinary passages. The verifier returned `SUPPORTED` and classified both as `DEFINITIVE_APPLICATION`. The app withheld them because their issue scope remained unresolved. Skipping ACRA verification would remove one call, **3,088 tokens** and **1,016.43 ms** of measured provider time, along with those two checks. The CPF and MOM verifier packets would remain intact because each selected claim cites at least one passage marked for semantic support. [Claim-level decisions](batch-metrics.json)
