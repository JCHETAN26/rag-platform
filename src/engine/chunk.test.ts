import { describe, expect, test } from "bun:test";

import { chunkText, normalizeText } from "./chunk";

const words = (n: number, word = "lorem") =>
  Array.from({ length: n }, (_, i) => `${word}${i}`).join(" ");

describe("chunkText", () => {
  test("returns nothing for empty input", () => {
    expect(chunkText("   \n ")).toEqual([]);
  });

  test("keeps short text as one chunk", () => {
    const chunks = chunkText("A short note.");
    expect(chunks).toEqual([
      { sequenceNumber: 0, text: "A short note.", start: 0 },
    ]);
  });

  test("never exceeds chunkSize and numbers chunks in order", () => {
    const chunks = chunkText(words(2000), { chunkSize: 300, overlap: 40 });
    expect(chunks.length).toBeGreaterThan(10);
    for (const [i, chunk] of chunks.entries()) {
      expect(chunk.text.length).toBeLessThanOrEqual(300);
      expect(chunk.sequenceNumber).toBe(i);
    }
  });

  test("loses no content", () => {
    const text = words(1500);
    const chunks = chunkText(text, { chunkSize: 250, overlap: 0 });
    const rebuilt = chunks.map((c) => c.text).join(" ");
    expect(rebuilt.split(/\s+/)).toEqual(text.split(/\s+/));
  });

  test("consecutive chunks overlap", () => {
    const chunks = chunkText(words(600), { chunkSize: 300, overlap: 60 });
    for (let i = 1; i < chunks.length; i++) {
      const firstWord = chunks[i]!.text.split(" ")[0]!;
      expect(chunks[i - 1]!.text).toContain(firstWord);
    }
  });

  test("prefers heading boundaries", () => {
    const section = (title: string) => `## ${title}\n\n${words(40, title)}`;
    const text = [section("alpha"), section("beta"), section("gamma")].join("\n\n");
    const chunks = chunkText(text, { chunkSize: 400, overlap: 0 });
    expect(chunks).toHaveLength(3);
    expect(chunks[1]!.text.startsWith("## beta")).toBe(true);
    expect(chunks[2]!.text.startsWith("## gamma")).toBe(true);
  });

  test("hard-cuts text with no boundaries", () => {
    const chunks = chunkText("x".repeat(1000), { chunkSize: 200, overlap: 0 });
    expect(chunks).toHaveLength(5);
  });

  test("start points at the chunk in the normalised text", () => {
    const input = `  ## Intro\r\n\r\n${words(300)}\n\n## Details\n\n${words(300, "ipsum")}  `;
    const text = normalizeText(input);
    const chunks = chunkText(input, { chunkSize: 300, overlap: 50 });
    expect(chunks.length).toBeGreaterThan(5);
    for (const chunk of chunks) {
      expect(text.slice(chunk.start, chunk.start + chunk.text.length)).toBe(chunk.text);
    }
  });

  test("rejects invalid options", () => {
    expect(() => chunkText("a", { chunkSize: 100, overlap: 100 })).toThrow();
  });
});
