import { desc, eq } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db/client";
import { apiKeys } from "@/db/schema";
import { ApiError, json, parseBody, withAuth } from "@/lib/api";
import { hashApiKey, newApiKey, newId } from "@/lib/ids";

const columns = {
  id: apiKeys.id,
  label: apiKeys.label,
  keyStart: apiKeys.keyStart,
  lastUsedAt: apiKeys.lastUsedAt,
  createdAt: apiKeys.createdAt,
};

export const GET = withAuth(async ({ userId }) => {
  const rows = await db
    .select(columns)
    .from(apiKeys)
    .where(eq(apiKeys.userId, userId))
    .orderBy(desc(apiKeys.createdAt));
  return json(rows);
});

export const POST = withAuth(async ({ req, userId, via }) => {
  // a leaked key must not be able to mint more keys
  if (via !== "session") {
    throw new ApiError("forbidden", "API keys can only be created from the dashboard");
  }
  const { label } = await parseBody(
    req,
    z.object({ label: z.string().trim().min(1).max(60) }),
  );

  const key = newApiKey();
  const [created] = await db
    .insert(apiKeys)
    .values({
      id: newId("key"),
      userId,
      label,
      keyHash: hashApiKey(key),
      keyStart: key.slice(0, 8),
    })
    .returning(columns);

  // the only time the full key is returned
  return json({ ...created, key }, 201);
});
