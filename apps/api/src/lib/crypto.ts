import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

import { config } from "../config";

// AES-256-GCM for secrets at rest (the user's Anthropic key). This is
// defense-in-depth against DB dumps — the API process can always decrypt.
// Format: base64(iv).base64(ciphertext).base64(authTag)

function key(): Buffer {
  const raw = Buffer.from(config.SETTINGS_ENCRYPTION_KEY, "base64");
  if (raw.length !== 32) {
    throw new Error("SETTINGS_ENCRYPTION_KEY must be 32 bytes of base64");
  }
  return raw;
}

export function encryptSecret(plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [iv, ct, cipher.getAuthTag()]
    .map((b) => b.toString("base64"))
    .join(".");
}

export function decryptSecret(stored: string): string {
  const [iv, ct, tag] = stored.split(".").map((s) => Buffer.from(s, "base64"));
  if (!iv || !ct || !tag) throw new Error("malformed ciphertext");
  const decipher = createDecipheriv("aes-256-gcm", key(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString(
    "utf8",
  );
}
