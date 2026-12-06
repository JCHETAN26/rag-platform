import { z } from "zod";

import { search } from "@/engine/search";
import { getOwnedNamespace, json, parseBody, withAuth } from "@/lib/api";

const searchSchema = z.object({
  query: z.string().trim().min(1).max(2000),
  mode: z.enum(["semantic", "keyword", "hybrid"]).default("semantic"),
  topK: z.number().int().min(1).max(100).default(10),
  minScore: z.number().min(0).max(1).optional(),
  keywordWeight: z.number().min(0).max(1).optional(),
  rerank: z
    .union([
      z.boolean(),
      z.object({ candidates: z.number().int().min(1).max(100).optional() }),
    ])
    .optional(),
  filter: z
    .object({
      documentId: z.string().optional(),
      metadata: z
        .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
        .optional(),
    })
    .optional(),
});

export const POST = withAuth<{ namespaceId: string }>(
  async ({ req, params, userId }) => {
    const namespace = await getOwnedNamespace(params.namespaceId, userId);
    const body = await parseBody(req, searchSchema);
    const { results, timing } = await search({
      namespaceId: namespace.id,
      ...body,
    });
    return json({ results, timing });
  },
);
