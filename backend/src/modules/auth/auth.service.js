import { prisma } from "../../lib/prisma.js";
import { logger } from "../../lib/logger.js";
import { recordOutboxEvent, dispatchOutboxEvent } from "../jobs/outbox.service.js";
import { encryptResetToken } from "../../utils/tokenCipher.js";
import { hashPassword, verifyPassword, generateSecureToken, hashToken } from "./password.service.js";
import { generateAccessToken, createRefreshToken, rotateRefreshToken } from "./token.service.js";
import { authenticateWithGoogle } from "./googleAuth.service.js";
import { AppError } from "../../utils/errors.js";
import { PASSWORD_RESET_EXPIRATION_MINUTES } from "../../config/constants.js";

export async function registerUser({ email, name, password, phone, isMobile = false }) {
  const existingUser = await prisma.user.findUnique({
    where: { email }
  });

  if (existingUser) {
    throw new AppError("EMAIL_ALREADY_USED", 409, "An account with this email already exists.");
  }

  const passwordHash = await hashPassword(password);

  const { user, outboxId } = await prisma.$transaction(async (tx) => {
    const createdUser = await tx.user.create({
      data: {
        email,
        name,
        phone,
        passwordHash,
        role: "USER"
      }
    });

    const outbox = await recordOutboxEvent(tx, {
      aggregateType: "User",
      aggregateId: createdUser.id,
      queueName: "email.send",
      payload: {
        type: "WELCOME",
        recipientEmail: createdUser.email,
        recipientName: createdUser.name
      }
    });

    return { user: createdUser, outboxId: outbox.id };
  });

  const accessToken = generateAccessToken(user, { isMobile });
  const { rawToken: refreshToken } = await createRefreshToken(user.id);

  await dispatchOutboxEvent(outboxId).catch((err) =>
    logger.warn("Immediate welcome email dispatch deferred to outbox relay", { userId: user.id, error: err.message })
  );

  return { user, accessToken, refreshToken };
}

export async function loginUser({ email, password, isMobile = false }) {
  const normalizedEmail = email ? email.toLowerCase().trim() : "";
  const user = await prisma.user.findUnique({
    where: { email: normalizedEmail },
    include: { organiser: true }
  });

  if (!user || !user.passwordHash) {
    throw new AppError("INVALID_CREDENTIALS", 401, "Invalid email or password.");
  }

  const isValid = await verifyPassword(user.passwordHash, password);
  if (!isValid) {
    throw new AppError("INVALID_CREDENTIALS", 401, "Invalid email or password.");
  }

  if (user.role === "ORGANISER" && user.organiser && user.organiser.status === "SUSPENDED") {
    throw new AppError("ACCOUNT_SUSPENDED", 403, "Your organiser account is currently suspended. Please contact platform administration.");
  }

  const accessToken = generateAccessToken(user, { isMobile });
  const { rawToken: refreshToken } = await createRefreshToken(user.id);

  return { user, accessToken, refreshToken };
}

export async function loginStaff({ staffId, password, isMobile = true }) {
  if (!staffId || !password) {
    throw new AppError("VALIDATION_ERROR", 400, "Staff ID and password are required.");
  }

  const cleanStaffId = staffId.trim();
  const staff = await prisma.staff.findUnique({
    where: { staffId: cleanStaffId },
    include: {
      organiser: { select: { id: true, businessName: true, status: true } },
      event: { select: { id: true, title: true, status: true } }
    }
  });

  if (!staff || !staff.passwordHash) {
    throw new AppError("INVALID_CREDENTIALS", 401, "Invalid Staff ID or password.");
  }

  if (!staff.isActive) {
    throw new AppError("ACCESS_REVOKED", 403, "Your staff access has been revoked by the event organiser.");
  }

  if (staff.organiser?.status === "SUSPENDED") {
    throw new AppError("ORGANISER_SUSPENDED", 403, "Organiser account is suspended. Contact event management.");
  }

  const isValid = await verifyPassword(staff.passwordHash, password);
  if (!isValid) {
    throw new AppError("INVALID_CREDENTIALS", 401, "Invalid Staff ID or password.");
  }

  const accessToken = generateAccessToken({
    id: staff.id,
    role: "STAFF",
    staffId: staff.staffId,
    name: staff.name,
    organiserId: staff.organiserId,
    eventId: staff.eventId,
    assignedGate: staff.assignedGate
  }, { isMobile });

  return {
    staff: {
      id: staff.id,
      staffId: staff.staffId,
      name: staff.name,
      role: "STAFF",
      organiserId: staff.organiserId,
      assignedGate: staff.assignedGate,
      assignedEvent: staff.event ? { id: staff.event.id, title: staff.event.title } : null,
      businessName: staff.organiser?.businessName
    },
    accessToken
  };
}

