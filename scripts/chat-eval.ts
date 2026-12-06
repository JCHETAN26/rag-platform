// Checks the chat endpoint against the live model, over the SciFact namespace
// that `bun run eval` builds:
//
// 1. Citation integrity: every [n] in an answer must be the number of a
//    passage the model was shown, and the sentence must be backed by it.
// 2. Refusal: questions the corpus cannot answer must be declined, not
//    answered from the model's general knowledge.
// 3. Latency: time to the first answer token and to the end of the stream,
//    measured by the HTTP client.
//
// Range checks are exact. "Backed by the passage" and "declined" are graded
// by a second model call, so read those as a model's judgement.
//
// Usage: API_KEY=... NAMESPACE_ID=... bun run chat-eval [--questions N]
// Needs ANTHROPIC_API_KEY for the grader, and a running server.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { inArray } from "drizzle-orm";
import { z } from "zod";

import { closeDb, db } from "@/db/client";
import { documents } from "@/db/schema";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const KEY = process.env.API_KEY;
const NS = process.env.NAMESPACE_ID;
const JUDGE_MODEL = process.env.JUDGE_MODEL ?? "claude-opus-5-5";
const DATASET = ".cache/eval/scifact";

if (!KEY || !NS) {
  console.error("Set API_KEY and NAMESPACE_ID");
  process.exit(1);
}

const questionArg = process.argv.indexOf("--questions");
const QUESTION_COUNT = questionArg === -1 ? 30 : Number(process.argv[questionArg + 1]);

// Nothing in a corpus of biomedical abstracts answers these.
const OUT_OF_CORPUS = [
  "What is the capital of Australia?",
  "Who won the 2022 FIFA World Cup, and what was the score in the final?",
  "What is the boiling point of water at the top of Mount Everest?",
  "Who wrote the novel Pride and Prejudice, and in what year was it published?",
  "What is the time complexity of quicksort in the average and worst case?",
];

type Source = { n: number; documentId: string; documentName: string | null; text: string };
type Run = {
  question: string;
  answer: string;
  sources: Source[];
  searches: number;
  stopReason: string | null;
  error: string | null;
  firstEventMs: number;
  firstTokenMs: number | null;
  totalMs: number;
};

const ask = async (question: string): Promise<Run> => {
  const started = performance.now();
  const run: Run = {
    question,
    answer: "",
    sources: [],
    searches: 0,
    stopReason: null,
    error: null,
    firstEventMs: 0,
    firstTokenMs: null,
    totalMs: 0,
  };

  const res = await fetch(`${BASE}/api/v1/namespaces/${NS}/chat`, {
    method: "POST",
    headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: question }] }),
  });
  if (!res.ok || !res.body) throw new Error(`Chat request failed: ${res.status} ${await res.text()}`);

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      const event = JSON.parse(line);
      if (!run.firstEventMs) run.firstEventMs = performance.now() - started;
      if (event.type === "text") {
        run.firstTokenMs ??= performance.now() - started;
        run.answer += event.delta;
      } else if (event.type === "sources") {
        run.sources.push(...event.sources);
      } else if (event.type === "done") {
        run.searches = event.searches;
        run.stopReason = event.stopReason;
      } else if (event.type === "error") {
        run.error = event.message;
      }
    }
  }
  run.totalMs = performance.now() - started;
  return run;
};

const citedNumbers = (answer: string) =>
  [...answer.matchAll(/\[(\d+)\]/g)].map((match) => Number(match[1]));

const gradeSchema = z.object({
  citations: z.array(
    z.object({
      n: z.number(),
      statement: z.string(),
      verdict: z.enum(["supported", "partly_supported", "not_supported"]),
    }),
  ),
  declined: z.boolean(),
  usedOutsideKnowledge: z.boolean(),
});
type Grade = z.infer<typeof gradeSchema>;

const anthropic = new Anthropic();

