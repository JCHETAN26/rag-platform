import { eq } from "drizzle-orm";

import { db } from "@/db/client";
import { namespaces } from "@/db/schema";
import { getOwnedNamespace, json, withAuth } from "@/lib/api";

type Params = { namespaceId: string };

export const GET = withAuth<Params>(async ({ params, userId }) =>
  json(await getOwnedNamespace(params.namespaceId, userId)),
);

export const DELETE = withAuth<Params>(async ({ params, userId }) => {
  const namespace = await getOwnedNamespace(params.namespaceId, userId);
  // documents, chunks and logs go with it through foreign key cascades
  await db.delete(namespaces).where(eq(namespaces.id, namespace.id));
  return json({ id: namespace.id });
});
