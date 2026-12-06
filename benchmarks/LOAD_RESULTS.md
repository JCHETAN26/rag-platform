# Load test: POST /search

k6, 1m0s at each level, topK 10, over the SciFact namespace (5,183
documents, 10,273 chunks). Each virtual user sends requests back to back
with no pause, choosing a random query from 200 SciFact test queries. The
server is a production build (`next start`), one process.

- Machine: 2 CPU cores, shared by k6, the server and Postgres
- Date: 2026-12-06

## hybrid search

| Concurrent users | Requests | Requests/s | p50 | p95 | p99 | p95 vs 1 user | Failed |
|---|---|---|---|---|---|---|---|
| 1 | 832 | 13.9 | 72 ms | 102 ms | 138 ms | 1.0x | 0.0% |
| 2 | 972 | 16.2 | 122 ms | 194 ms | 233 ms | 1.9x | 0.0% |
| 5 | 1047 | 17.4 | 287 ms | 425 ms | 498 ms | 4.2x | 0.0% |
| 10 | 1065 | 17.6 | 572 ms | 853 ms | 974 ms | 8.3x | 0.0% |
| 25 | 1093 | 17.9 | 1399 ms | 1863 ms | 2121 ms | 18.2x | 0.0% |

## semantic search

| Concurrent users | Requests | Requests/s | p50 | p95 | p99 | p95 vs 1 user | Failed |
|---|---|---|---|---|---|---|---|
| 1 | 2470 | 41.2 | 22 ms | 35 ms | 50 ms | 1.0x | 0.0% |
| 2 | 3024 | 50.4 | 37 ms | 60 ms | 85 ms | 1.7x | 0.0% |
| 5 | 3128 | 52.1 | 90 ms | 148 ms | 185 ms | 4.2x | 0.0% |
| 10 | 3266 | 54.3 | 177 ms | 240 ms | 330 ms | 6.9x | 0.0% |
| 25 | 3368 | 55.9 | 362 ms | 953 ms | 1205 ms | 27.2x | 0.0% |

Reproduce with `benchmarks/run-load-test.sh` (setup steps are in the script).
Raw k6 summaries: `load-<mode>-<users>-users.json` in this directory.
