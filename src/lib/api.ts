import type { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db/client";
import { apiKeys, namespaces } from "@/db/schema";

import { auth } from "./auth";
import { hashApiKey } from "./ids";
import { rateLimit } from "./rate-limit";

const STATUS = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  rate_limit_exceeded: 429,
  not_configured: 503,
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

const errorResponse = (error: unknown, headers?: HeadersInit) => {
  if (error instanceof ApiError) {
    return Response.json(
      { success: false, error: { code: error.code, message: error.message } },
      { status: STATUS[error.code], headers },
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

type Context<P> = {
  req: NextRequest;
  params: P;
  userId: string;
  /** how the caller authenticated */
  via: "api_key" | "session";
};

const authenticate = async (req: NextRequest) => {
  const header = req.headers.get("authorization") ?? "";
  if (header.startsWith("Bearer ")) {
    const [apiKey] = await db
      .update(apiKeys)
      .set({ lastUsedAt: new Date() })
      .where(eq(apiKeys.keyHash, hashApiKey(header.slice(7).trim())))
      .returning({ userId: apiKeys.userId });
    if (!apiKey) throw new ApiError("unauthorized", "Invalid API key");
    return { userId: apiKey.userId, via: "api_key" as const };
  }

  // the dashboard calls the same API with its session cookie
  const session = await auth.api.getSession({ headers: req.headers });
  if (session) return { userId: session.user.id, via: "session" as const };

  throw new ApiError(
    "unauthorized",
    "Missing API key. Send it as 'Authorization: Bearer <key>'.",
  );
};

/**
 * Wraps a route handler: authenticates by API key or dashboard session,
 * applies the per-user rate limit and turns thrown errors into responses.
 */
export const withAuth =
  <P extends Record<string, string> = Record<string, never>>(
    handler: (ctx: Context<P>) => Promise<Response>,
  ) =>
  async (req: NextRequest, { params }: { params: Promise<P> }) => {
    let headers: Record<string, string> = {};
    try {
      const { userId, via } = await authenticate(req);

      const limit = rateLimit(`${via}:${userId}`);
      headers = {
        "X-RateLimit-Limit": String(limit.limit),
        "X-RateLimit-Remaining": String(limit.remaining),
      };
      if (!limit.allowed) {
        headers["Retry-After"] = String(limit.retryAfter);
        throw new ApiError("rate_limit_exceeded", "Too many requests");
      }

      const response = await handler({ req, params: await params, userId, via });
      for (const [name, value] of Object.entries(headers)) {
        response.headers.set(name, value);
      }
      return response;
    } catch (error) {
      return errorResponse(error, headers);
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
