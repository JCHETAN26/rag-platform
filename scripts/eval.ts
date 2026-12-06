// Measures retrieval quality on BEIR SciFact, a public benchmark: 5,183
// scientific abstracts and 300 test claims, each labelled with the abstracts
// that support or refute it.
//
// Documents go through the same pipeline as the API (chunk, embed, store),
// and queries go through the same search function.
//
// Usage: bun run eval [--docs N] [--queries N]
//        bun run eval --tune   (sweep the hybrid keyword weight on the train split)
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { and, count, eq, sql } from "drizzle-orm";

import type { SearchOptions } from "@/engine/search";
import { closeDb, db } from "@/db/client";
import { chunks, documents, namespaces, users } from "@/db/schema";
import { EMBEDDING_MODEL } from "@/engine/embed";
import { RERANK_MODEL } from "@/engine/rerank";
import { search } from "@/engine/search";
import { processDocument } from "@/jobs/process-document";
import { newId } from "@/lib/ids";

const DATASET_URL =
  "https://public.ukp.informatik.tu-darmstadt.de/thakur/BEIR/datasets/scifact.zip";
const CACHE = ".cache/eval";
const K = 10;
// chunks fetched per query; several chunks can belong to one document
const CHUNK_TOP_K = 30;

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : Number(process.argv[i + 1]);
};

type CorpusDoc = { _id: string; title: string; text: string };
type Query = { _id: string; text: string };

const loadDataset = async (split: "test" | "train" = "test") => {
  const dir = `${CACHE}/scifact`;
  if (!existsSync(`${dir}/corpus.jsonl`)) {
    mkdirSync(CACHE, { recursive: true });
    console.log("Downloading SciFact...");
    const res = await fetch(DATASET_URL);
    if (!res.ok) throw new Error(`Download failed: ${res.status}`);
    writeFileSync(`${CACHE}/scifact.zip`, Buffer.from(await res.arrayBuffer()));
    execFileSync("unzip", ["-o", "-q", `${CACHE}/scifact.zip`, "-d", CACHE]);
  }

  const jsonl = <T>(file: string) =>
    readFileSync(`${dir}/${file}`, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as T);

  // query id -> relevant corpus ids
  const qrels = new Map<string, Set<string>>();
  for (const line of readFileSync(`${dir}/qrels/${split}.tsv`, "utf8").split("\n").slice(1)) {
    const [queryId, corpusId, score] = line.trim().split("\t");
    if (!queryId || !corpusId || Number(score) <= 0) continue;
    if (!qrels.has(queryId)) qrels.set(queryId, new Set());
    qrels.get(queryId)!.add(corpusId);
  }

  return {
    corpus: jsonl<CorpusDoc>("corpus.jsonl"),
    queries: jsonl<Query>("queries.jsonl").filter((q) => qrels.has(q._id)),
    qrels,
  };
};

const getNamespace = async (slug: string) => {
  const [user] = await db
    .insert(users)
    .values({ id: newId("usr"), email: "eval@example.com" })
    .onConflictDoUpdate({ target: users.email, set: { email: "eval@example.com" } })
    .returning();
  const [namespace] = await db
    .insert(namespaces)
    .values({ id: newId("ns"), userId: user!.id, name: "SciFact eval", slug })
    .onConflictDoUpdate({
      target: [namespaces.userId, namespaces.slug],
      set: { name: "SciFact eval" },
    })
    .returning();
  return namespace!;
};

const ingest = async (namespaceId: string, corpus: CorpusDoc[]) => {
  const existing = await db
    .select({ metadata: documents.metadata })
    .from(documents)
    .where(
      and(eq(documents.namespaceId, namespaceId), eq(documents.status, "COMPLETED")),
    );
  const done = new Set(existing.map((d) => String(d.metadata.corpusId)));
  const todo = corpus.filter((d) => !done.has(d._id));
  if (todo.length === 0) {
    console.log(`Corpus already ingested (${corpus.length} documents)`);
    return false;
  }

  console.log(`Ingesting ${todo.length} documents...`);
  const started = performance.now();
  for (const [i, doc] of todo.entries()) {
    const id = newId("doc");
    const text = `${doc.title}\n\n${doc.text}`;
    await db.insert(documents).values({
      id,
      namespaceId,
      name: doc.title.slice(0, 200),
      sourceType: "text",
      sourceText: text,
      metadata: { corpusId: doc._id },
      totalCharacters: text.length,
    });
    await processDocument(id);
    if ((i + 1) % 500 === 0) {
      const rate = (i + 1) / ((performance.now() - started) / 1000);
      console.log(`  ${i + 1}/${todo.length} (${rate.toFixed(1)} docs/s)`);
    }
  }
  return true;
};

