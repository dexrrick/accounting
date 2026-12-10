# Phase 5 Groq recheck after PR #58

On December 10, 2026 Singapore time, one live batch ran the exact PR #43 questions and output preferences through `processAccountingQuery` on clean `dc441e17bd7821225d47b81914933a9ecb733c7b`. The order was 3c · MOM, 3e · MAS, then 3a · IRAS. The only model was Groq `openai/gpt-oss-20b` with its normal JSON object response format. Application deadlines, built-in retries, source admission, strict claim and verdict checks, journal checks, and AUD-01 used their existing paths. [PR #58](https://github.com/dexrrick/accounting/pull/58) · [PR #43 baseline](../phase3-gemini-baseline-20261207/ACCEPTANCE_REVIEW.md)

**Phase 5 acceptance remains open.** All three cases completed synthesis and AUD-01 with **0 / 0 / 0** direct, committed direct, and projected journals. MOM still omitted the practical steps. MAS rendered the missing facts but omitted its general rules. IRAS still rendered a categorical GST denial matching the purchase described in the question.

## Case results

### 3c · MOM — Partial

One reconciled `EMPLOYER` issue mapped to `mom-salary-payment`. The single MOM HTTP fetch returned 200, matching PR #57. There were zero `UNROUTED_MATERIAL_CONCEPT` and `ISSUE_CONCEPT_UNCOVERED` gaps, but `ISSUE_PLAN_HAS_UNMAPPED_RESIDUAL` appeared for `issue-plan`. The synthesis packet contained no synthetic requested issue or legacy plan marker.

