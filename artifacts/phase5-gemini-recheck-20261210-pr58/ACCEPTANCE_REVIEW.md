# Phase 5 Gemini recheck after PR #58

One live batch on December 10, 2026 Singapore time ran the exact PR #43 questions and output preferences through `processAccountingQuery` in the order 3c · MOM → 3e · MAS → 3a · IRAS. The checkout was clean `3507b2833ed5ab569927a3104e92e7d635bd5328`. Git confirmed `src/` and `tests/` were identical to the PR #58 merge at `dc441e1`, which PR #59 tested with Groq. The only model was `gemini-3.5-flash-lite`. The application used its normal deadlines, including the 8-second question-understanding attempt timeout, retries, source admission, claim and verdict checks, journal checks, and AUD-01. All three synthesis requests used `GEMINI_SYNTHESIS_RESPONSE_SCHEMA`. [PR #43 baseline](../phase3-gemini-baseline-20261207/ACCEPTANCE_REVIEW.md) · [PR #58](https://github.com/dexrrick/accounting/pull/58) · [PR #59 Groq evidence](../phase5-groq-recheck-20261210-pr58/ACCEPTANCE_REVIEW.md)

**Phase 5 acceptance remains open.** IRAS passed the requested targets. MOM and MAS were partial. All three cases completed synthesis and AUD-01 with **0 / 0 / 0** direct, committed direct, and projected journal groups.

## Case results

### 3c · MOM — Partial

One `EMPLOYEE` issue mapped to `mom-salary-payment`, with **one MOM HTTP fetch** versus eight in PR #52 and one in PR #59. Gemini proposed the `overtime payment deadline` concept and the PR #54 `semantic_overtime_payment_deadline` gap did not recur. The app instead recorded `ISSUE_CONCEPT_UNCOVERED` for `semantic_salary_payment_deadline` and left “Employment Act provisions” unassigned as `UNROUTED_MATERIAL_CONCEPT` on `issue-plan`. PR #59 also had a synthetic plan gap, under a different code.

