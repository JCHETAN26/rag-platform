"use client";

import { use, useState } from "react";

import { Button, Card, EmptyState, ErrorText, Input, Label, Select } from "@/components/ui";
import { api, formatMs } from "@/lib/client";

type Result = {
  id: string;
  documentId: string;
  sequenceNumber: number;
  pageNumber: number | null;
  text: string;
  score: number;
  rerankScore?: number;
};

type Response = {
  results: Result[];
  timing: { embedMs: number; dbMs: number; rerankMs: number; totalMs: number };
};

export default function SearchPage({
  params,
}: {
  params: Promise<{ namespaceId: string }>;
}) {
  const { namespaceId } = use(params);
  const [response, setResponse] = useState<Response | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // onSubmit and not a form action: an action resets the form afterwards,
  // which would clear the query and options the results belong to
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    try {
      setResponse(
        await api<Response>(`/namespaces/${namespaceId}/search`, {
          method: "POST",
          body: JSON.stringify({
            query: String(formData.get("query")),
            mode: String(formData.get("mode")),
            topK: Number(formData.get("topK")),
            rerank: formData.get("rerank") === "on",
          }),
        }),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Search failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <form onSubmit={submit} className="mb-6 flex flex-col gap-3">
        <div className="flex gap-2">
          <Input name="query" required placeholder="Search your documents" aria-label="Query" />
          <Button type="submit" disabled={busy}>
            {busy ? "Searching…" : "Search"}
          </Button>
        </div>
        <div className="flex flex-wrap items-end gap-4">
          <Label text="Mode">
            <Select name="mode" defaultValue="hybrid" className="w-40">
              <option value="hybrid">Hybrid</option>
              <option value="semantic">Semantic</option>
              <option value="keyword">Keyword</option>
            </Select>
          </Label>
          <Label text="Results">
            <Input name="topK" type="number" min={1} max={50} defaultValue={5} className="w-24" />
          </Label>
          <label className="flex h-9 items-center gap-2">
            <input type="checkbox" name="rerank" className="size-4 accent-accent" />
            Rerank results
          </label>
        </div>
        <ErrorText>{error}</ErrorText>
      </form>

      {response && (
        <p className="mb-3 text-stone-500">
          {response.results.length} result{response.results.length === 1 ? "" : "s"} in{" "}
          {formatMs(response.timing.totalMs)} (embedding {formatMs(response.timing.embedMs)},
          database {formatMs(response.timing.dbMs)}
          {response.timing.rerankMs > 0 && `, reranking ${formatMs(response.timing.rerankMs)}`})
        </p>
      )}

      {response?.results.length === 0 && (
        <EmptyState title="No matching chunks">
          Try different words, or check that your documents have finished processing.
        </EmptyState>
      )}

      <div className="flex flex-col gap-3">
        {response?.results.map((result, i) => (
          <Card key={result.id} className="p-4">
            <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-stone-500">
              <span className="font-medium text-stone-800">#{i + 1}</span>
              {result.rerankScore !== undefined && (
                <span>Relevance {result.rerankScore.toFixed(3)}</span>
              )}
              <span>Retrieval score {result.score.toFixed(4)}</span>
              <span className="font-mono">{result.documentId}</span>
              <span>
                Chunk {result.sequenceNumber}
                {result.pageNumber ? `, page ${result.pageNumber}` : ""}
              </span>
            </div>
            <p className="whitespace-pre-wrap leading-relaxed">{result.text}</p>
          </Card>
        ))}
      </div>
    </>
  );
}