// Read from the stored documents, so the figures survive a resumed run.
const ingestionStats = async (namespaceId: string) => {
  const [row] = (await db.execute(sql`
    SELECT
      count(*)::int AS documents,
      extract(epoch FROM max(completed_at) - min(processing_at)) AS seconds,
      avg((stats->>'embedMs')::float) AS "avgEmbedMs",
      avg((stats->>'chunkMs')::float) AS "avgChunkMs",
      avg((stats->>'storeMs')::float) AS "avgStoreMs"
    FROM documents
    WHERE namespace_id = ${namespaceId} AND status = 'COMPLETED'
  `)) as unknown as {
    documents: number;
    seconds: number;
    avgEmbedMs: number;
    avgChunkMs: number;
    avgStoreMs: number;
  }[];
  const seconds = Number(row!.seconds);
  return {
    documents: row!.documents,
    seconds,
    docsPerSecond: row!.documents / seconds,
    avgChunkMs: Number(row!.avgChunkMs),
    avgEmbedMs: Number(row!.avgEmbedMs),
    avgStoreMs: Number(row!.avgStoreMs),
  };
};

const percentile = (values: number[], p: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
};

const CONFIGS: { name: string; options: Partial<SearchOptions> }[] = [
  { name: "keyword", options: { mode: "keyword" } },
  { name: "semantic", options: { mode: "semantic" } },
  { name: "hybrid", options: { mode: "hybrid" } },
  { name: "hybrid + rerank", options: { mode: "hybrid", rerank: { candidates: CHUNK_TOP_K } } },
];

const evaluate = async (
  namespaceId: string,
  queries: Query[],
  qrels: Map<string, Set<string>>,
  config: (typeof CONFIGS)[number],
) => {
  // load models before timing anything
  await search({ namespaceId, query: "warm up", topK: 5, ...config.options });

  let ndcg = 0;
  let recall = 0;
  let mrr = 0;
  let hit = 0;
  const latencies: number[] = [];

  for (const query of queries) {
    const { results, timing } = await search({
      namespaceId,
      query: query.text,
      topK: CHUNK_TOP_K,
      ...config.options,
    });
    latencies.push(timing.totalMs);

    // rank documents by their best chunk
    const ranked: string[] = [];
    for (const result of results) {
      const corpusId = String(result.metadata.corpusId);
      if (!ranked.includes(corpusId)) ranked.push(corpusId);
    }
    const top = ranked.slice(0, K);
    const relevant = qrels.get(query._id)!;

    let dcg = 0;
    let firstHit = 0;
    let found = 0;
    for (const [i, corpusId] of top.entries()) {
      if (!relevant.has(corpusId)) continue;
      dcg += 1 / Math.log2(i + 2);
      found++;
      if (!firstHit) firstHit = i + 1;
    }
    let idealDcg = 0;
    for (let i = 0; i < Math.min(relevant.size, K); i++) idealDcg += 1 / Math.log2(i + 2);

    ndcg += dcg / idealDcg;
    recall += found / relevant.size;
    mrr += firstHit ? 1 / firstHit : 0;
    hit += firstHit ? 1 : 0;
  }

  const n = queries.length;
  return {
    name: config.name,
    ndcgAt10: ndcg / n,
    recallAt10: recall / n,
    mrrAt10: mrr / n,
    hitRateAt10: hit / n,
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
  };
};

// Picks the hybrid keyword weight on the train split, so the test split
// numbers are not tuned on the queries they are measured on.
const tune = async () => {
  const dataset = await loadDataset("train");
  const namespace = await getNamespace("eval-scifact");
  const limit = arg("queries");
  const queries = limit ? dataset.queries.slice(0, limit) : dataset.queries;
  console.log(`Train split: ${queries.length} queries`);
  for (const keywordWeight of [0, 0.1, 0.2, 0.3, 0.4, 0.5]) {
    const row = await evaluate(namespace.id, queries, dataset.qrels, {
      name: `hybrid w=${keywordWeight}`,
      options: { mode: "hybrid", keywordWeight },
    });
    console.log(`${row.name}\tnDCG@10 ${(row.ndcgAt10 * 100).toFixed(1)}\tRecall@10 ${(row.recallAt10 * 100).toFixed(1)}`);
  }
  const kw = await evaluate(namespace.id, queries, dataset.qrels, CONFIGS[0]!);
  console.log(`keyword\tnDCG@10 ${(kw.ndcgAt10 * 100).toFixed(1)}\tRecall@10 ${(kw.recallAt10 * 100).toFixed(1)}`);
  await closeDb();
};

