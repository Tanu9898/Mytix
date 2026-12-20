import crypto from "crypto";
import { prisma } from "../../lib/prisma.js";
import { hashToken, generateSecureToken } from "./password.service.js";
import { AppError } from "../../utils/errors.js";
import { signAccessToken } from "../../utils/jwt.js";
import { env } from "../../config/env.js";

export function generateAccessToken(user, options = {}) {
  const expiresIn = options.expiresIn || (options.isMobile ? "30d" : env.JWT_ACCESS_EXPIRATION);
  return signAccessToken(
    {
      sub: user.id,
      email: user.email || user.staffId,
      role: user.role,
      staffId: user.staffId,
      name: user.name,
      organiserId: user.organiserId,
      eventId: user.eventId,
      assignedGate: user.assignedGate
    },
    { expiresIn }
  );
}

export async function createRefreshToken(userId, existingFamilyId = null) {
  const rawToken = generateSecureToken(40);
  const tokenHash = hashToken(rawToken);
  const familyId = existingFamilyId || crypto.randomUUID();
  const days = parseInt(env.JWT_REFRESH_EXPIRATION_DAYS || "30", 10);
  const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);

  await prisma.refreshToken.create({
    data: {
      userId,
      tokenHash,
      familyId,
      expiresAt
    }
  });

  return { rawToken, familyId };
}

export async function rotateRefreshToken(rawToken, isMobile = false) {
  if (!rawToken) {
    throw new AppError("LOGIN_REQUIRED", 401, "Refresh token is missing.");
  }

  const tokenHash = hashToken(rawToken);
  const storedToken = await prisma.refreshToken.findUnique({
    where: { tokenHash },
    include: { user: true }
  });

  if (!storedToken) {
    throw new AppError("LOGIN_REQUIRED", 401, "Invalid refresh token.");
  }

  // Grace window: two tabs (or two requests) often refresh at the same moment with the same cookie.
  // The first one rotates the token; the second arrives seconds later with the now-revoked one.
  // That is not theft, so instead of killing the whole session we issue another token in the family.
  // Only applies when the token was rotated (a live successor exists), never after logout.
  const REUSE_GRACE_MS = 60 * 1000;
  if (storedToken.revokedAt && Date.now() - storedToken.revokedAt.getTime() < REUSE_GRACE_MS) {
    const liveSuccessor = await prisma.refreshToken.findFirst({
      where: {
        familyId: storedToken.familyId,
        revokedAt: null,
        createdAt: { gte: storedToken.createdAt },
        expiresAt: { gt: new Date() }
      },
      select: { id: true }
    });
    if (liveSuccessor) {
      const { rawToken: graceRefreshToken } = await createRefreshToken(storedToken.userId, storedToken.familyId);
      return {
        accessToken: generateAccessToken(storedToken.user, { isMobile }),
        refreshToken: graceRefreshToken,
        user: storedToken.user
      };
    }
  }

  // Token reuse detection: if revoked token is re-presented, revoke entire family
  if (storedToken.revokedAt) {
    await prisma.refreshToken.updateMany({
      where: { familyId: storedToken.familyId, revokedAt: null },
      data: { revokedAt: new Date() }
    });
    throw new AppError("LOGIN_REQUIRED", 401, "Compromised session detected. Please log in again.");
  }

  if (storedToken.expiresAt < new Date()) {
    throw new AppError("LOGIN_REQUIRED", 401, "Refresh token has expired. Please log in again.");
  }

  // Revoke current token and generate new one in the same family
  await prisma.refreshToken.update({
    where: { id: storedToken.id },
    data: { revokedAt: new Date() }
  });

  const { rawToken: newRefreshToken } = await createRefreshToken(storedToken.userId, storedToken.familyId);
  const newAccessToken = generateAccessToken(storedToken.user, { isMobile });

  return {
    accessToken: newAccessToken,
    refreshToken: newRefreshToken,
    user: storedToken.user
  };
}

export async function revokeAllUserTokens(userId) {
  await prisma.refreshToken.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date() }
  });
}