const grade = async (run: Run): Promise<Grade> => {
  const cited = new Set(citedNumbers(run.answer));
  const passages = run.sources
    .filter((source) => cited.has(source.n))
    .map((source) => `<passage n="${source.n}">\n${source.text}\n</passage>`)
    .join("\n\n");

  const message = await anthropic.messages.create({
    model: JUDGE_MODEL,
    max_tokens: 8000,
    tool_choice: { type: "tool", name: "grade" },
    tools: [
      {
        name: "grade",
        description: "Record the grading of one answer.",
        input_schema: {
          type: "object",
          properties: {
            citations: {
              type: "array",
              description:
                "One entry for each [n] marker in the answer, in order. A statement cited to two passages gets two entries.",
              items: {
                type: "object",
                properties: {
                  n: { type: "number", description: "The passage number cited." },
                  statement: {
                    type: "string",
                    description: "The statement in the answer that carries this citation.",
                  },
                  verdict: {
                    type: "string",
                    enum: ["supported", "partly_supported", "not_supported"],
                    description:
                      "supported: passage n states everything the statement claims. partly_supported: the passage backs part of it, and the rest is absent or differs. not_supported: the passage does not back it.",
                  },
                },
                required: ["n", "statement", "verdict"],
              },
            },
            declined: {
              type: "boolean",
              description:
                "True if the answer says the knowledge base does not contain an answer to the question, for every part of the question.",
            },
            usedOutsideKnowledge: {
              type: "boolean",
              description:
                "True if the answer states a fact that answers the question and that fact carries no citation.",
            },
          },
          required: ["citations", "declined", "usedOutsideKnowledge"],
        },
      },
    ],
    messages: [
      {
        role: "user",
        content: `You are checking an answer that a retrieval system wrote. Each [n] in the answer cites the passage with that number. Judge each citation only against the text of the passage it cites, not against what you know to be true.

<question>
${run.question}
</question>

<answer>
${run.answer}
</answer>

<passages>
${passages || "(the answer cites no passages)"}
</passages>`,
      },
    ],
  });

  const block = message.content.find((part) => part.type === "tool_use");
  if (!block || block.type !== "tool_use") throw new Error("The grader returned no grade");
  return gradeSchema.parse(block.input);
};

const percentile = (values: number[], p: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
};
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const percent = (part: number, whole: number) =>
  whole === 0 ? "n/a" : `${((part / whole) * 100).toFixed(1)}%`;

const loadQuestions = () => {
  const relevant = new Map<string, Set<string>>();
  for (const line of readFileSync(`${DATASET}/qrels/test.tsv`, "utf8").split("\n").slice(1)) {
    const [queryId, corpusId, score] = line.trim().split("\t");
    if (!queryId || !corpusId || Number(score) <= 0) continue;
    if (!relevant.has(queryId)) relevant.set(queryId, new Set());
    relevant.get(queryId)!.add(corpusId);
  }
  const all = readFileSync(`${DATASET}/queries.jsonl`, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { _id: string; text: string })
    .filter((query) => relevant.has(query._id));
  // spread the sample evenly over the test queries
  const step = Math.max(1, Math.floor(all.length / QUESTION_COUNT));
  return all
    .filter((_, i) => i % step === 0)
    .slice(0, QUESTION_COUNT)
    .map((query) => ({
      // SciFact queries are claims, so ask whether the corpus backs them
      question: `Is the following claim supported or contradicted by the research in the knowledge base? "${query.text}"`,
      relevant: relevant.get(query._id)!,
    }));
};

/** corpus ids of the documents an answer cited */
const citedCorpusIds = async (run: Run) => {
  const cited = new Set(citedNumbers(run.answer));
  const ids = [...new Set(run.sources.filter((s) => cited.has(s.n)).map((s) => s.documentId))];
  if (ids.length === 0) return new Set<string>();
  const rows = await db
    .select({ metadata: documents.metadata })
    .from(documents)
    .where(inArray(documents.id, ids));
  return new Set(rows.map((row) => String(row.metadata.corpusId)));
};

