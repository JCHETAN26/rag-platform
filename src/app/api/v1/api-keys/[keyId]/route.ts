import { and, eq } from "drizzle-orm";

import { db } from "@/db/client";
import { apiKeys } from "@/db/schema";
import { ApiError, json, withAuth } from "@/lib/api";

export const DELETE = withAuth<{ keyId: string }>(
  async ({ params, userId, via }) => {
    if (via !== "session") {
      throw new ApiError("forbidden", "API keys can only be revoked from the dashboard");
    }
    const [deleted] = await db
      .delete(apiKeys)
      .where(and(eq(apiKeys.id, params.keyId), eq(apiKeys.userId, userId)))
      .returning({ id: apiKeys.id });
    if (!deleted) throw new ApiError("not_found", "API key not found");
    return json(deleted);
  },
);
