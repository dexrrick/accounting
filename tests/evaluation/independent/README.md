# Independent accounting benchmark, version 1

100 scored scenarios, 125 user turns. Run from the repository root with Node 22 and installed dependencies.

```sh
cd tests/evaluation/independent
node test.mjs
node --import tsx run.mjs /tmp/independent.json
node report.mjs /tmp/independent.json
```

Offline mode blocks all network calls. To repeat the diagnostic sample with GEMINI_API_KEY configured, use Bash and a fresh output file. A run overwrites its output after each question.

```bash
node --import tsx run.mjs /tmp/sample.json --gemini {posting,mixed,ambiguous,correction}-{1,3,11,20,25}
node report.mjs /tmp/sample.json
```

Gemini mode permits only its API host, uses the evaluation pacing queue and stops after the first case encountering HTTP 429. Each scenario can require multiple API calls. Status zero means no HTTP response was recorded. These are application outputs including local rules, retrieval and fallbacks. No external tax pages are fetched.

## Interpreting results

The cases and scoring rules were frozen before evaluation. The report checks their shared fingerprint. Exact prompt overlap with the original 100 is tested. Common concepts and some phrasing remain similar. This is an author-created stress test, not an externally curated or statistically representative accuracy study.

- Posting checks compare normalised account roles, sides and cents on generated engine groups. Split credits may sum to a single credit. Expense and revenue subtypes are not checked. Two dated events must appear in order.
- Mixed answers require both book and tax keywords and, where specified, numeric results. Keywords can occur in quotes or negated text. Review tax reasoning, qualifications and sources manually.
- Ambiguous cases should ask for relevant missing information without posting. A broad keyword can pass a generic question. A list of missing facts may miss the question detector.
- Corrections use the actual first response, conversation history and in-memory commitment functions. Failures include missing initial entries. A successful correction must produce one corrected group. This tests the service layer, not the full interface or a real ledger.
- Integrity validation covers calculated groups on both turns, including empty groups. Balanced entries may still reverse a transaction. A true committed flag denotes nonempty simulated state, which can include a prior entry.

Do not tune to this set and then call it unseen. Keep future comparisons separate by mode, sample and version.
