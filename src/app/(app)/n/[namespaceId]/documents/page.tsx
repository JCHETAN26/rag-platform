"use client";

import { use, useRef, useState } from "react";

import {
  Button,
  Card,
  EmptyState,
  ErrorText,
  Input,
  StatusBadge,
  Textarea,
} from "@/components/ui";
import { api, formatBytes, formatDate, formatMs, useApi } from "@/lib/client";

type Document = {
  id: string;
  name: string | null;
  sourceType: "text" | "file";
  fileSize: number | null;
  status: string;
  error: string | null;
  totalChunks: number;
  totalCharacters: number;
  queuedAt: string;
  completedAt: string | null;
};

const isPending = (doc: Document) =>
  doc.status === "QUEUED" || doc.status === "PROCESSING";

export default function DocumentsPage({
  params,
}: {
  params: Promise<{ namespaceId: string }>;
}) {
  const { namespaceId } = use(params);
  const base = `/namespaces/${namespaceId}/documents`;

  // keep polling only while something is still being processed
  const { data, error, reload } = useApi<Document[]>(base, (docs) =>
    docs.some(isPending) ? 1500 : undefined,
  );

  const fileInput = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<"file" | "text">("file");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setFormError(null);
    try {
      await work();
      await reload();
    } catch (e) {
      setFormError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  };

  const uploadFiles = (files: FileList | null) =>
    run(async () => {
      for (const file of Array.from(files ?? [])) {
        const form = new FormData();
        form.append("file", file);
        await api(base, { method: "POST", body: form });
      }
      if (fileInput.current) fileInput.current.value = "";
    });

  const addText = (formData: FormData) =>
    run(() =>
      api(base, {
        method: "POST",
        body: JSON.stringify({
          name: String(formData.get("name") || "") || undefined,
          text: String(formData.get("text")),
        }),
      }),
    );

  const remove = (doc: Document) => {
    if (!confirm(`Delete "${doc.name ?? doc.id}"? Its chunks are removed from search.`)) return;
    void run(() => api(`${base}/${doc.id}`, { method: "DELETE" }));
  };

  return (
    <>
      <Card className="mb-6 p-4">
        <div className="mb-3 flex gap-4" role="tablist">
          {(["file", "text"] as const).map((m) => (
            <button
              key={m}
              role="tab"
              aria-selected={mode === m}
              onClick={() => setMode(m)}
              className={
                mode === m ? "font-medium text-accent" : "text-stone-500 hover:text-stone-800"
              }
            >
              {m === "file" ? "Upload files" : "Paste text"}
            </button>
          ))}
        </div>

        {mode === "file" ? (
          <div>
            <input
              ref={fileInput}
              type="file"
              multiple
              accept=".pdf,.md,.markdown,.txt,.html,.htm"
              disabled={busy}
              onChange={(e) => uploadFiles(e.target.files)}
              aria-label="Files to upload"
              className="block w-full text-stone-600 file:mr-3 file:h-9 file:rounded-md file:border-0 file:bg-accent file:px-3.5 file:font-medium file:text-white hover:file:bg-accent/90"
            />
            <p className="mt-2 text-stone-500">
              PDF, Markdown, text or HTML, up to 20 MB each.
            </p>
          </div>
        ) : (
          <form action={addText} className="flex flex-col gap-2">
            <Input name="name" placeholder="Name (optional)" aria-label="Document name" maxLength={200} />
            <Textarea
              name="text"
              rows={5}
              required
              placeholder="Paste the text to index"
              aria-label="Document text"
            />
            <div>
              <Button type="submit" disabled={busy}>
                {busy ? "Adding…" : "Add document"}
              </Button>
            </div>
          </form>
        )}
        <div className="mt-2">
          <ErrorText>{formError ?? error}</ErrorText>
        </div>
      </Card>

      {data?.length === 0 && (
        <EmptyState title="No documents yet">
          Upload a file or paste text. Processing runs in the background.
        </EmptyState>
      )}

      {!!data?.length && (
        <Card className="overflow-x-auto">
          <table className="w-full text-left">
            <thead className="border-b border-stone-200 bg-stone-50 text-stone-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">Name</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 text-right font-medium">Chunks</th>
                <th className="px-4 py-2.5 text-right font-medium">Size</th>
                <th className="px-4 py-2.5 text-right font-medium">Time to ready</th>
                <th className="px-4 py-2.5 font-medium">Added</th>
                <th className="px-4 py-2.5" />
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {data.map((doc) => (
                <tr key={doc.id}>
                  <td className="max-w-64 px-4 py-2.5">
                    <p className="truncate font-medium" title={doc.name ?? undefined}>
                      {doc.name ?? "Untitled"}
                    </p>
                    {doc.error && <p className="text-red-700">{doc.error}</p>}
                  </td>
                  <td className="px-4 py-2.5">
                    <StatusBadge status={doc.status} />
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums">
                    {doc.status === "COMPLETED" ? doc.totalChunks : "–"}
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums text-stone-500">
                    {doc.sourceType === "file"
                      ? formatBytes(doc.fileSize)
                      : `${doc.totalCharacters.toLocaleString()} chars`}
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums text-stone-500">
                    {doc.completedAt
                      ? formatMs(
                          new Date(doc.completedAt).getTime() -
                            new Date(doc.queuedAt).getTime(),
                        )
                      : "–"}
                  </td>
                  <td className="px-4 py-2.5 whitespace-nowrap text-stone-500">
                    {formatDate(doc.queuedAt)}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <button
                      onClick={() => remove(doc)}
                      className="font-medium text-red-700 hover:underline"
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </>
  );
}
