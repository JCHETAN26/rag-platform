"use client";

import { useState } from "react";
import Link from "next/link";

import { Button, Card, EmptyState, ErrorText, Input, PageHeader } from "@/components/ui";
import { api, formatDate, useApi } from "@/lib/client";

type Namespace = { id: string; name: string; slug: string; createdAt: string };

const toSlug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

export default function NamespacesPage() {
  const { data, error, reload } = useApi<Namespace[]>("/namespaces");
  const [name, setName] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const create = async () => {
    setFormError(null);
    try {
      await api("/namespaces", {
        method: "POST",
        body: JSON.stringify({ name, slug: toSlug(name) }),
      });
      setName("");
      await reload();
    } catch (e) {
      setFormError(e instanceof Error ? e.message : "Could not create it");
    }
  };

  return (
    <>
      <PageHeader
        title="Namespaces"
        description="A namespace is one knowledge base: its own documents, search and chat."
      />

      <form action={create} className="mb-6 flex max-w-md gap-2">
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Name, for example Product docs"
          aria-label="Namespace name"
          required
          maxLength={100}
        />
        <Button type="submit" disabled={!toSlug(name)}>
          Create
        </Button>
      </form>
      <ErrorText>{formError ?? error}</ErrorText>

      {data?.length === 0 && (
        <EmptyState title="No namespaces yet">
          Create one above to start adding documents.
        </EmptyState>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        {data?.map((namespace) => (
          <Link key={namespace.id} href={`/n/${namespace.id}/documents`}>
            <Card className="p-4 transition-colors hover:border-accent">
              <p className="font-medium">{namespace.name}</p>
              <p className="mt-1 font-mono text-xs text-stone-500">{namespace.id}</p>
              <p className="mt-2 text-stone-500">
                Created {formatDate(namespace.createdAt)}
              </p>
            </Card>
          </Link>
        ))}
      </div>
    </>
  );
}
