import { desc, eq } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db/client";
import { namespaces } from "@/db/schema";
import { ApiError, json, parseBody, withApiKey } from "@/lib/api";
import { newId } from "@/lib/ids";

const createSchema = z.object({
  name: z.string().trim().min(1).max(100),
  slug: z
    .string()
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Use lowercase letters, numbers and hyphens")
    .max(60),
});

export const GET = withApiKey(async ({ userId }) => {
  const rows = await db
    .select()
    .from(namespaces)
    .where(eq(namespaces.userId, userId))
    .orderBy(desc(namespaces.createdAt));
  return json(rows);
});

export const POST = withApiKey(async ({ req, userId }) => {
  const body = await parseBody(req, createSchema);
  const [namespace] = await db
    .insert(namespaces)
    .values({ id: newId("ns"), userId, ...body })
    .onConflictDoNothing()
    .returning();
  if (!namespace) {
    throw new ApiError("conflict", `A namespace with slug "${body.slug}" already exists`);
  }
  return json(namespace, 201);
});
