import { verifyGoogleToken } from "../../lib/google.js";
import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../utils/errors.js";
import { verifyPassword } from "./password.service.js";

export async function authenticateWithGoogle(idToken, password) {
  const googlePayload = await verifyGoogleToken(idToken);
  if (!googlePayload) {
    throw new AppError("INVALID_CREDENTIALS", 401, "Google token verification failed.");
  }

  const { sub: googleUserId, email, name } = googlePayload;

  // Check if provider record exists
  const existingProvider = await prisma.authProvider.findUnique({
    where: {
      provider_providerUserId: {
        provider: "google",
        providerUserId: googleUserId
      }
    },
    include: { user: { include: { organiser: true } } }
  });

  if (existingProvider) {
    return { user: existingProvider.user, isNewUser: false };
  }

  // Check if user exists by email
  const existingUser = await prisma.user.findUnique({
    where: { email },
    include: { organiser: true }
  });

  if (existingUser) {
    // Sign-up does not verify emails, so a password account with this address may
    // belong to someone else. Only link Google once the password is proven.
    if (existingUser.passwordHash) {
      if (!password) {
        throw new AppError(
          "ACCOUNT_LINK_REQUIRED",
          409,
          "You already have a Mytix account with this email. Enter your password once to connect Google."
        );
      }
      if (!(await verifyPassword(existingUser.passwordHash, password))) {
        throw new AppError("INVALID_CREDENTIALS", 401, "Invalid email or password.");
      }
    }

    await prisma.authProvider.create({
      data: {
        userId: existingUser.id,
        provider: "google",
        providerUserId: googleUserId
      }
    });
    return { user: existingUser, isNewUser: false };
  }

  // Provision new user
  const newUser = await prisma.user.create({
    data: {
      email,
      name,
      role: "USER",
      authProviders: {
        create: {
          provider: "google",
          providerUserId: googleUserId
        }
      }
    }
  });

  return { user: newUser, isNewUser: true };
}
