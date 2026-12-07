# Phase 3 Batch 2 third live retest

**AUD-01 remains unverified.** All five statutory cases started. None dispatched synthesis or claim verification. CPF and IRAS received Groq HTTP 400 `json_validate_failed` during question understanding. MOM and ACRA prepared compact synthesis packets that exceeded the local isolated-window reservation. MAS reported incomplete source evidence and prepared no synthesis request.

The live run used a clean checkout of PR #41 commit `c2adb63` on 06/12/2026 Singapore time. Groq `openai/gpt-oss-20b` was the only configured provider. Application code, deadlines, journal validation, source admission and claim/verdict checks came from that commit. Case 1a was skipped after its live pass on `cd1fd46`. [Tested commit](https://github.com/dexrrick/accounting/commit/c2adb63e11bed01be8af5e2da5321bd013e00b76) · [Second retest](../phase3-batch2-retest2-20261206/ACCEPTANCE_REVIEW.md)

## Dispatch policy and results

The harness counted message content with `js-tiktoken@1.0.21` and the `o200k_base` encoding. It added 128 framing tokens and reserved 2,100 completion tokens for question understanding, 1,700 for synthesis and 1,500 for claim verification. The framing allowance stayed at 128 because each reported input was within its estimate. The harness reserved estimated tokens until provider usage arrived and tracked reservations for 60,100 ms after dispatch. It waited at least 65 seconds between cases and continued after each local size block. Both HTTP 400s counted toward the hard stop on two provider or contract failures, which triggered on the final case. [Dispatch ledger](batch-metrics.json)

The batch used **5 of 24 attempts**. Three returned HTTP 200 and two returned HTTP 400. The minimum dispatch gap was **65,121.31 ms** against the 5,100 ms requirement. Groq reported an 8,000 TPM limit. The run recorded zero application timeouts and no HTTP 401, 403 or 429. [Dispatch ledger](batch-metrics.json)

| Case | Verdict | Attempts | Final `answerPath` | Final `providerStatus` | Observed blocker |
|---|---|---:|---|---|---|
| 3b · CPF employer responsibilities | **INCONCLUSIVE** | 1 | Unset | `FAILED` | `question_understanding` returned HTTP 400 `json_validate_failed`. No live source retrieval. |
| 3c · MOM salary and overtime | **INCONCLUSIVE** | 1 | `AI_GROUNDED_SYNTHESIS_FALLBACK` | Unset | Compact synthesis reservation was 9,192 tokens. |
| 3d · ACRA sole director and secretary | **INCONCLUSIVE** | 1 | `AI_GROUNDED_SYNTHESIS_FALLBACK` | Unset | Compact synthesis reservation was 8,138 tokens. |
| 3e · MAS fund-management startup | **INCONCLUSIVE** | 1 | `AI_GROUNDED_SYNTHESIS_FALLBACK` | Unset | The app reported incomplete source evidence after 22 retrieval requests. It prepared no synthesis request. |
| 3a · IRAS private motor car | **INCONCLUSIVE** | 1 | `PROVIDER_FAILURE` | `FAILED` | `question_understanding` returned HTTP 400 `json_validate_failed`. No live source retrieval. |

The CPF fallback returned one direct group in scenario state with zero committed groups. Every other case returned zero direct, projected and committed groups. The fallback was excluded from live answer grading. [Case metrics](batch-metrics.json)

### Compacted synthesis requests

| Case | Passages | Source bindings | `o200k_base` content | Framing | Completion reserve | Total reservation | Over 8,000 |
|---|---:|---:|---:|---:|---:|---:|---:|
| MOM | 67 | 6 | 7,364 | 128 | 1,700 | 9,192 | 1,192 |
| ACRA | 48 | 5 | 6,310 | 128 | 1,700 | 8,138 | 138 |

The harness withheld both requests before dispatch based on the isolated-window reservation. These are local estimates, with no Groq usage or HTTP result for either request. The run did not test the isolated size of a CPF, MAS or IRAS synthesis request, or any verifier request. [Prepared requests and evidence bindings](batch-metrics.json)

## B1-01 telemetry

All five dispatched attempts were `question_understanding`. Provider latency covers dispatch through receipt of the HTTP response body and excludes pacing. Groq output includes thinking. A dash marks a provider usage field that was unreported.

| Case | HTTP | Input tokens | Output tokens | Thinking tokens | Cached input tokens | Provider latency (ms) |
|---|---:|---:|---:|---:|---:|---:|
| CPF | 400 | — | — | — | — | 2,717.71 |
| MOM | 200 | 1,718 | 2,048 | 1,839 | — | 2,621.98 |
| ACRA | 200 | 1,713 | 1,632 | 1,410 | — | 2,210.56 |
| MAS | 200 | 1,722 | 2,026 | 1,719 | — | 2,379.17 |
| IRAS | 400 | — | — | — | — | 2,535.07 |

## AUD-01 verdict

**Insufficient live evidence to assess a gate on `passage.needsSemanticSupport === true`.** There were zero synthesis and `claim_verification` dispatches. Strict live acceptance of generated `kind` and verifier `support` and `claimType` values remains unassessed. The two `json_validate_failed` responses occurred at question understanding, before either enum contract was exercised. Ordinary-passage verdicts and raw unsupported verdicts are unobserved, and verifier-withheld claim IDs, verifier token share and projected token or latency savings are unmeasured. [Readiness metrics](batch-metrics.json)
