import crypto from "crypto";
import { prisma } from "../../lib/prisma.js";
import { generateSignedQrToken, getTicketQrToken, renderQrCodeDataUri } from "./qr.service.js";
import { renderTicketHtml } from "./ticketHtml.service.js";
import { recordOutboxEvent, dispatchOutboxEvent } from "../jobs/outbox.service.js";
import { logger } from "../../lib/logger.js";
import { AppError } from "../../utils/errors.js";
import { NonRetryableJobError } from "../../utils/jobErrors.js";

function parseSeatFields(seatVal) {
  let seatRow = null;
  let seatNumber = null;
  let sectionName = null;

  if (typeof seatVal === "string") {
    let rest = seatVal;
    const colon = seatVal.indexOf(":");
    if (colon !== -1) {
      sectionName = seatVal.slice(0, colon);
      rest = seatVal.slice(colon + 1);
    }
    const parts = rest.split("-");
    if (parts.length >= 2) {
      seatNumber = parts[parts.length - 1];
      seatRow = parts[parts.length - 2];
      if (!sectionName && parts.length > 2) sectionName = parts.slice(0, -2).join("-");
    }
  } else if (seatVal && typeof seatVal === "object") {
    seatRow = seatVal.row ? String(seatVal.row) : null;
    seatNumber = seatVal.seatNumber?.toString() || seatVal.seat?.toString() || null;
    sectionName = seatVal.section || null;
  }

  return { seatRow, seatNumber, sectionName };
}

function buildExpectedTicketSlots(order, attendeesList = []) {
  const slots = [];
  let attendeeIndex = 0;

  const sortedItems = [...order.items].sort((a, b) => a.id.localeCompare(b.id));
  for (const item of sortedItems) {
    for (let i = 0; i < item.quantity; i++) {
      const attendee = attendeesList[attendeeIndex] || {
        name: order.user.name,
        email: order.user.email
      };
      attendeeIndex++;

      const seatVal = Array.isArray(item.selectedSeats) ? item.selectedSeats[i] : null;
      const { seatRow, seatNumber, sectionName } = parseSeatFields(seatVal);

      slots.push({
        attendeeName: attendee.name || order.user.name,
        attendeeEmail: attendee.email || order.user.email,
        seatRow,
        seatNumber,
        sectionName
      });
    }
  }

  return slots;
}

/**
 * Atomically and idempotently generates missing Ed25519 signed QR tickets for a PAID order,
 * and records an OutboxEvent for asynchronous order confirmation email delivery.
 */
