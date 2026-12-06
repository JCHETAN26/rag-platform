# rag-platform (working name)

A retrieval-augmented generation platform: create a namespace, ingest
documents into it, search them, and chat with them. It has a REST API with
API keys and a dashboard with login.

Everything except chat runs with no external service and no API key:
Postgres is the vector store, the full-text index and the job queue, and the
embedding and reranking models run on the CPU.

## Measured results

Retrieval quality and latency on [BEIR SciFact](https://github.com/beir-cellar/beir)
(5,183 scientific abstracts, 300 test queries), on a 2-core Codespace with no
GPU. Full report: [eval/RESULTS.md](eval/RESULTS.md). Reproduce with
`bun run eval`.

| Search mode | nDCG@10 | Recall@10 | MRR@10 | Hit rate@10 | p50 latency | p95 latency |
|---|---|---|---|---|---|---|
| keyword | 59.8 | 73.0 | 56.5 | 75.0 | 38 ms | 62 ms |
| semantic | 70.7 | 82.3 | 67.6 | 83.0 | 18 ms | 39 ms |
| hybrid | 70.8 | 82.5 | 67.5 | 83.7 | 74 ms | 110 ms |
| hybrid + rerank | 70.7 | 82.8 | 67.3 | 84.3 | 2303 ms | 3036 ms |

Ingestion of the 5,183 documents (10,273 chunks) ran at 4.3 documents a
second on the same machine, with embedding taking 209 ms of each document.

What the numbers say:

- Semantic search scores 70.7 nDCG@10, in line with the roughly 71 commonly
  reported for `bge-small-en-v1.5` on SciFact. That checks the chunking,
  embedding and index code end to end.
- Hybrid search matches semantic search on this dataset and does not beat
  it: the differences are within a few queries out of 300. Postgres
  full-text ranking has no inverse document frequency, so it is a weaker
  keyword ranker than BM25, and the fusion weights it at 20%.
- The keyword ranking function and the fusion weight were chosen on the
  SciFact train split (`bun run eval --tune`), not on the test queries
  above. Switching the ranking function from `ts_rank_cd` to `ts_rank` raised
  keyword nDCG@10 from 43.4 to 59.8 on the test split.
- Reranking on a CPU costs over two seconds a query and does not improve
  quality on this dataset. It is off by default.

### Chat

A live run of the chat endpoint against `claude-opus-5-5` over the same
corpus: 30 SciFact test claims asked as questions, plus 5 questions the
corpus cannot answer. Full report: [eval/CHAT_RESULTS.md](eval/CHAT_RESULTS.md).
Reproduce with `bun run chat-eval`.

| Check | Default | Fast |
|---|---|---|
| Settings | reranking on, medium effort | reranking off, low effort |
| Citation markers pointing at a passage the model was not shown | 0 of 132 | 0 of 110 |
| Cited statements fully supported by their cited passages | 99 of 104 (95.2%) | 83 of 90 (92.2%) |
| Cited statements partly supported / not supported | 5 / 0 | 6 / 1 |
| Answers citing a document SciFact labels relevant | 23 of 30 (76.7%) | 21 of 30 (70.0%) |
| Out-of-corpus questions declined without outside knowledge | 5 of 5 | 5 of 5 |
| Searches per answer (average) | 2.5 | 1.4 |
| Time to first progress event, p50 / p95 | 2.4 s / 5.9 s | 2.3 s / 6.0 s |
| Time to first answer token, p50 / p95 | 16.3 s / 33.3 s | 8.9 s / 17.3 s |
| Time to complete answer, p50 / p95 | 16.3 s / 33.3 s | 9.1 s / 17.3 s |

- The fast settings (`CHAT_RERANK=off CHAT_EFFORT=low`) cut the median time
  to an answer by 44% and the 95th percentile by 48%. Report:
  [eval/CHAT_RESULTS-fast.md](eval/CHAT_RESULTS-fast.md).
- Quality was slightly lower on every measure with the fast settings, but
  with 30 questions a gap of two answers is not enough to tell the two
  apart. The defaults are unchanged.
- The two settings were changed together, so this run does not show how
  much of the saving comes from each.
- The range check and the timings are exact. Support and refusals were
  graded by a second model call, so they are a model's judgement, and the
  grader declined to grade 2 of the 35 answers in each run.
- The model thinks before it writes, so the answer text arrives close to
  the end of the request. The page shows each search as it happens in the
  meantime.

### Scale and load

Search latency as a namespace grows, 200 queries per mode at each size, one
client, in-process. Full report: [benchmarks/SCALE_RESULTS.md](benchmarks/SCALE_RESULTS.md).
Reproduce with `bun run scale-test`.

| Chunks | Semantic p50 / p95 | Keyword p50 / p95 | Hybrid p50 / p95 |
|---|---|---|---|
| 1,000 | 16 ms / 33 ms | 4 ms / 7 ms | 22 ms / 30 ms |
| 10,000 | 14 ms / 20 ms | 51 ms / 71 ms | 80 ms / 108 ms |
| 50,000 | 15 ms / 25 ms | 143 ms / 273 ms | 205 ms / 279 ms |
| 100,000 | 17 ms / 27 ms | 301 ms / 516 ms | 423 ms / 572 ms |

A 60-second k6 load test of `POST /search` over HTTP against a production
build, on the 10,273-chunk SciFact namespace. Full report:
[benchmarks/LOAD_RESULTS.md](benchmarks/LOAD_RESULTS.md). Reproduce with
`benchmarks/run-load-test.sh`.

| Concurrent users | Semantic requests/s | Semantic p95 | Hybrid requests/s | Hybrid p95 |
|---|---|---|---|---|
| 1 | 41.2 | 35 ms | 13.9 | 102 ms |
| 2 | 50.4 | 60 ms | 16.2 | 194 ms |
| 5 | 52.1 | 148 ms | 17.4 | 425 ms |
| 10 | 54.3 | 240 ms | 17.6 | 853 ms |
| 25 | 55.9 | 953 ms | 17.9 | 1863 ms |

- Semantic search does not slow down from 1,000 to 100,000 chunks: the HNSW
  index keeps the median at 14 to 17 ms.
- Keyword search grows with the corpus, and hybrid search inherits that. The
  query ORs the question's terms, so the number of matching chunks that have
  to be ranked grows with the corpus. The data above 10,273 chunks reuses
  texts, which overstates this, but the trend is real and is the first thing
  to fix for a larger corpus.
- The knee is at 2 concurrent users, which is the number of CPU cores, shared
  by the load generator, the server and Postgres. Throughput stops rising
  there (about 55 requests a second semantic, 18 hybrid) and p95 then grows
  in proportion to the number of users. No request failed at any level.
- Deleting a large namespace leaves the HNSW index bloated. After removing
  100,000 chunks the index was 273 MB for 10,273 vectors, Postgres stopped
  using it, and semantic search went from 15 ms to 54 ms until the index was
  rebuilt. The application does not rebuild it automatically.

## Screenshots

| Search | Chat | Metrics |
|---|---|---|
| ![Search playground](docs/search.png) | ![Chat with citations](docs/chat.png) | ![Metrics page](docs/metrics.png) |

## Features

- **Namespaces** isolate each set of documents. Every query is scoped to one
  namespace, and to its owner.
- **Ingestion** of plain text, Markdown, HTML and PDF (up to 20 MB), as an
  asynchronous job with `QUEUED`, `PROCESSING`, `COMPLETED` and `FAILED`
  states and per-stage timings.
- **Search** in three modes: `semantic` (cosine similarity), `keyword`
  (Postgres full-text) and `hybrid` (weighted reciprocal rank fusion of the
  two), with optional cross-encoder reranking and metadata filters.
- **Chat** that answers from the namespace with numbered citations. The model
  calls a `search` tool and an `expand` tool (neighbouring chunks) in a loop,
  and the answer streams to the browser.
- **MCP server**: every namespace is a Model Context Protocol endpoint with
  `search`, `expand` and `ask` tools, for use from Claude Code and other MCP
  clients.
- **Auth**: email and password sessions for the dashboard, hashed API keys
  for the API, per-key rate limiting (120 requests a minute).
- **Metrics**: every search logs its embedding, database, rerank and total
  time. The metrics page and endpoint report latency percentiles per search
  mode.
- **Dashboard**: namespaces, documents (upload, status, delete), a search
  playground, chat, metrics and API keys.

## How it works

```
            POST /documents                         POST /search, /chat
                  |                                         |
        documents row (QUEUED)                       embed the query
                  |                                         |
        pg-boss job (same Postgres)           pgvector HNSW  +  tsvector GIN
                  |                                         |
   worker: parse -> chunk -> embed -> store      reciprocal rank fusion
                  |                                         |
         chunks (vector + tsvector)             optional cross-encoder rerank
```

- **One database.** `pgvector` with an HNSW index holds the embeddings, a
  generated `tsvector` column with a GIN index holds the full-text index, and
  `pg-boss` keeps the job queue in the same Postgres. Chunks are written in
  one transaction per document, so a failed job leaves nothing half-written.
- **Filtered vector search.** Queries filter by namespace, which can make a
  plain HNSW scan return too few rows. Searches set
  `hnsw.iterative_scan = 'strict_order'` so the index keeps scanning until
  the limit is met.
- **Chunking** is recursive: it splits on headings, then paragraphs, lines,
  sentences and words, only going finer when a piece is still too large, with
  overlap between neighbouring chunks.
- **Models.** Embeddings use `bge-small-en-v1.5` (384 dimensions) and
  reranking uses `ms-marco-MiniLM-L-6-v2`, both through
  `@huggingface/transformers` on the CPU.
- **Chat** uses the Anthropic SDK with a manual tool loop of at most eight
  steps. Tool input is validated before it runs, and the loop is unit-tested
  against a scripted model.

Stack: Next.js 16 (App Router), React 19, TypeScript, Tailwind, Drizzle ORM,
Postgres 17, better-auth, Playwright.

## Run it

Open the repository in a GitHub Codespace. The dev container starts Postgres
with pgvector, installs dependencies, creates `.env` and applies the
migrations.

```bash
bun run worker    # terminal 1: processes ingestion jobs
bun run dev       # terminal 2: dashboard and API on port 3000
```

Open the forwarded port 3000, sign up, create a namespace and upload a
document.

Chat needs an Anthropic API key. Add `ANTHROPIC_API_KEY` to `.env` (or as a
Codespaces secret) and restart the server. Without it the chat endpoint
returns `503` and everything else works. `CHAT_MODEL` changes the model
(default `claude-opus-5-5`).

## API

Create an API key on the dashboard's API keys page, or run
`bun run bootstrap you@example.com` to create a user, a key and a namespace
from the terminal.

```bash
# ingest text
curl -X POST localhost:3000/api/v1/namespaces/$NS/documents \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"name": "notes", "text": "...", "metadata": {"team": "docs"}}'

# ingest a file
curl -X POST localhost:3000/api/v1/namespaces/$NS/documents \
  -H "Authorization: Bearer $KEY" -F file=@paper.pdf

# search
curl -X POST localhost:3000/api/v1/namespaces/$NS/search \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"query": "...", "mode": "hybrid", "topK": 5, "rerank": true}'
```

| Method and path (under `/api/v1`) | What it does |
|---|---|
| `GET, POST /namespaces` | List or create namespaces |
| `GET, DELETE /namespaces/:id` | Read or delete a namespace |
| `GET, POST /namespaces/:id/documents` | List documents, or ingest text or a file (returns `202`) |
| `GET, DELETE /namespaces/:id/documents/:documentId` | Read status and timings, or delete |
| `POST /namespaces/:id/search` | Search. Options: `mode`, `topK`, `minScore`, `rerank`, `keywordWeight`, `filter` |
| `POST /namespaces/:id/mcp` | Model Context Protocol server for the namespace (see below) |
| `POST /namespaces/:id/chat` | Chat, streamed as newline-delimited JSON events |
| `GET /namespaces/:id/metrics` | Document counts and search latency percentiles |
| `GET, POST /api-keys`, `DELETE /api-keys/:id` | Manage API keys (creating and deleting need a login session) |

## MCP server

Each namespace is also a [Model Context Protocol](https://modelcontextprotocol.io)
server, so an MCP client such as Claude Code or Claude Desktop can search it
directly. The endpoint is `POST /api/v1/namespaces/:id/mcp` (Streamable HTTP),
and it takes the same API keys as the REST API.

| Tool | What it does |
|---|---|
| `search` | Returns the most relevant passages. Options: `mode`, `topK`, `rerank` |
| `expand` | Returns the passages around a search result in the same document |
| `ask` | Answers a question from the namespace with numbered citations and the cited passages. Listed only when `ANTHROPIC_API_KEY` is set |

To add it to Claude Code:

```bash
claude mcp add --transport http my-docs \
  https://<your-host>/api/v1/namespaces/<namespace-id>/mcp \
  --header "Authorization: Bearer <api-key>"
```

The server is stateless: every request is answered on its own, so there are
no sessions to store and it works behind a load balancer without sticky
routing. Tool results carry both readable text and structured content with
an output schema.

## Tests

| Command | What it does |
|---|---|
| `bun run test` | 28 unit tests: chunking, parsing, rate limiting, the chat loop, the MCP server |
| `bun run smoke` | 27 checks against a running server and worker: auth, ingestion, all search modes, the MCP endpoint through a real MCP client, isolation between users |
| `bun run e2e` | Playwright: sign up, create a namespace, paste and upload documents, search, metrics, API keys, sign out and back in |
| `bun run eval` | The retrieval benchmark above |
| `bun run scale-test` | Search latency at 1K to 100K chunks |
| `benchmarks/run-load-test.sh` | The k6 load test (needs k6 and a production build) |
| `bun run chat-eval` | The chat evaluation above (needs an API key and spends on it) |
| `bun run lint`, `bun run typecheck` | Static checks |

CI runs the tests and static checks on every push, not the evaluations or benchmarks, against a real
Postgres with pgvector.

## Not built

- Billing, teams and organisations.
- OAuth login, email verification and password reset.
- Webhooks, and connectors that sync from other systems.
- The rate limiter keeps its counters in memory, so it is correct for one
  server process only.
- Nothing rebuilds the vector index after a large delete (see Scale and
  load).
- Chat has been evaluated against the live API and run through the browser
  test, but CI has no API key, so there it only checks the "no key
  configured" path and the unit tests with a scripted model.
