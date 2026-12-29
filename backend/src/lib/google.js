import { OAuth2Client } from "google-auth-library";
import { env } from "../config/env.js";
import { AppError } from "../utils/errors.js";
import { logger } from "./logger.js";

const clientId = env.GOOGLE_CLIENT_ID?.trim();
export const googleClient = new OAuth2Client(clientId);

export async function verifyGoogleToken(idToken) {
  // Without an audience the library skips the audience check and would accept
  // tokens issued to any other app, so refuse instead of verifying.
  if (!clientId) {
    throw new AppError("GOOGLE_LOGIN_UNAVAILABLE", 503, "Google sign-in is not available right now.");
  }

  let payload;
  try {
    const ticket = await googleClient.verifyIdToken({ idToken, audience: clientId });
    payload = ticket.getPayload();
  } catch (err) {
    logger.warn("Google token verification failed", { error: err.message });
    return null;
  }

  if (!payload || !payload.email || !payload.email_verified) {
    return null;
  }

  const email = payload.email.toLowerCase();
  return {
    sub: payload.sub,
    email,
    name: payload.name || email.split("@")[0],
    picture: payload.picture
  };
}
