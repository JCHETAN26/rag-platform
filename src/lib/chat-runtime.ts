// What a chat turn needs at run time: the model client, the settings and the
// search functions scoped to one namespace. Shared by the chat endpoint and
// the MCP server's `ask` tool.
import Anthropic from "@anthropic-ai/sdk";
import { inArray } from "drizzle-orm";

import type { ChatChunk, ChatDeps, ChatEffort } from "@/engine/chat";
import { db } from "@/db/client";
import { documents } from "@/db/schema";
import { CHAT_EFFORTS, DEFAULT_CHAT_MODEL } from "@/engine/chat";
import { expandChunk, search } from "@/engine/search";

export const chatConfigured = () =>
  Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);

type Chunk = Omit<ChatChunk, "documentName">;

export const withDocumentNames = async (chunks: Chunk[]): Promise<ChatChunk[]> => {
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

export const createChatRuntime = ({
  namespaceId,
  signal,
}: {
  namespaceId: string;
  signal?: AbortSignal;
}): { model: string; effort: ChatEffort | undefined; deps: ChatDeps } => {
  const client = new Anthropic();
  // Both settings trade answer latency against quality; eval/CHAT_RESULTS.md
  // has the measurements behind the defaults.
  const effort = CHAT_EFFORTS.find((e) => e === process.env.CHAT_EFFORT);
  const rerankSearches = process.env.CHAT_RERANK !== "off";

  return {
    model: process.env.CHAT_MODEL || DEFAULT_CHAT_MODEL,
    effort,
    deps: {
      stream: (request) => client.beta.messages.stream(request, { signal }),
      search: async (query) =>
        withDocumentNames(
          (
            await search({
              namespaceId,
              query,
              mode: "hybrid",
              topK: 6,
              rerank: rerankSearches,
            })
          ).results,
        ),
      expand: async (documentId, sequenceNumber) =>
        withDocumentNames(await expandChunk({ namespaceId, documentId, sequenceNumber })),
    },
  };
};

/** A message that is safe to show a caller; details stay in the server log. */
export const describeChatError = (error: unknown) => {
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
