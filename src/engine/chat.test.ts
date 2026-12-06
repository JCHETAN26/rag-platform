import type Anthropic from "@anthropic-ai/sdk";
import { expect, test } from "bun:test";

import type { ChatChunk, ChatDeps, ChatEvent } from "./chat";
import { runChat } from "./chat";

type Message = Anthropic.Beta.BetaMessage;

const chunk = (id: string, text: string, sequenceNumber = 0): ChatChunk => ({
  id,
  documentId: "doc_1",
  documentName: "Handbook",
  sequenceNumber,
  pageNumber: 3,
  text,
});

const message = (content: unknown[], stop_reason: string) =>
  ({ content, stop_reason }) as unknown as Message;

/** A scripted model: each call returns the next message and its text deltas. */
const scripted = (turns: { deltas?: string[]; message: Message }[]) => {
  const requests: Anthropic.Beta.MessageCreateParamsNonStreaming[] = [];
  const stream: ChatDeps["stream"] = (params) => {
    // snapshot: the caller keeps appending to the same messages array
    requests.push(structuredClone(params));
    const turn = turns[requests.length - 1]!;
    let listener: (delta: string) => void = () => {};
    return {
      on: (_event, l) => {
        listener = l;
      },
      finalMessage: async () => {
        for (const delta of turn.deltas ?? []) listener(delta);
        return turn.message;
      },
    };
  };
  return { stream, requests };
};

test("runs the model's tool calls and streams a cited answer", async () => {
  const { stream, requests } = scripted([
    {
      message: message(
        [
          { type: "thinking", thinking: "", signature: "sig" },
          { type: "tool_use", id: "tu_1", name: "search", input: { query: "refund window" } },
        ],
        "tool_use",
      ),
    },
    {
      message: message(
        [{ type: "tool_use", id: "tu_2", name: "expand", input: { documentId: "doc_1", sequenceNumber: 4 } }],
        "tool_use",
      ),
    },
    {
      deltas: ["Returns are accepted ", "for 45 days [1]."],
      message: message([{ type: "text", text: "Returns are accepted for 45 days [1]." }], "end_turn"),
    },
  ]);

  const events: ChatEvent[] = [];
  const searched: string[] = [];
  await runChat({
    history: [{ role: "user", content: "How long do I have to return an item?" }],
    emit: (e) => events.push(e),
    deps: {
      stream,
      search: async (query) => {
        searched.push(query);
        return [chunk("chk_a", "Items can be returned within 45 days.", 4)];
      },
      // returns the already seen chunk plus a new neighbour
      expand: async () => [
        chunk("chk_a", "Items can be returned within 45 days.", 4),
        chunk("chk_b", "Refunds go to the original payment method.", 5),
      ],
    },
  });

  expect(searched).toEqual(["refund window"]);
  expect(events.map((e) => e.type)).toEqual([
    "search",
    "sources",
    "expand",
    "sources",
    "text",
    "text",
    "done",
  ]);

  // sources are numbered once, in the order the model first saw them
  const sources = events.flatMap((e) => (e.type === "sources" ? e.sources : []));
  expect(sources.map((s) => [s.n, s.id])).toEqual([
    [1, "chk_a"],
    [2, "chk_b"],
  ]);
  expect(events.at(-1)).toEqual({ type: "done", searches: 1, stopReason: "end_turn" });

  // the second request replays the assistant turn unchanged (thinking block
  // included) followed by the tool result
  const second = requests[1]!.messages;
  expect(second).toHaveLength(3);
  expect(second[1]).toEqual({
    role: "assistant",
    content: [
      { type: "thinking", thinking: "", signature: "sig" },
      { type: "tool_use", id: "tu_1", name: "search", input: { query: "refund window" } },
    ],
  });
  const result = (second[2]!.content as Anthropic.Beta.BetaToolResultBlockParam[])[0]!;
  expect(result.tool_use_id).toBe("tu_1");
  expect(JSON.parse(result.content as string)[0]).toMatchObject({
    source: 1,
    document: "Handbook",
    page: 3,
    text: "Items can be returned within 45 days.",
  });
});

test("returns an error result for invalid tool input instead of running the tool", async () => {
  const { stream, requests } = scripted([
    { message: message([{ type: "tool_use", id: "tu_1", name: "search", input: {} }], "tool_use") },
    { message: message([{ type: "text", text: "Sorry." }], "end_turn") },
  ]);
  let called = false;
  await runChat({
    history: [{ role: "user", content: "hi" }],
    emit: () => {},
    deps: {
      stream,
      search: async () => {
        called = true;
        return [];
      },
      expand: async () => [],
    },
  });
  expect(called).toBe(false);
  const result = (requests[1]!.messages[2]!.content as Anthropic.Beta.BetaToolResultBlockParam[])[0]!;
  expect(result.is_error).toBe(true);
});

test("a failing tool is reported to the model, not thrown", async () => {
  const { stream, requests } = scripted([
    { message: message([{ type: "tool_use", id: "tu_1", name: "search", input: { query: "x" } }], "tool_use") },
    { message: message([{ type: "text", text: "I could not search." }], "end_turn") },
  ]);
  await runChat({
    history: [{ role: "user", content: "hi" }],
    emit: () => {},
    deps: {
      stream,
      search: async () => {
        throw new Error("database down");
      },
      expand: async () => [],
    },
  });
  const result = (requests[1]!.messages[2]!.content as Anthropic.Beta.BetaToolResultBlockParam[])[0]!;
  expect(result.is_error).toBe(true);
  expect(result.content).not.toContain("database down");
});

test("stops on a refusal and never runs that turn's tools", async () => {
  const { stream } = scripted([
    { message: message([{ type: "tool_use", id: "tu_1", name: "search", input: { query: "x" } }], "refusal") },
  ]);
  const events: ChatEvent[] = [];
  let called = false;
  await runChat({
    history: [{ role: "user", content: "hi" }],
    emit: (e) => events.push(e),
    deps: {
      stream,
      search: async () => {
        called = true;
        return [];
      },
      expand: async () => [],
    },
  });
  expect(called).toBe(false);
  expect(events.map((e) => e.type)).toEqual(["error", "done"]);
});

test("gives up after a bounded number of steps", async () => {
  const loop = { message: message([{ type: "tool_use", id: "tu", name: "search", input: { query: "again" } }], "tool_use") };
  const { stream, requests } = scripted(Array.from({ length: 20 }, () => loop));
  await runChat({
    history: [{ role: "user", content: "hi" }],
    emit: () => {},
    deps: { stream, search: async () => [], expand: async () => [] },
  });
  expect(requests).toHaveLength(8);
});

test("marks text written before a tool call as not part of the answer", async () => {
  const { stream } = scripted([
    {
      deltas: ["Let me look that up."],
      message: message(
        [
          { type: "text", text: "Let me look that up." },
          { type: "tool_use", id: "tu_1", name: "search", input: { query: "refund window" } },
        ],
        "tool_use",
      ),
    },
    {
      deltas: ["45 days [1]."],
      message: message([{ type: "text", text: "45 days [1]." }], "end_turn"),
    },
  ]);

  const events: ChatEvent[] = [];
  await runChat({
    history: [{ role: "user", content: "How long do I have to return an item?" }],
    emit: (e) => events.push(e),
    deps: {
      stream,
      search: async () => [chunk("chk_a", "Items can be returned within 45 days.")],
      expand: async () => [],
    },
  });

  expect(events.map((e) => e.type)).toEqual(["text", "discard", "search", "sources", "text", "done"]);
});
