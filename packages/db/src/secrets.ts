import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * AES-256-GCM for connection credentials. Format: v1.<iv>.<tag>.<ciphertext>, all base64url.
 * The key comes from ENCRYPTION_KEY (32 random bytes, base64). Losing it makes stored secrets
 * unreadable (people reconnect); leaking it exposes them, so it never goes in the database or git.
 */
export function parseKey(b64: string | undefined): Buffer {
  const k = Buffer.from(b64 ?? "", "base64");
  if (k.length !== 32) throw new Error("ENCRYPTION_KEY must be 32 bytes, base64 encoded. Generate one with: openssl rand -base64 32");
  return k;
}
export function encryptSecret(key: Buffer, value: unknown, aad: string): string {
  const iv = randomBytes(12), c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(JSON.stringify(value), "utf8"), c.final()]);
  return ["v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), ct.toString("base64url")].join(".");
}
/** `aad` binds the secret to its row (connection id), so a ciphertext copied onto another row will not open. */
export function decryptSecret<T = Record<string, string>>(key: Buffer, enc: string, aad: string): T {
  const [v, iv, tag, ct] = enc.split(".");
  if (v !== "v1" || !iv || !tag || !ct) throw new Error("Unreadable secret");
  const d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
  d.setAAD(Buffer.from(aad)); d.setAuthTag(Buffer.from(tag, "base64url"));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(ct, "base64url")), d.final()]).toString("utf8")) as T;
}
