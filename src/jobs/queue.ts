import "dotenv/config";
import { PgBoss } from "pg-boss";

export const PROCESS_DOCUMENT_QUEUE = "process-document";

export type ProcessDocumentJob = { documentId: string };

const globalForBoss = globalThis as unknown as { boss?: Promise<PgBoss> };

// The queue lives in the same Postgres database as the data, so there is no
// separate broker to run.
export const getBoss = () => {
  globalForBoss.boss ??= (async () => {
    const boss = new PgBoss(process.env.DATABASE_URL!);
    boss.on("error", (error) => console.error("[queue]", error));
    await boss.start();
    await boss.createQueue(PROCESS_DOCUMENT_QUEUE);
    return boss;
  })();
  return globalForBoss.boss;
};

export const enqueueProcessDocument = async (documentId: string) => {
  const boss = await getBoss();
  return boss.send(PROCESS_DOCUMENT_QUEUE, {
    documentId,
  } satisfies ProcessDocumentJob);
};
