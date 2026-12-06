import type { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db/client";
import { apiKeys, namespaces } from "@/db/schema";

import { hashApiKey } from "./ids";

const STATUS = {
  bad_request: 400,
  unauthorized: 401,
  not_found: 404,
  conflict: 409,
  internal_server_error: 500,
} as const;

export class ApiError extends Error {
  constructor(
    public code: keyof typeof STATUS,
    message: string,
  ) {
    super(message);
  }
}

export const json = (data: unknown, status = 200) =>
  Response.json({ success: true, data }, { status });

const errorResponse = (error: unknown) => {
  if (error instanceof ApiError) {
    return Response.json(
      { success: false, error: { code: error.code, message: error.message } },
      { status: STATUS[error.code] },
    );
  }
  if (error instanceof z.ZodError) {
    return Response.json(
      {
        success: false,
        error: { code: "bad_request", message: z.prettifyError(error) },
      },
      { status: 400 },
    );
  }
  console.error("[api]", error);
  return Response.json(
    {
      success: false,
      error: { code: "internal_server_error", message: "Something went wrong" },
    },
    { status: 500 },
  );
};

export const parseBody = async <T extends z.ZodType>(
  req: NextRequest,
  schema: T,
): Promise<z.infer<T>> => {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw new ApiError("bad_request", "Request body must be valid JSON");
  }
  return schema.parse(body);
};

type Context<P> = { req: NextRequest; params: P; userId: string };

/** Authenticates the `Authorization: Bearer <key>` header. */
export const withApiKey =
  <P extends Record<string, string>>(
    handler: (ctx: Context<P>) => Promise<Response>,
  ) =>
  async (req: NextRequest, { params }: { params: Promise<P> }) => {
    try {
      const header = req.headers.get("authorization") ?? "";
      const key = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
      if (!key) {
        throw new ApiError(
          "unauthorized",
          "Missing API key. Send it as 'Authorization: Bearer <key>'.",
        );
      }

      const [apiKey] = await db
        .update(apiKeys)
        .set({ lastUsedAt: new Date() })
        .where(eq(apiKeys.keyHash, hashApiKey(key)))
        .returning({ userId: apiKeys.userId });
      if (!apiKey) throw new ApiError("unauthorized", "Invalid API key");

      return await handler({ req, params: await params, userId: apiKey.userId });
    } catch (error) {
      return errorResponse(error);
    }
  };

/** Loads a namespace, treating one owned by someone else as not found. */
export const getOwnedNamespace = async (namespaceId: string, userId: string) => {
  const [namespace] = await db
    .select()
    .from(namespaces)
    .where(and(eq(namespaces.id, namespaceId), eq(namespaces.userId, userId)));
  if (!namespace) throw new ApiError("not_found", "Namespace not found");
  return namespace;
};
