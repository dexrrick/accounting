# Phase 3 Batch 2 live retest

**Case 1a passed. Phase 3 remains open.** CPF case 3b reached live synthesis, but its response failed the claim contract before verification. The batch stopped after four successful HTTP requests.

The retest used a clean checkout of the PR #41 fix commit on 06/12/2026 Singapore time. It used the original questions, journal output preference, application deadlines, journal validation and source admission. Groq `openai/gpt-oss-20b` was the configured provider. [Tested commit `cd1fd46`](https://github.com/dexrrick/accounting/commit/cd1fd465e198caab5161ab279297ab0e45589bb9) · [Fix PR #41](https://github.com/dexrrick/accounting/pull/41) · [Original Batch 2 review](../phase3-batch2-20261206/ACCEPTANCE_REVIEW.md)

## Live results

The retest used **4 of 24** provider HTTP attempts, all HTTP 200. Minimum dispatch spacing was **5,115.24 ms**, against the 5,100 ms requirement. Groq reported an 8,000 TPM limit. The run recorded no HTTP 429s or application timeouts.

| Case | Verdict | Provider calls / attempts | `answerPath` | `providerStatus` | Application elapsed / first visible (ms) |
|---|---|---:|---|---|---:|
| 1a · Explicit journal output | **PASS** | 2 / 2 | Unset | Unset | 6,748.10 / 6,747.90 |
| 3a · IRAS private motor car | **NOT RUN** | 0 / 0 | — | — | — |
| 3b · CPF employer responsibilities | **INCONCLUSIVE** | 2 / 2 | `AI_GROUNDED_SYNTHESIS_FALLBACK` | Unset | 61,272.19 / 27,601.80 |
| 3c · MOM salary and overtime | **NOT RUN** | 0 / 0 | — | — | — |
| 3d · ACRA sole director and secretary | **NOT RUN** | 0 / 0 | — | — | — |
| 3e · MAS fund-management startup | **NOT RUN** | 0 / 0 | — | — | — |
| Gemini invoice vision | **PENDING** | 0 / 0 | — | — | — |

**1a.** The live response asked whether the payment settled an existing lease liability or qualified as direct rent expense. It set `rentPaymentTreatment` and produced zero direct, projected or committed journal groups. The raw V2 reply had one accounting issue and failed direct validation. The app’s accepted semantic interpretation had one accounting journal issue. The reply contained no separate IRAS deductibility issue. [Case and stage evidence](batch-metrics.json)

**3b.** V2 detected both requested subjects under CPF, giving **recall 2/2 and precision 2/2** on a one-to-one subject and authority match. The model tagged the contribution responsibility issue as `EMPLOYEE`, although the duty asked about concerns the employer. That party designation remained in the issue plan. Official-source retrieval issued 41 requests and admitted two issue-owned passages to synthesis. The case produced zero journal groups. [Case and stage evidence](batch-metrics.json)

The synthesis request reserved an estimated **6,333 tokens** (3,833 input plus 2,500 completion headroom) and dispatched **60,153.20 ms** after question understanding. The pacing wait inside the synthesis request was **32,648.14 ms**. Groq reported **3,626 input and 489 output tokens**. This live packet had two passages and used the expanded encoding. The original 23-passage packet that reserved an estimated 11,651 tokens was not reproduced, so the retest does not establish its post-fix size. [Dispatch ledger and packet summaries](batch-metrics.json)

Both generated claims copied `RULE|APPLICATION|ACCOUNTING|LIMITATION` verbatim from the prompt example into `kind`. `validateBundle` rejects any value other than one permitted claim kind. The app reported `INVALID_RESPONSE` and rendered an evidence fallback before claim support selection. There was no provider retry, and the remaining authority cases were left unrun under the existing stop rule. Gemini was unconfigured. [Rejected candidate fields](batch-metrics.json)

## B1-01 telemetry

Provider latency extends through receipt of the HTTP response body and excludes local pacing. Groq output includes thinking. Cached input was unreported on all four attempts.

| Case | Stage | Input | Output | Thinking | Cached input | Provider latency (ms) |
|---|---|---:|---:|---:|---:|---:|
| 1a | `question_understanding` | 1,725 | 1,248 | 1,072 | — | 1,635.30 |
| 1a | `transaction_understanding` | 1,742 | 973 | 759 | — | 1,461.62 |
| 3b | `question_understanding` | 1,716 | 1,911 | 1,698 | — | 2,391.54 |
| 3b | `grounded_synthesis` | 3,626 | 489 | 300 | — | 999.04 |

`accounting_response` and `claim_verification` had zero dispatches. [Per-stage evidence](batch-metrics.json)

## AUD-01 readiness

**Insufficient live evidence.** The verifier ran zero times. Ordinary-passage rejection rate, verifier verdicts, verifier-withheld claim IDs, token share and potential token or latency savings under a strict `needsSemanticSupport === true` gate remain unmeasured. The CPF request that dispatched fit one provider window after pacing. The previous larger CPF packet, verifier requests and other authorities still lack matched live sizing evidence on the fix commit. [Readiness metrics](batch-metrics.json)