const main = async () => {
  if (process.argv.includes("--tune")) return tune();
  const dataset = await loadDataset();
  const docLimit = arg("docs");
  const queryLimit = arg("queries");
  const partial = docLimit !== undefined || queryLimit !== undefined;

  let { corpus, queries } = dataset;
  if (queryLimit) queries = queries.slice(0, queryLimit);
  if (docLimit) {
    // keep every document the chosen queries need, then pad with others
    const needed = new Set(queries.flatMap((q) => [...dataset.qrels.get(q._id)!]));
    corpus = [
      ...corpus.filter((d) => needed.has(d._id)),
      ...corpus.filter((d) => !needed.has(d._id)),
    ].slice(0, Math.max(docLimit, needed.size));
  }

  const namespace = await getNamespace(partial ? `eval-scifact-${corpus.length}` : "eval-scifact");
  await ingest(namespace.id, corpus);
  const ingestion = await ingestionStats(namespace.id);

  const [{ value: totalChunks } = { value: 0 }] = await db
    .select({ value: count() })
    .from(chunks)
    .where(eq(chunks.namespaceId, namespace.id));

  const rows = [];
  for (const config of CONFIGS) {
    console.log(`Evaluating ${config.name} on ${queries.length} queries...`);
    rows.push(await evaluate(namespace.id, queries, dataset.qrels, config));
  }

  const report = {
    dataset: "BEIR SciFact (test split)",
    partial,
    documents: corpus.length,
    chunks: totalChunks,
    queries: queries.length,
    embeddingModel: EMBEDDING_MODEL,
    rerankModel: RERANK_MODEL,
    machine: `${cpus().length} CPU cores, no GPU`,
    date: new Date().toISOString().slice(0, 10),
    ingestion,
    results: rows,
  };

  const pct = (x: number) => (x * 100).toFixed(1);
  const table = [
    "| Search mode | nDCG@10 | Recall@10 | MRR@10 | Hit rate@10 | p50 latency | p95 latency |",
    "|---|---|---|---|---|---|---|",
    ...rows.map(
      (r) =>
        `| ${r.name} | ${pct(r.ndcgAt10)} | ${pct(r.recallAt10)} | ${pct(r.mrrAt10)} | ${pct(r.hitRateAt10)} | ${r.p50Ms.toFixed(0)} ms | ${r.p95Ms.toFixed(0)} ms |`,
    ),
  ].join("\n");

  const markdown = [
    "# Retrieval evaluation",
    "",
    `${report.dataset}${partial ? " — PARTIAL RUN, not comparable to published numbers" : ""}.`,
    "",
    `- Documents: ${report.documents} (${report.chunks} chunks)`,
    `- Queries: ${report.queries}`,
    `- Embedding model: \`${report.embeddingModel}\``,
    `- Rerank model: \`${report.rerankModel}\``,
    `- Machine: ${report.machine}`,
    `- Date: ${report.date}`,
    `- Ingestion: ${ingestion.documents} documents in ${ingestion.seconds.toFixed(0)} s, one at a time (${ingestion.docsPerSecond.toFixed(1)} documents/s). Per document: ${ingestion.avgChunkMs.toFixed(1)} ms chunking, ${ingestion.avgEmbedMs.toFixed(0)} ms embedding, ${ingestion.avgStoreMs.toFixed(0)} ms storing.`,
    "",
    "Quality metrics are percentages, measured per document. Latency is the",
    "full search call: query embedding, database query and reranking.",
    "",
    table,
    "",
    "Reproduce with `bun run eval`.",
    "",
  ].join("\n");

  mkdirSync("eval", { recursive: true });
  const suffix = partial ? "-partial" : "";
  writeFileSync(`eval/results${suffix}.json`, JSON.stringify(report, null, 2) + "\n");
  writeFileSync(`eval/RESULTS${suffix}.md`, markdown);
  console.log("\n" + table);
  await closeDb();
};

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
