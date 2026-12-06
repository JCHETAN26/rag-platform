import type {
  PreTrainedModel,
  PreTrainedTokenizer,
} from "@huggingface/transformers";

// A cross-encoder reads the query and a passage together, which is slower
// than comparing embeddings but more accurate. It only runs on the handful
// of candidates that retrieval returned.
export const RERANK_MODEL = "Xenova/ms-marco-MiniLM-L-6-v2";

const BATCH_SIZE = 16;

type Reranker = { tokenizer: PreTrainedTokenizer; model: PreTrainedModel };

const globalForModel = globalThis as unknown as { reranker?: Promise<Reranker> };

const getReranker = () => {
  globalForModel.reranker ??= import("@huggingface/transformers").then(
    async ({ AutoModelForSequenceClassification, AutoTokenizer }) => ({
      tokenizer: await AutoTokenizer.from_pretrained(RERANK_MODEL),
      model: await AutoModelForSequenceClassification.from_pretrained(
        RERANK_MODEL,
        { dtype: "q8" },
      ),
    }),
  );
  return globalForModel.reranker;
};

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/** Relevance of each passage to the query, between 0 and 1. */
export const scorePassages = async (query: string, passages: string[]) => {
  if (passages.length === 0) return [];
  const { tokenizer, model } = await getReranker();

  const scores: number[] = [];
  for (let i = 0; i < passages.length; i += BATCH_SIZE) {
    const batch = passages.slice(i, i + BATCH_SIZE);
    const inputs = tokenizer(new Array(batch.length).fill(query), {
      text_pair: batch,
      padding: true,
      truncation: true,
    });
    const { logits } = await model(inputs);
    for (const [logit] of logits.tolist() as number[][]) {
      scores.push(sigmoid(logit!));
    }
  }
  return scores;
};

export const rerank = async <T extends { text: string }>(
  query: string,
  results: T[],
): Promise<(T & { rerankScore: number })[]> => {
  const scores = await scorePassages(
    query,
    results.map((r) => r.text),
  );
  return results
    .map((result, i) => ({ ...result, rerankScore: scores[i]! }))
    .sort((a, b) => b.rerankScore - a.rerankScore);
};
