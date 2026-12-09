# Phase 5 Groq recheck after PR #56

On December 9, 2026 Singapore time, one live batch ran the exact PR #43 questions and output preferences through `processAccountingQuery` on clean `4ec4a3614b54f40b44a8d410197065dd82680468`. The order was 3c · MOM, 3e · MAS, then 3a · IRAS. All provider requests used Groq `openai/gpt-oss-20b` and its normal JSON object format. Application deadlines, built-in retries, source admission, claim and verdict checks, journal checks, and AUD-01 ran through their normal application paths. [PR #56](https://github.com/dexrrick/accounting/pull/56) · [PR #43 baseline](../phase3-gemini-baseline-20261207/ACCEPTANCE_REVIEW.md)

**Phase 5 acceptance remains open.** All three cases completed synthesis and AUD-01. MOM omitted the practical steps, MAS withheld the request for case facts, and IRAS retained a definitive denial despite the open vehicle facts. All three returned **0 / 0 / 0** direct, committed direct, and projected journal groups.

## Case results

### 3c · MOM — Partial

One `MAPPED` `mom-salary-payment` issue produced zero `UNROUTED_MATERIAL_CONCEPT`, `ISSUE_CONCEPT_UNCOVERED`, or synthetic plan gaps. One MOM HTTP GET returned 200, compared with eight MOM requests including redirects in PR #55. AUD-01 classified the sole claim as a supported rule, and the answer gave the **7-day ordinary salary** and **14-day overtime** deadlines. Groq proposed no separate practical payroll steps and the final answer supplied none. [MOM Paying salary](https://www.mom.gov.sg/employment-practices/salary/paying-salary)

### 3e · MAS — Partial

Two `COMPANY` `DETERMINE_TREATMENT` issues mapped to `mas-fund-management-exemptions`, with zero unrouted concepts, unassigned topics, or synthetic plan gaps. Both admitted `MAS_FUND_MANAGEMENT_LICENSING_GUIDANCE` as `LOCAL_STATIC` and retained `applicationStatus: UNRESOLVED`. There were **zero external MAS fetches**. The CMS licence duty (`c1`) passed deterministic checks and the conditional class-exemption rule (`c2`) passed AUD-01. The final answer gave both rules and made no definitive eligibility finding.

