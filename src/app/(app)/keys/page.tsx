"use client";

import { useState } from "react";

import { Button, Card, EmptyState, ErrorText, Input, PageHeader } from "@/components/ui";
import { api, formatDate, useApi } from "@/lib/client";

type ApiKey = {
  id: string;
  label: string;
  keyStart: string;
  lastUsedAt: string | null;
  createdAt: string;
};

export default function KeysPage() {
  const { data, error, reload } = useApi<ApiKey[]>("/api-keys");
  const [label, setLabel] = useState("");
  const [created, setCreated] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const create = async () => {
    setFormError(null);
    try {
      const key = await api<ApiKey & { key: string }>("/api-keys", {
        method: "POST",
        body: JSON.stringify({ label }),
      });
      setCreated(key.key);
      setLabel("");
      await reload();
    } catch (e) {
      setFormError(e instanceof Error ? e.message : "Could not create the key");
    }
  };

  const revoke = async (key: ApiKey) => {
    if (!confirm(`Revoke "${key.label}"? Apps using it will stop working.`)) return;
    await api(`/api-keys/${key.id}`, { method: "DELETE" });
    await reload();
  };

  return (
    <>
      <PageHeader
        title="API keys"
        description="Keys let your code call the API. Only a hash is stored, so a key is shown once."
      />

      <form action={create} className="mb-4 flex max-w-md gap-2">
        <Input
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder="Label, for example Local dev"
          aria-label="Key label"
          required
          maxLength={60}
        />
        <Button type="submit" disabled={!label.trim()}>
          Create key
        </Button>
      </form>
      <ErrorText>{formError ?? error}</ErrorText>

      {created && (
        <Card className="mb-6 border-accent bg-accent-soft p-4">
          <p className="font-medium">Copy your key now. It won&apos;t be shown again.</p>
          <div className="mt-2 flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded bg-white px-2 py-1.5 font-mono text-xs">
              {created}
            </code>
            <Button
              variant="secondary"
              onClick={() => navigator.clipboard.writeText(created)}
            >
              Copy
            </Button>
            <Button variant="secondary" onClick={() => setCreated(null)}>
              Done
            </Button>
          </div>
        </Card>
      )}

      {data?.length === 0 && <EmptyState title="No API keys yet" />}

      {!!data?.length && (
        <Card className="overflow-hidden">
          <table className="w-full text-left">
            <thead className="border-b border-stone-200 bg-stone-50 text-stone-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">Label</th>
                <th className="px-4 py-2.5 font-medium">Key</th>
                <th className="px-4 py-2.5 font-medium">Last used</th>
                <th className="px-4 py-2.5 font-medium">Created</th>
                <th className="px-4 py-2.5" />
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {data.map((key) => (
                <tr key={key.id}>
                  <td className="px-4 py-2.5 font-medium">{key.label}</td>
                  <td className="px-4 py-2.5 font-mono text-xs">{key.keyStart}…</td>
                  <td className="px-4 py-2.5 text-stone-500">
                    {key.lastUsedAt ? formatDate(key.lastUsedAt) : "Never"}
                  </td>
                  <td className="px-4 py-2.5 text-stone-500">{formatDate(key.createdAt)}</td>
                  <td className="px-4 py-2.5 text-right">
                    <button
                      onClick={() => revoke(key)}
                      className="font-medium text-red-700 hover:underline"
                    >
                      Revoke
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
