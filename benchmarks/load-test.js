// k6 load test for POST /search.
//
// Each virtual user sends searches back to back with no pause, picking a
// random SciFact test query each time, for the whole duration. Run through
// benchmarks/run-load-test.sh, which sets the variables below.
//
//   VUS         concurrent users
//   DURATION    for example 60s
//   BASE_URL    for example http://localhost:3000
//   API_KEY     an API key for the namespace's owner
//   NAMESPACE_ID
//   MODE        semantic, keyword or hybrid
import http from "k6/http";
import { check } from "k6";

const queries = open("../.cache/eval/scifact/queries.jsonl")
  .split("\n")
  .filter(Boolean)
  .slice(0, 200)
  .map((line) => JSON.parse(line).text);

const VUS = Number(__ENV.VUS || 1);
const MODE = __ENV.MODE || "hybrid";
const url = `${__ENV.BASE_URL || "http://localhost:3000"}/api/v1/namespaces/${__ENV.NAMESPACE_ID}/search`;
const params = {
  headers: {
    Authorization: `Bearer ${__ENV.API_KEY}`,
    "Content-Type": "application/json",
  },
};

export const options = {
  vus: VUS,
  duration: __ENV.DURATION || "60s",
  summaryTrendStats: ["avg", "min", "med", "p(90)", "p(95)", "p(99)", "max"],
};

export default function () {
  const query = queries[Math.floor(Math.random() * queries.length)];
  const res = http.post(url, JSON.stringify({ query, mode: MODE, topK: 10 }), params);
  check(res, { "status is 200": (r) => r.status === 200 });
}

export function handleSummary(data) {
  return {
    [`benchmarks/load-${MODE}-${VUS}-users.json`]: JSON.stringify(
      { users: VUS, mode: MODE, duration: options.duration, ...data },
      null,
      2,
    ),
  };
}
