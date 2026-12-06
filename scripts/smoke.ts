// End-to-end check against a running server and worker.
// Usage: API_KEY=... NAMESPACE_ID=... bun run smoke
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

  const other = await call("POST", `/namespaces/ns_doesnotexist/search`, { query: "x" });
  check("unknown namespace is not found", other.status === 404, other);

  for (const doc of DOCS) {
    const deleted = await call("DELETE", `/namespaces/${NS}/documents/${ids[doc.name]}`);
    check(`deletes ${doc.name}`, deleted.status === 200, deleted);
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
