// Measures how search latency changes as a namespace grows.
//
// Chunks are inserted in tiers (1K, 10K, 50K, 100K by default). After each
// tier, 200 queries run one after another in every search mode, and the
// script records p50, p95 and p99 latency and queries per second.
//
// The data is synthetic above 10K chunks. Texts and embeddings are copied
// from the SciFact namespace that `bun run eval` builds (10,273 real chunks);
// every copy after the first gets Gaussian noise added to its embedding, so
// the vector index holds distinct points with a realistic neighbourhood
// structure. Texts repeat, so keyword search sees a realistic vocabulary but
// more matches per term than a real corpus of that size would have.
//
// Queries are real SciFact test queries, embedded by the same model as in
// production. Latency is the full search() call inside this process: query
// embedding plus the database query, with no HTTP layer.
//
// Usage: bun run scale-test [--tiers 1000,10000] [--queries 200] [--keep]
// The test namespace is removed afterwards unless --keep is given.
// Needs the SciFact namespace: run `bun run eval` first.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import { and, count, eq, sql } from "drizzle-orm";

import type { SearchMode } from "@/engine/search";
import { closeDb, db } from "@/db/client";
import { chunks, documents, namespaces, users } from "@/db/schema";
import { search } from "@/engine/search";
import { newId } from "@/lib/ids";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
};

const TIERS = (arg("tiers") ?? "1000,10000,50000,100000").split(",").map(Number);
const QUERY_COUNT = Number(arg("queries") ?? 200);
const MODES: SearchMode[] = ["semantic", "keyword", "hybrid"];
const INSERT_BATCH = 500;
// Standard deviation of the noise added to each of the 384 dimensions. It
// leaves a copy at a cosine similarity of about 0.96 to its original.
const NOISE = 0.015;

// seeded, so every run inserts the same vectors
let seed = 42;
const random = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const gaussian = () =>
  Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());

const perturb = (embedding: number[]) => {
  const noisy = embedding.map((value) => value + NOISE * gaussian());
  const norm = Math.hypot(...noisy);
  return noisy.map((value) => value / norm);
};

const percentile = (values: number[], p: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
};
const round = (value: number, digits = 1) => Number(value.toFixed(digits));

// Deleting a large namespace leaves the HNSW index several times larger than
// the vectors that remain. The planner then prices an index scan above a
// sequential scan and falls back to exact search (measured: 54 ms a query
// instead of 15 ms on 10K chunks, with a 273 MB index). Rebuilding restores
// it, so the test does this before it starts and after it cleans up.
const resetIndexes = async () => {
  await db.execute(sql`REINDEX TABLE chunks`);
  await db.execute(sql`VACUUM (ANALYZE) chunks`);
};

