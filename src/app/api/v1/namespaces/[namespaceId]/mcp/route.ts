import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

import { runChat } from "@/engine/chat";
import { search } from "@/engine/search";
import { getOwnedNamespace, withAuth } from "@/lib/api";
import {
  chatConfigured,
  createChatRuntime,
  describeChatError,
  withDocumentNames,
} from "@/lib/chat-runtime";
import { createMcpServer } from "@/mcp/server";

// the ask tool runs a multi-step chat turn
export const maxDuration = 300;

/**
 * Model Context Protocol endpoint for one namespace, over Streamable HTTP.
 * Authentication is the same API key as the REST API.
 *
 * It is stateless: every request gets its own server and transport, so there
 * are no sessions to keep and any server instance can answer any request.
 */
export const POST = withAuth<{ namespaceId: string }>(async ({ req, params, userId }) => {
  const namespace = await getOwnedNamespace(params.namespaceId, userId);

  const server = createMcpServer({
    namespace,
    search: async (options) => {
      const { results } = await search({ namespaceId: namespace.id, ...options });
      const named = await withDocumentNames(results);
      return results.map((result, i) => ({ ...result, documentName: named[i]!.documentName }));
    },
    expand: (documentId, sequenceNumber) =>
      createChatRuntime({ namespaceId: namespace.id }).deps.expand(documentId, sequenceNumber),
    ask: chatConfigured()
      ? async (question, emit) => {
          try {
            await runChat({
              history: [{ role: "user", content: question }],
              emit,
              ...createChatRuntime({ namespaceId: namespace.id, signal: req.signal }),
            });
          } catch (error) {
            console.error("[mcp ask]", error);
            emit({ type: "error", message: describeChatError(error) });
          }
        }
      : undefined,
  });

  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    // one JSON response per request; nothing here needs a server-sent stream
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport.handleRequest(req);
});

// Stateless servers have no stream to open and no session to end.
const notAllowed = () =>
  Response.json(
    { jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null },
    { status: 405, headers: { Allow: "POST" } },
  );

export const GET = notAllowed;
export const DELETE = notAllowed;
