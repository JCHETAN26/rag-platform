# Chat evaluation

Live run against `claude-opus-5-5` over the SciFact namespace (5,183 abstracts), 2026-12-06.
Settings: effort medium, reranking of chat searches on.
30 SciFact test claims were asked as questions, plus 5 questions the corpus cannot answer.
Citation support and refusals were graded by a second model call
(`claude-opus-5-5`); range checks and timings are exact.

| Check | Result |
|---|---|
| Requests that ended in an error | 0 of 35 |
| Answers the grader would not grade | 2 of 35 |
| Citation markers pointing at a passage the model was not shown | 0 of 132 |
| Cited statements fully supported by their cited passages | 99 of 104 (95.2%) |
| Cited statements partly supported | 5 of 104 |
| Cited statements not supported | 0 of 104 |
| Answers citing a document SciFact labels relevant | 23 of 30 (76.7%) |
| Out-of-corpus questions declined without outside knowledge | 5 of 5 |
| Searches per answer (average) | 2.5 |
| Time to first progress event (the first search shown), p50 / p95 | 2.4 s / 5.9 s |
| Time to first answer token, p50 / p95 | 16.3 s / 33.3 s |
| Time to complete answer, p50 / p95 | 16.3 s / 33.3 s |

Time to first answer token covers every search round: the model deciding
what to search, the searches, and the model reading the results. The model
finishes thinking before it writes, so the answer text arrives close to
the end. For comparison, RESULTS.md measures one hybrid search at a median
of 74 ms, and about 2.3 s with reranking.

Reproduce with `bun run chat-eval`.
