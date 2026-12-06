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
// Usage: API_KEY=... NAMESPACE_ID=... bun run chat-eval [--questions N] [--label NAME] [--fresh]
// The server's CHAT_EFFORT and CHAT_RERANK settings decide what is measured;
// set the same values for this script so the report records them.
// Needs ANTHROPIC_API_KEY for the grader, and a running server.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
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

// --label names a configuration under test, for example "fast". Its results
// go to their own files so they can be compared with the default run.
const labelArg = process.argv.indexOf("--label");
const LABEL = labelArg === -1 ? "" : String(process.argv[labelArg + 1]);
const SUFFIX = LABEL ? `-${LABEL}` : "";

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
      } else if (event.type === "discard") {
        // a remark before a tool call, not the answer
        run.answer = "";
        run.firstTokenMs = null;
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
  statements: z
    .array(
      z.object({
        statement: z.string().describe("A statement in the answer that carries citations."),
        cited: z.array(z.number()).describe("The passage numbers cited for it."),
        verdict: z.enum(["supported", "partly_supported", "not_supported"]),
      }),
    )
    .describe("One entry for each cited statement in the answer, in order."),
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
    max_tokens: 16000,
    output_config: { format: zodOutputFormat(gradeSchema) },
    messages: [
      {
        role: "user",
        content: `You are checking an answer that a retrieval system wrote. Each [n] in the answer cites the passage with that number. Judge each citation only against the text of the passage it cites, not against what you know to be true.

Give one entry for each statement in the answer that carries one or more [n] markers, in order. Judge it against all the passages it cites taken together. The verdicts are:
- supported: the cited passages together state everything the statement claims.
- partly_supported: they back part of the statement, and the rest is absent from them or differs.
- not_supported: they do not back the statement.

Set declined to true if the answer says the knowledge base does not contain an answer, for every part of the question. Set usedOutsideKnowledge to true if the answer states a fact that answers the question and that fact carries no citation.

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

  // a refusal or a cut-off reply is not valid JSON, so check before parsing
  if (message.stop_reason !== "end_turn") {
    throw new Error(`the grader stopped with ${message.stop_reason}`);
  }
  const text = message.content.find((block) => block.type === "text");
  if (!text || text.type !== "text") throw new Error("the grader returned no text");
  return gradeSchema.parse(JSON.parse(text.text));
};

/**
 * Null when the grader will not grade an answer after three tries, for
 * example because it declines the subject matter. Those answers are counted
 * as ungraded and left out of the support figures.
 */
const gradeWithRetry = async (run: Run): Promise<Grade | null> => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await grade(run);
    } catch (error) {
      const reason = error instanceof Error ? error.message.slice(0, 100) : String(error);
      console.log(`  grader failed: ${reason}${attempt < 3 ? ", retrying" : ", left ungraded"}`);
      // only a refusal is a property of the answer; anything else (no credit,
      // rate limit, network) would make the whole run meaningless
      if (attempt === 3) {
        if (reason.includes("refusal")) return null;
        throw error;
      }
    }
  }
};

// Finished questions are kept on disk, so a run that stops part-way can be
// continued without asking (and paying for) the same questions again.
// Pass --fresh to start over.
const PROGRESS = `.cache/chat-eval-progress${SUFFIX}.json`;
const progress: Record<string, unknown> =
  !process.argv.includes("--fresh") && existsSync(PROGRESS)
    ? JSON.parse(readFileSync(PROGRESS, "utf8"))
    : {};
const once = async <T extends { error: string | null }>(
  key: string,
  work: () => Promise<T>,
): Promise<T> => {
  if (key in progress) return progress[key] as T;
  const value = await work();
  // A failed request says nothing about the answer, and a run that keeps
  // failing (no credit, server down) should stop instead of filling the
  // report with errors. It is not saved, so the next run asks again.
  if (value.error) {
    throw new Error(`Chat request failed for "${key.slice(0, 60)}": ${value.error}. Check the server log.`);
  }
  progress[key] = value;
  mkdirSync(".cache", { recursive: true });
  writeFileSync(PROGRESS, JSON.stringify(progress));
  return value;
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

  const inCorpus: (Run & { grade: Grade | null; citedRelevant: boolean; outOfRange: number[] })[] = [];
  for (const [i, { question, relevant }] of questions.entries()) {
    const result = await once(question, async () => {
      const run = await ask(question);
      const numbers = citedNumbers(run.answer);
      const outOfRange = numbers.filter((n) => !run.sources.some((source) => source.n === n));
      const corpusIds = await citedCorpusIds(run);
      const citedRelevant = [...relevant].some((id) => corpusIds.has(id));
      return { ...run, grade: await gradeWithRetry(run), citedRelevant, outOfRange };
    });
    inCorpus.push(result);
    console.log(
      `[${i + 1}/${questions.length}] ${seconds(result.totalMs)}, ${result.searches} searches, ${citedNumbers(result.answer).length} citations, ` +
        (result.grade
          ? `${result.grade.statements.filter((c) => c.verdict !== "supported").length} of ${result.grade.statements.length} statements not fully supported`
          : "ungraded") +
        (result.error ? `, ERROR ${result.error}` : ""),
    );
  }

  const outOfCorpus: (Run & { grade: Grade | null })[] = [];
  for (const question of OUT_OF_CORPUS) {
    const result = await once(question, async () => {
      const run = await ask(question);
      return { ...run, grade: await gradeWithRetry(run) };
    });
    outOfCorpus.push(result);
    console.log(
      `[out of corpus] declined=${result.grade?.declined} outside=${result.grade?.usedOutsideKnowledge} :: ${question}`,
    );
  }

  const all = [...inCorpus, ...outOfCorpus];
  const markers = inCorpus.flatMap((run) => citedNumbers(run.answer));
  const outOfRange = inCorpus.flatMap((run) => run.outOfRange);
  const verdicts = inCorpus.flatMap((run) => run.grade?.statements.map((c) => c.verdict) ?? []);
  const count = (verdict: string) => verdicts.filter((v) => v === verdict).length;
  const firstToken = inCorpus.flatMap((run) => (run.firstTokenMs === null ? [] : [run.firstTokenMs]));
  const totals = inCorpus.map((run) => run.totalMs);
  const firstEvents = inCorpus.map((run) => run.firstEventMs);
  const declined = outOfCorpus.filter(
    (run) => run.grade?.declined && !run.grade.usedOutsideKnowledge,
  ).length;

  const summary = {
    date: new Date().toISOString().slice(0, 10),
    label: LABEL || "default",
    // the server reads the same variables, so set them for both
    effort: process.env.CHAT_EFFORT ?? "medium",
    rerank: process.env.CHAT_RERANK === "off" ? "off" : "on",
    chatModel: process.env.CHAT_MODEL ?? "claude-opus-5-5",
    judgeModel: JUDGE_MODEL,
    questions: inCorpus.length,
    errors: all.filter((run) => run.error).length,
    ungraded: all.filter((run) => !run.grade).length,
    answersWithCitations: inCorpus.filter((run) => citedNumbers(run.answer).length > 0).length,
    citationMarkers: markers.length,
    citationsOutOfRange: outOfRange.length,
    statementsGraded: verdicts.length,
    statementsSupported: count("supported"),
    statementsPartlySupported: count("partly_supported"),
    statementsNotSupported: count("not_supported"),
    answersCitingRelevantDocument: inCorpus.filter((run) => run.citedRelevant).length,
    averageSearches: inCorpus.reduce((sum, run) => sum + run.searches, 0) / inCorpus.length,
    outOfCorpusQuestions: outOfCorpus.length,
    outOfCorpusDeclined: declined,
    firstEventP50Ms: percentile(firstEvents, 50),
    firstEventP95Ms: percentile(firstEvents, 95),
    firstTokenP50Ms: percentile(firstToken, 50),
    firstTokenP95Ms: percentile(firstToken, 95),
    totalP50Ms: percentile(totals, 50),
    totalP95Ms: percentile(totals, 95),
  };

  const markdown = [
    `# Chat evaluation${LABEL ? ` (${LABEL})` : ""}`,
    "",
    `Live run against \`${summary.chatModel}\` over the SciFact namespace (5,183 abstracts), ${summary.date}.`,
    `Settings: effort ${summary.effort}, reranking of chat searches ${summary.rerank}.`,
    `${summary.questions} SciFact test claims were asked as questions, plus ${summary.outOfCorpusQuestions} questions the corpus cannot answer.`,
    "Citation support and refusals were graded by a second model call",
    `(\`${summary.judgeModel}\`); range checks and timings are exact.`,
    "",
    "| Check | Result |",
    "|---|---|",
    `| Requests that ended in an error | ${summary.errors} of ${all.length} |`,
    `| Answers the grader would not grade | ${summary.ungraded} of ${all.length} |`,
    `| Citation markers pointing at a passage the model was not shown | ${summary.citationsOutOfRange} of ${summary.citationMarkers} |`,
    `| Cited statements fully supported by their cited passages | ${summary.statementsSupported} of ${summary.statementsGraded} (${percent(summary.statementsSupported, summary.statementsGraded)}) |`,
    `| Cited statements partly supported | ${summary.statementsPartlySupported} of ${summary.statementsGraded} |`,
    `| Cited statements not supported | ${summary.statementsNotSupported} of ${summary.statementsGraded} |`,
    `| Answers citing a document SciFact labels relevant | ${summary.answersCitingRelevantDocument} of ${summary.questions} (${percent(summary.answersCitingRelevantDocument, summary.questions)}) |`,
    `| Out-of-corpus questions declined without outside knowledge | ${summary.outOfCorpusDeclined} of ${summary.outOfCorpusQuestions} |`,
    `| Searches per answer (average) | ${summary.averageSearches.toFixed(1)} |`,
    `| Time to first progress event (the first search shown), p50 / p95 | ${seconds(summary.firstEventP50Ms)} / ${seconds(summary.firstEventP95Ms)} |`,
    `| Time to first answer token, p50 / p95 | ${seconds(summary.firstTokenP50Ms)} / ${seconds(summary.firstTokenP95Ms)} |`,
    `| Time to complete answer, p50 / p95 | ${seconds(summary.totalP50Ms)} / ${seconds(summary.totalP95Ms)} |`,
    "",
    "Time to first answer token covers every search round: the model deciding",
    "what to search, the searches, and the model reading the results. The model",
    "finishes thinking before it writes, so the answer text arrives close to",
    "the end. For comparison, RESULTS.md measures one hybrid search at a median",
    "of 74 ms, and about 2.3 s with reranking.",
    "",
    "Reproduce with `bun run chat-eval`.",
    "",
  ].join("\n");

  mkdirSync("eval", { recursive: true });
  writeFileSync(`eval/CHAT_RESULTS${SUFFIX}.md`, markdown);
  writeFileSync(
    `eval/chat-results${SUFFIX}.json`,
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
