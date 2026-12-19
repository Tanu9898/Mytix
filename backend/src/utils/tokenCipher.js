import crypto from "crypto";
import { env } from "../config/env.js";

const ALGORITHM = "aes-256-gcm";

function getDerivedKey() {
  // Derive a 32-byte encryption key from server-only JWT secret so raw reset tokens
  // are never persisted in plaintext inside pgboss.job or outbox_events.
  return crypto
    .createHash("sha256")
    .update(`${env.JWT_ACCESS_SECRET}:mytix-reset-token-envelope-v1`)
    .digest();
}

/**
 * Encrypts a short-lived password reset token into a compact base64url envelope (iv.tag.ciphertext).
 */
export function encryptResetToken(rawToken) {
  if (!rawToken || typeof rawToken !== "string") {
    throw new Error("Cannot encrypt empty reset token.");
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, getDerivedKey(), iv);
  const encrypted = Buffer.concat([cipher.update(rawToken, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${iv.toString("base64url")}.${authTag.toString("base64url")}.${encrypted.toString("base64url")}`;
}

/**
 * Decrypts a sealed password reset token envelope produced by encryptResetToken().
 */
export function decryptResetToken(envelope) {
  if (!envelope || typeof envelope !== "string") {
    throw new Error("Invalid encrypted reset token envelope.");
  }
  const parts = envelope.split(".");
  if (parts.length !== 3) {
    throw new Error("Malformed encrypted reset token envelope.");
  }

  const [ivB64, tagB64, dataB64] = parts;
  const decipher = crypto.createDecipheriv(
    ALGORITHM,
    getDerivedKey(),
    Buffer.from(ivB64, "base64url")
  );
  decipher.setAuthTag(Buffer.from(tagB64, "base64url"));

  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, "base64url")),
    decipher.final()
  ]);

  return decrypted.toString("utf8");
}
