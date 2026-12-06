import type { SQL } from "drizzle-orm";
import { sql } from "drizzle-orm";
import {
  customType,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  vector,
} from "drizzle-orm/pg-core";

// Must match the embedding model in src/engine/embed.ts.
export const EMBEDDING_DIMENSIONS = 384;

const tsvector = customType<{ data: string }>({
  dataType: () => "tsvector",
});

const bytea = customType<{ data: Buffer }>({
  dataType: () => "bytea",
});

const createdAt = timestamp("created_at", { withTimezone: true })
  .notNull()
  .defaultNow();

export type Metadata = Record<string, string | number | boolean>;

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name"),
  createdAt,
});

export const apiKeys = pgTable(
  "api_keys",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    keyHash: text("key_hash").notNull(),
    // first characters of the key, shown in the UI so a key can be recognised
    keyStart: text("key_start").notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt,
  },
  (t) => [uniqueIndex("api_keys_key_hash_idx").on(t.keyHash)],
);

export const namespaces = pgTable(
  "namespaces",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    createdAt,
  },
  (t) => [uniqueIndex("namespaces_user_slug_idx").on(t.userId, t.slug)],
);

export const documentStatus = pgEnum("document_status", [
  "QUEUED",
  "PROCESSING",
  "COMPLETED",
  "FAILED",
]);

export type DocumentStats = {
  parseMs: number;
  chunkMs: number;
  embedMs: number;
  storeMs: number;
};

export const documents = pgTable(
  "documents",
  {
    id: text("id").primaryKey(),
    namespaceId: text("namespace_id")
      .notNull()
      .references(() => namespaces.id, { onDelete: "cascade" }),
    name: text("name"),
    sourceType: text("source_type").$type<"text" | "file">().notNull(),
    sourceText: text("source_text"),
    fileName: text("file_name"),
    mimeType: text("mime_type"),
    fileSize: integer("file_size"),
    metadata: jsonb("metadata").$type<Metadata>().notNull().default({}),
    status: documentStatus("status").notNull().default("QUEUED"),
    error: text("error"),
    totalCharacters: integer("total_characters").notNull().default(0),
    totalChunks: integer("total_chunks").notNull().default(0),
    stats: jsonb("stats").$type<DocumentStats>(),
    queuedAt: timestamp("queued_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    processingAt: timestamp("processing_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    failedAt: timestamp("failed_at", { withTimezone: true }),
    createdAt,
  },
  (t) => [
    index("documents_namespace_created_idx").on(t.namespaceId, t.createdAt),
  ],
);

// Uploaded files live in their own table so listing documents never reads
// the file bytes.
export const documentFiles = pgTable("document_files", {
  documentId: text("document_id")
    .primaryKey()
    .references(() => documents.id, { onDelete: "cascade" }),
  data: bytea("data").notNull(),
});

export const chunks = pgTable(
  "chunks",
  {
    id: text("id").primaryKey(),
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    // denormalised so a search never has to join documents
    namespaceId: text("namespace_id")
      .notNull()
      .references(() => namespaces.id, { onDelete: "cascade" }),
    sequenceNumber: integer("sequence_number").notNull(),
    // set for paged formats such as PDF
    pageNumber: integer("page_number"),
    text: text("text").notNull(),
    metadata: jsonb("metadata").$type<Metadata>().notNull().default({}),
    embedding: vector("embedding", {
      dimensions: EMBEDDING_DIMENSIONS,
    }).notNull(),
    tsv: tsvector("tsv").generatedAlwaysAs(
      (): SQL => sql`to_tsvector('english', ${chunks.text})`,
    ),
  },
  (t) => [
    uniqueIndex("chunks_document_sequence_idx").on(
      t.documentId,
      t.sequenceNumber,
    ),
    index("chunks_namespace_idx").on(t.namespaceId),
    index("chunks_embedding_idx").using(
      "hnsw",
      t.embedding.op("vector_cosine_ops"),
    ),
    index("chunks_tsv_idx").using("gin", t.tsv),
    index("chunks_metadata_idx").using("gin", t.metadata),
  ],
);

// One row per search request: the source for latency percentiles.
export const searchLogs = pgTable(
  "search_logs",
  {
    id: text("id").primaryKey(),
    namespaceId: text("namespace_id")
      .notNull()
      .references(() => namespaces.id, { onDelete: "cascade" }),
    mode: text("mode").notNull(),
    topK: integer("top_k").notNull(),
    resultCount: integer("result_count").notNull(),
    embedMs: real("embed_ms").notNull(),
    dbMs: real("db_ms").notNull(),
    rerankMs: real("rerank_ms").notNull().default(0),
    totalMs: real("total_ms").notNull(),
    createdAt,
  },
  (t) => [index("search_logs_namespace_created_idx").on(t.namespaceId, t.createdAt)],
);
