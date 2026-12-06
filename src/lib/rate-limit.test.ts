import { expect, test } from "bun:test";

import { rateLimit } from "./rate-limit";

test("allows up to the limit, then blocks until the window moves on", () => {
  const key = `test-${Math.random()}`;
  const start = 1_000_000;

  for (let i = 0; i < 3; i++) {
    expect(rateLimit(key, 3, start + i * 1000).allowed).toBe(true);
  }
  const blocked = rateLimit(key, 3, start + 3000);
  expect(blocked.allowed).toBe(false);
  expect(blocked.remaining).toBe(0);
  expect(blocked.retryAfter).toBe(57);

  // the first request has left the 60 second window
  expect(rateLimit(key, 3, start + 60_001).allowed).toBe(true);
});

test("keys are independent", () => {
  const now = 2_000_000;
  expect(rateLimit("a-key", 1, now).allowed).toBe(true);
  expect(rateLimit("a-key", 1, now).allowed).toBe(false);
  expect(rateLimit("b-key", 1, now).allowed).toBe(true);
});
