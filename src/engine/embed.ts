import type { FeatureExtractionPipeline } from "@huggingface/transformers";

import { EMBEDDING_DIMENSIONS } from "@/db/schema";

// Runs locally on CPU: no API key and no per-token cost.
export const EMBEDDING_MODEL = "Xenova/bge-small-en-v1.5";

// BGE models are trained with this instruction on the query side only.
const QUERY_PREFIX = "Represent this sentence for searching relevant passages: ";

const BATCH_SIZE = 32;

const globalForModel = globalThis as unknown as {
  extractor?: Promise<FeatureExtractionPipeline>;
};

const getExtractor = () => {
  globalForModel.extractor ??= import("@huggingface/transformers").then(
    ({ pipeline }) =>
      pipeline("feature-extraction", EMBEDDING_MODEL, { dtype: "q8" }),
  );
  return globalForModel.extractor;
};

export const embedTexts = async (
  texts: string[],
  type: "document" | "query",
): Promise<number[][]> => {
  if (texts.length === 0) return [];
  const extractor = await getExtractor();
  const inputs = type === "query" ? texts.map((t) => QUERY_PREFIX + t) : texts;

  const embeddings: number[][] = [];
  for (let i = 0; i < inputs.length; i += BATCH_SIZE) {
    const output = await extractor(inputs.slice(i, i + BATCH_SIZE), {
      pooling: "cls",
      normalize: true,
    });
    embeddings.push(...(output.tolist() as number[][]));
  }

  if (embeddings[0]!.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(
      `Embedding model returned ${embeddings[0]!.length} dimensions, expected ${EMBEDDING_DIMENSIONS}`,
    );
  }
  return embeddings;
};

export const embedQuery = async (query: string) =>
  (await embedTexts([query], "query"))[0]!;

export const toVectorLiteral = (embedding: number[]) =>
  `[${embedding.join(",")}]`;
