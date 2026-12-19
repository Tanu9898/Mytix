import { getEmailProvider } from "../../providers/email/index.js";
import { prisma } from "../../lib/prisma.js";
import { env } from "../../config/env.js";
import { logger } from "../../lib/logger.js";
import { NonRetryableJobError } from "../../utils/jobErrors.js";
import { renderWelcomeEmail } from "./templates/welcome.js";
import { renderOrderConfirmationEmail } from "./templates/orderConfirmation.js";
import { renderPasswordResetEmail } from "./templates/passwordReset.js";
import { renderPasswordChangedEmail } from "./templates/passwordChanged.js";
import { renderEventCancellationEmail } from "./templates/eventCancellation.js";


/**
 * Checks if an email address is on the bounce/complaint suppression list.
 */
async function isEmailSuppressed(email) {
  try {
    const blocked = await prisma.emailBlocklist.findUnique({
      where: { email: email.toLowerCase() }
    });
    return !!blocked;
  } catch (err) {
    logger.warn("Could not check email suppression list", { error: err.message });
    return false;
  }
}

/**
 * Core dispatch function routing through the configured EmailProvider.
 */
export async function sendEmail({ to, subject, html, text }) {
  const rawRecipient = Array.isArray(to) ? to[0] : to;
  if (!rawRecipient || typeof rawRecipient !== "string" || !rawRecipient.includes("@")) {
    throw new NonRetryableJobError("Missing or invalid recipient email address.", "INVALID_EMAIL_RECIPIENT");
  }
  const normalizedEmail = rawRecipient.trim().toLowerCase();

  const isBlocked = await isEmailSuppressed(normalizedEmail);
  if (isBlocked) {
    logger.info("Skipping email delivery to suppressed recipient");
    return { id: "suppressed", success: false, reason: "SUPPRESSED" };
  }

  const emailProvider = getEmailProvider();
  return emailProvider.sendEmail({ to: normalizedEmail, subject, html, text });
}

export async function sendWelcomeNotification({ email, name, exploreUrl }) {
  const template = renderWelcomeEmail({ name, exploreUrl });
  return sendEmail({
    to: email,
    subject: template.subject,
    html: template.html,
    text: template.text
  });
}

export async function sendOrderConfirmationNotification(orderDetails) {
  const template = renderOrderConfirmationEmail(orderDetails);
  return sendEmail({
    to: orderDetails.recipientEmail,
    subject: template.subject,
    html: template.html,
    text: template.text
  });
}

/**
 * Sends order confirmation email for a fulfilled PAID order once tickets exist,
 * guarding against duplicate sends via Order.confirmationEmailSentAt.
 */
export async function sendOrderConfirmationForOrder(
  orderId,
  { db = prisma, frontendUrl = env.FRONTEND_URL, dispatchFn = sendOrderConfirmationNotification } = {}
) {
  if (!orderId || typeof orderId !== "string") {
    throw new NonRetryableJobError("Missing orderId for order confirmation email.", "INVALID_JOB_PAYLOAD");
  }

  const order = await db.order.findUnique({
    where: { id: orderId },
    include: {
      user: { select: { id: true, name: true, email: true } },
      items: { include: { ticketType: { select: { name: true } } } },
      event: { include: { venue: { select: { name: true } } } },
      tickets: { select: { id: true } }
    }
  });

  if (!order) {
    throw new NonRetryableJobError(`Order ${orderId} not found for confirmation email.`, "ORDER_NOT_FOUND");
  }

  if (order.status !== "PAID") {
    logger.info("Skipping order confirmation email because order is not PAID", {
      orderId: order.id,
      status: order.status
    });
    return { skipped: true, reason: "ORDER_NOT_PAID" };
  }

  if (order.confirmationEmailSentAt) {
    logger.info("Order confirmation email already sent, skipping duplicate", { orderId: order.id });
    return { skipped: true, reason: "ALREADY_SENT" };
  }

  if (!order.tickets || order.tickets.length === 0) {
    throw new Error(`Tickets not yet generated for PAID order ${order.id}; deferring confirmation email.`);
  }

  const eventDateFormatted = new Intl.DateTimeFormat("en-AU", {
    dateStyle: "full",
    timeStyle: "short",
    timeZone: "Australia/Sydney"
  }).format(order.event.startsAt);

  const tierNames =
    Array.from(new Set(order.items.map((i) => i.ticketType?.name).filter(Boolean))).join(" + ") || "General Admission";
  const totalAud = (order.totalCents / 100).toFixed(2);
  const cleanFrontendUrl = (frontendUrl || "http://localhost:3000").replace(/\/+$/, "");
  const viewTicketsUrl = `${cleanFrontendUrl}/tickets`;

  const result = await dispatchFn({
    recipientEmail: order.user.email,
    attendeeName: order.user.name,
    orderNumber: order.orderNumber,
    eventTitle: order.event.title,
    venueName: order.event.venue.name,
    eventDate: eventDateFormatted,
    ticketTypeName: tierNames,
    quantity: order.tickets.length,
    totalAud,
    viewTicketsUrl
  });

  await db.order.updateMany({
    where: { id: order.id, confirmationEmailSentAt: null },
    data: { confirmationEmailSentAt: new Date() }
  });

  return result;
}

export async function sendPasswordResetNotification({ email, name, resetUrl, expirationMinutes }) {
  const template = renderPasswordResetEmail({ name, resetUrl, expirationMinutes });
  return sendEmail({
    to: email,
    subject: template.subject,
    html: template.html,
    text: template.text
  });
}

export async function sendPasswordChangedNotification({ email, name }) {
  const template = renderPasswordChangedEmail({ name });
  return sendEmail({
    to: email,
    subject: template.subject,
    html: template.html,
    text: template.text
  });
}

export async function sendEventCancellationNotification({
  recipientEmail,
  recipientName,
  orderNumber,
  eventTitle,
  cancellationReason,
  refundAmountAud,
  currency = "AUD"
}) {
  const template = renderEventCancellationEmail({
    recipientName,
    orderNumber,
    eventTitle,
    cancellationReason,
    refundAmountAud,
    currency
  });

  return sendEmail({
    to: recipientEmail,
    subject: template.subject,
    html: template.html,
    text: template.text
  });
}