const main = async () => {
  const [user] = await db.select().from(users).where(eq(users.email, "eval@example.com"));
  const [source] = user
    ? await db
        .select()
        .from(namespaces)
        .where(and(eq(namespaces.userId, user.id), eq(namespaces.slug, "eval-scifact")))
    : [];
  if (!user || !source) throw new Error("SciFact namespace not found. Run `bun run eval` first.");

  console.log("Loading source chunks...");
  const sourceChunks = await db
    .select({ text: chunks.text, embedding: chunks.embedding })
    .from(chunks)
    .where(eq(chunks.namespaceId, source.id))
    .orderBy(chunks.id);
  console.log(`${sourceChunks.length} source chunks`);

  const queries = readFileSync(".cache/eval/scifact/queries.jsonl", "utf8")
    .split("\n")
    .filter(Boolean)
    .slice(0, QUERY_COUNT)
    .map((line) => (JSON.parse(line) as { text: string }).text);

  // start from an empty namespace every time
  await db
    .delete(namespaces)
    .where(and(eq(namespaces.userId, user.id), eq(namespaces.slug, "scale-test")));
  await resetIndexes();
  const [namespace] = await db
    .insert(namespaces)
    .values({ id: newId("ns"), userId: user.id, name: "Scale test", slug: "scale-test" })
    .returning();
  const namespaceId = namespace!.id;

  const tiers = [];
  let inserted = 0;

  for (const tier of TIERS) {
    const insertStarted = performance.now();
    const before = inserted;
    while (inserted < tier) {
      const size = Math.min(INSERT_BATCH, tier - inserted);
      const documentId = newId("doc");
      await db.transaction(async (tx) => {
        await tx.insert(documents).values({
          id: documentId,
          namespaceId,
          name: `Synthetic batch ${inserted / INSERT_BATCH + 1}`,
          sourceType: "text",
          status: "COMPLETED",
          totalChunks: size,
        });
        await tx.insert(chunks).values(
          Array.from({ length: size }, (_, i) => {
            const index = inserted + i;
            const original = sourceChunks[index % sourceChunks.length]!;
            return {
              id: newId("chk"),
              documentId,
              namespaceId,
              sequenceNumber: i,
              text: original.text,
              // the first pass over the source keeps the real embeddings
              embedding:
                index < sourceChunks.length ? original.embedding : perturb(original.embedding),
            };
          }),
        );
      });
      inserted += size;
    }
    const insertSeconds = (performance.now() - insertStarted) / 1000;
    // VACUUM moves the full-text index's pending entries into the index and
    // refreshes planner statistics, so queries are not timed against a table
    // still settling from the bulk insert
    await db.execute(sql`VACUUM (ANALYZE) chunks`);

    const [{ value: total } = { value: 0 }] = await db
      .select({ value: count() })
      .from(chunks)
      .where(eq(chunks.namespaceId, namespaceId));
    console.log(
      `\n${total} chunks (inserted ${inserted - before} in ${insertSeconds.toFixed(1)} s)`,
    );

    const modes = [];
    for (const mode of MODES) {
      // load the model and warm the caches before timing
      for (const query of queries.slice(0, 20)) await search({ namespaceId, query, mode, topK: 10 });

      const latencies: number[] = [];
      let returned = 0;
      const started = performance.now();
      for (const query of queries) {
        const { results, timing } = await search({ namespaceId, query, mode, topK: 10 });
        latencies.push(timing.totalMs);
        returned += results.length;
      }
      const wallSeconds = (performance.now() - started) / 1000;

      const row = {
        mode,
        queries: queries.length,
        p50Ms: round(percentile(latencies, 50)),
        p95Ms: round(percentile(latencies, 95)),
        p99Ms: round(percentile(latencies, 99)),
        queriesPerSecond: round(queries.length / wallSeconds),
        averageResults: round(returned / queries.length),
      };
      modes.push(row);
      console.log(
        `  ${mode.padEnd(8)} p50 ${row.p50Ms} ms  p95 ${row.p95Ms} ms  p99 ${row.p99Ms} ms  ${row.queriesPerSecond} queries/s`,
      );
    }

    tiers.push({
      chunks: total,
      insertedChunks: inserted - before,
      insertSeconds: round(insertSeconds),
      insertChunksPerSecond: round((inserted - before) / insertSeconds, 0),
      modes,
    });
  }

  const [version] = (await db.execute(sql`SELECT version()`)) as unknown as { version: string }[];
  const [extension] = (await db.execute(
    sql`SELECT extversion FROM pg_extension WHERE extname = 'vector'`,
  )) as unknown as { extversion: string }[];

  const report = {
    date: new Date().toISOString().slice(0, 10),
    machine: {
      cpuCores: cpus().length,
      memoryGb: round(totalmem() / 1024 ** 3),
      note: "Postgres and this script share the machine",
    },
    postgres: version!.version.split(" ").slice(0, 2).join(" "),
    pgvector: extension!.extversion,
    sourceChunks: sourceChunks.length,
    noiseStandardDeviation: NOISE,
    topK: 10,
    tiers,
  };

  const lines = [
    "# Search latency by corpus size",
    "",
    `${QUERY_COUNT} SciFact test queries per search mode at each size, run one after`,
    "another in-process (query embedding plus database query, no HTTP layer).",
    `Queries per second is for a single client.`,
    "",
    `- Machine: ${report.machine.cpuCores} CPU cores, ${report.machine.memoryGb} GB memory, shared by Postgres and the test`,
    `- ${report.postgres}, pgvector ${report.pgvector}`,
    `- Date: ${report.date}`,
    `- Data: the first ${report.sourceChunks} chunks are real SciFact chunks. Chunks beyond that reuse`,
    "  those texts, with Gaussian noise added to the embedding so every vector is distinct.",
    "  Repeated texts give keyword search more matches per term than a real corpus of the",
    "  same size would, so its figures at 50K and 100K are pessimistic.",
    "",
    "| Chunks | Mode | p50 | p95 | p99 | Queries/s |",
    "|---|---|---|---|---|---|",
    ...tiers.flatMap((tier) =>
      tier.modes.map(
        (row) =>
          `| ${tier.chunks.toLocaleString("en-US")} | ${row.mode} | ${row.p50Ms} ms | ${row.p95Ms} ms | ${row.p99Ms} ms | ${row.queriesPerSecond} |`,
      ),
    ),
    "",
    "Insert throughput (chunks with precomputed embeddings, 500 per transaction,",
    "HNSW and full-text indexes maintained on insert):",
    "",
    "| Chunks after tier | Inserted | Time | Chunks/s |",
    "|---|---|---|---|",
    ...tiers.map(
      (tier) =>
        `| ${tier.chunks.toLocaleString("en-US")} | ${tier.insertedChunks.toLocaleString("en-US")} | ${tier.insertSeconds} s | ${tier.insertChunksPerSecond} |`,
    ),
    "",
    "Reproduce with `bun run eval` (builds the source namespace), then `bun run scale-test`.",
    "Raw numbers: [scale-results.json](scale-results.json).",
    "",
  ];

  if (!process.argv.includes("--keep")) {
    console.log("\nRemoving the test namespace and rebuilding indexes...");
    await db.delete(namespaces).where(eq(namespaces.id, namespaceId));
    await resetIndexes();
  }

  mkdirSync("benchmarks", { recursive: true });
  writeFileSync("benchmarks/scale-results.json", JSON.stringify(report, null, 2) + "\n");
  writeFileSync("benchmarks/SCALE_RESULTS.md", lines.join("\n"));
  console.log("\nWrote benchmarks/SCALE_RESULTS.md and benchmarks/scale-results.json");
  await closeDb();
};

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
