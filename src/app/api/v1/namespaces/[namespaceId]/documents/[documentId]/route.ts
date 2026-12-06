import { and, eq } from "drizzle-orm";

import { db } from "@/db/client";
import { documents } from "@/db/schema";
import { ApiError, getOwnedNamespace, json, withAuth } from "@/lib/api";

type Params = { namespaceId: string; documentId: string };

export const GET = withAuth<Params>(async ({ params, userId }) => {
  const namespace = await getOwnedNamespace(params.namespaceId, userId);
  const [document] = await db
    .select()
    .from(documents)
    .where(
      and(
        eq(documents.id, params.documentId),
        eq(documents.namespaceId, namespace.id),
      ),
    );
  if (!document) throw new ApiError("not_found", "Document not found");
  return json(document);
});

export const DELETE = withAuth<Params>(async ({ params, userId }) => {
  const namespace = await getOwnedNamespace(params.namespaceId, userId);
  // chunks are removed by the foreign key cascade
  const [deleted] = await db
    .delete(documents)
    .where(
      and(
        eq(documents.id, params.documentId),
        eq(documents.namespaceId, namespace.id),
      ),
    )
    .returning({ id: documents.id });
  if (!deleted) throw new ApiError("not_found", "Document not found");
  return json(deleted);
});
