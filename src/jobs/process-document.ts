import { eq } from "drizzle-orm";

import { db } from "@/db/client";
import { chunks, documents } from "@/db/schema";
import { chunkText } from "@/engine/chunk";
import { embedTexts } from "@/engine/embed";
import { newId } from "@/lib/ids";

const INSERT_BATCH = 200;

export const processDocument = async (documentId: string) => {
  const [document] = await db
    .update(documents)
    .set({ status: "PROCESSING", processingAt: new Date(), error: null })
    .where(eq(documents.id, documentId))
    .returning();

  // deleted between enqueue and pickup
  if (!document) return;

  try {
    const text = document.sourceText ?? "";

    let t = performance.now();
    const pieces = chunkText(text);
    const chunkMs = performance.now() - t;

    t = performance.now();
    const embeddings = await embedTexts(
      pieces.map((p) => p.text),
      "document",
    );
    const embedMs = performance.now() - t;

    t = performance.now();
    await db.transaction(async (tx) => {
      // makes a re-run of the same document safe
      await tx.delete(chunks).where(eq(chunks.documentId, document.id));

      for (let i = 0; i < pieces.length; i += INSERT_BATCH) {
        await tx.insert(chunks).values(
          pieces.slice(i, i + INSERT_BATCH).map((piece, j) => ({
            id: newId("chk"),
            documentId: document.id,
            namespaceId: document.namespaceId,
            sequenceNumber: piece.sequenceNumber,
            text: piece.text,
            metadata: document.metadata,
            embedding: embeddings[i + j]!,
          })),
        );
      }

      await tx
        .update(documents)
        .set({
          status: "COMPLETED",
          completedAt: new Date(),
          failedAt: null,
          totalCharacters: text.length,
          totalChunks: pieces.length,
          stats: {
            chunkMs,
            embedMs,
            storeMs: performance.now() - t,
          },
        })
        .where(eq(documents.id, document.id));
    });
  } catch (error) {
    await db
      .update(documents)
      .set({
        status: "FAILED",
        failedAt: new Date(),
        error: error instanceof Error ? error.message : "Unknown error",
      })
      .where(eq(documents.id, document.id));
    throw error;
  }
};
