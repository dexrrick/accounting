# Phase 3 Batch 2 second live retest

**Phase 3 remains open.** Both prompt examples passed offline regression checks. The live retest stopped at CPF case 3b before synthesis. The compact packet reserved an estimated **8,116 tokens** against Groq’s reported **8,000 TPM** limit, so the harness withheld dispatch. The retest produced no live evidence of synthesis output or claim verification on this revision.

The headless run used a clean checkout of the PR #41 fix on 06/12/2026 Singapore time. The Groq model was `openai/gpt-oss-20b`. The application used its existing deadlines, journal validation, source admission and strict enum validators. The four affected synthesis suites, lint, build and all **174 smoke suites** passed on Node 22.23.5 before the run. Case 1a had already passed live on `cd1fd46` and was outside this retest. [Tested commit `c2adb63`](https://github.com/dexrrick/accounting/commit/c2adb63e11bed01be8af5e2da5321bd013e00b76) · [Fix PR #41](https://github.com/dexrrick/accounting/pull/41) · [Previous live retest](../phase3-batch2-retest-20261206/ACCEPTANCE_REVIEW.md)

## Live results

The batch used **1 of 24 provider HTTP attempts**. It returned HTTP 200 with no application timeout. The runner enforced a 5,100 ms minimum dispatch gap and a 60,100 ms rolling token window. A dispatch interval is unavailable because the run made one attempt.

| Case | Verdict | Provider calls / attempts | `answerPath` | `providerStatus` |
|---|---|---:|---|---|
| 3b · CPF employer responsibilities | **INCONCLUSIVE** | 1 / 1 | `AI_GROUNDED_SYNTHESIS_FALLBACK` | Unset |
| 3c · MOM salary and overtime | **NOT RUN** | 0 / 0 | — | — |
| 3d · ACRA sole director and secretary | **NOT RUN** | 0 / 0 | — | — |
| 3e · MAS fund-management startup | **NOT RUN** | 0 / 0 | — | — |
| 3a · IRAS private motor car | **NOT RUN** | 0 / 0 | — | — |

CPF question understanding matched both requested subjects to validated V2 issues under CPF, giving **recall 2/2 and precision 2/2** on the subject and authority criterion. The issues covered the employer’s contribution responsibility and the employee and pay details needed before calculation. The app made 27 source retrieval requests, prepared 23 admitted passages and used the factored encoding with two source bindings. It produced zero journal groups. [V2 issues and packet summary](batch-metrics.json)

The reservation included **5,616 estimated input tokens** and **2,500 tokens of completion headroom**. It exceeded the isolated window by **116 tokens**, so a rolling cooldown could not clear the local guard. Groq did not receive the synthesis request or return a rate-limit error. The original Batch 2 run estimated 11,651 tokens for its expanded 23-passage CPF packet. This run’s compact 23-passage packet was estimated 3,535 tokens lower. The two live inputs varied, so this is a comparison of recorded reservations. [Dispatch ledger](batch-metrics.json) · [Original Batch 2 review](../phase3-batch2-20261206/ACCEPTANCE_REVIEW.md)

## B1-01 telemetry

| Case | Stage | Input | Output | Thinking | Cached input | Provider latency (ms) |
|---|---|---:|---:|---:|---:|---:|
| 3b | `question_understanding` | 1,716 | 1,834 | 1,616 | Unreported | 2,398.01 |

Groq output includes thinking. The app returned in 23,188.88 ms, with first-visible telemetry at 23,166.22 ms. The metrics record zero HTTP dispatches for `transaction_understanding`, `accounting_response`, `grounded_synthesis` and `claim_verification`. [Per-stage evidence](batch-metrics.json)

## AUD-01 readiness

**Insufficient live evidence.** The run reached neither a synthesis response nor `verifySelectedClaimSupport`. Ordinary-passage verifier rejection rates, verdicts, verifier-withheld claim IDs, verifier token share, and the token and latency savings from gating on `passage.needsSemanticSupport === true` remain unmeasured. The 116-token reservation overage was upstream of verification and remains a single-request sizing blocker for this observed compact CPF packet. The other authorities and verifier window sizes remain unmeasured. [Readiness metrics](batch-metrics.json)