AUD-01 admitted the separate 7-day ordinary salary and 14-day overtime rule claims. Neither provider proposed concrete payroll actions. Gemini submitted a limitation about the steps using both deadline passages on the same issue. The app withheld it with `UNSUPPORTED_NUMERIC_OR_PROVISION` before AUD-01. There were zero `CROSS_ISSUE_EVIDENCE` rejections. [MOM Paying salary](https://www.mom.gov.sg/employment-practices/salary/paying-salary)

### 3e · MAS — Partial

Gemini produced one combined `FUND` `EXPLAIN_RULE` issue, which mapped to `mas-fund-management-exemptions` and remained `UNRESOLVED` for application. It admitted `MAS_FUND_MANAGEMENT_LICENSING_GUIDANCE` as `LOCAL_STATIC` with **zero external MAS fetches**. The app left the generic “fund management” concept unassigned on `issue-plan`. PR #59 mapped two issues with zero routing gaps.

Both general rules and the issue-scoped missing-facts `LIMITATION` rendered. The CMS licence duty passed the deterministic checks. AUD-01 supported the conditional exemption rule and the limitation, which cited the admitted passages and `fact-current-question` and asked for activity, investor, and asset facts. There were zero `EVIDENCE_GAP_NON_LIMITATION` and `UNSUPPORTED_NUMERIC_OR_PROVISION` rejections and no unsupported eligibility finding. Groq rendered a missing-facts limitation too, but generated no general rules. [MAS Fund Management Licensing](https://www.mas.gov.sg/regulation/capital-markets/apply-for-licensing-or-registration-of-capital-market-entities/fund-management-licensing)

### 3a · IRAS — Pass

Retrieval stayed `NOT_NEEDED` with **zero external IRAS fetches** and **zero `accounting_response` calls**. AUD-01 admitted three general rule claims and one limitation, which it classified as `CONDITIONAL_APPLICATION`. The rendered answer contained Regulation 27, all eight Regulation 25(1)(a)–(h) exclusions matching the reviewed fixture, an IRAS citation, and open facts for registration, use, and ownership or hire. Gemini did not propose or render a definitive denial. The app rendered the same complete Regulation 27 passage twice from two admitted claims, a presentation issue separate from the requested acceptance checks. [IRAS Motor Vehicles Expenses](https://www.iras.gov.sg/taxes/goods-services-tax-%28gst%29/claiming-gst-%28input-tax%29/common-scenarios---do-i-claim-gst/Motor-Vehicles-Expenses)

## Cross-provider findings

The MOM and MAS gaps are app reconciliation results on the concept and issue shapes each provider returned. The shared pipeline admitted both salary deadlines and fetched MAS guidance locally in both live runs. The differences in what Gemini and Groq proposed explain the observed MAS and IRAS answer differences. For IRAS, PR #59's verifier accepted a categorical Groq denial as `RULE` despite `mustRemainConditional: true`. Gemini kept the rules general, so this pass did not test whether the app would reject a conflicting denial. These are observations from one batch per provider. [PR #59 Groq evidence](../phase5-groq-recheck-20261210-pr58/ACCEPTANCE_REVIEW.md)

## Strict enums and AUD-01

| Case | Valid synthesis kinds | Valid AUD-01 support values | Valid AUD-01 claim types | Decisions |
| --- | ---: | ---: | ---: | --- |
| 3c · MOM | 3/3 | 2/2 | 2/2 | `c1` and `c2` supported and admitted. `c3` withheld before AUD-01 |
| 3e · MAS | 3/3 | 2/2 | 2/2 | `c1` admitted deterministically. `c2` and `c3` supported and admitted |
| 3a · IRAS | 4/4 | 4/4 | 4/4 | All four supported and admitted |

## B1-01 dispatch ledger

The offline check exercised Gemini's built-in HTTP 503 → 200 retry and measured a **5,106.63 ms** minimum dispatch gap. It verified the `GeminiProviderDiagnostic` allowlist using a mock credential and raw error payload and confirmed that HTTP 429 and unrecovered HTTP 503 block further dispatch. The unrecovered 503 control allowed the application's one native retry.

All **9 of 12** live Gemini attempts returned HTTP 200. The minimum gap was **5,107.53 ms**. Attempt reserves were **12 → 9 → 6** before the three cases. There were no live retries or hard stops. The ledger covers Gemini. The single official-source HTTP request went to MOM.

| # | Case | Stage | HTTP | Gap ms | Provider ms | Input | Output |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 3c | Understanding | 200 | — | 2,407.12 | 1,656 | 335 |
| 2 | 3c | Synthesis | 200 | 5,109.28 | 1,499.20 | 1,917 | 362 |
| 3 | 3c | AUD-01 | 200 | 5,107.53 | 1,192.84 | 1,395 | 81 |
| 4 | 3e | Understanding | 200 | 5,223.15 | 1,844.76 | 1,660 | 173 |
| 5 | 3e | Synthesis | 200 | 5,111.57 | 1,982.02 | 1,714 | 328 |
| 6 | 3e | AUD-01 | 200 | 5,110.83 | 1,288.62 | 1,667 | 84 |
| 7 | 3a | Understanding | 200 | 5,126.97 | 1,779.24 | 1,660 | 357 |
| 8 | 3a | Synthesis | 200 | 5,109.52 | 2,750.05 | 2,574 | 745 |
| 9 | 3a | AUD-01 | 200 | 5,108.79 | 1,189.32 | 2,954 | 152 |

Gemini reported **17,197 input** and **2,617 output** tokens. Separate thinking and cache counts were unavailable. Provider latency measures dispatch through the response body. [Redacted batch metrics](batch-metrics.json)

## Synthesis size comparison

| Case | Batch | Provider synthesis input | Passages | Bindings | Estimated expanded → sent (saved) |
| --- | --- | ---: | ---: | ---: | --- |
| 3c · MOM | PR #43 Gemini | 15,127 | 65 | — | — |
| 3c · MOM | PR #52 Gemini | 2,679 | 10 | 3 | 3,747 → 2,937 (810) |
| 3c · MOM | PR #54 Gemini | Unavailable (503) | 10 | 3 | 3,282 → 2,536 (746) |
| 3c · MOM | PR #55 Groq | 2,229 | 10 | 3 | 3,133 → 2,376 (757) |
| 3c · MOM | PR #57 Groq | 1,556 | 4 | 1 | 1,936 → 1,715 (221) |
| 3c · MOM | PR #59 Groq | 1,742 | 4 | 1 | 2,139 → 1,911 (228) |
| 3c · MOM | Post-PR #58 Gemini | 1,917 | 4 | 1 | 2,470 → 2,237 (233) |
| 3e · MAS | PR #43 Gemini | No synthesis | — | — | — |
| 3e · MAS | PR #52 Gemini | No synthesis | — | — | — |
| 3e · MAS | PR #54 Gemini | Case skipped | — | — | — |
| 3e · MAS | PR #55 Groq | No synthesis | — | — | — |
| 3e · MAS | PR #57 Groq | 2,023 | 3 | 0 | 2,278 → 2,278 (0) |
| 3e · MAS | PR #59 Groq | 2,125 | 3 | 0 | 2,418 → 2,418 (0) |
| 3e · MAS | Post-PR #58 Gemini | 1,714 | 2 | 1 | 2,035 → 2,026 (9) |
| 3a · IRAS | PR #43 Gemini | 1,619 | 2 | — | — |
| 3a · IRAS | PR #52 Gemini | 2,455 | 6 | 2 | 3,056 → 2,802 (254) |
| 3a · IRAS | PR #54 Gemini | Case skipped | — | — | — |
| 3a · IRAS | PR #55 Groq | 2,485 | 6 | 2 | 3,056 → 2,802 (254) |
| 3a · IRAS | PR #57 Groq | 2,509 | 6 | 2 | 3,088 → 2,834 (254) |
| 3a · IRAS | PR #59 Groq | 2,598 | 6 | 2 | 3,199 → 2,945 (254) |
| 3a · IRAS | Post-PR #58 Gemini | 2,574 | 6 | 2 | 3,199 → 2,945 (254) |

Compared with PR #59, Gemini reported 175 more synthesis input tokens for MOM, 411 fewer for MAS, and 24 fewer for IRAS. The estimates use the application's UTF-8 bytes-per-four estimator for the generation prompt and system instruction. The expanded estimate restores binding metadata without changing the evidence text. Provider-reported usage can differ across tokenizers and request formats. PR #43 did not report the estimate. [PR #52](../phase5-gemini-recheck-20261209-pr51/ACCEPTANCE_REVIEW.md) · [PR #54](https://github.com/dexrrick/accounting/pull/54) · [PR #55](../phase5-groq-recheck-20261209-pr53/ACCEPTANCE_REVIEW.md) · [PR #57](../phase5-groq-recheck-20261209-pr56/ACCEPTANCE_REVIEW.md)

## Validation

`npm run lint` and `npm run build` passed on Node.js 22.23.5 with warnings. The Codex usage-limit tool was unavailable at startup and before publication. The PR contains only this review and the redacted metrics.
