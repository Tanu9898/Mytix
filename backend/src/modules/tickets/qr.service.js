import crypto from "crypto";
import QRCode from "qrcode";
import { env } from "../../config/env.js";
import { logger } from "../../lib/logger.js";
import { AppError } from "../../utils/errors.js";

/**
 * Parses a base64 DER Ed25519 key into a Node crypto KeyObject.
 */
function getPrivateKeyObject() {
  const rawKey = env.TICKET_ED25519_PRIVATE_KEY;
  if (!rawKey) {
    throw new AppError("CRYPTO_KEY_MISSING", 500, "TICKET_ED25519_PRIVATE_KEY is not configured.");
  }
  const keyBuffer = Buffer.from(rawKey, "base64");
  return crypto.createPrivateKey({
    key: keyBuffer,
    format: "der",
    type: "pkcs8"
  });
}

function getPublicKeyObject() {
  const rawKey = env.TICKET_ED25519_PUBLIC_KEY;
  if (!rawKey) {
    throw new AppError("CRYPTO_KEY_MISSING", 500, "TICKET_ED25519_PUBLIC_KEY is not configured.");
  }
  const keyBuffer = Buffer.from(rawKey, "base64");
  return crypto.createPublicKey({
    key: keyBuffer,
    format: "der",
    type: "spki"
  });
}

/**
 * Generates the Ed25519 signed token encoded in a ticket's QR code.
 * Structure: base64url(payload) + "." + base64url(signature)
 *
 * The token is deterministic: the nonce is derived from the ticket and order ids, the issue
 * time is the ticket's createdAt, and Ed25519 signatures are deterministic. So the same ticket
 * always yields the same token, and the token can be rebuilt whenever it is needed (My Tickets,
 * printable ticket) and still match the qrTokenHash stored at issue time.
 */
export function generateSignedQrToken({ ticketId, eventId, orderId, issuedAt }) {
  if (!issuedAt) {
    throw new AppError("QR_ISSUED_AT_REQUIRED", 500, "generateSignedQrToken requires issuedAt.");
  }
  const nonce = crypto.createHash("sha256").update(`mytix-qr:${ticketId}:${orderId}`).digest("hex").slice(0, 16);
  const payload = JSON.stringify({
    t: ticketId,
    e: eventId,
    o: orderId,
    n: nonce,
    iat: Math.floor(new Date(issuedAt).getTime() / 1000)
  });

  const payloadB64 = Buffer.from(payload).toString("base64url");
  const privateKey = getPrivateKeyObject();

  const signature = crypto.sign(null, Buffer.from(payloadB64), privateKey);
  const signatureB64 = signature.toString("base64url");

  const token = `${payloadB64}.${signatureB64}`;
  const tokenHash = hashQrToken(token);

  return { token, tokenHash };
}

export function hashQrToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

/**
 * Returns the QR token for an issued ticket. Tickets issued before tokens were deterministic
 * have a stored hash that no token can match any more (their random token was never kept), so
 * their stored hash is replaced with the rebuilt token's hash, which makes them scannable.
 *
 * @param {object} db Prisma client or transaction
 * @param {{ id: string, createdAt: Date, qrTokenHash: string, status?: string }} ticket
 * @param {{ orderId: string, eventId: string }} ids
 */
export async function getTicketQrToken(db, ticket, { orderId, eventId }) {
  const { token, tokenHash } = generateSignedQrToken({
    ticketId: ticket.id,
    eventId,
    orderId,
    issuedAt: ticket.createdAt
  });
  if (ticket.qrTokenHash !== tokenHash) {
    await db.ticket.update({ where: { id: ticket.id }, data: { qrTokenHash: tokenHash } });
    logger.info("Re-keyed legacy ticket QR hash to deterministic token", { ticketId: ticket.id });
  }
  return token;
}

/**
 * Cryptographically verifies an Ed25519 signed QR token (fully functional offline).
 */
export function verifySignedQrToken(token) {
  try {
    const parts = token.split(".");
    if (parts.length !== 2) return { valid: false, error: "MALFORMED_TOKEN" };

    const [payloadB64, signatureB64] = parts;
    const publicKey = getPublicKeyObject();

    const signature = Buffer.from(signatureB64, "base64url");
    const isVerified = crypto.verify(null, Buffer.from(payloadB64), publicKey, signature);

    if (!isVerified) {
      return { valid: false, error: "INVALID_SIGNATURE" };
    }

    const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
    const tokenHash = hashQrToken(token);

    return {
      valid: true,
      ticketId: payload.t,
      eventId: payload.e,
      orderId: payload.o,
      tokenHash
    };
  } catch (err) {
    logger.warn("QR token verification failed", { error: err.message });
    return { valid: false, error: err.message };
  }
}

/**
 * Renders the signed QR token into a base64 Data URI image for embedding in HTML.
 */
export async function renderQrCodeDataUri(token) {
  try {
    return await QRCode.toDataURL(token, {
      errorCorrectionLevel: "M",
      margin: 1,
      width: 250,
      color: {
        dark: "#000000",
        light: "#ffffff"
      }
    });
  } catch (err) {
    logger.error("Failed to render QR Code Data URI", { error: err.message });
    throw new AppError("QR_RENDER_FAILED", 500, "Failed to generate QR barcode.");
  }
}
