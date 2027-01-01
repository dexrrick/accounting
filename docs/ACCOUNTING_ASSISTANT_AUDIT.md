# Accounting assistant audit after PR #73

The most important failure was visible only when comparing the provider response with the final chat and journal. In one synthetic case Gemini returned the correct account pair, while chat displayed an unresolved statutory question and the journal replaced both names with “Unverified proposed account”. The application's own counterparty and classification labels could trigger that outcome.

## Reproducible cases

| Input | Observed before the fix | Expected after the fix |
| --- | --- | --- |
| A director pays SGD 12,000 personally for company insurance covering the next 12 months. The company owes the director. Request monthly recognition. | Inconsistent routing to company law or income tax, or suppressed account names | Debit prepaid insurance and credit the amount due to the director for SGD 12,000. Assuming even coverage, illustrate SGD 1,000 monthly expense against the prepayment from the coverage start. Keep future entries separate. |
| The final GST-exclusive price after an 8% discount is SGD 1,000. Calculate output GST at 9%. | SGD 80 from the first percentage | SGD 90, using the explicit GST rate. Conflicting dates and rates should leave the calculation unresolved. |
| Buy FVTPL shares for USD 1,000 and sell for USD 900, both at SGD 1.30 per USD. | Debit SGD 1,170 against a credit of SGD 1,300 | Debit SGD 130 loss in addition to proceeds. The journal and chat use the same lines. |
| A provider stream sends partial JSON followed by an error | Partial output could reach JSON repair | Use the existing permitted retry path. If recovery fails and the transaction is unsupported offline, show that no journal was generated. |

The disposal example assumes sale of the whole holding with no intervening remeasurement or fees. The equity OCI variant assumes a valid irrevocable election at acquisition. See [IFRS 9 paragraphs 5.7.5–6 and B5.7.1](../src/standards/standardsKnowledge.ts#L61) and [IAS 21 paragraphs 23(c) and 30](../src/standards/standardsKnowledge.ts#L149). The tax example uses a supplied rate and final sale price. It does not establish eligibility or registration.

## Verification and limits

The [bookkeeping replay](../tests/regression/test_phase6_bookkeeping_lifecycle.mjs), [journal tests](../tests/regression/test_fx_missing_fact_integrity.mjs), [tax tests](../tests/regression/test_practical_iras_gst_and_option_a.mjs) and [statutory checks](../tests/regression/test_evidence_grounded_synthesis_pipeline.mjs) cover these boundaries. Run them with Node 22 using the repository test scripts.

Live Gemini results varied by wording and service availability. One successful live run recognised the director liability and showed the monthly allocation. The explicit “No GST” variant also prompted an unrequested deductibility analysis. A replay of that plan with a successful captured accounting response now follows the journal path. A later live retry encountered HTTP 503. The replay establishes routing behavior only.

The next evaluation should compare fresh paraphrases of each case with the same expected facts, then change one fact in a follow-up. Check a partial reimbursement, an amended coverage term, and an explicit tax question alongside the journal. Score missing entries, incorrect amounts, unsupported advice and provider outages separately. No app-wide accuracy percentage can be inferred from these cases.
