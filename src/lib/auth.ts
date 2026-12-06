import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";

import { db } from "@/db/client";
import { accounts, sessions, users, verifications } from "@/db/schema";

// Inside a Codespace the app is reached through a forwarded HTTPS URL.
const codespaceUrl =
  process.env.CODESPACE_NAME && process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN
    ? `https://${process.env.CODESPACE_NAME}-3000.${process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}`
    : undefined;

const baseURL =
  process.env.BETTER_AUTH_URL ?? codespaceUrl ?? "http://localhost:3000";

export const auth = betterAuth({
  appName: "rag-platform",
  baseURL,
  trustedOrigins: [baseURL, "http://localhost:3000"],
  database: drizzleAdapter(db, {
    provider: "pg",
    schema: {
      user: users,
      session: sessions,
      account: accounts,
      verification: verifications,
    },
  }),
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 8,
  },
  // must stay last: lets server-side sign-in calls set cookies
  plugins: [nextCookies()],
});
