# Search latency by corpus size

200 SciFact test queries per search mode at each size, run one after
another in-process (query embedding plus database query, no HTTP layer).
Queries per second is for a single client.

- Machine: 2 CPU cores, 7.8 GB memory, shared by Postgres and the test
- PostgreSQL 17.12, pgvector 0.8.7
- Date: 2026-12-06
- Data: the first 10273 chunks are real SciFact chunks. Chunks beyond that reuse
  those texts, with Gaussian noise added to the embedding so every vector is distinct.
  Repeated texts give keyword search more matches per term than a real corpus of the
  same size would, so its figures at 50K and 100K are pessimistic.

| Chunks | Mode | p50 | p95 | p99 | Queries/s |
|---|---|---|---|---|---|
| 1,000 | semantic | 16.3 ms | 33.1 ms | 38.9 ms | 54.6 |
| 1,000 | keyword | 3.8 ms | 6.5 ms | 8.6 ms | 237.5 |
| 1,000 | hybrid | 21.6 ms | 30.1 ms | 38.3 ms | 43.9 |
| 10,000 | semantic | 13.8 ms | 20.2 ms | 25.6 ms | 68.7 |
| 10,000 | keyword | 50.8 ms | 70.9 ms | 81.5 ms | 24.8 |
| 10,000 | hybrid | 80.1 ms | 107.6 ms | 127 ms | 14.9 |
| 50,000 | semantic | 14.9 ms | 25.4 ms | 34.1 ms | 61.4 |
| 50,000 | keyword | 142.8 ms | 273.2 ms | 352.9 ms | 6.6 |
| 50,000 | hybrid | 205 ms | 278.5 ms | 303.9 ms | 5.4 |
| 100,000 | semantic | 16.5 ms | 26.7 ms | 37.3 ms | 54.5 |
| 100,000 | keyword | 300.8 ms | 515.6 ms | 701.1 ms | 3.3 |
| 100,000 | hybrid | 423.1 ms | 571.5 ms | 655.3 ms | 2.6 |

Insert throughput (chunks with precomputed embeddings, 500 per transaction,
HNSW and full-text indexes maintained on insert):

| Chunks after tier | Inserted | Time | Chunks/s |
|---|---|---|---|
| 1,000 | 1,000 | 1 s | 1043 |
| 10,000 | 9,000 | 8.1 s | 1114 |
| 50,000 | 40,000 | 81 s | 494 |
| 100,000 | 50,000 | 142.3 s | 351 |

Reproduce with `bun run eval` (builds the source namespace), then `bun run scale-test`.
Raw numbers: [scale-results.json](scale-results.json).
