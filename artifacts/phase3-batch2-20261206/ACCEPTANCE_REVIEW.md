# Phase 3 Batch 2 acceptance review

**Phase 3 remains open.** Case 1a failed the rent clarification criterion after one successful provider call. The five-authority baseline stopped during CPF case 3b when the harness estimated that its synthesis request would exceed Groq’s 8,000-token rolling window. The app dispatched no synthesis or support-verification calls.

The headless run used a clean checkout of merged `main` on 06/12/2026 Singapore time. The two live requests used Groq `openai/gpt-oss-20b`, the configured provider. Application deadlines, journal validation and source admission came from the frozen revision. [Tested commit d706597](https://github.com/dexrrick/accounting/commit/d7065974c4560bfc62d37b024a5f80a2716e5423) · [Project charter](../../docs/PROJECT_CHARTER.md) · [Phase 2 rubric](../phase2-acceptance-20261111/ACCEPTANCE_REVIEW.md) · [Batch 1 evidence](../phase3-batch1-20261205/ACCEPTANCE_REVIEW.md)

## Results

The batch used **2 of 24 provider HTTP attempts**. Both returned HTTP 200, with zero application timeouts and no HTTP 429. Dispatches were **at least 65,146 ms apart**, against the required 5,100 ms. The lower bound uses the first runner’s completion time to bridge its process clock and the resumed runner’s clock. Source retrieval is counted separately.

| Case | Verdict | Provider calls / attempts | `answerPath` | `providerStatus` | Result |
|---|---|---:|---|---|---|
| 1a · Explicit journal output | **FAIL** | 1 / 1 | `AI_GROUNDED_SYNTHESIS_FALLBACK` | Unset | Unrequested IRAS deductibility issue. The app returned statutory evidence gaps without asking about lease liability versus direct rent expense. Zero journal groups. |
| 3a · IRAS private motor car | **NOT RUN** | 0 / 0 | — | — | Pending after the stop in 3b. |
| 3b · CPF employer responsibilities | **INCONCLUSIVE** | 1 / 1 | `AI_GROUNDED_SYNTHESIS_FALLBACK` | Unset | Both requested issues survived V2 validation. Source retrieval ran and the app assembled a synthesis packet. The harness held its dispatch. Zero journal groups. |
| 3c · MOM salary and overtime | **NOT RUN** | 0 / 0 | — | — | Pending after the stop in 3b. |
| 3d · ACRA sole director and secretary | **NOT RUN** | 0 / 0 | — | — | Pending after the stop in 3b. |
| 3e · MAS fund-management startup | **NOT RUN** | 0 / 0 | — | — | Pending after the stop in 3b. |
| Gemini invoice vision | **PENDING** | 0 / 0 | — | — | Gemini was unconfigured, so neither invoice was checked. |

Case 1a met the call ceiling but missed the required clarification. V2 emitted two schema-valid issues for the original synthetic rent question with explicit journal output. The accounting issue requested a journal. The second issue added IRAS income-tax deductibility, which the question did not ask about. The app returned the ordinary advisory fallback before any transaction interpretation, source retrieval or synthesis. The runner initially grouped that fallback with support failures. The run continued on the same ledger after checking that the only provider request succeeded and that the app had reached no support call. There was no rent retry.

The authority order put 3a last because Batch 1 had already encountered a request-size blocker on that case. In 3b, live retrieval produced 21 source requests and the app supplied **23 passages** across two issues to the synthesis transport. The harness estimated **9,151 input tokens plus 2,500 completion tokens**, for **11,651 reserved tokens**. Groq reported an 8,000 TPM limit on both successful responses. The estimate divides the UTF-8 prompt and system instruction bytes by 3.5, rounds up and adds 128 framing tokens before the completion reserve. The estimate exceeds the full window by 3,651 tokens. Waiting for the preceding question-understanding tokens to expire could not clear that local guard. Groq did not receive the synthesis request. The run stopped here under the pacing stop rule. Batch 1’s IRAS request-size result remains historical evidence. [Dispatch ledger and packet summary](batch-metrics.json)

## B1-01 and V2 issue quality

The latency column measures provider HTTP through receipt of the response body. Application elapsed and first-visible time are in the JSON. Groq includes thinking in output tokens. Groq did not report cached input on either attempt.

| Case | Stage | Input tokens | Output tokens | Thinking tokens | Cached input tokens | Provider latency (ms) |
|---|---|---:|---:|---:|---:|---:|
| 1a | `question_understanding` | 1,691 | 1,936 | 1,678 | — | 2,500.38 |
| 3b | `question_understanding` | 1,716 | 1,804 | 1,567 | — | 2,213.55 |

All other required stages (`transaction_understanding`, `accounting_response`, `grounded_synthesis`, `claim_verification`) have empty dispatch arrays. On 3b, manual matching of validated V2 issues to material requested outcomes gave **recall 2/2 and precision 2/2**. The two issues covered CPF payment responsibility and employee/pay information for payroll. Both retained CPF as the governing authority, and neither asked for a contribution calculation. Validation normalized the second issue to require authoritative sources. The score measures issue detection and scope for one case. The completed advisory answer and four remaining authority issue scores are unmeasured after PR #39’s prompt condensation. [Per-stage telemetry and V2 issue projections](batch-metrics.json)

## AUD-01 readiness

**Insufficient live evidence to gate `verifySelectedClaimSupport` strictly to `passage.needsSemanticSupport === true`.** The run never reached claim verification, so it establishes no ordinary-passage rejection rate and no verdicts or withheld-claim IDs. `claim_verification` token and latency savings and verifier token share versus synthesis are unmeasured. The 3b blocker occurred before synthesis could generate any claims, so a verifier gate would leave this specific request-size blocker in place. [Batch metrics](batch-metrics.json)
