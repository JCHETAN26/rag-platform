import { normalizeText } from "./chunk";

export type ParsedDocument = {
  text: string;
  /** for paged formats: where each non-empty page starts in `text` */
  pages?: { pageNumber: number; start: number }[];
};

export type FileKind = "pdf" | "html" | "markdown" | "text";

const EXTENSIONS: Record<string, FileKind> = {
  pdf: "pdf",
  html: "html",
  htm: "html",
  md: "markdown",
  markdown: "markdown",
  txt: "text",
};

const MIME_TYPES: Record<string, FileKind> = {
  "application/pdf": "pdf",
  "text/html": "html",
  "text/markdown": "markdown",
  "text/plain": "text",
};

export const SUPPORTED_EXTENSIONS = Object.keys(EXTENSIONS);

/** The extension decides; the MIME type is the fallback for unnamed files. */
export const detectFileKind = (
  fileName: string,
  mimeType?: string | null,
): FileKind | null => {
  const extension = fileName.includes(".")
    ? fileName.split(".").pop()!.toLowerCase()
    : "";
  return (
    EXTENSIONS[extension] ??
    MIME_TYPES[(mimeType ?? "").split(";")[0]!.trim().toLowerCase()] ??
    null
  );
};

const parsePdf = async (data: Uint8Array): Promise<ParsedDocument> => {
  const { extractText, getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(data);
  const { text: pageTexts } = await extractText(pdf, { mergePages: false });

  let text = "";
  const pages: NonNullable<ParsedDocument["pages"]> = [];
  for (const [i, raw] of pageTexts.entries()) {
    const pageText = normalizeText(raw);
    if (!pageText) continue;
    if (text) text += "\n\n";
    pages.push({ pageNumber: i + 1, start: text.length });
    text += pageText;
  }

  if (!text) {
    throw new Error(
      "No text could be extracted from this PDF. Scanned PDFs are not supported.",
    );
  }
  return { text, pages };
};

const parseHtml = async (data: Uint8Array): Promise<ParsedDocument> => {
  const { convert } = await import("html-to-text");
  const text = convert(new TextDecoder().decode(data), {
    wordwrap: false,
    selectors: [
      { selector: "a", options: { ignoreHref: true } },
      { selector: "img", format: "skip" },
      { selector: "nav", format: "skip" },
      { selector: "footer", format: "skip" },
      // keep headings as Markdown headings so the chunker can split on them
      ...[1, 2, 3].map((level) => ({
        selector: `h${level}`,
        format: "heading" as const,
        options: { uppercase: false },
      })),
    ],
    formatters: {
      heading: (elem, walk, builder, options) => {
        const level = Number((elem.name ?? "h1").slice(1));
        builder.openBlock({ leadingLineBreaks: 2 });
        builder.addInline("#".repeat(level) + " ");
        walk(elem.children, builder);
        builder.closeBlock({ trailingLineBreaks: options.trailingLineBreaks ?? 2 });
      },
    },
  });
  return { text: normalizeText(text) };
};

export const parseFile = async (
  kind: FileKind,
  data: Uint8Array,
): Promise<ParsedDocument> => {
  switch (kind) {
    case "pdf":
      return parsePdf(data);
    case "html":
      return parseHtml(data);
    case "markdown":
    case "text":
      return { text: normalizeText(new TextDecoder().decode(data)) };
  }
};

/** Page containing the given offset, for paged formats. */
export const pageAt = (pages: ParsedDocument["pages"], offset: number) => {
  if (!pages?.length) return null;
  let page = pages[0]!.pageNumber;
  for (const p of pages) {
    if (p.start > offset) break;
    page = p.pageNumber;
  }
  return page;
};
