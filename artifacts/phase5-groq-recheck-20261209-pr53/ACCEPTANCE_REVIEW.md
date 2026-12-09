# Phase 5 Groq recheck after PR #53

The December 9, 2026 Singapore-time batch tested `openai/gpt-oss-20b` through `processAccountingQuery` on clean commit `44eb5f66ae2ed9d2ea6d44cd165238cdb8e5d346`. It used the exact PR #43 questions and output preferences for 3c · MOM, 3e · MAS, and 3a · IRAS, in that order. Application deadlines, retries, source admission, claim and verdict validators, journal checks, and AUD-01 ran through their normal paths. Groq used its normal JSON object response format. [PR #53](https://github.com/dexrrick/accounting/pull/53) · [PR #43 baseline](../phase3-gemini-baseline-20261207/ACCEPTANCE_REVIEW.md) · [PR #52 Gemini evidence](../phase5-gemini-recheck-20261209-pr51/ACCEPTANCE_REVIEW.md) · [PR #54 Gemini recheck](https://github.com/dexrrick/accounting/pull/54)

All **7 of 12** Groq HTTP attempts returned 200. The minimum observed dispatch gap was **5,105.25 ms**, above the 5,100 ms floor. The remaining attempt budget before starting MOM, MAS, and IRAS was 12, 9, and 8 respectively. No live hard stop fired. The harness also paced dispatch against the observed 8,000-token-per-minute limit. The offline self-check exercised Groq's built-in `json_validate_failed` retry with a mocked 400 → 200, followed by a mocked 429 that stopped the batch. The offline minimum gap was 5,107.84 ms, and the diagnostic retained allowlisted metadata with the provider body redacted.

## Acceptance by case

### 3c · MOM — Partial

One `MAPPED` `mom-salary-payment` issue reached synthesis. There were zero `UNROUTED_MATERIAL_CONCEPT` gaps, zero synthetic plan gaps, and no `[Issue issue-plan]` marker. AUD-01 returned `SUPPORTED` for the single rule claim, which covered the 7-day ordinary salary deadline and the 14-day overtime deadline. The final answer cited MOM's Paying salary guidance. Groq omitted the requested practical payroll steps from its proposed claim and the final answer. No claim was withheld. Both synthesis and AUD-01 enum values were 100% valid. There were eight MOM HTTP requests, including redirects, and journal groups were **0 / 0 / 0**. PR #52 also verified both deadlines, but its separate practical-steps claim was withheld with `CROSS_ISSUE_EVIDENCE`. The Groq run reproduced the practical-steps gap without the synthetic issue or cross-issue citation. [MOM Paying salary](https://www.mom.gov.sg/employment-practices/salary/paying-salary)

### 3e · MAS — Routing and source gap

Groq produced two `COMPANY` issues with operation `DETERMINE_TREATMENT`. One covered the licensing requirement for managing external investors' portfolios and the other covered eligibility for a licensing exemption. Both had `NO_COVERAGE_TOPIC`. The app retained the taxonomy topic `mas-fund-management-exemptions` as an `UNASSIGNED_QUERY_TOPIC` residual and recorded `UNROUTED_MATERIAL_CONCEPT` for both model concepts, “MAS licensing” and “exemption eligibility”.

The app returned an evidence-gap fallback after one successful question-understanding HTTP response. It made **zero external MAS requests**, as the plan failed before source admission, and never admitted `MAS_FUND_MANAGEMENT_LICENSING_GUIDANCE`. Synthesis and AUD-01 did not dispatch, so there are no synthesis tokens, binding savings, or strict-enum results to assess. The fallback gave no CMS licence duty, conditional class-exemption guidance, or request for eligibility facts, and made no eligibility finding. Journal groups were **0 / 0 / 0**. PR #43 and PR #52 also had no completed MAS synthesis. PR #52 made three MAS requests on a different issue shape.

### 3a · IRAS — Partial

