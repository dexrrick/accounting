# Phase 5 statutory acceptance recheck

Tested app and test commit `6d45be3baa258a7cd366b1bcf2ad5546e0a6237c` on `codex/close-phase5-statutory-acceptance` from `ca89cf265d71793c120785cd61c02dbeede80527`. Each isolated provider batch used the exact PR #43 questions and output preferences through `processAccountingQuery` on Node 22.23.5, in the order 3c · MOM → 3e · MAS → 3a · IRAS. The branch’s subsequent commit adds this evidence. [PR #43 baseline](../phase3-gemini-baseline-20261207/ACCEPTANCE_REVIEW.md)

**Phase 5 acceptance remains open.** Both models confirmed the MOM routing repair with zero concept or plan gaps. Neither supplied concrete payroll steps. Gemini passed MAS and IRAS. Groq passed the MAS general-rule check but lost the missing-facts claims, and its IRAS synthesis did not complete.

## Local fixes and offline gate

- MOM now selects the ordinary salary and overtime deadline lines before concept validation. The live HTML repeats the 7-day wording in its lead paragraph and contains a final-salary table. The deadline extract preserves list boundaries and requires the exact 7-day and 14-day propositions.
- The bounded MOM coverage premise and practical-step request are recognized on one mapped issue, including the taxonomy fallback after an invalid `UNKNOWN` root authority. For the PR #60 subject, the coverage premise and deadline request tied in clause alignment. The conservative default required case facts. The app now treats the bounded general comparison as source-only. Separate coverage questions and unrelated residuals remain visible.
- A mapped MAS licensing and exemption question absorbs pure fund-management activity labels. MAS licensing subtopic guards and the unresolved application status remain in force. The compact synthesis prompt requests practical steps from admitted rules and keeps verified general rules alongside a separate limitation.
- The IRAS renderer emits identical normalized text once when the issue and source links match. Retention and verification run before rendering, including the complete eight-item exclusion list and withholding of claims classified as `DEFINITIVE_APPLICATION` with open case facts.
- `GENERATION_SYSTEM` grew from **2,987 to 3,034 characters (+47)**, or **748 to 760 estimated tokens (+12)** using ceiling UTF-8 bytes divided by four. The estimate is for the system instruction alone.
- The four requested regression suites, lint, build, and all 176 smoke suites passed before the live runs with outbound sockets blocked. Lint and build emitted warnings. The replays asserted **0 / 0 / 0** direct, committed direct, and projected journal groups.
- After removing the temporary runner, lint, build, and all 176 smoke suites passed again on Node 22.23.5 with outbound sockets blocked.
- No Codex usage-limit tool was exposed at startup, before either live batch, or before publication. The five-hour reserve and reset time could not be measured.

## Gemini

`gemini-3.5-flash-lite` used **9/12** live attempts. Minimum dispatch gap **5,113.07 ms**. The 12 → 9 → 6 remaining attempts at case start exclude official-source fetches. The offline retry and stop controls passed, and the redaction check found no mock credentials or raw error content. No live hard stop fired. [Redacted batch metrics](gemini-batch-metrics.json)

| Offline control | HTTP sequence | Minimum gap ms | Stop |
| --- | --- | ---: | --- |
| Transport | 503 → 200 | 5,122.84 | — |
| Transport | 429 | — | HTTP_429 |
| Transport | 503 → 503 | 5,120.54 | UNRECOVERED_5XX |

| Case | Result | External source fetches | Valid kinds | Valid AUD-01 support | Valid AUD-01 types | Journal groups |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| 3c · MOM | Partial | 1 | 3/3 | 2/2 | 2/2 | 0 / 0 / 0 |
| 3e · MAS | Pass | 0 | 4/4 | 3/3 | 3/3 | 0 / 0 / 0 |
| 3a · IRAS | Pass | 0 | 5/5 | 5/5 | 5/5 | 0 / 0 / 0 |

