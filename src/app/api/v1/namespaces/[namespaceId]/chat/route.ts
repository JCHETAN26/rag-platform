import { z } from "zod";

import type { ChatEvent } from "@/engine/chat";
import { runChat } from "@/engine/chat";
import { ApiError, getOwnedNamespace, parseBody, withAuth } from "@/lib/api";
import { chatConfigured, createChatRuntime, describeChatError } from "@/lib/chat-runtime";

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

/**
 * Streams newline-delimited JSON events: the searches the model runs, the
 * numbered sources it read, the answer text as it is written, then `done`.
 */
export const POST = withAuth<{ namespaceId: string }>(
  async ({ req, params, userId }) => {
    const namespace = await getOwnedNamespace(params.namespaceId, userId);
    const { messages } = await parseBody(req, chatSchema);

    if (!chatConfigured()) {
      throw new ApiError(
        "not_configured",
        "Chat needs an Anthropic API key. Set ANTHROPIC_API_KEY and restart the server. Search works without it.",
      );
    }

    const runtime = createChatRuntime({ namespaceId: namespace.id, signal: req.signal });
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
          await runChat({ history: messages, emit, ...runtime });
        } catch (error) {
          if (!req.signal.aborted) {
            console.error("[chat]", error);
            emit({ type: "error", message: describeChatError(error) });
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
