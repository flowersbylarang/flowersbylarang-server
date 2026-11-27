import { randomBytes, createHash } from "node:crypto";

export function makeReference(prefix: string) {
  return `${prefix}-${randomBytes(6).toString("hex").toUpperCase()}`;
}

export function makeSecret() {
  const value = randomBytes(32).toString("base64url");
  return { value, hash: hashSecret(value) };
}

export function hashSecret(value: string) {
  return createHash("sha256").update(value).digest("hex");
}
