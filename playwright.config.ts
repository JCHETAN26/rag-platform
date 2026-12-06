import { defineConfig } from "@playwright/test";

// Runs against an already running server and worker (`bun run dev` and
// `bun run worker`).
export default defineConfig({
  testDir: "./e2e",
  timeout: 120_000,
  expect: { timeout: 30_000 },
  use: {
    baseURL: process.env.BASE_URL ?? "http://localhost:3000",
    viewport: { width: 1280, height: 800 },
    screenshot: "only-on-failure",
  },
  reporter: [["list"]],
});
