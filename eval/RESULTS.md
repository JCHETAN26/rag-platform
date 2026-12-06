# Retrieval evaluation

BEIR SciFact (test split).

- Documents: 5183 (10273 chunks)
- Queries: 300
- Embedding model: `Xenova/bge-small-en-v1.5`
- Rerank model: `Xenova/ms-marco-MiniLM-L-6-v2`
- Machine: 2 CPU cores, no GPU
- Date: 2026-12-06
- Ingestion: 5183 documents in 1200 s, one at a time (4.3 documents/s). Per document: 0.0 ms chunking, 209 ms embedding, 8 ms storing.

Quality metrics are percentages, measured per document. Latency is the
full search call: query embedding, database query and reranking.

| Search mode | nDCG@10 | Recall@10 | MRR@10 | Hit rate@10 | p50 latency | p95 latency |
|---|---|---|---|---|---|---|
| keyword | 59.8 | 73.0 | 56.5 | 75.0 | 38 ms | 62 ms |
| semantic | 70.7 | 82.3 | 67.6 | 83.0 | 18 ms | 39 ms |
| hybrid | 70.8 | 82.5 | 67.5 | 83.7 | 74 ms | 110 ms |
| hybrid + rerank | 70.7 | 82.8 | 67.3 | 84.3 | 2303 ms | 3036 ms |

Reproduce with `bun run eval`.