export async function loginWithGoogle({ idToken, password, isMobile = false }) {
  const { user, isNewUser } = await authenticateWithGoogle(idToken, password);

  if (user.role === "ORGANISER" && user.organiser?.status === "SUSPENDED") {
    throw new AppError("ACCOUNT_SUSPENDED", 403, "Your organiser account is currently suspended. Please contact platform administration.");
  }

  const accessToken = generateAccessToken(user, { isMobile });
  const { rawToken: refreshToken } = await createRefreshToken(user.id);

  if (isNewUser) {
    const outbox = await recordOutboxEvent(prisma, {
      aggregateType: "User",
      aggregateId: user.id,
      queueName: "email.send",
      payload: {
        type: "WELCOME",
        recipientEmail: user.email,
        recipientName: user.name
      }
    });
    await dispatchOutboxEvent(outbox.id).catch((err) =>
      logger.warn("Immediate Google welcome email dispatch deferred to outbox relay", { userId: user.id, error: err.message })
    );
  }

  return { user, accessToken, refreshToken };
}

export async function refreshSession(rawRefreshToken, isMobile = false) {
  return rotateRefreshToken(rawRefreshToken, isMobile);
}

export async function logoutSession(rawRefreshToken) {
  if (!rawRefreshToken) return;
  const tokenHash = hashToken(rawRefreshToken);
  await prisma.refreshToken.updateMany({
    where: { tokenHash, revokedAt: null },
    data: { revokedAt: new Date() }
  });
}

export async function requestPasswordReset(email) {
  const user = await prisma.user.findUnique({
    where: { email }
  });

  if (user && user.role === "ORGANISER") {
    throw new AppError(
      "FORBIDDEN",
      403,
      "Organisers cannot reset passwords via self-service. Please contact platform administration to reset your password."
    );
  }

  // Always return identical success message to prevent user enumeration
  if (!user) {
    return { message: "If an account with that email exists, a password reset link has been sent." };
  }

  const rawResetToken = generateSecureToken(32);
  const tokenHash = hashToken(rawResetToken);
  const expiresAt = new Date(Date.now() + PASSWORD_RESET_EXPIRATION_MINUTES * 60 * 1000);
  // Encrypt reset token before persisting inside outbox_events / pgboss.job so raw credentials are never stored in DB
  const encryptedResetToken = encryptResetToken(rawResetToken);

  const outboxId = await prisma.$transaction(async (tx) => {
    // Invalidate any previously unused reset tokens atomically with creating the new one
    await tx.passwordReset.updateMany({
      where: { userId: user.id, usedAt: null },
      data: { usedAt: new Date() }
    });

    const resetRecord = await tx.passwordReset.create({
      data: {
        userId: user.id,
        tokenHash,
        expiresAt
      }
    });

    const outbox = await recordOutboxEvent(tx, {
      aggregateType: "PasswordReset",
      aggregateId: resetRecord.id,
      queueName: "email.send",
      payload: {
        type: "PASSWORD_RESET",
        recipientEmail: user.email,
        recipientName: user.name,
        resetRecordId: resetRecord.id,
        encryptedResetToken
      },
      jobOptions: {
        retentionMinutes: 5,
        expireInSeconds: PASSWORD_RESET_EXPIRATION_MINUTES * 60
      }
    });

    return outbox.id;
  });

  await dispatchOutboxEvent(outboxId).catch((err) =>
    logger.warn("Immediate password reset email dispatch deferred to outbox relay", { userId: user.id, error: err.message })
  );

  return { message: "If an account with that email exists, a password reset link has been sent." };
}

export async function executePasswordReset(rawToken, newPassword) {
  const tokenHash = hashToken(rawToken);

  const resetRecord = await prisma.passwordReset.findUnique({
    where: { tokenHash },
    include: { user: true }
  });

  if (!resetRecord || resetRecord.usedAt || resetRecord.expiresAt < new Date()) {
    throw new AppError("INVALID_CREDENTIALS", 400, "Password reset token is invalid or has expired.");
  }

  if (resetRecord.user.role === "ORGANISER") {
    throw new AppError(
      "FORBIDDEN",
      403,
      "Organisers cannot reset passwords via self-service. Please contact platform administration to reset your password."
    );
  }

  const passwordHash = await hashPassword(newPassword);

  const outboxId = await prisma.$transaction(async (tx) => {
    // 1. Update user password
    await tx.user.update({
      where: { id: resetRecord.userId },
      data: { passwordHash }
    });

    // 2. Mark reset token used
    await tx.passwordReset.update({
      where: { id: resetRecord.id },
      data: { usedAt: new Date() }
    });

    // 3. Revoke all existing sessions across all devices
    await tx.refreshToken.updateMany({
      where: { userId: resetRecord.userId, revokedAt: null },
      data: { revokedAt: new Date() }
    });

    const outbox = await recordOutboxEvent(tx, {
      aggregateType: "User",
      aggregateId: resetRecord.userId,
      queueName: "email.send",
      payload: {
        type: "PASSWORD_CHANGED",
        recipientEmail: resetRecord.user.email,
        recipientName: resetRecord.user.name
      }
    });

    return outbox.id;
  });

  await dispatchOutboxEvent(outboxId).catch((err) =>
    logger.warn("Immediate password changed email dispatch deferred to outbox relay", {
      userId: resetRecord.userId,
      error: err.message
    })
  );

  return { message: "Password has been successfully reset. Please log in with your new password." };
}