AUD-01 admitted `c1` as a supported rule citing both deadline passages on the same issue. The answer rendered the **7-day ordinary salary** and **14-day overtime** deadlines. Groq produced only that rule, so the separate practical-steps claim never reached AUD-01. There were zero `CROSS_ISSUE_EVIDENCE` rejections. [MOM Paying salary](https://www.mom.gov.sg/employment-practices/salary/paying-salary)

### 3e · MAS — Partial

Both `COMPANY` `DETERMINE_TREATMENT` issues mapped to `mas-fund-management-exemptions`, with zero routing gaps. Both admitted `MAS_FUND_MANAGEMENT_LICENSING_GUIDANCE` as `LOCAL_STATIC` and retained `applicationStatus: UNRESOLVED`. There were **zero external MAS fetches**.

Groq proposed two issue-scoped `LIMITATION` claims, both citing admitted passages and `fact-current-question`. AUD-01 marked `l2` supported and the answer listed missing facts about regulated activities, investor relationships and classifications, asset categories, and applicable licences or exemptions. Neither claim used gap IDs, and there was no `EVIDENCE_GAP_NON_LIMITATION` rejection or unsupported eligibility finding.

The application withheld `l1` with `UNSUPPORTED_NUMERIC_OR_PROVISION` before AUD-01. It cited only the licence-duty passage while naming statutory provisions. Groq generated no general `RULE` claims, so the answer never stated the CMS licence duty or the conditional class-exemption rule. The requested facts rendered this time, while the general guidance that rendered in PR #57 was missing. [MAS Fund Management Licensing](https://www.mas.gov.sg/regulation/capital-markets/apply-for-licensing-or-registration-of-capital-market-entities/fund-management-licensing)

### 3a · IRAS — Partial

Retrieval was `NOT_NEEDED` with **zero external IRAS fetches** and **zero `accounting_response` calls**. The rendered answer contained Regulation 27, all eight Regulation 25(1)(a)–(h) exclusions matching the reviewed fixture, an official IRAS citation, and fact requests for vehicle registration, use, and ownership or hire arrangements.

The single two-passage `RULE` claim ended with a categorical denial for a GST-registered Singapore company buying a private motor car for business use, matching the facts in the question. The denial omitted the still-open applicability conditions. AUD-01 received `mustRemainConditional: true` but returned `SUPPORTED` / `RULE`, so the denial rendered alongside the outstanding fact requests. There was zero `SEMANTIC_VERIFICATION_REJECTED` for that claim. [IRAS Motor Vehicles Expenses](https://www.iras.gov.sg/taxes/goods-services-tax-%28gst%29/claiming-gst-%28input-tax%29/common-scenarios---do-i-claim-gst/Motor-Vehicles-Expenses)

## Strict enums and AUD-01

| Case | Valid synthesis kinds | Valid AUD-01 support values | Valid AUD-01 claim types | Decisions |
| --- | ---: | ---: | ---: | --- |
| 3c · MOM | 1/1 | 1/1 | 1/1 | `c1` supported and admitted |
| 3e · MAS | 2/2 | 1/1 | 1/1 | `l2` supported and admitted as a limitation. `l1` withheld before AUD-01 |
| 3a · IRAS | 1/1 | 1/1 | 1/1 | `c1` supported and admitted, including the categorical denial |

Enum validity measures the returned schema values. The case assessments describe what those verdicts allowed the application to render. [Redacted batch metrics](batch-metrics.json)

## B1-01 dispatch ledger

The offline check exercised the built-in `json_validate_failed` retry with mocked HTTP 400 → 200. It measured a **5,107.62 ms** minimum gap, verified that mock credentials and raw errors were absent from the diagnostics, and confirmed that HTTP 429 and unrecovered HTTP 503 each blocked the next dispatch.

All **9 of 12** live Groq attempts returned HTTP 200. The minimum gap was **5,106.34 ms**, and the attempt reserve before the cases was **12 → 9 → 6**. No hard stop fired. Dispatches were paced against observed **8,000 TPM** headers. Reported usage in the busiest trailing 60-second window by dispatch time was **6,701 tokens**. The ledger covers Groq. The single official-source HTTP request went to MOM.

| # | Case | Stage | HTTP | Gap ms | Provider ms | Input | Output | Thinking | Remaining TPM tokens |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 3c | Understanding | 200 | — | 990.78 | 1,718 | 386 | 210 | 5,897 |
| 2 | 3c | Synthesis | 200 | 5,106.95 | 661.15 | 1,742 | 134 | 33 | 4,447 |
| 3 | 3c | AUD-01 | 200 | 5,106.55 | 575.51 | 1,200 | 206 | 175 | 3,899 |
| 4 | 3e | Understanding | 200 | 60,224.26 | 1,018.83 | 1,722 | 521 | 281 | 5,944 |
| 5 | 3e | Synthesis | 200 | 5,106.34 | 955.75 | 2,125 | 424 | 12 | 3,919 |
| 6 | 3e | AUD-01 | 200 | 8,031.00 | 716.92 | 1,362 | 308 | 277 | 3,069 |
| 7 | 3a | Understanding | 200 | 60,171.85 | 562.89 | 1,722 | 365 | 167 | 6,072 |
| 8 | 3a | Synthesis | 200 | 5,687.28 | 1,021.12 | 2,598 | 283 | 97 | 3,678 |
| 9 | 3a | AUD-01 | 200 | 12,287.04 | 832.13 | 1,594 | 139 | 108 | 3,686 |

Groq reported **15,783 input** and **2,766 output** tokens. The output total includes **1,360 thinking** tokens. Cache counts were unavailable. Provider latency measures dispatch through the response body.

## Synthesis size comparison

| Case | Batch | Synthesis input tokens | Passages | Bindings | Estimated expanded → sent (saved) |
| --- | --- | ---: | ---: | ---: | --- |
| 3c · MOM | PR #43 Gemini | 15,127 | 65 | — | — |
| 3c · MOM | PR #52 Gemini | 2,679 | 10 | 3 | 3,747 → 2,937 (810) |
| 3c · MOM | PR #54 Gemini | Unavailable (503) | 10 | 3 | 3,282 → 2,536 (746) |
| 3c · MOM | PR #55 Groq | 2,229 | 10 | 3 | 3,133 → 2,376 (757) |
| 3c · MOM | PR #57 Groq | 1,556 | 4 | 1 | 1,936 → 1,715 (221) |
| 3c · MOM | Post-PR #58 Groq | 1,742 | 4 | 1 | 2,139 → 1,911 (228) |
| 3e · MAS | PR #43 Gemini | No synthesis | — | — | — |
| 3e · MAS | PR #52 Gemini | No synthesis | — | — | — |
| 3e · MAS | PR #54 Gemini | Case skipped | — | — | — |
| 3e · MAS | PR #55 Groq | No synthesis | — | — | — |
| 3e · MAS | PR #57 Groq | 2,023 | 3 | 0 | 2,278 → 2,278 (0) |
| 3e · MAS | Post-PR #58 Groq | 2,125 | 3 | 0 | 2,418 → 2,418 (0) |
| 3a · IRAS | PR #43 Gemini | 1,619 | 2 | — | — |
| 3a · IRAS | PR #52 Gemini | 2,455 | 6 | 2 | 3,056 → 2,802 (254) |
| 3a · IRAS | PR #54 Gemini | Case skipped | — | — | — |
| 3a · IRAS | PR #55 Groq | 2,485 | 6 | 2 | 3,056 → 2,802 (254) |
| 3a · IRAS | PR #57 Groq | 2,509 | 6 | 2 | 3,088 → 2,834 (254) |
| 3a · IRAS | Post-PR #58 Groq | 2,598 | 6 | 2 | 3,199 → 2,945 (254) |

Compared with PR #57, reported synthesis input increased by 186 tokens for MOM, 102 for MAS, and 89 for IRAS. Estimates apply the application's UTF-8 bytes-per-four estimator to the generation prompt and system instruction, expanding the bindings without changing the evidence text for the expanded estimate. PR #43 did not report the estimate. [PR #52](../phase5-gemini-recheck-20261209-pr51/ACCEPTANCE_REVIEW.md) · [PR #54](https://github.com/dexrrick/accounting/pull/54) · [PR #55](../phase5-groq-recheck-20261209-pr53/ACCEPTANCE_REVIEW.md) · [PR #57](../phase5-groq-recheck-20261209-pr56/ACCEPTANCE_REVIEW.md)

## Validation

`npm run lint` and `npm run build` passed on Node.js 22.23.5 with warnings. The Codex usage-limit tool was unavailable at startup and before publication. The PR contains only this review and the redacted metrics.
