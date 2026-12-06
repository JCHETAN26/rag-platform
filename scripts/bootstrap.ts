// Creates a user, an API key and a first namespace.
// Usage: bun run bootstrap <email>
import { closeDb, db } from "@/db/client";
import { apiKeys, namespaces, users } from "@/db/schema";
import { hashApiKey, newApiKey, newId } from "@/lib/ids";

const main = async () => {
  const email = process.argv[2];
  if (!email) {
    console.error("Usage: bun run bootstrap <email>");
    process.exit(1);
  }

  const key = newApiKey();
  const result = await db.transaction(async (tx) => {
    const [user] = await tx
      .insert(users)
      .values({ id: newId("usr"), email })
      .onConflictDoUpdate({ target: users.email, set: { email } })
      .returning();

    await tx.insert(apiKeys).values({
      id: newId("key"),
      userId: user!.id,
      label: "Bootstrap key",
      keyHash: hashApiKey(key),
      keyStart: key.slice(0, 8),
    });

    const [namespace] = await tx
      .insert(namespaces)
      .values({ id: newId("ns"), userId: user!.id, name: "Default", slug: "default" })
      .onConflictDoUpdate({
        target: [namespaces.userId, namespaces.slug],
        set: { name: "Default" },
      })
      .returning();

    return { user: user!, namespace: namespace! };
  });

  console.log(`User:      ${result.user.email}`);
  console.log(`Namespace: ${result.namespace.id}`);
  console.log(`API key:   ${key}`);
  console.log("The key is shown once and only its hash is stored. Save it now.");
  await closeDb();
};

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
