# Direct and combined benchmarks

Use Node 22. Run the commands from the repository root with GEMINI_API_KEY and GROQ_API_KEY set. The first two live commands incur provider usage. Use a private output directory. The direct checkpoint includes raw answers.

```sh
node --import tsx tests/evaluation/test_directScore.mjs
node tests/evaluation/test_providerPacing.mjs
node tests/evaluation/directProviders.mjs /tmp/accounting
node --import tsx tests/evaluation/combinedProviders.mjs /tmp/accounting
node --import tsx tests/evaluation/providerReport.mjs /tmp/accounting /tmp/results
```

Run only one live job at a time with these credentials. Keep the same input prefix to share provider deadlines. Run the direct command again to resume an interrupted checkpoint. Use a new prefix for a fresh experiment. The report accepts partial checkpoints, with pending rows excluded from the completed count. Report files and input files need different prefixes.

Each provider receives the same 100 independent questions in the same order. The standalone job sends only the task instructions, output format and current question. It uses no application fallback, earlier messages, model judge or retrieval. Invalid JSON, requests for clarification and wrong answers are misses. HTTP failures have no model answer and should be reported separately. The reported median and p95 use the last response attempt, excluding retries and pacing delays.

The combined job calls the application with alternating pairs assigned to Gemini and Groq. It allows deterministic outputs, reviewed drafts and local references, with external retrieval disabled to match prior runs. It carries forward outstanding provider cooldowns as local rate-limit responses. A dispatched request does not establish that the final answer came from that model.

Journal answers must balance, pass the integrity validator and match the expected event sequence, category, debit and credit. Account names are not compared for exact equivalence. A bare events array is scored separately from strict JSON object conformance. Event grouping is stricter than the legacy benchmark that flattened all postings. Advisory markers only test for expected content. A passing answer can still contain an incorrect explanation, invented authority or wrong rate. A correct paraphrase can miss a text pattern. Review answers before drawing conclusions about real-world accuracy.

## Gemini-only evaluation and factual review

Use a fresh checkpoint prefix. For all 100 cases omit the optional `--journals` flag. No Groq key is needed. The journal schema requests one object with an events array, with an empty array and a clarification allowed for missing facts. The application itself is unchanged.

```sh
node --use-env-proxy tests/evaluation/directProviders.mjs /tmp/retest --gemini --journals
node --import tsx tests/evaluation/scoreGemini.mjs /tmp/retest-gemini.json /tmp/journal-report.json
```

To reproduce the review from the saved Phase 11 responses, use the original Phase 11 Gemini JSON as input.

```sh
node tests/evaluation/reviewReport.mjs phase11-gemini.json tests/evaluation/phase11Review.json /tmp/advisory-review
node --import tsx tests/evaluation/scoreGemini.mjs phase11-gemini.json /tmp/rescored.json tests/evaluation/phase11Review.json
```

Keep marker results separate from factual review. The review file records the assessment basis and rationale for each answer. Each key hashes the case identifier, question and exact answer. A new answer requires a new review. Use the pending keys in the advisory review output when recording new assessments. Only PASS earns credit. PARTIAL, FAIL and UNVERIFIED are shown separately. A pending review prevents publication of an aggregate reviewed score. Do not combine journal retest results with prior advice as if they came from one run.
