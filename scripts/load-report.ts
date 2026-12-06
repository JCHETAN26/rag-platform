// Turns the k6 summaries written by benchmarks/run-load-test.sh into
// benchmarks/LOAD_RESULTS.md.
import { readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";

type Summary = {
  users: number;
  mode: string;
  duration: string;
  metrics: {
    http_req_duration: { values: Record<string, number> };
    http_reqs: { values: { count: number; rate: number } };
    http_req_failed: { values: { rate: number } };
  };
};

const levels = (process.env.LEVELS ?? "1 2 5 10 25").split(" ").map(Number);
const modes = (process.env.MODES ?? "hybrid semantic").split(" ");

const ms = (value: number) => `${value.toFixed(0)} ms`;
let duration = "";

const sections = modes.flatMap((mode) => {
  const runs = levels.map(
    (users) =>
      JSON.parse(readFileSync(`benchmarks/load-${mode}-${users}-users.json`, "utf8")) as Summary,
  );
  duration = runs[0]!.duration;
  const baseP95 = runs[0]!.metrics.http_req_duration.values["p(95)"]!;
  return [
    `## ${mode} search`,
    "",
    "| Concurrent users | Requests | Requests/s | p50 | p95 | p99 | p95 vs 1 user | Failed |",
    "|---|---|---|---|---|---|---|---|",
    ...runs.map((run) => {
      const time = run.metrics.http_req_duration.values;
      return (
        `| ${run.users} | ${run.metrics.http_reqs.values.count} | ${run.metrics.http_reqs.values.rate.toFixed(1)} | ` +
        `${ms(time.med!)} | ${ms(time["p(95)"]!)} | ${ms(time["p(99)"]!)} | ` +
        `${(time["p(95)"]! / baseP95).toFixed(1)}x | ${(run.metrics.http_req_failed.values.rate * 100).toFixed(1)}% |`
      );
    }),
    "",
  ];
});

const markdown = [
  "# Load test: POST /search",
  "",
  `k6, ${duration} at each level, topK 10, over the SciFact namespace (5,183`,
  "documents, 10,273 chunks). Each virtual user sends requests back to back",
  "with no pause, choosing a random query from 200 SciFact test queries. The",
  "server is a production build (`next start`), one process.",
  "",
  `- Machine: ${cpus().length} CPU cores, shared by k6, the server and Postgres`,
  `- Date: ${new Date().toISOString().slice(0, 10)}`,
  "",
  ...sections,
  "Reproduce with `benchmarks/run-load-test.sh` (setup steps are in the script).",
  "Raw k6 summaries: `load-<mode>-<users>-users.json` in this directory.",
  "",
].join("\n");

writeFileSync("benchmarks/LOAD_RESULTS.md", markdown);
console.log(markdown);
