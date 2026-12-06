export type ChunkOptions = {
  /** target maximum characters per chunk */
  chunkSize?: number;
  /** characters repeated from the end of one chunk at the start of the next */
  overlap?: number;
};

export type TextChunk = {
  sequenceNumber: number;
  text: string;
  /** offset of the chunk in the normalised text, see `normalizeText` */
  start: number;
};

export const normalizeText = (input: string) =>
  input.replace(/\r\n?/g, "\n").trim();

// Tried in order: split on the coarsest boundary that makes pieces fit.
const SEPARATORS = ["\n# ", "\n## ", "\n### ", "\n\n", "\n", ". ", " "];

const splitKeepingSeparator = (text: string, separator: string) => {
  const parts: string[] = [];
  let start = 0;
  while (true) {
    // search from start + 1 so a leading separator stays with its piece
    const idx = text.indexOf(separator, start + 1);
    if (idx === -1) break;
    // sentence and word separators stay at the end of the left piece,
    // heading and paragraph separators open the right piece
    const cut = separator.trim() === "" || separator === ". " ? idx + separator.length : idx;
    parts.push(text.slice(start, cut));
    start = cut;
  }
  parts.push(text.slice(start));
  return parts.filter((p) => p.length > 0);
};

const splitRecursive = (
  text: string,
  chunkSize: number,
  separators: string[],
): string[] => {
  if (text.length <= chunkSize) return [text];

  const [separator, ...rest] = separators;
  if (separator === undefined) {
    // no boundary left: hard cut
    const pieces: string[] = [];
    for (let i = 0; i < text.length; i += chunkSize) {
      pieces.push(text.slice(i, i + chunkSize));
    }
    return pieces;
  }

  const parts = splitKeepingSeparator(text, separator);
  if (parts.length === 1) return splitRecursive(text, chunkSize, rest);

  return parts.flatMap((part) => splitRecursive(part, chunkSize, rest));
};

/**
 * Splits text into chunks of at most `chunkSize` characters, preferring
 * heading, paragraph, line, sentence and word boundaries in that order.
 * Small neighbouring pieces are merged back together, and each chunk starts
 * with the tail of the previous one so a sentence cut at a boundary is still
 * retrievable.
 */
export const chunkText = (
  input: string,
  { chunkSize = 1200, overlap = 150 }: ChunkOptions = {},
): TextChunk[] => {
  if (chunkSize <= 0) throw new Error("chunkSize must be positive");
  if (overlap < 0 || overlap >= chunkSize) {
    throw new Error("overlap must be between 0 and chunkSize");
  }

  const text = normalizeText(input);
  if (!text) return [];

  // leave room for the overlap prefix so chunks never exceed chunkSize.
  // The pieces are contiguous slices that together cover the whole text.
  const pieces = splitRecursive(text, chunkSize - overlap, SEPARATORS);

  const merged: { text: string; start: number }[] = [];
  let current = "";
  let currentStart = 0;
  let offset = 0;
  for (const piece of pieces) {
    if (current && current.length + piece.length > chunkSize - overlap) {
      merged.push({ text: current, start: currentStart });
      current = "";
      currentStart = offset;
    }
    current += piece;
    offset += piece.length;
  }
  if (current) merged.push({ text: current, start: currentStart });

  const chunks: TextChunk[] = [];
  for (const [i, body] of merged.entries()) {
    const previous = i > 0 ? merged[i - 1]!.text : "";
    const tail = overlap > 0 ? overlapTail(previous, overlap) : "";
    const raw = tail + body.text;
    const leading = raw.length - raw.trimStart().length;
    const chunk = raw.trim();
    if (chunk) {
      chunks.push({
        sequenceNumber: chunks.length,
        text: chunk,
        start: body.start - tail.length + leading,
      });
    }
  }
  return chunks;
};

// Last `size` characters, moved forward to a word boundary so the overlap
// doesn't begin mid-word.
const overlapTail = (text: string, size: number) => {
  if (text.length <= size) return text;
  const tail = text.slice(-size);
  const space = tail.indexOf(" ");
  return space === -1 ? tail : tail.slice(space + 1);
};
