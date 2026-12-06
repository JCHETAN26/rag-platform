import type { NextRequest } from "next/server";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db/client";
import { documentFiles, documents } from "@/db/schema";
import { detectFileKind, SUPPORTED_EXTENSIONS } from "@/engine/parse";
import { enqueueProcessDocument } from "@/jobs/queue";
import {
  ApiError,
  getOwnedNamespace,
  json,
  parseBody,
  withApiKey,
} from "@/lib/api";
import { newId } from "@/lib/ids";

const MAX_TEXT_LENGTH = 1_000_000;

const MAX_FILE_SIZE = 20 * 1024 * 1024; // 20 MB

const metadataSchema = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean()]),
);

const createSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  text: z.string().trim().min(1).max(MAX_TEXT_LENGTH),
  metadata: metadataSchema.optional(),
});

// sourceText can be large, so list and create responses leave it out
const columns = {
  id: documents.id,
  namespaceId: documents.namespaceId,
  name: documents.name,
  sourceType: documents.sourceType,
  fileName: documents.fileName,
  mimeType: documents.mimeType,
  fileSize: documents.fileSize,
  metadata: documents.metadata,
  status: documents.status,
  error: documents.error,
  totalCharacters: documents.totalCharacters,
  totalChunks: documents.totalChunks,
  stats: documents.stats,
  queuedAt: documents.queuedAt,
  processingAt: documents.processingAt,
  completedAt: documents.completedAt,
  failedAt: documents.failedAt,
};

type Params = { namespaceId: string };

export const GET = withApiKey<Params>(async ({ params, userId }) => {
  const namespace = await getOwnedNamespace(params.namespaceId, userId);
  const rows = await db
    .select(columns)
    .from(documents)
    .where(eq(documents.namespaceId, namespace.id))
    .orderBy(desc(documents.createdAt))
    .limit(100);
  return json(rows);
});

const queue = async (documentId: string) => {
  try {
    await enqueueProcessDocument(documentId);
  } catch (error) {
    // don't leave a document queued forever with no job behind it
    await db
      .update(documents)
      .set({
        status: "FAILED",
        failedAt: new Date(),
        error: "Could not queue the document",
      })
      .where(eq(documents.id, documentId));
    throw error;
  }
};

const createFromUpload = async (req: NextRequest, namespaceId: string) => {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    throw new ApiError("bad_request", "Request body must be multipart form data");
  }

  const file = form.get("file");
  if (!(file instanceof File)) {
    throw new ApiError("bad_request", "Attach the file in a 'file' field");
  }
  if (file.size === 0) throw new ApiError("bad_request", "The file is empty");
  if (file.size > MAX_FILE_SIZE) {
    throw new ApiError("bad_request", "Files can be at most 20 MB");
  }
  if (!detectFileKind(file.name, file.type)) {
    throw new ApiError(
      "bad_request",
      `Unsupported file type. Supported: ${SUPPORTED_EXTENSIONS.join(", ")}`,
    );
  }

  let metadata = {};
  const rawMetadata = form.get("metadata");
  if (typeof rawMetadata === "string" && rawMetadata) {
    try {
      metadata = metadataSchema.parse(JSON.parse(rawMetadata));
    } catch {
      throw new ApiError(
        "bad_request",
        "'metadata' must be a JSON object of strings, numbers and booleans",
      );
    }
  }

  const name = form.get("name");
  const data = Buffer.from(await file.arrayBuffer());

  return db.transaction(async (tx) => {
    const [document] = await tx
      .insert(documents)
      .values({
        id: newId("doc"),
        namespaceId,
        name: typeof name === "string" && name.trim() ? name.trim() : file.name,
        sourceType: "file",
        fileName: file.name,
        mimeType: file.type || null,
        fileSize: file.size,
        metadata,
      })
      .returning(columns);
    await tx.insert(documentFiles).values({ documentId: document!.id, data });
    return document!;
  });
};

/**
 * Accepts either JSON (`{ text, name?, metadata? }`) or a multipart upload
 * (`file`, optional `name` and JSON `metadata`).
 */
export const POST = withApiKey<Params>(async ({ req, params, userId }) => {
  const namespace = await getOwnedNamespace(params.namespaceId, userId);

  if (req.headers.get("content-type")?.startsWith("multipart/form-data")) {
    const document = await createFromUpload(req, namespace.id);
    await queue(document.id);
    return json(document, 202);
  }

  const body = await parseBody(req, createSchema);
  const [document] = await db
    .insert(documents)
    .values({
      id: newId("doc"),
      namespaceId: namespace.id,
      name: body.name,
      sourceType: "text",
      sourceText: body.text,
      metadata: body.metadata ?? {},
      totalCharacters: body.text.length,
    })
    .returning(columns);

  await queue(document!.id);

  // 202: accepted, processing happens in the background
  return json(document, 202);
});
