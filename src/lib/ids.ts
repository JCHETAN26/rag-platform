import { createHash } from "node:crypto";
import { customAlphabet } from "nanoid";

const alphabet = "0123456789abcdefghijklmnopqrstuvwxyz";
const shortId = customAlphabet(alphabet, 20);
const secret = customAlphabet(alphabet, 40);

export type IdPrefix = "usr" | "key" | "ns" | "doc" | "chk" | "log";

export const newId = (prefix: IdPrefix) => `${prefix}_${shortId()}`;

export const API_KEY_PREFIX = "rag_";

export const newApiKey = () => `${API_KEY_PREFIX}${secret()}`;

// Only the hash is stored, so a database leak does not expose usable keys.
export const hashApiKey = (key: string) =>
  createHash("sha256").update(key).digest("hex");
