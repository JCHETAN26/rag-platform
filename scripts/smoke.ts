/* eslint-disable @typescript-eslint/no-explicit-any -- responses are untyped JSON */
// End-to-end check against a running server and worker.
// Usage: API_KEY=... NAMESPACE_ID=... bun run smoke
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const KEY = process.env.API_KEY;
const NS = process.env.NAMESPACE_ID;

if (!KEY || !NS) {
  console.error("Set API_KEY and NAMESPACE_ID");
  process.exit(1);
}

const call = async (method: string, path: string, body?: unknown, key = KEY) => {
  const res = await fetch(`${BASE}/api/v1${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as any };
};

let failures = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
  if (!ok) {
    failures++;
    if (detail !== undefined) console.log("      ", JSON.stringify(detail));
  }
};

const DOCS = [
  {
    name: "password-help",
    metadata: { team: "support" },
    text: "To reset your password, open Account Settings and choose Security. Click Reset Password and follow the link we email you. The link expires after 30 minutes.",
  },
  {
    name: "billing-help",
    metadata: { team: "finance" },
    text: "Invoices are issued on the first day of each month. Error code INV-4471 means the card on file was declined. Update the card under Billing to retry the charge.",
  },
  {
    name: "shipping-help",
    metadata: { team: "support" },
    text: "Standard shipping takes five to seven business days. Express shipping arrives within two business days and can be tracked from the Orders page.",
  },
];

const waitForDocument = async (id: string) => {
  for (let i = 0; i < 120; i++) {
    const { body } = await call("GET", `/namespaces/${NS}/documents/${id}`);
    const status = body.data?.status;
    if (status === "COMPLETED" || status === "FAILED") return body.data;
    await new Promise((r) => setTimeout(r, 500));
  }
  return null;
};

const main = async () => {
  const unauth = await call("GET", "/namespaces", undefined, "rag_wrong");
  check("rejects a wrong API key", unauth.status === 401, unauth);

  const invalid = await call("POST", `/namespaces/${NS}/documents`, { text: "" });
  check("rejects an empty document", invalid.status === 400, invalid);

  const ids: Record<string, string> = {};
  for (const doc of DOCS) {
    const created = await call("POST", `/namespaces/${NS}/documents`, doc);
    check(`queues ${doc.name}`, created.status === 202 && created.body.data.status === "QUEUED", created);
    ids[doc.name] = created.body.data.id;
  }

  for (const doc of DOCS) {
    const done = await waitForDocument(ids[doc.name]!);
    check(`processes ${doc.name}`, done?.status === "COMPLETED" && done.totalChunks > 0, done);
  }

  const top = async (body: object) => {
    const res = await call("POST", `/namespaces/${NS}/search`, body);
    return res.body.data?.results ?? [];
  };

  const semantic = await top({ query: "I forgot my login credentials", mode: "semantic", topK: 3 });
  check("semantic search finds the password doc", semantic[0]?.documentId === ids["password-help"], semantic);

  const keyword = await top({ query: "INV-4471", mode: "keyword", topK: 3 });
  check("keyword search finds the exact code", keyword[0]?.documentId === ids["billing-help"], keyword);

  const hybrid = await top({ query: "what does INV-4471 mean?", mode: "hybrid", topK: 3 });
  check("hybrid search finds the billing doc", hybrid[0]?.documentId === ids["billing-help"], hybrid);

  const filtered = await top({
    query: "password or invoice",
    mode: "hybrid",
    topK: 10,
    filter: { metadata: { team: "finance" } },
  });
  check(
    "metadata filter only returns matching chunks",
    filtered.length > 0 && filtered.every((r: any) => r.metadata.team === "finance"),
    filtered,
  );

  const reranked = await top({ query: "how long does delivery take?", mode: "hybrid", topK: 2, rerank: true });
  check(
    "reranking returns scored results with the shipping doc first",
    reranked.length === 2 &&
      reranked[0].documentId === ids["shipping-help"] &&
      reranked[0].rerankScore > reranked[1].rerankScore,
    reranked,
  );

  // file upload: an HTML file goes through parsing before chunking
  const form = new FormData();
  form.append(
    "file",
    new File(
      ["<html><body><h1>Returns</h1><p>Items can be returned within 45 days for a full refund.</p><script>ignored()</script></body></html>"],
      "returns.html",
      { type: "text/html" },
    ),
  );
  form.append("metadata", JSON.stringify({ team: "support" }));
  const uploadRes = await fetch(`${BASE}/api/v1/namespaces/${NS}/documents`, {
    method: "POST",
    headers: { Authorization: `Bearer ${KEY}` },
    body: form,
  });
  const upload = (await uploadRes.json()) as any;
  check("queues an uploaded file", uploadRes.status === 202 && upload.data?.sourceType === "file", upload);
  ids["returns.html"] = upload.data?.id;
  const uploaded = await waitForDocument(ids["returns.html"]!);
  check("processes the uploaded file", uploaded?.status === "COMPLETED", uploaded);
  const refund = await top({ query: "refund window", mode: "hybrid", topK: 1 });
  check(
    "search finds text from the uploaded file",
    refund[0]?.documentId === ids["returns.html"] && !refund[0].text.includes("ignored"),
    refund,
  );

  const badForm = new FormData();
  badForm.append("file", new File(["PK"], "archive.zip"));
  const badUpload = await fetch(`${BASE}/api/v1/namespaces/${NS}/documents`, {
    method: "POST",
    headers: { Authorization: `Bearer ${KEY}` },
    body: badForm,
  });
  check("rejects an unsupported file type", badUpload.status === 400);

  // the same retrieval over the Model Context Protocol, with a real client
  const mcpUrl = new URL(`${BASE}/api/v1/namespaces/${NS}/mcp`);
  const mcp = new Client({ name: "smoke", version: "0.0.0" });
  await mcp.connect(
    new StreamableHTTPClientTransport(mcpUrl, {
      requestInit: { headers: { Authorization: `Bearer ${KEY}` } },
    }),
  );
  const tools = (await mcp.listTools()).tools.map((tool) => tool.name);
  check(
    "MCP lists the search and expand tools",
    tools.includes("search") && tools.includes("expand"),
    tools,
  );
  const mcpSearch: any = await mcp.callTool({
    name: "search",
    arguments: { query: "INV-4471", mode: "keyword", topK: 3 },
  });
  const hit = mcpSearch.structuredContent?.results?.[0];
  check(
    "MCP search finds the exact code",
    hit?.documentId === ids["billing-help"] && mcpSearch.content?.[0]?.text?.includes("INV-4471"),
    mcpSearch,
  );
  const mcpExpand: any = await mcp.callTool({
    name: "expand",
    arguments: { documentId: hit?.documentId, sequenceNumber: hit?.sequenceNumber },
  });
  check(
    "MCP expand returns the passage's neighbourhood",
    mcpExpand.structuredContent?.passages?.some((p: any) => p.documentId === hit?.documentId) === true,
    mcpExpand,
  );
  await mcp.close();

  const mcpUnauth = await fetch(mcpUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  check("MCP rejects a request without an API key", mcpUnauth.status === 401, mcpUnauth.status);

  const other = await call("POST", `/namespaces/ns_doesnotexist/search`, { query: "x" });
  check("unknown namespace is not found", other.status === 404, other);

  for (const [name, id] of Object.entries(ids)) {
    const deleted = await call("DELETE", `/namespaces/${NS}/documents/${id}`);
    check(`deletes ${name}`, deleted.status === 200, deleted);
  }

  const after = await top({ query: "INV-4471", mode: "keyword", topK: 3 });
  check(
    "deleted documents no longer appear in search",
    !after.some((r: any) => Object.values(ids).includes(r.documentId)),
    after,
  );

  console.log(failures === 0 ? "\nAll checks passed" : `\n${failures} check(s) failed`);
  process.exit(failures === 0 ? 0 : 1);
};

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
