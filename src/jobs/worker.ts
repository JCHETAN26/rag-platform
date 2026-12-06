import type { ProcessDocumentJob } from "./queue";
import { processDocument } from "./process-document";
import { getBoss, PROCESS_DOCUMENT_QUEUE } from "./queue";

const main = async () => {
  const boss = await getBoss();

  await boss.work<ProcessDocumentJob>(PROCESS_DOCUMENT_QUEUE, async ([job]) => {
    if (!job) return;
    const started = performance.now();
    await processDocument(job.data.documentId);
    console.log(
      `[worker] ${job.data.documentId} done in ${Math.round(performance.now() - started)}ms`,
    );
  });

  console.log("[worker] waiting for jobs");

  const shutdown = async () => {
    await boss.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
};

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