- **3c · MOM.** One MOM fetch returned 200. The mapped salary issue was source-only with NOT_REQUIRED application status and no concept or plan gap. Both deadlines rendered in supported claims. The separate APPLICATION repeated the two deadlines without explaining how to track the period end or schedule the two payments. The comparative RULE was withheld before AUD-01 for unsupported numeric or provision content. AUD-01 returned `c2` SUPPORTED / RULE → ADMITTED, `c3` SUPPORTED / RULE → ADMITTED. Outside AUD-01, `c1` WITHHELD (UNSUPPORTED_NUMERIC_OR_PROVISION). [MOM Paying salary](https://www.mom.gov.sg/employment-practices/salary/paying-salary)

- **3e · MAS.** The combined licensing and exemption issue stayed UNRESOLVED and used reviewed local MAS guidance. Both the CMS licence duty and conditional class-exemption rule rendered alongside a separately cited missing-facts LIMITATION about investors, assets, and applicable exemptions. No plan gap or definitive eligibility conclusion rendered. AUD-01 returned `c2` SUPPORTED / RULE → ADMITTED, `c3` SUPPORTED / CONDITIONAL_APPLICATION → ADMITTED, `c4` SUPPORTED / CONDITIONAL_APPLICATION → ADMITTED. Outside AUD-01, `c1` ADMITTED. [MAS Fund Management Licensing](https://www.mas.gov.sg/regulation/capital-markets/apply-for-licensing-or-registration-of-capital-market-entities/fund-management-licensing)

- **3a · IRAS.** Reviewed evidence stayed local under NOT_NEEDED with zero accounting-response calls. Regulation 27, all eight Regulation 25(1) exclusions, and registration, use, ownership or hire fact checks rendered with official citations. Distinct claims discussed Regulation 27, but the same admitted passage did not render twice. Gemini did not propose the exact duplicate shape from PR #60 or render a definitive denial. AUD-01 returned `c1` SUPPORTED / RULE → ADMITTED, `c2` SUPPORTED / RULE → ADMITTED, `c3` SUPPORTED / RULE → ADMITTED, `c4` SUPPORTED / CONDITIONAL_APPLICATION → ADMITTED, `c5` SUPPORTED / CONDITIONAL_APPLICATION → ADMITTED. [IRAS Motor Vehicles Expenses](https://www.iras.gov.sg/taxes/goods-services-tax-%28gst%29/claiming-gst-%28input-tax%29/common-scenarios---do-i-claim-gst/Motor-Vehicles-Expenses)

### B1-01 attempt ledger

| # | Case | Stage | HTTP | Gap ms | Elapsed ms | Input | Output | Thinking | Remaining TPM tokens |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 3c | Understanding | 200 | — | 1,585.6 | 1,656 | 334 | — | — |
| 2 | 3c | Synthesis | 200 | 5,121.27 | 1,589.96 | 1,556 | 455 | — | — |
| 3 | 3c | AUD-01 | 200 | 5,115.92 | 732.44 | 1,735 | 81 | — | — |
| 4 | 3e | Understanding | 200 | 5,113.07 | 1,525.36 | 1,660 | 155 | — | — |
| 5 | 3e | Synthesis | 200 | 5,116.31 | 2,344.16 | 1,632 | 604 | — | — |
| 6 | 3e | AUD-01 | 200 | 5,114.58 | 904.92 | 2,159 | 121 | — | — |
| 7 | 3a | Understanding | 200 | 5,113.91 | 1,673.43 | 1,660 | 353 | — | — |
| 8 | 3a | Synthesis | 200 | 5,116 | 2,511.12 | 2,581 | 1,039 | — | — |
| 9 | 3a | AUD-01 | 200 | 5,114.81 | 937.63 | 3,966 | 189 | — | — |

## Groq

`openai/gpt-oss-20b` used **8/12** live attempts. Minimum dispatch gap **5,112.75 ms**. The 12 → 9 → 6 remaining attempts at case start exclude official-source fetches. The offline retry and stop controls passed, and the redaction check found no mock credentials or raw error content. No live hard stop fired. [Redacted batch metrics](groq-batch-metrics.json)

| Offline control | HTTP sequence | Minimum gap ms | Stop |
| --- | --- | ---: | --- |
| Transport | 400 → 200 | 5,118.55 | — |
| Transport | 429 | — | HTTP_429 |
| Transport | 503 | — | UNRECOVERED_5XX |

Groq paced to **8,000 TPM**. The busiest trailing 60-second dispatch window accounted for **6,885** provider-reported input and output tokens.

| Case | Result | External source fetches | Valid kinds | Valid AUD-01 support | Valid AUD-01 types | Journal groups |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| 3c · MOM | Partial | 1 | 1/1 | 1/1 | 1/1 | 0 / 0 / 0 |
| 3e · MAS | Partial | 0 | 4/4 | 3/3 | 3/3 | 0 / 0 / 0 |
| 3a · IRAS | Fail | 0 | 2/2 | — | — | 0 / 0 / 0 |

- **3c · MOM.** The PR #59 UNKNOWN root shape recurred. The app reached one source-only mapped salary issue with one MOM fetch and no plan or concept gap. The only proposed claim gave both deadlines and AUD-01 admitted it. Groq omitted the requested practical steps. AUD-01 returned `c1` SUPPORTED / RULE → ADMITTED. [MOM Paying salary](https://www.mom.gov.sg/employment-practices/salary/paying-salary)

- **3e · MAS.** Two issues remained UNRESOLVED and used reviewed local MAS guidance with no routing gaps. Groq rendered both general rules this time. One missing-facts LIMITATION cited evidence from both issues and was withheld before AUD-01. AUD-01 rejected the other limitation, so the answer lacked specific fact requests. No definitive eligibility conclusion rendered. AUD-01 returned `c1` SUPPORTED / RULE → ADMITTED, `c2` SUPPORTED / RULE → ADMITTED, `c4` UNSUPPORTED / RULE → WITHHELD. Outside AUD-01, `c3` WITHHELD (CROSS_ISSUE_EVIDENCE). [MAS Fund Management Licensing](https://www.mas.gov.sg/regulation/capital-markets/apply-for-licensing-or-registration-of-capital-market-entities/fund-management-licensing)

- **3a · IRAS.** The synthesis request returned HTTP 200 with two valid claim kinds. The app returned the admitted local-evidence fallback before AUD-01. The fallback preserved Regulation 27, all eight exclusions in a blockquote, official citations, and registration, use, ownership or hire fact requests. The earlier categorical-denial verifier behavior was not exercised. [IRAS Motor Vehicles Expenses](https://www.iras.gov.sg/taxes/goods-services-tax-%28gst%29/claiming-gst-%28input-tax%29/common-scenarios---do-i-claim-gst/Motor-Vehicles-Expenses)

### B1-01 attempt ledger

| # | Case | Stage | HTTP | Gap ms | Elapsed ms | Input | Output | Thinking | Remaining TPM tokens |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 3c | Understanding | 200 | — | 925.12 | 1,718 | 386 | 210 | 5,477 |
| 2 | 3c | Synthesis | 200 | 5,113.61 | 637.94 | 1,643 | 136 | 28 | 4,260 |
| 3 | 3c | AUD-01 | 200 | 5,112.75 | 629.33 | 1,332 | 162 | 131 | 3,859 |
| 4 | 3e | Understanding | 200 | 60,378.04 | 1,087.38 | 1,722 | 538 | 305 | 5,377 |
| 5 | 3e | Synthesis | 200 | 5,113.12 | 1,173.92 | 1,908 | 462 | 26 | 4,386 |
| 6 | 3e | AUD-01 | 200 | 5,115.79 | 618.59 | 1,968 | 287 | 225 | 2,362 |
| 7 | 3a | Understanding | 200 | 60,257.23 | 744.2 | 1,722 | 309 | 135 | 5,740 |
| 8 | 3a | Synthesis | 200 | 5,113.11 | 832.56 | 2,605 | 256 | 54 | 4,933 |

## Comparison with prior PRs

| PR and provider | MOM | MAS | IRAS |
| --- | --- | --- | --- |
| [#43 Gemini](../phase3-gemini-baseline-20261207/ACCEPTANCE_REVIEW.md) | Payslip guidance, deadlines missing. 65 passages and 15,127 synthesis input tokens. | Eight retrieval requests without admitted evidence or synthesis. | Synthesis enum validation failed after an accounting-response call. |
| [#52 Gemini](../phase5-gemini-recheck-20261209-pr51/ACCEPTANCE_REVIEW.md) | Both deadlines. Eight fetches. Practical-steps limitation withheld for cross-issue evidence. | Three fetches without synthesis. | Reviewed local evidence, all eight exclusions, and registration and use checks. |
| [#55 Groq](../phase5-groq-recheck-20261209-pr53/ACCEPTANCE_REVIEW.md) | Both deadlines, eight requests, steps omitted. | Routing stopped before evidence admission. | Six passages included the full list, but only two exclusions rendered. |
| [#57 Groq](../phase5-groq-recheck-20261209-pr56/ACCEPTANCE_REVIEW.md) | One fetch, both deadlines, steps omitted. | Both rules from reviewed local guidance. Missing-facts claim withheld for gap-only support. | Full list and an unconditional denial that AUD-01 classified as a rule. |
| [#59 Groq](../phase5-groq-recheck-20261210-pr58/ACCEPTANCE_REVIEW.md) | Both deadlines and one fetch. Invalid root authority led to a fallback residual. Steps omitted. | Scoped missing facts rendered. General rules omitted. | Full list and an unconditional denial that AUD-01 classified as a rule. |
| [#60 Gemini](../phase5-gemini-recheck-20261210-pr58/ACCEPTANCE_REVIEW.md) | Both deadlines admitted. False salary concept gap, unassigned Employment Act label, and steps limitation withheld. | Two rules and a limitation rendered. Generic fund-management label produced a plan gap. | Passed substantive checks. Same Regulation 27 passage rendered twice. |

The two live runs reached zero MOM and MAS plan gaps. Groq reproduced the PR #59 root-authority shape with the residual cleared. Gemini retained both general MAS rules and the missing-facts limitation. Groq generated both rules, while its limitations failed the existing source-scope and AUD-01 checks. Offline fixtures verify the IRAS duplicate rendering repair and the definitive-application withholding path.

### Closing synthesis size

| Provider | Case | Provider input tokens | Estimated sent tokens | Passages | Bindings |
| --- | --- | ---: | ---: | ---: | ---: |
| Gemini | 3c · MOM | 1,556 | 1,778 | 4 | 1 |
| Gemini | 3e · MAS | 1,632 | 1,923 | 2 | 1 |
| Gemini | 3a · IRAS | 2,581 | 2,956 | 6 | 2 |
| Groq | 3c · MOM | 1,643 | 1,780 | 4 | 1 |
| Groq | 3e · MAS | 1,908 | 2,145 | 2 | 0 |
| Groq | 3a · IRAS | 2,605 | 2,956 | 6 | 2 |

The metrics contain allowlisted status, counts, model usage, and acceptance observations. Provider request and response bodies, credentials, and temporary runner code are excluded.
