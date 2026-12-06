# Chat evaluation (fast)

Live run against `claude-opus-5-5` over the SciFact namespace (5,183 abstracts), 2026-12-06.
Settings: effort low, reranking of chat searches off.
30 SciFact test claims were asked as questions, plus 5 questions the corpus cannot answer.
Citation support and refusals were graded by a second model call
(`claude-opus-5-5`); range checks and timings are exact.

| Check | Result |
|---|---|
| Requests that ended in an error | 0 of 35 |
| Answers the grader would not grade | 2 of 35 |
| Citation markers pointing at a passage the model was not shown | 0 of 110 |
| Cited statements fully supported by their cited passages | 83 of 90 (92.2%) |
| Cited statements partly supported | 6 of 90 |
| Cited statements not supported | 1 of 90 |
| Answers citing a document SciFact labels relevant | 21 of 30 (70.0%) |
| Out-of-corpus questions declined without outside knowledge | 5 of 5 |
| Searches per answer (average) | 1.4 |
| Time to first progress event (the first search shown), p50 / p95 | 2.3 s / 6.0 s |
| Time to first answer token, p50 / p95 | 8.9 s / 17.3 s |
| Time to complete answer, p50 / p95 | 9.1 s / 17.3 s |

Time to first answer token covers every search round: the model deciding
what to search, the searches, and the model reading the results. The model
finishes thinking before it writes, so the answer text arrives close to
the end. For comparison, RESULTS.md measures one hybrid search at a median
of 74 ms, and about 2.3 s with reranking.

Reproduce with `bun run chat-eval`.
