# rag-platform (working name)

A retrieval-augmented generation backend: ingest documents into a namespace,
then search them over an API.

Status: early. Text ingestion and search are implemented; file parsing,
reranking, chat, login and the dashboard are not built yet.

## How it works

- **Ingestion** is asynchronous. `POST /documents` stores the document as
  `QUEUED` and returns `202`. A worker chunks the text, embeds each chunk and
  writes the chunks in one transaction, moving the document to `COMPLETED` or
  `FAILED`.
- **Storage** is a single Postgres database: `pgvector` (HNSW index) for
  embeddings, a generated `tsvector` column (GIN index) for full-text search,
  and `pg-boss` for the job queue.
- **Search** has three modes: `semantic` (cosine similarity), `keyword`
  (full-text rank) and `hybrid` (both, combined with reciprocal rank fusion).
- **Embeddings** run locally with `bge-small-en-v1.5` (384 dimensions), so no
  API key is needed.
- Every search writes its embedding, database and total latency to
  `search_logs`.

## Run it

Open the repository in a GitHub Codespace. The dev container starts Postgres
with pgvector, installs dependencies and applies the migrations.

```bash
bun run bootstrap you@example.com   # prints an API key and a namespace id
bun run worker                      # terminal 1
bun run dev                         # terminal 2
```

```bash
curl -X POST localhost:3000/api/v1/namespaces/$NS/documents \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"name": "notes", "text": "..."}'

curl -X POST localhost:3000/api/v1/namespaces/$NS/search \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"query": "...", "mode": "hybrid", "topK": 5}'
```

## Scripts

| Command | What it does |
|---|---|
| `bun run test` | Unit tests |
| `bun run typecheck` | Type check |
| `bun run db:generate` | Generate a migration from `src/db/schema.ts` |
| `bun run db:migrate` | Apply migrations |