export async function generateTicketsForOrder(
  orderId,
  attendeesList = [],
  { db = prisma, outboxDispatchFn = dispatchOutboxEvent } = {}
) {
  if (!orderId || typeof orderId !== "string") {
    throw new NonRetryableJobError("Missing orderId in ticket.generate payload.", "INVALID_JOB_PAYLOAD");
  }

  const txResult = await db.$transaction(async (tx) => {
    // Raw SQL FOR UPDATE serializes concurrent ticket.generate workers/recovery jobs for the same order,
    // which Prisma ORM cannot express natively without risking duplicate ticket generation.
    // eslint-disable-next-line no-restricted-syntax -- Row-level FOR UPDATE lock cannot be expressed via Prisma ORM
    await tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId}::uuid FOR UPDATE`;

    const order = await tx.order.findUnique({
      where: { id: orderId },
      include: {
        user: { select: { id: true, name: true, email: true } },
        items: { include: { ticketType: true } },
        event: { include: { venue: true } },
        tickets: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] }
      }
    });

    if (!order) {
      throw new NonRetryableJobError(`Order ${orderId} not found.`, "ORDER_NOT_FOUND");
    }

    if (order.status !== "PAID") {
      logger.warn("Skipping ticket generation because order is not in PAID status", {
        orderId: order.id,
        status: order.status
      });
      return { tickets: order.tickets, newlyCreatedCount: 0, outboxEventId: null };
    }

    const expectedSlots = buildExpectedTicketSlots(order, attendeesList);
    const expectedTotal = expectedSlots.length;
    const existingTickets = order.tickets || [];

    const missingCount = Math.max(0, expectedTotal - existingTickets.length);
    const newlyCreated = [];

    if (missingCount > 0) {
      // Match already-created reserved seats first so partial recovery never duplicates a seat
      const remainingExisting = [...existingTickets];
      const missingSlots = [];

      for (const slot of expectedSlots) {
        if (slot.seatRow && slot.seatNumber) {
          const matchIdx = remainingExisting.findIndex(
            (t) =>
              t.seatRow === slot.seatRow &&
              t.seatNumber === slot.seatNumber &&
              (!slot.sectionName || !t.sectionName || t.sectionName === slot.sectionName)
          );
          if (matchIdx !== -1) {
            remainingExisting.splice(matchIdx, 1);
            continue;
          }
        }
        missingSlots.push(slot);
      }

      const slotsToCreate =
        missingSlots.length === missingCount
          ? missingSlots
          : expectedSlots.slice(existingTickets.length);

      for (const slot of slotsToCreate) {
        const ticketId = crypto.randomUUID();
        // The token is rebuilt later from these same values, so createdAt must equal issuedAt.
        const issuedAt = new Date();
        const { tokenHash } = generateSignedQrToken({
          ticketId,
          eventId: order.eventId,
          orderId: order.id,
          issuedAt
        });

        const ticket = await tx.ticket.create({
          data: {
            id: ticketId,
            orderId: order.id,
            attendeeName: slot.attendeeName,
            attendeeEmail: slot.attendeeEmail,
            qrTokenHash: tokenHash,
            createdAt: issuedAt,
            seatRow: slot.seatRow,
            seatNumber: slot.seatNumber,
            sectionName: slot.sectionName,
            status: "VALID"
          }
        });
        newlyCreated.push(ticket);
      }

      logger.info("Successfully generated tickets for order", {
        orderId: order.id,
        orderNumber: order.orderNumber,
        newlyCreatedCount: newlyCreated.length,
        totalTickets: existingTickets.length + newlyCreated.length,
        expectedTotal
      });
    } else {
      logger.info("All expected tickets already exist for order, preserving idempotently", {
        orderId: order.id,
        totalTickets: existingTickets.length
      });
    }

    let outboxEventId = null;
    if (expectedTotal > 0 && !order.confirmationEmailSentAt) {
      const existingOutbox = await tx.outboxEvent.findFirst({
        where: {
          aggregateType: "Order",
          aggregateId: order.id,
          queueName: "email.send",
          status: { in: ["PENDING", "PROCESSING"] }
        },
        select: { id: true }
      });

      if (!existingOutbox) {
        const outboxRecord = await recordOutboxEvent(tx, {
          aggregateType: "Order",
          aggregateId: order.id,
          queueName: "email.send",
          payload: {
            type: "ORDER_CONFIRMATION",
            orderId: order.id
          },
          jobOptions: {
            singletonKey: `order-confirm:${order.id}`,
            singletonSeconds: 300
          }
        });
        outboxEventId = outboxRecord.id;
      }
    }

    return {
      tickets: [...existingTickets, ...newlyCreated],
      newlyCreatedCount: newlyCreated.length,
      outboxEventId
    };
  });

  if (txResult.outboxEventId && typeof outboxDispatchFn === "function") {
    await outboxDispatchFn(txResult.outboxEventId).catch((err) => {
      logger.warn("Immediate outbox dispatch for order confirmation deferred to relay", {
        orderId,
        outboxEventId: txResult.outboxEventId,
        error: err.message
      });
    });
  }

  return txResult.tickets;
}

/**
 * Validates ownership and renders the standalone dynamic HTML ticket with embedded QR code.
 */
export async function getTicketHtmlView(ticketId, userId, userRole) {
  const ticket = await prisma.ticket.findUnique({
    where: { id: ticketId },
    include: {
      order: {
        include: {
          items: { include: { ticketType: true } },
          event: { include: { venue: true } }
        }
      }
    }
  });

  if (!ticket) {
    throw new AppError("NOT_FOUND", 404, "Ticket not found.");
  }

  // User ownership check
  if (userRole !== "ADMIN" && ticket.order.userId !== userId) {
    throw new AppError("FORBIDDEN", 403, "You do not own this ticket.");
  }

  const { event } = ticket.order;
  const item = ticket.order.items[0];

  // Rebuild the ticket's own signed QR token (the one the gate scanner accepts)
  const token = await getTicketQrToken(prisma, ticket, { orderId: ticket.order.id, eventId: event.id });

  const qrCodeDataUri = await renderQrCodeDataUri(token);

  const eventDateFormatted = new Intl.DateTimeFormat("en-AU", {
    dateStyle: "full",
    timeStyle: "short",
    timeZone: "Australia/Sydney"
  }).format(event.startsAt);

  const unitPriceAud = item?.unitPriceCents ? (item.unitPriceCents / 100).toFixed(2) : "0.00";

  return renderTicketHtml({
    ticketId: ticket.id,
    orderNumber: ticket.order.orderNumber,
    eventTitle: event.title,
    eventCategory: event.category,
    venueName: event.venue.name,
    venueAddress: `${event.venue.address}, ${event.venue.city} ${event.venue.state}`,
    eventDate: eventDateFormatted,
    ticketTypeName: item?.ticketType?.name || "General Admission",
    unitPriceAud,
    attendeeName: ticket.attendeeName,
    attendeeEmail: ticket.attendeeEmail,
    qrCodeDataUri,
    status: ticket.status
  });
}

export async function getTicketDetails(ticketId, userId, userRole) {
  const ticket = await prisma.ticket.findUnique({
    where: { id: ticketId },
    include: {
      order: {
        select: {
          id: true,
          orderNumber: true,
          userId: true,
          eventId: true,
          event: {
            select: {
              id: true,
              title: true,
              slug: true,
              startsAt: true,
              venue: { select: { name: true, city: true } }
            }
          }
        }
      }
    }
  });

  if (!ticket) {
    throw new AppError("NOT_FOUND", 404, "Ticket not found.");
  }

  if (userRole !== "ADMIN" && ticket.order.userId !== userId) {
    throw new AppError("FORBIDDEN", 403, "You do not have access to this ticket.");
  }

  return ticket;
}
