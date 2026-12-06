import { sql } from "drizzle-orm";

import { db } from "@/db/client";
import { getOwnedNamespace, json, withAuth } from "@/lib/api";

export const GET = withAuth<{ namespaceId: string }>(
  async ({ params, userId }) => {
    const namespace = await getOwnedNamespace(params.namespaceId, userId);

    const [searches, documents] = await Promise.all([
      db.execute(sql`
        SELECT
          mode,
          count(*)::int AS searches,
          percentile_cont(0.5) WITHIN GROUP (ORDER BY total_ms) AS "p50Ms",
          percentile_cont(0.95) WITHIN GROUP (ORDER BY total_ms) AS "p95Ms",
          avg(embed_ms) AS "avgEmbedMs",
          avg(db_ms) AS "avgDbMs",
          avg(rerank_ms) AS "avgRerankMs"
        FROM search_logs
        WHERE namespace_id = ${namespace.id}
        GROUP BY mode
        ORDER BY mode
      `),
      db.execute(sql`
        SELECT
          count(*)::int AS total,
          count(*) FILTER (WHERE status = 'COMPLETED')::int AS completed,
          count(*) FILTER (WHERE status = 'FAILED')::int AS failed,
          count(*) FILTER (WHERE status IN ('QUEUED', 'PROCESSING'))::int AS pending,
          coalesce(sum(total_chunks), 0)::int AS chunks,
          coalesce(sum(total_characters), 0)::bigint AS characters,
          percentile_cont(0.5) WITHIN GROUP (
            ORDER BY extract(epoch FROM completed_at - queued_at) * 1000
          ) FILTER (WHERE status = 'COMPLETED') AS "p50IngestMs",
          percentile_cont(0.95) WITHIN GROUP (
            ORDER BY extract(epoch FROM completed_at - queued_at) * 1000
          ) FILTER (WHERE status = 'COMPLETED') AS "p95IngestMs"
        FROM documents
        WHERE namespace_id = ${namespace.id}
      `),
    ]);

    return json({
      searches,
      documents: { ...documents[0], characters: Number(documents[0]?.characters ?? 0) },
    });
  },
);
