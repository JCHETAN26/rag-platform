import Anthropic from "@anthropic-ai/sdk";
import { inArray } from "drizzle-orm";
import { z } from "zod";

import type { ChatChunk, ChatEvent } from "@/engine/chat";
import { db } from "@/db/client";
import { documents } from "@/db/schema";
import type { ChatEffort } from "@/engine/chat";
import { CHAT_EFFORTS, DEFAULT_CHAT_MODEL, runChat } from "@/engine/chat";
import { expandChunk, search } from "@/engine/search";
import { ApiError, getOwnedNamespace, parseBody, withAuth } from "@/lib/api";

// a multi-step answer can take a while
export const maxDuration = 300;

const chatSchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().trim().min(1).max(20_000),
      }),
    )
    .min(1)
    .max(40)
    .refine((messages) => messages.at(-1)?.role === "user", {
      message: "The last message must be from the user",
    }),
});

type Chunk = Omit<ChatChunk, "documentName">;

const withDocumentNames = async (chunks: Chunk[]): Promise<ChatChunk[]> => {
  if (chunks.length === 0) return [];
  const rows = await db
    .select({ id: documents.id, name: documents.name })
    .from(documents)
    .where(inArray(documents.id, [...new Set(chunks.map((c) => c.documentId))]));
  const names = new Map(rows.map((row) => [row.id, row.name]));
  return chunks.map((chunk) => ({
    id: chunk.id,
    documentId: chunk.documentId,
    documentName: names.get(chunk.documentId) ?? null,
    sequenceNumber: chunk.sequenceNumber,
    pageNumber: chunk.pageNumber,
    text: chunk.text,
  }));
};

const describeError = (error: unknown) => {
  if (error instanceof Anthropic.AuthenticationError) {
    return "The Anthropic API key was rejected. Check ANTHROPIC_API_KEY.";
  }
  if (error instanceof Anthropic.RateLimitError) {
    return "The model is rate limited right now. Try again in a moment.";
  }
  if (error instanceof Anthropic.APIError) {
    return "The model request failed. Try again.";
  }
  return "Something went wrong while answering.";
};

/**
 * Streams newline-delimited JSON events: the searches the model runs, the
 * numbered sources it read, the answer text as it is written, then `done`.
 */
export const POST = withAuth<{ namespaceId: string }>(
  async ({ req, params, userId }) => {
    const namespace = await getOwnedNamespace(params.namespaceId, userId);
    const { messages } = await parseBody(req, chatSchema);

    if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) {
      throw new ApiError(
        "not_configured",
        "Chat needs an Anthropic API key. Set ANTHROPIC_API_KEY and restart the server. Search works without it.",
      );
    }

    const client = new Anthropic();
    // Both settings trade answer latency against quality; eval/CHAT_RESULTS.md
    // has the measurements behind the defaults.
    const effort = CHAT_EFFORTS.find((e) => e === process.env.CHAT_EFFORT) as
      | ChatEffort
      | undefined;
    const rerankSearches = process.env.CHAT_RERANK !== "off";
    const encoder = new TextEncoder();

    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        let open = true;
        const emit = (event: ChatEvent) => {
          if (!open) return;
          try {
            controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
          } catch {
            open = false; // the client went away
          }
        };

        try {
          await runChat({
            history: messages,
            model: process.env.CHAT_MODEL || DEFAULT_CHAT_MODEL,
            effort,
            emit,
            deps: {
              stream: (request) =>
                client.beta.messages.stream(request, { signal: req.signal }),
              search: async (query) =>
                withDocumentNames(
                  (
                    await search({
                      namespaceId: namespace.id,
                      query,
                      mode: "hybrid",
                      topK: 6,
                      rerank: rerankSearches,
                    })
                  ).results,
                ),
              expand: async (documentId, sequenceNumber) =>
                withDocumentNames(
                  await expandChunk({
                    namespaceId: namespace.id,
                    documentId,
                    sequenceNumber,
                  }),
                ),
            },
          });
        } catch (error) {
          if (!req.signal.aborted) {
            console.error("[chat]", error);
            emit({ type: "error", message: describeError(error) });
          }
        } finally {
          if (open) controller.close();
        }
      },
    });

    return new Response(body, {
      headers: {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no",
      },
    });
  },
);