Groq proposed collecting activity, investor, asset, and exemption facts in `c3`. It submitted the claim as `APPLICATION` with only gap IDs in `supportIds`. The application withheld it with `EVIDENCE_GAP_NON_LIMITATION` before AUD-01. The final answer gave general exemption examples and reported that case-specific application was unresolved, leaving out the explicit facts the user would need to provide. [MAS Fund Management Licensing](https://www.mas.gov.sg/regulation/capital-markets/apply-for-licensing-or-registration-of-capital-market-entities/fund-management-licensing)

### 3a · IRAS — Listed recheck targets passed, acceptance partial

Retrieval was `NOT_NEEDED` with **zero external IRAS fetches** and **zero `accounting_response` calls**. AUD-01 marked the two-passage rule `c1` as `SUPPORTED`. The rendered answer included Regulation 27, the complete Regulation 25(1)(a)–(h) exclusion list matching the reviewed fixture, an official IRAS citation, and fact requests for vehicle registration, use, and ownership or hire arrangements. The proposed claim named two exclusions, and the renderer restored all eight.

The admitted claim also made a definitive case-specific denial of input GST. That conclusion appeared alongside still-open fact requests about classification and exceptions that could change eligibility. AUD-01 classified the combined claim as `RULE`, so the application rendered the denial. [IRAS Motor Vehicles Expenses](https://www.iras.gov.sg/taxes/goods-services-tax-%28gst%29/claiming-gst-%28input-tax%29/common-scenarios---do-i-claim-gst/Motor-Vehicles-Expenses)

## Strict enums and AUD-01

| Case | Valid synthesis kinds | Valid AUD-01 support values | Valid AUD-01 claim types | Decisions |
| --- | ---: | ---: | ---: | --- |
| 3c · MOM | 1/1 | 1/1 | 1/1 | `c1` supported and admitted |
| 3e · MAS | 3/3 | 1/1 | 1/1 | `c1` admitted deterministically, `c2` supported and admitted, `c3` withheld before AUD-01 |
| 3a · IRAS | 1/1 | 1/1 | 1/1 | `c1` supported and admitted, including the definitive denial |

No enum contained a pipe-separated value. The verifier returned a supported rule verdict for all three claims submitted to it. Enum validity and the returned verdicts are recorded separately from the rendered-answer assessment. [Redacted batch metrics](batch-metrics.json)

## B1-01 dispatch ledger

The offline self-check sent no live requests. It exercised the built-in `json_validate_failed` retry with mocked HTTP 400 → 200, measured a minimum **5,107.96 ms**, verified that the diagnostic excluded the mock key and raw error payload, and confirmed that a mocked HTTP 429 blocked the next dispatch immediately.

All **9 of 12** live Groq attempts returned HTTP 200. The minimum recorded gap was **5,106.88 ms**. The attempt reserve before each case was **12 → 9 → 6**. The controller paced against the observed **8,000 TPM** header using estimated reservations and observed remaining tokens. Reported usage in the busiest trailing 60-second window by dispatch time was **6,675 tokens**. No hard stop fired. The ledger covers Groq only. The single official-source HTTP request went to MOM.

| # | Case | Stage | HTTP | Gap ms | Provider ms | Input | Output | Thinking | Remaining TPM tokens |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 3c | Understanding | 200 | — | 1,043.59 | 1,718 | 313 | 146 | 6,010 |
| 2 | 3c | Synthesis | 200 | 5,107.50 | 632.08 | 1,556 | 142 | 34 | 4,859 |
| 3 | 3c | AUD-01 | 200 | 5,109.93 | 671.19 | 1,150 | 163 | 132 | 4,144 |
| 4 | 3e | Understanding | 200 | 60,234.81 | 1,082.99 | 1,722 | 491 | 254 | 6,118 |
| 5 | 3e | Synthesis | 200 | 5,106.88 | 1,024.38 | 2,023 | 411 | 63 | 4,130 |
| 6 | 3e | AUD-01 | 200 | 5,106.99 | 310.75 | 1,188 | 151 | 120 | 3,368 |
| 7 | 3a | Understanding | 200 | 60,121.98 | 1,185.49 | 1,722 | 309 | 135 | 6,127 |
| 8 | 3a | Synthesis | 200 | 5,110.20 | 827.06 | 2,509 | 269 | 80 | 3,811 |
| 9 | 3a | AUD-01 | 200 | 11,208.86 | 887.97 | 1,611 | 255 | 224 | 3,441 |

Groq reported **15,199 input** and **2,504 output** tokens. The output total includes **1,188 thinking** tokens. Cache counts were unavailable. Provider latency measures dispatch through the response body. Application wall time and pacing waits are recorded in the metrics.

## Synthesis size comparison

| Case | Batch | Synthesis input tokens | Passages | Bindings | Estimated expanded → sent (saved) |
| --- | --- | ---: | ---: | ---: | --- |
| 3c · MOM | PR #43 Gemini | 15,127 | 65 | — | — |
| 3c · MOM | PR #52 Gemini | 2,679 | 10 | 3 | 3,747 → 2,937 (810) |
| 3c · MOM | PR #54 Gemini | Unavailable (503) | 10 | 3 | 3,282 → 2,536 (746) |
| 3c · MOM | PR #55 Groq | 2,229 | 10 | 3 | 3,133 → 2,376 (757) |
| 3c · MOM | PR #56 Groq recheck | 1,556 | 4 | 1 | 1,936 → 1,715 (221) |
| 3e · MAS | PR #43 Gemini | No synthesis | — | — | — |
| 3e · MAS | PR #52 Gemini | No synthesis | — | — | — |
| 3e · MAS | PR #54 Gemini | Case skipped | — | — | — |
| 3e · MAS | PR #55 Groq | No synthesis | — | — | — |
| 3e · MAS | PR #56 Groq recheck | 2,023 | 3 | 0 | 2,278 → 2,278 (0) |
| 3a · IRAS | PR #43 Gemini | 1,619 | 2 | — | — |
| 3a · IRAS | PR #52 Gemini | 2,455 | 6 | 2 | 3,056 → 2,802 (254) |
| 3a · IRAS | PR #54 Gemini | Case skipped | — | — | — |
| 3a · IRAS | PR #55 Groq | 2,485 | 6 | 2 | 3,056 → 2,802 (254) |
| 3a · IRAS | PR #56 Groq recheck | 2,509 | 6 | 2 | 3,088 → 2,834 (254) |

The token column uses provider-reported input. The estimates apply the application’s UTF-8 bytes-per-four estimator to the generation prompt and system instruction, with the compact packet expanded losslessly when applicable. PR #43 did not report the estimate. MOM synthesis input fell **89.7%** from PR #43 and **30.2%** from PR #55. IRAS used 24 more input tokens than PR #55. [PR #52 evidence](../phase5-gemini-recheck-20261209-pr51/ACCEPTANCE_REVIEW.md) · [PR #54 evidence](https://github.com/dexrrick/accounting/pull/54) · [PR #55 evidence](../phase5-groq-recheck-20261209-pr53/ACCEPTANCE_REVIEW.md)

## Validation

`npm run lint` and `npm run build` passed on Node.js 22.23.5 with warnings. The evidence PR contains only the two redacted artifacts. The Codex usage-limit tool was unavailable at the start and before publication. [Redacted batch metrics](batch-metrics.json)
