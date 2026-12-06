"use client";

import { use } from "react";

import { Card, EmptyState, ErrorText } from "@/components/ui";
import { formatMs, useApi } from "@/lib/client";

type Metrics = {
  searches: {
    mode: string;
    searches: number;
    p50Ms: number;
    p95Ms: number;
    avgEmbedMs: number;
    avgDbMs: number;
    avgRerankMs: number;
  }[];
  documents: {
    total: number;
    completed: number;
    failed: number;
    pending: number;
    chunks: number;
    characters: number;
    p50IngestMs: number | null;
    p95IngestMs: number | null;
  };
};

const Stat = ({ label, value }: { label: string; value: string }) => (
  <Card className="p-4">
    <p className="text-stone-500">{label}</p>
    <p className="mt-1 text-xl font-semibold tabular-nums">{value}</p>
  </Card>
);

export default function MetricsPage({
  params,
}: {
  params: Promise<{ namespaceId: string }>;
}) {
  const { namespaceId } = use(params);
  const { data, error } = useApi<Metrics>(`/namespaces/${namespaceId}/metrics`);

  if (error) return <ErrorText>{error}</ErrorText>;
  if (!data) return <p className="text-stone-500">Loading…</p>;

  const docs = data.documents;
  return (
    <>
      <h2 className="mb-3 font-semibold">Ingestion</h2>
      <div className="mb-8 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Documents ready" value={`${docs.completed} of ${docs.total}`} />
        <Stat label="Chunks indexed" value={docs.chunks.toLocaleString()} />
        <Stat label="Median time to ready" value={formatMs(docs.p50IngestMs)} />
        <Stat label="95th percentile time to ready" value={formatMs(docs.p95IngestMs)} />
      </div>

      <h2 className="mb-3 font-semibold">Search latency</h2>
      {data.searches.length === 0 ? (
        <EmptyState title="No searches yet">
          Run a few searches and their latency will show up here.
        </EmptyState>
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-left">
            <thead className="border-b border-stone-200 bg-stone-50 text-stone-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">Mode</th>
                <th className="px-4 py-2.5 text-right font-medium">Searches</th>
                <th className="px-4 py-2.5 text-right font-medium">Median</th>
                <th className="px-4 py-2.5 text-right font-medium">95th percentile</th>
                <th className="px-4 py-2.5 text-right font-medium">Avg embedding</th>
                <th className="px-4 py-2.5 text-right font-medium">Avg database</th>
                <th className="px-4 py-2.5 text-right font-medium">Avg reranking</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100 tabular-nums">
              {data.searches.map((row) => (
                <tr key={row.mode}>
                  <td className="px-4 py-2.5 font-medium">{row.mode}</td>
                  <td className="px-4 py-2.5 text-right">{row.searches}</td>
                  <td className="px-4 py-2.5 text-right">{formatMs(row.p50Ms)}</td>
                  <td className="px-4 py-2.5 text-right">{formatMs(row.p95Ms)}</td>
                  <td className="px-4 py-2.5 text-right">{formatMs(row.avgEmbedMs)}</td>
                  <td className="px-4 py-2.5 text-right">{formatMs(row.avgDbMs)}</td>
                  <td className="px-4 py-2.5 text-right">
                    {row.avgRerankMs > 0 ? formatMs(row.avgRerankMs) : "–"}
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
