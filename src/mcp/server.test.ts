import { expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import type { McpDeps } from "./server";
import { createMcpServer } from "./server";

const passage = {
  id: "chk_a",
  documentId: "doc_1",
  documentName: "Returns policy",
  sequenceNumber: 4,
  pageNumber: null,
  text: "Items can be returned within 45 days.",
  metadata: {},
  score: 0.83,
};

const connect = async (overrides: Partial<McpDeps> = {}) => {
  const calls: unknown[] = [];
  const server = createMcpServer({
    namespace: { id: "ns_1", name: "Support docs" },
    search: async (options) => {
      calls.push(options);
      return [passage];
    },
    expand: async () => [passage],
    ...overrides,
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0.0.0" });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return { client, calls };
};

const textOf = (result: unknown) =>
  (result as { content: { type: string; text: string }[] }).content[0]!.text;

test("lists search and expand, and ask only when a model is configured", async () => {
  const without = await connect();
  expect((await without.client.listTools()).tools.map((t) => t.name)).toEqual(["search", "expand"]);

  const withAsk = await connect({ ask: async () => {} });
  expect((await withAsk.client.listTools()).tools.map((t) => t.name)).toEqual([
    "search",
    "expand",
    "ask",
  ]);
});

test("search applies defaults and returns passages as text and structured data", async () => {
  const { client, calls } = await connect();
  const result = await client.callTool({ name: "search", arguments: { query: "return window" } });

  expect(calls).toEqual([{ query: "return window", mode: "hybrid", topK: 5, rerank: false }]);
  expect(textOf(result)).toBe(
    "[1] Returns policy (documentId doc_1, passage 4)\nItems can be returned within 45 days.",
  );
  expect(result.structuredContent).toEqual({
    results: [
      {
        documentId: "doc_1",
        documentName: "Returns policy",
        sequenceNumber: 4,
        pageNumber: null,
        text: "Items can be returned within 45 days.",
        score: 0.83,
      },
    ],
  });
});

test("search rejects input outside the schema", async () => {
  const { client, calls } = await connect();
  const result = await client.callTool({ name: "search", arguments: { query: "x", topK: 500 } });
  expect(result.isError).toBe(true);
  expect(calls).toEqual([]);
});

test("search says so when nothing matches", async () => {
  const { client } = await connect({ search: async () => [] });
  const result = await client.callTool({ name: "search", arguments: { query: "nothing" } });
  expect(textOf(result)).toBe("No passages matched this query.");
});

test("ask returns the answer with only the passages it cites", async () => {
  const source = (n: number, text: string) => ({ ...passage, id: `chk_${n}`, n, text });
  const { client } = await connect({
    ask: async (question, emit) => {
      expect(question).toBe("How long do I have to return an item?");
      emit({ type: "text", delta: "Let me check." });
      emit({ type: "discard" });
      emit({ type: "sources", sources: [source(1, "Shipping takes a week."), source(2, "45 days.")] });
      emit({ type: "text", delta: "You have 45 days [2]." });
      emit({ type: "done", searches: 1, stopReason: "end_turn" });
    },
  });
  const result = await client.callTool({
    name: "ask",
    arguments: { question: "How long do I have to return an item?" },
  });

  expect(textOf(result)).toBe(
    "You have 45 days [2].\n\nSources:\n[2] Returns policy (documentId doc_1, passage 4)",
  );
  const structured = result.structuredContent as { answer: string; sources: { n: number }[] };
  expect(structured.answer).toBe("You have 45 days [2].");
  expect(structured.sources.map((s) => s.n)).toEqual([2]);
});

test("ask reports a model failure as a tool error", async () => {
  const { client } = await connect({
    ask: async (_question, emit) => emit({ type: "error", message: "The model request failed. Try again." }),
  });
  const result = await client.callTool({ name: "ask", arguments: { question: "anything" } });
  expect(result.isError).toBe(true);
  expect(textOf(result)).toBe("The model request failed. Try again.");
});
