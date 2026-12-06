import type { SQL } from "drizzle-orm";
import { sql } from "drizzle-orm";

import type { Metadata } from "@/db/schema";
import { db } from "@/db/client";
import { searchLogs } from "@/db/schema";
import { newId } from "@/lib/ids";

import { embedQuery, toVectorLiteral } from "./embed";
import { rerank } from "./rerank";

export type SearchMode = "semantic" | "keyword" | "hybrid";

export type SearchOptions = {
  namespaceId: string;
  query: string;
  mode?: SearchMode;
  topK?: number;
  /** semantic mode only: drop results below this cosine similarity (0 to 1) */
  minScore?: number;
  /**
   * Re-score the retrieved chunks with a cross-encoder. Retrieval fetches
   * `candidates` chunks (default 30) and the best `topK` are returned.
   */
  rerank?: boolean | { candidates?: number };
  /**
   * hybrid mode only: share of the fused score given to the keyword ranking,
   * 0 (semantic only) to 1 (keyword only). Defaults to DEFAULT_KEYWORD_WEIGHT.
   */
  keywordWeight?: number;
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
  pageNumber: number | null;
  text: string;
  metadata: Metadata;
  /** retrieval score: cosine similarity, full-text rank or fused rank */
  score: number;
  /** cross-encoder relevance between 0 and 1, when reranking is on */
  rerankScore?: number;
};

// Standard reciprocal rank fusion constant.
const RRF_K = 60;

// Share of the fused score given to the keyword ranking. Chosen on the
// SciFact train split (`bun run eval --tune`), not the test split the
// published numbers come from: 0.2 raised recall without lowering nDCG, and
// larger weights lowered both.
export const DEFAULT_KEYWORD_WEIGHT = 0.2;

// ts_rank counts matching terms; flag 1 divides by 1 + log(document length)
// so long chunks do not win on length alone. ts_rank_cd (cover density)
// rewards terms that sit close together, which suits phrase queries but
// scored 15 nDCG points lower on natural-language questions.
const keywordRank = sql`ts_rank(c.tsv, tq.q, 1)`;

const COLUMNS = sql`c.id, c.document_id AS "documentId", c.sequence_number AS "sequenceNumber", c.page_number AS "pageNumber", c.text, c.metadata`;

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
// language questions. OR-ing the terms and ranking the matches keeps recall.
// Used as a FROM item, so it has to be a subquery and not a bare cast.
const tsQuery = (query: string) =>
  sql`(SELECT replace(plainto_tsquery('english', ${query})::text, '&', '|')::tsquery AS q) tq`;

export const search = async (options: SearchOptions) => {
  const { query, mode = "semantic", topK: requestedTopK = 10 } = options;
  const started = performance.now();

  const rerankCandidates = options.rerank
    ? Math.max(
        requestedTopK,
        (typeof options.rerank === "object" && options.rerank.candidates) || 30,
      )
    : 0;
  // what retrieval fetches; reranking trims it back to requestedTopK
  const topK = options.rerank ? rerankCandidates : requestedTopK;

  let embedMs = 0;
  let vector: SQL | null = null;
  if (mode !== "keyword") {
    const embedding = await embedQuery(query);
    embedMs = performance.now() - started;
    vector = sql`${toVectorLiteral(embedding)}::vector`;
  }

  const where = buildWhere(options);
  const keywordWeight = options.keywordWeight ?? DEFAULT_KEYWORD_WEIGHT;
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
        SELECT ${COLUMNS}, ${keywordRank} AS score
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
        SELECT c.id, row_number() OVER (ORDER BY ${keywordRank} DESC, c.id) AS rank
        FROM chunks c, ${tsQuery(query)}
        WHERE ${where} AND c.tsv @@ tq.q
        ORDER BY ${keywordRank} DESC, c.id
        LIMIT ${candidates}
      ),
      fused AS (
        SELECT
          COALESCE(s.id, k.id) AS id,
          COALESCE(${1 - keywordWeight}::float8 / (${RRF_K} + s.rank), 0)
            + COALESCE(${keywordWeight}::float8 / (${RRF_K} + k.rank), 0) AS score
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

  let results: SearchResult[] = (rows as unknown as SearchResult[]).map(
    (row) => ({ ...row, score: Number(row.score) }),
  );
  if (mode === "semantic" && typeof options.minScore === "number") {
    results = results.filter((r) => r.score >= options.minScore!);
  }

  let rerankMs = 0;
  if (options.rerank) {
    const rerankStarted = performance.now();
    results = (await rerank(query, results)).slice(0, requestedTopK);
    rerankMs = performance.now() - rerankStarted;
  }

  const timing = {
    embedMs,
    dbMs,
    rerankMs,
    totalMs: performance.now() - started,
  };

  // best effort: a failed log write must not fail the search
  void db
    .insert(searchLogs)
    .values({
      id: newId("log"),
      namespaceId: options.namespaceId,
      mode: options.rerank ? `${mode}+rerank` : mode,
      topK: requestedTopK,
      resultCount: results.length,
      ...timing,
    })
    .catch(() => {});

  return { results, timing };
};

/**
 * The chunks around a given chunk in its document, in reading order. Lets a
 * caller widen the context of a search hit without another search.
 */
export const expandChunk = async ({
  namespaceId,
  documentId,
  sequenceNumber,
  window = 2,
}: {
  namespaceId: string;
  documentId: string;
  sequenceNumber: number;
  window?: number;
}) => {
  const rows = await db.execute(sql`
    SELECT ${COLUMNS}
    FROM chunks c
    WHERE c.namespace_id = ${namespaceId}
      AND c.document_id = ${documentId}
      AND c.sequence_number BETWEEN ${sequenceNumber - window} AND ${sequenceNumber + window}
    ORDER BY c.sequence_number
  `);
  return rows as unknown as Omit<SearchResult, "score">[];
};
