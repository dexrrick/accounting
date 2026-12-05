# Phase 3 Batch 1 acceptance review

The gate remains open. The explicit-output rent case failed its call-count and clarification criteria. Default-mode rent, the two follow-ups, and the complete IFRS 16 lease passed on Groq. IRAS case 3a reached official evidence retrieval and returned a fallback after the harness held a request that exceeded the estimated token window. The other four authority cases are pending.

Tested on 05/12/2026 Singapore time against exact main commit [`7eeac4f7bb2889c101be5ba94e48725712227fe5`](https://github.com/dexrrick/accounting/commit/7eeac4f7bb2889c101be5ba94e48725712227fe5). The application used its original deadlines, journal validation and source-admission path. The acceptance checkout was clean. Groq `openai/gpt-oss-20b` handled the authorized rent and lease checks and the separately authorized continuation for 3a. Gemini was unavailable. The bookkeeping spot checks ran offline.

[Roadmap](../../docs/roadmap/unified_bookkeeping_and_platform_roadmap_20261128.md) · [Project charter](../../docs/PROJECT_CHARTER.md) · [Phase 2 rubric](../phase2-acceptance-20261111/ACCEPTANCE_REVIEW.md)

## Results

The batch used **9 of 24 provider HTTP attempts**. Eight returned HTTP 200. One returned HTTP 400 with `json_validate_failed`. The minimum dispatch gap was **25,117 ms** against the required **5,100 ms**. The harness applied an 8,000-token Groq rolling window, using estimated input plus completion headroom before dispatch. There were no provider authentication errors, HTTP 429 responses, or application timeouts. Source retrieval requests are separate from provider HTTP attempts.

Timings are application `totalMs / firstVisibleMs`. A dash indicates an unset answer path or unavailable timing.

| Case | Verdict | Provider attempts | Answer path | Outcome | Timing (ms) |
|---|---|---:|---|---|---:|
| 1a · Explicit journal output | Fail | 3 | — | The app dispatched a third call and returned an unsupported-transaction fallback after HTTP 400. It created no journal. | 62,663.53 / 62,663.39 |
| 1a · Default output | Pass | 2 | — | The app asked about lease liability versus direct rent expense. It created no journal. | 26,877.11 / 26,876.95 |
| 1b · Confirm direct expense | Pass | 1 | — | The full deterministic journal committed. It debited Rent Expense and credited Cash at Bank for SGD 1,800 each. | 1,732.26 / 1,723.09 |
| 1c · Mixed follow-up | Pass | 1 | `AI_GROUNDED_SYNTHESIS_FALLBACK` | The consent question remained visible as unresolved. The app inherited no amount and created no journal. | 2,009.86 / 2,009.80 |
| 1d · Complete IFRS 16 lease | Pass | 1 | — | Three balanced deterministic groups committed for initial recognition, payment and interest, and depreciation. No unverified statutory prose appeared. | 1,881.05 / 1,870.16 |
| 2a · Credit purchase | Pass offline | 0 | — | Balanced deterministic SGD 3,500 purchase dated 15/11/2026. | 211.09 / 152.28 |
| 2a · Partial settlement | Pass offline | 0 | — | Balanced deterministic SGD 1,500 settlement dated 20/11/2026. SGD 2,000 remained payable. | 113.88 / 91.21 |
| 2b · Cash till | Pass offline | 0 | — | Balanced deterministic cash sale, with SGD 850 debited to Cash. | 28.00 / 6.16 |
| 3a · IRAS private motor car | Inconclusive | 1 | `PROVIDER_FAILURE` | Official evidence was admitted. The case-specific GST treatment remained unresolved. The app created no journal. | 40,135.14 / 40,071.71 |
| 3b · CPF | Pending | 0 | — | Gemini unavailable. | — |
| 3c · MOM | Pending | 0 | — | Gemini unavailable. | — |
| 3d · ACRA | Pending | 0 | — | Gemini unavailable. | — |
| 3e · MAS | Pending | 0 | — | Gemini unavailable. | — |

The harness marked 1a inconclusive because HTTP 400 prevented a clean provider result. The third dispatch independently establishes a routing failure against the two-call criterion. The follow-ups used the default-output parent state reconstructed offline from its exact live replies, on the same commit and Singapore date. That replay used no provider requests.

## Evidence and review questions

- **Rent routing.** The failed turn returned an `ACCOUNTING` root with an `UNKNOWN` authority candidate and a `PREPARE_JOURNAL` child. The transaction packet called the landlord `other`. The passing turn returned `UNKNOWN/OTHER` and called the landlord `supplier`. Both replies identify a paid `rent_payment` for SGD 1,800. The requests also used different output preferences, so this pair leaves the source of the divergence open. Can an offline replay identify the smallest semantic admission or routing change that preserves two-call clarification for established outgoing rent while protecting receipts, bills, and mixed regulatory turns? [Captured rent replies](rent-semantic-replies.json)
- **IRAS request sizing.** Case 3a used 2,033 input, 1,669 output, and 1,469 thinking tokens in question understanding. Cached input was unreported. Official IRAS guidance was admitted, but the harness withheld a later request because its estimated size plus completion headroom exceeded the full 8,000-token window. The rejection guard did not retain the exact estimate. Should the next offline check measure a smaller evidence packet that preserves source IDs, the motor-car restrictions and exceptions, and the distinction between buying a car and buying transport services, or should the live baseline use a provider whose quota can accommodate the existing packet? [IRAS motor vehicle guidance](https://www.iras.gov.sg/taxes/goods-services-tax-(gst)/claiming-gst-(input-tax)/common-scenarios---do-i-claim-gst/Motor-Vehicles-Expenses)
- **Phase 4 ordering.** There were no dispatched live synthesis or claim-verification calls in this batch. The fallback label on 1c followed one question-understanding call. For `AUD-01`, the verifier savings remain unmeasured. For `AUD-02`, the observed targets are two calls for unresolved rent and one for each follow-up and complete lease. For `AUD-03`, question understanding used 2,002–2,108 input tokens per call across observed Groq cases. Please recommend what should block the Phase 3 gate, which change to try first, and what evidence would support that decision. [Per-stage B1-01 telemetry and dispatch ledger](batch-metrics.json)

The JSON contains the synthetic case inputs, selected results and telemetry, and allowlisted dispatch fields. Only the rent replay file retains raw model message content, for the two synthetic interpretation replays. A null or omitted token field means the provider did not report it. Groq output counts include thinking tokens.
