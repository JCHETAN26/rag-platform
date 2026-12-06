import { describe, expect, test } from "bun:test";

import { chunkText } from "./chunk";
import { detectFileKind, pageAt, parseFile } from "./parse";

const encode = (s: string) => new TextEncoder().encode(s);

/** A minimal PDF with one line of text per page. */
export const makePdf = (pageTexts: string[]) => {
  const objects: string[] = [];
  const pageIds = pageTexts.map((_, i) => 4 + i * 2);
  objects.push("<< /Type /Catalog /Pages 2 0 R >>");
  objects.push(
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageTexts.length} >>`,
  );
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  for (const [i, text] of pageTexts.entries()) {
    const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${pageIds[i]! + 1} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`,
    );
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  }

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (const [i, body] of objects.entries()) {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  }
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return encode(pdf);
};

describe("detectFileKind", () => {
  test("uses the extension, then the MIME type", () => {
    expect(detectFileKind("Report.PDF")).toBe("pdf");
    expect(detectFileKind("notes.md")).toBe("markdown");
    expect(detectFileKind("page", "text/html; charset=utf-8")).toBe("html");
    expect(detectFileKind("archive.zip", "application/zip")).toBeNull();
  });
});

describe("parseFile", () => {
  test("reads plain text", async () => {
    const { text } = await parseFile("text", encode("  hello\r\nworld  "));
    expect(text).toBe("hello\nworld");
  });

  test("turns HTML into text with Markdown headings and no scripts", async () => {
    const html = `<html><head><style>p{color:red}</style><script>alert(1)</script></head>
      <body><nav>Menu</nav><h1>Guide</h1><p>First <a href="/x">link</a>.</p><h2>Setup</h2><p>Second.</p></body></html>`;
    const { text } = await parseFile("html", encode(html));
    expect(text).toContain("# Guide");
    expect(text).toContain("## Setup");
    expect(text).toContain("First link.");
    expect(text).not.toContain("alert");
    expect(text).not.toContain("Menu");
    expect(text).not.toContain("/x");
  });

  test("reads PDF pages and maps chunks to page numbers", async () => {
    const pdf = makePdf(["Alpha page about cats", "", "Gamma page about dogs"]);
    const { text, pages } = await parseFile("pdf", pdf);
    expect(text).toContain("Alpha page about cats");
    expect(text).toContain("Gamma page about dogs");
    // the empty second page is skipped but numbering is kept
    expect(pages!.map((p) => p.pageNumber)).toEqual([1, 3]);

    const chunks = chunkText(text, { chunkSize: 30, overlap: 0 });
    const dogs = chunks.find((c) => c.text.includes("dogs"))!;
    const cats = chunks.find((c) => c.text.includes("cats"))!;
    expect(pageAt(pages, cats.start)).toBe(1);
    expect(pageAt(pages, dogs.start)).toBe(3);
  });

  test("rejects a PDF with no text", async () => {
    await expect(parseFile("pdf", makePdf([""]))).rejects.toThrow(/No text/);
  });
});