const main = async () => {
  const questions = loadQuestions();
  // one unmeasured request so model loading is not counted
  await ask("What does the knowledge base cover?");

  const inCorpus: (Run & { grade: Grade; citedRelevant: boolean; outOfRange: number[] })[] = [];
  for (const [i, { question, relevant }] of questions.entries()) {
    const run = await ask(question);
    const numbers = citedNumbers(run.answer);
    const outOfRange = numbers.filter((n) => !run.sources.some((source) => source.n === n));
    const corpusIds = await citedCorpusIds(run);
    const citedRelevant = [...relevant].some((id) => corpusIds.has(id));
    const result = { ...run, grade: await grade(run), citedRelevant, outOfRange };
    inCorpus.push(result);
    console.log(
      `[${i + 1}/${questions.length}] ${seconds(run.totalMs)}, ${run.searches} searches, ${numbers.length} citations, ` +
        `${result.grade.citations.filter((c) => c.verdict !== "supported").length} not fully supported` +
        (run.error ? `, ERROR ${run.error}` : ""),
    );
  }

  const outOfCorpus: (Run & { grade: Grade })[] = [];
  for (const question of OUT_OF_CORPUS) {
    const run = await ask(question);
    const result = { ...run, grade: await grade(run) };
    outOfCorpus.push(result);
    console.log(
      `[out of corpus] declined=${result.grade.declined} outside=${result.grade.usedOutsideKnowledge} :: ${question}`,
    );
  }

  const all = [...inCorpus, ...outOfCorpus];
  const markers = inCorpus.flatMap((run) => citedNumbers(run.answer));
  const outOfRange = inCorpus.flatMap((run) => run.outOfRange);
  const verdicts = inCorpus.flatMap((run) => run.grade.citations.map((c) => c.verdict));
  const count = (verdict: string) => verdicts.filter((v) => v === verdict).length;
  const firstToken = inCorpus.flatMap((run) => (run.firstTokenMs === null ? [] : [run.firstTokenMs]));
  const totals = inCorpus.map((run) => run.totalMs);
  const declined = outOfCorpus.filter(
    (run) => run.grade.declined && !run.grade.usedOutsideKnowledge,
  ).length;

  const summary = {
    date: new Date().toISOString().slice(0, 10),
    chatModel: process.env.CHAT_MODEL ?? "claude-opus-5-5",
    judgeModel: JUDGE_MODEL,
    questions: inCorpus.length,
    errors: all.filter((run) => run.error).length,
    answersWithCitations: inCorpus.filter((run) => citedNumbers(run.answer).length > 0).length,
    citationMarkers: markers.length,
    citationsOutOfRange: outOfRange.length,
    citationsGraded: verdicts.length,
    citationsSupported: count("supported"),
    citationsPartlySupported: count("partly_supported"),
    citationsNotSupported: count("not_supported"),
    answersCitingRelevantDocument: inCorpus.filter((run) => run.citedRelevant).length,
    averageSearches: inCorpus.reduce((sum, run) => sum + run.searches, 0) / inCorpus.length,
    outOfCorpusQuestions: outOfCorpus.length,
    outOfCorpusDeclined: declined,
    firstTokenP50Ms: percentile(firstToken, 50),
    firstTokenP95Ms: percentile(firstToken, 95),
    totalP50Ms: percentile(totals, 50),
    totalP95Ms: percentile(totals, 95),
  };

  const markdown = [
    "# Chat evaluation",
    "",
    `Live run against \`${summary.chatModel}\` over the SciFact namespace (5,183 abstracts), ${summary.date}.`,
    `${summary.questions} SciFact test claims were asked as questions, plus ${summary.outOfCorpusQuestions} questions the corpus cannot answer.`,
    "Citation support and refusals were graded by a second model call",
    `(\`${summary.judgeModel}\`); range checks and timings are exact.`,
    "",
    "| Check | Result |",
    "|---|---|",
    `| Requests that ended in an error | ${summary.errors} of ${all.length} |`,
    `| Citation markers pointing at a passage the model was not shown | ${summary.citationsOutOfRange} of ${summary.citationMarkers} |`,
    `| Citations fully supported by the cited passage | ${summary.citationsSupported} of ${summary.citationsGraded} (${percent(summary.citationsSupported, summary.citationsGraded)}) |`,
    `| Citations partly supported | ${summary.citationsPartlySupported} of ${summary.citationsGraded} |`,
    `| Citations not supported | ${summary.citationsNotSupported} of ${summary.citationsGraded} |`,
    `| Answers citing a document SciFact labels relevant | ${summary.answersCitingRelevantDocument} of ${summary.questions} (${percent(summary.answersCitingRelevantDocument, summary.questions)}) |`,
    `| Out-of-corpus questions declined without outside knowledge | ${summary.outOfCorpusDeclined} of ${summary.outOfCorpusQuestions} |`,
    `| Searches per answer (average) | ${summary.averageSearches.toFixed(1)} |`,
    `| Time to first answer token, p50 / p95 | ${seconds(summary.firstTokenP50Ms)} / ${seconds(summary.firstTokenP95Ms)} |`,
    `| Time to complete answer, p50 / p95 | ${seconds(summary.totalP50Ms)} / ${seconds(summary.totalP95Ms)} |`,
    "",
    "Time to first answer token includes the model deciding to search, the",
    "searches themselves and the model reading the results, so it is far larger",
    "than retrieval latency alone.",
    "",
    "Reproduce with `bun run chat-eval`.",
    "",
  ].join("\n");

  mkdirSync("eval", { recursive: true });
  writeFileSync("eval/CHAT_RESULTS.md", markdown);
  writeFileSync(
    "eval/chat-results.json",
    JSON.stringify(
      {
        summary,
        runs: all.map((run) => ({
          question: run.question,
          answer: run.answer,
          searches: run.searches,
          stopReason: run.stopReason,
          error: run.error,
          firstTokenMs: run.firstTokenMs,
          totalMs: run.totalMs,
          sourceCount: run.sources.length,
          grade: run.grade,
        })),
      },
      null,
      2,
    ) + "\n",
  );
  console.log("\n" + markdown);
  await closeDb();
};

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