Retrieval was `NOT_NEEDED`, with **zero external IRAS fetches** and **zero `accounting_response` calls**. The six synthesis passages included Regulation 27 and the complete Regulation 25(1)(a)–(h) list. The final answer explained the Regulation 27 restriction, cited official IRAS guidance, and requested vehicle registration, use, and ownership or hire details. It named taxis and school-transport cars and referred generally to other exclusions. The full list and relevant exception guidance were omitted from the answer.

AUD-01 returned `SUPPORTED` for both the rule and conditional application. Both synthesis and AUD-01 enum values were 100% valid. No claim was withheld, and journal groups were **0 / 0 / 0**. PR #43 used two passages, spent 6,860 accounting-response input tokens, and ended with a synthesis validation failure. PR #52 also stayed local, with six passages, three supported claims, and the full list in the final answer. [IRAS Motor Vehicles Expenses](https://www.iras.gov.sg/taxes/goods-services-tax-(gst)/claiming-gst-(input-tax)/common-scenarios---do-i-claim-gst/Motor-Vehicles-Expenses)

## Synthesis sizing

| Case | PR #43 Gemini input | PR #52 Gemini input | PR #54 Gemini input | Groq input | Passages, PR #43 → PR #52 → Groq | Groq bindings | Groq estimated expanded → compact input |
| --- | ---: | ---: | --- | ---: | --- | ---: | --- |
| 3c · MOM | 15,127 | 2,679 | HTTP 503, usage unavailable | 2,229 | 65 → 10 → 10 | 3 | 3,133 → 2,376 (757 saved) |
| 3e · MAS | No synthesis | No synthesis | Case skipped | No synthesis | — | — | — |
| 3a · IRAS | 1,619 | 2,455 | Case skipped | 2,485 | 2 → 6 → 6 | 2 | 3,056 → 2,802 (254 saved) |

Groq reported 85.26% fewer MOM synthesis input tokens than PR #43 and 16.80% fewer than PR #52. IRAS synthesis used 30 more input tokens than PR #52. The provider comparisons use each provider's reported usage and capture differences in routing and tokenization. Binding savings estimate the change between lossless expanded and compact forms of the same packet. PR #52's estimated savings were 810 for MOM and 254 for IRAS. PR #54's failed MOM request had an estimated compact size of 2,536 and binding savings of 746.

## B1-01 attempt ledger

| # | Case | Stage | HTTP | Provider ms | Gap ms | Input tokens | Output tokens | Thinking tokens | Cache input tokens | Evidence bindings | Compacted | Response format |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | --- | --- |
| 1 | 3c | Question understanding | 200 | 855.16 | — | 1,718 | 313 | 146 | — | — | — | JSON object |
| 2 | 3c | Grounded synthesis | 200 | 664.22 | 5,105.65 | 2,229 | 136 | 34 | — | 3 | Yes | JSON object |
| 3 | 3c | Claim verification | 200 | 513.13 | 8,915.29 | 1,174 | 197 | 166 | — | — | — | JSON object |
| 4 | 3e | Question understanding | 200 | 912.23 | 60,327.25 | 1,722 | 468 | 227 | — | — | — | JSON object |
| 5 | 3a | Question understanding | 200 | 704.08 | 60,178.71 | 1,722 | 309 | 135 | — | — | — | JSON object |
| 6 | 3a | Grounded synthesis | 200 | 866.32 | 5,105.25 | 2,485 | 266 | 69 | — | 2 | Yes | JSON object |
| 7 | 3a | Claim verification | 200 | 663.05 | 14,683.50 | 2,234 | 129 | 80 | — | — | — | JSON object |

Groq reported 13,284 input tokens and 1,818 output tokens, including 857 thinking tokens. Cached input counts were unavailable. Application provider status was `SUCCEEDED` on MOM and IRAS and unset on the MAS routing fallback. AUD-01 supported all three submitted claims, with no withheld claims. The redacted metrics include per-stage totals, semantic labels, the reconciled issue plans where applicable, source admission, and AUD-01 verdicts. [Batch metrics](batch-metrics.json)

## Validation

`npm run lint` and `npm run build` passed on Node.js 22.23.5 with warnings. The evidence records one live batch. The Codex usage reserve counter was unavailable in this session.
