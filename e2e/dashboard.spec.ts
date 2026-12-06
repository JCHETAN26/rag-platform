import { expect, test } from "@playwright/test";

const email = `e2e-${Date.now()}@example.com`;
const shots = process.env.SCREENSHOTS === "1";

test("sign up, add documents, search, manage keys", async ({ page }) => {
  // signed-out visitors are sent to the login page
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);

  await page.getByRole("link", { name: "Create an account" }).click();
  await page.getByLabel("Name").fill("E2E Tester");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("correct-horse-9");
  await page.getByRole("button", { name: "Create account" }).click();

  await expect(page.getByRole("heading", { name: "Namespaces" })).toBeVisible();
  await expect(page.getByText("No namespaces yet")).toBeVisible();

  await page.getByLabel("Namespace name").fill("Support docs");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await page.getByText("Support docs").click();
  await expect(page).toHaveURL(/\/n\/ns_[a-z0-9]+\/documents$/);

  // paste a document and wait for the background job to finish
  await page.getByRole("tab", { name: "Paste text" }).click();
  await page.getByLabel("Document name").fill("Shipping policy");
  await page
    .getByLabel("Document text")
    .fill(
      "Standard shipping takes five to seven business days. Express shipping arrives within two business days. Error code SHIP-204 means the address could not be verified.",
    );
  await page.getByRole("button", { name: "Add document" }).click();
  const pasted = page.getByRole("row", { name: /Shipping policy/ });
  await expect(pasted.getByText("Ready")).toBeVisible();

  // upload a file
  await page.getByRole("tab", { name: "Upload files" }).click();
  await page.getByLabel("Files to upload").setInputFiles({
    name: "returns.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("# Returns\n\nItems can be returned within 45 days for a full refund."),
  });
  const uploaded = page.getByRole("row", { name: /returns\.md/ });
  await expect(uploaded.getByText("Ready")).toBeVisible();
  if (shots) await page.screenshot({ path: "docs/documents.png" });

  // search with reranking
  await page.getByRole("link", { name: "Search", exact: true }).click();
  await page.getByLabel("Query").fill("how long does express delivery take?");
  await page.getByLabel("Rerank results").check();
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page.getByText(/2 results in/)).toBeVisible();
  await expect(page.getByText(/Express shipping arrives within two business days/).first()).toBeVisible();
  await expect(page.getByText(/Relevance \d\.\d+/).first()).toBeVisible();
  if (shots) await page.screenshot({ path: "docs/search.png" });

  // keyword mode finds an exact code
  await page.getByLabel("Query").fill("SHIP-204");
  await page.getByLabel("Mode").selectOption("keyword");
  await page.getByLabel("Rerank results").uncheck();
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page.getByText(/1 result in/)).toBeVisible();

  // the searches show up in metrics
  await page.getByRole("link", { name: "Metrics" }).click();
  await expect(page.getByText("2 of 2")).toBeVisible();
  // search logs are written after the response is sent, so the newest
  // search can be missing on the first load
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole("cell", { name: "hybrid+rerank" })).toBeVisible({ timeout: 3000 });
    await expect(page.getByRole("cell", { name: "keyword" })).toBeVisible({ timeout: 3000 });
  }).toPass({ timeout: 30_000 });
  if (shots) await page.screenshot({ path: "docs/metrics.png" });

  // chat explains itself when no model key is configured, or answers
  await page.getByRole("link", { name: "Chat" }).click();
  await page.getByLabel("Your question").fill("How long do I have to return an item?");
  await page.getByRole("button", { name: "Send" }).click();
  if (process.env.ANTHROPIC_API_KEY) {
    await expect(page.getByText(/45 days/).last()).toBeVisible({ timeout: 90_000 });
    await expect(page.getByRole("button", { name: /^Source \d+/ }).first()).toBeVisible();
    if (shots) await page.screenshot({ path: "docs/chat.png" });
  } else {
    await expect(page.getByText(/Chat needs an Anthropic API key/)).toBeVisible();
  }

  // delete a document
  await page.getByRole("link", { name: "Documents" }).click();
  page.once("dialog", (dialog) => dialog.accept());
  await uploaded.getByRole("button", { name: "Delete" }).click();
  await expect(uploaded).toHaveCount(0);

  // create and revoke an API key
  await page.getByRole("link", { name: "API keys" }).click();
  await page.getByLabel("Key label").fill("Local dev");
  await page.getByRole("button", { name: "Create key" }).click();
  await expect(page.getByText(/^rag_[a-z0-9]{40}$/)).toBeVisible();
  await page.getByRole("button", { name: "Done" }).click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Revoke" }).click();
  await expect(page.getByText("No API keys yet")).toBeVisible();

  // sign out, then back in with the same account
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("correct-horse-9");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("Support docs")).toBeVisible();
});
