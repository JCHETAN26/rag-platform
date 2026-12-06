// A Model Context Protocol server for one namespace. It gives an MCP client
// (Claude Code, Claude Desktop, an agent framework) the same retrieval the
// REST API offers, as tools.
//
// Dependencies are passed in, so the server can be tested without a database
// or a model.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import type { ChatChunk, ChatEvent, ChatSource } from "@/engine/chat";
import type { SearchOptions, SearchResult } from "@/engine/search";

type FoundPassage = SearchResult & { documentName: string | null };

export type McpDeps = {
  namespace: { id: string; name: string };
  search: (
    options: Pick<SearchOptions, "query" | "mode" | "topK" | "rerank">,
  ) => Promise<FoundPassage[]>;
  expand: (documentId: string, sequenceNumber: number) => Promise<ChatChunk[]>;
  /** Runs one chat turn. Left out when no model is configured. */
  ask?: (question: string, emit: (event: ChatEvent) => void) => Promise<void>;
};

const passageSchema = z.object({
  documentId: z.string(),
  documentName: z.string().nullable(),
  sequenceNumber: z.number(),
  pageNumber: z.number().nullable(),
  text: z.string(),
});

const heading = (passage: {
  documentName: string | null;
  documentId: string;
  sequenceNumber: number;
  pageNumber: number | null;
}) =>
  `${passage.documentName ?? "Untitled"} (documentId ${passage.documentId}, passage ${passage.sequenceNumber}` +
  `${passage.pageNumber ? `, page ${passage.pageNumber}` : ""})`;

export const createMcpServer = (deps: McpDeps) => {
  const server = new McpServer({ name: "rag-platform", version: "0.1.0" });
  const about = `the "${deps.namespace.name}" knowledge base`;

  server.registerTool(
    "search",
    {
      title: "Search the knowledge base",
      description: `Search ${about}. Returns the most relevant passages with the document each comes from. Use it before answering questions about the knowledge base's contents.`,
      inputSchema: {
        query: z
          .string()
          .min(1)
          .max(2000)
          .describe("What to look for. A full question or a few keywords both work."),
        mode: z
          .enum(["hybrid", "semantic", "keyword"])
          .default("hybrid")
          .describe(
            "hybrid combines meaning and exact words and is the best default. semantic matches meaning only. keyword matches exact words, such as names and codes.",
          ),
        topK: z.number().int().min(1).max(20).default(5).describe("How many passages to return."),
        rerank: z
          .boolean()
          .default(false)
          .describe("Re-score the results with a slower, more precise model."),
      },
      outputSchema: {
        results: z.array(
          passageSchema.extend({
            score: z.number(),
            rerankScore: z.number().optional(),
          }),
        ),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ query, mode, topK, rerank }) => {
      const found = await deps.search({ query, mode, topK, rerank });
      const results = found.map((passage) => ({
        documentId: passage.documentId,
        documentName: passage.documentName,
        sequenceNumber: passage.sequenceNumber,
        pageNumber: passage.pageNumber,
        text: passage.text,
        score: passage.score,
        ...(passage.rerankScore === undefined ? {} : { rerankScore: passage.rerankScore }),
      }));
      const text = results.length
        ? results.map((r, i) => `[${i + 1}] ${heading(r)}\n${r.text}`).join("\n\n")
        : "No passages matched this query.";
      return { content: [{ type: "text", text }], structuredContent: { results } };
    },
  );

  server.registerTool(
    "expand",
    {
      title: "Read around a passage",
      description:
        "Read the passages just before and after a passage in the same document. Use it when a search result is relevant but cut off.",
      inputSchema: {
        documentId: z.string().min(1).describe("documentId of the passage, as search returned it."),
        sequenceNumber: z
          .number()
          .int()
          .min(0)
          .describe("The passage's position in its document, as search returned it."),
      },
      outputSchema: { passages: z.array(passageSchema) },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ documentId, sequenceNumber }) => {
      const found = await deps.expand(documentId, sequenceNumber);
      const passages = found.map((passage) => ({
        documentId: passage.documentId,
        documentName: passage.documentName,
        sequenceNumber: passage.sequenceNumber,
        pageNumber: passage.pageNumber,
        text: passage.text,
      }));
      const text = passages.length
        ? passages.map((p) => `${heading(p)}\n${p.text}`).join("\n\n")
        : "No passages found around that position.";
      return { content: [{ type: "text", text }], structuredContent: { passages } };
    },
  );

  const { ask } = deps;
  if (ask) {
    server.registerTool(
      "ask",
      {
        title: "Ask the knowledge base",
        description: `Ask a question and get an answer written from ${about}, with numbered citations and the cited passages. It searches for you and takes several seconds; use search instead when you want the passages themselves.`,
        inputSchema: {
          question: z.string().min(1).max(20_000).describe("The question, in full."),
        },
        outputSchema: {
          answer: z.string(),
          sources: z.array(passageSchema.extend({ n: z.number() })),
        },
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      async ({ question }) => {
        let answer = "";
        let failure: string | null = null;
        const seen: ChatSource[] = [];
        await ask(question, (event) => {
          if (event.type === "text") answer += event.delta;
          else if (event.type === "discard") answer = "";
          else if (event.type === "sources") seen.push(...event.sources);
          else if (event.type === "error") failure = event.message;
        });
        if (failure) return { content: [{ type: "text", text: failure }], isError: true };

        // only the passages the answer cites, so [n] always resolves
        const cited = new Set([...answer.matchAll(/\[(\d+)\]/g)].map((match) => Number(match[1])));
        const sources = seen
          .filter((source) => cited.has(source.n))
          .map((source) => ({
            n: source.n,
            documentId: source.documentId,
            documentName: source.documentName,
            sequenceNumber: source.sequenceNumber,
            pageNumber: source.pageNumber,
            text: source.text,
          }));
        const text = sources.length
          ? `${answer}\n\nSources:\n${sources.map((s) => `[${s.n}] ${heading(s)}`).join("\n")}`
          : answer;
        return { content: [{ type: "text", text }], structuredContent: { answer, sources } };
      },
    );
  }

  return server;
};
