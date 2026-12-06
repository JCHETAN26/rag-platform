import type { SQL } from "drizzle-orm";
import { sql } from "drizzle-orm";

import type { Metadata } from "@/db/schema";
import { db } from "@/db/client";
import { searchLogs } from "@/db/schema";
import { newId } from "@/lib/ids";

import { embedQuery, toVectorLiteral } from "./embed";

export type SearchMode = "semantic" | "keyword" | "hybrid";

export type SearchOptions = {
  namespaceId: string;
  query: string;
  mode?: SearchMode;
  topK?: number;
  /** semantic mode only: drop results below this cosine similarity (0 to 1) */
  minScore?: number;
  filter?: {
    documentId?: string;
    /** chunks whose metadata contains every given key/value pair */
    metadata?: Metadata;
  };
};

export type SearchResult = {
  id: string;
  documentId: string;
  sequenceNumber: number;
  text: string;
  metadata: Metadata;
  score: number;
};

// Standard reciprocal rank fusion constant.
const RRF_K = 60;

const COLUMNS = sql`c.id, c.document_id AS "documentId", c.sequence_number AS "sequenceNumber", c.text, c.metadata`;

const buildWhere = (options: SearchOptions) => {
  const conditions: SQL[] = [sql`c.namespace_id = ${options.namespaceId}`];
  if (options.filter?.documentId) {
    conditions.push(sql`c.document_id = ${options.filter.documentId}`);
  }
  if (options.filter?.metadata && Object.keys(options.filter.metadata).length) {
    conditions.push(
      sql`c.metadata @> ${JSON.stringify(options.filter.metadata)}::jsonb`,
    );
  }
  return sql.join(conditions, sql` AND `);
};

// plainto_tsquery ANDs every term, which returns nothing for most natural
// language questions. OR-ing the terms and ranking by ts_rank_cd keeps recall.
// Used as a FROM item, so it has to be a subquery and not a bare cast.
const tsQuery = (query: string) =>
  sql`(SELECT replace(plainto_tsquery('english', ${query})::text, '&', '|')::tsquery AS q) tq`;

export const search = async (options: SearchOptions) => {
  const { query, mode = "semantic", topK = 10 } = options;
  const started = performance.now();

  let embedMs = 0;
  let vector: SQL | null = null;
  if (mode !== "keyword") {
    const embedding = await embedQuery(query);
    embedMs = performance.now() - started;
    vector = sql`${toVectorLiteral(embedding)}::vector`;
  }

  const where = buildWhere(options);
  // each side of a hybrid search fetches more than topK so fusion has
  // candidates that only one side ranked highly
  const candidates = Math.max(topK * 3, 30);

  const dbStarted = performance.now();
  const rows = await db.transaction(async (tx) => {
    // With a namespace filter, a plain HNSW scan can return fewer than topK
    // rows. Iterative scan keeps reading the index until the limit is met.
    await tx.execute(sql`SET LOCAL hnsw.iterative_scan = 'strict_order'`);

    if (mode === "semantic") {
      return tx.execute(sql`
        SELECT ${COLUMNS}, 1 - (c.embedding <=> ${vector}) AS score
        FROM chunks c
        WHERE ${where}
        ORDER BY c.embedding <=> ${vector}
        LIMIT ${topK}
      `);
    }

    if (mode === "keyword") {
      return tx.execute(sql`
        SELECT ${COLUMNS}, ts_rank_cd(c.tsv, tq.q) AS score
        FROM chunks c, ${tsQuery(query)}
        WHERE ${where} AND c.tsv @@ tq.q
        ORDER BY score DESC, c.id
        LIMIT ${topK}
      `);
    }

    return tx.execute(sql`
      WITH semantic AS (
        SELECT c.id, row_number() OVER (ORDER BY c.embedding <=> ${vector}) AS rank
        FROM chunks c
        WHERE ${where}
        ORDER BY c.embedding <=> ${vector}
        LIMIT ${candidates}
      ),
      keyword AS (
        SELECT c.id, row_number() OVER (ORDER BY ts_rank_cd(c.tsv, tq.q) DESC, c.id) AS rank
        FROM chunks c, ${tsQuery(query)}
        WHERE ${where} AND c.tsv @@ tq.q
        ORDER BY ts_rank_cd(c.tsv, tq.q) DESC, c.id
        LIMIT ${candidates}
      ),
      fused AS (
        SELECT
          COALESCE(s.id, k.id) AS id,
          COALESCE(1.0 / (${RRF_K} + s.rank), 0) + COALESCE(1.0 / (${RRF_K} + k.rank), 0) AS score
        FROM semantic s
        FULL OUTER JOIN keyword k ON s.id = k.id
      )
      SELECT ${COLUMNS}, f.score
      FROM fused f
      JOIN chunks c ON c.id = f.id
      ORDER BY f.score DESC, c.id
      LIMIT ${topK}
    `);
  });
  const dbMs = performance.now() - dbStarted;

  let results = (rows as unknown as SearchResult[]).map((row) => ({
    ...row,
    score: Number(row.score),
  }));
  if (mode === "semantic" && typeof options.minScore === "number") {
    results = results.filter((r) => r.score >= options.minScore!);
  }

  const timing = { embedMs, dbMs, totalMs: performance.now() - started };

  // best effort: a failed log write must not fail the search
  void db
    .insert(searchLogs)
    .values({
      id: newId("log"),
      namespaceId: options.namespaceId,
      mode,
      topK,
      resultCount: results.length,
      ...timing,
    })
    .catch(() => {});

  return { results, timing };
};
