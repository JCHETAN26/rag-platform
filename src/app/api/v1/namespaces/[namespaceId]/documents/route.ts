import { desc, eq } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db/client";
import { documents } from "@/db/schema";
import { enqueueProcessDocument } from "@/jobs/queue";
import { getOwnedNamespace, json, parseBody, withApiKey } from "@/lib/api";
import { newId } from "@/lib/ids";

const MAX_TEXT_LENGTH = 1_000_000;

const createSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  text: z.string().trim().min(1).max(MAX_TEXT_LENGTH),
  metadata: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .optional(),
});

// sourceText can be large, so list and create responses leave it out
const columns = {
  id: documents.id,
  namespaceId: documents.namespaceId,
  name: documents.name,
  sourceType: documents.sourceType,
  metadata: documents.metadata,
  status: documents.status,
  error: documents.error,
  totalCharacters: documents.totalCharacters,
  totalChunks: documents.totalChunks,
  stats: documents.stats,
  queuedAt: documents.queuedAt,
  processingAt: documents.processingAt,
  completedAt: documents.completedAt,
  failedAt: documents.failedAt,
};

type Params = { namespaceId: string };

export const GET = withApiKey<Params>(async ({ params, userId }) => {
  const namespace = await getOwnedNamespace(params.namespaceId, userId);
  const rows = await db
    .select(columns)
    .from(documents)
    .where(eq(documents.namespaceId, namespace.id))
    .orderBy(desc(documents.createdAt))
    .limit(100);
  return json(rows);
});

export const POST = withApiKey<Params>(async ({ req, params, userId }) => {
  const namespace = await getOwnedNamespace(params.namespaceId, userId);
  const body = await parseBody(req, createSchema);

  const [document] = await db
    .insert(documents)
    .values({
      id: newId("doc"),
      namespaceId: namespace.id,
      name: body.name,
      sourceType: "text",
      sourceText: body.text,
      metadata: body.metadata ?? {},
      totalCharacters: body.text.length,
    })
    .returning(columns);

  try {
    await enqueueProcessDocument(document!.id);
  } catch (error) {
    // don't leave a document queued forever with no job behind it
    await db
      .update(documents)
      .set({ status: "FAILED", failedAt: new Date(), error: "Could not queue the document" })
      .where(eq(documents.id, document!.id));
    throw error;
  }

  // 202: accepted, processing happens in the background
  return json(document, 202);
});
