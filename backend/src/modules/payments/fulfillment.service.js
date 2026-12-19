import { prisma } from "../../lib/prisma.js";
import { recordOutboxEvent, dispatchOutboxEvent } from "../jobs/outbox.service.js";
import { deleteCached } from "../../lib/cache.js";
import { logger } from "../../lib/logger.js";
import { AppError } from "../../utils/errors.js";

class InventoryUnavailableForFulfillmentError extends Error {
  constructor(message) {
    super(message);
    this.name = "InventoryUnavailableForFulfillmentError";
  }
}

/**
 * Executes the atomic Order Fulfillment Saga once Stripe confirms payment.
 * Runs in a single Prisma transaction with row-level locking:
 * 1. Lock Order row (FOR UPDATE) & verify idempotency
 * 2. Lock InventoryHold(s) & validate/convert ACTIVE holds or atomically reacquire expired inventory
 * 3. Update TicketType.sold (and available if reacquired)
 * 4. Order status -> PAID
 * 5. Create Payment record & double-entry LedgerEntry rows
 * 6. Record OutboxEvent for ticket.generate
 *
 * If payment succeeded after hold expiry and inventory is sold out, routes to safe refund recovery
 * instead of overselling.
 */
export async function fulfillOrderAfterPayment(
  paymentIntent,
  { db = prisma, outboxDispatchFn = dispatchOutboxEvent } = {}
) {
  const { orderId, attendees: rawAttendees } = paymentIntent.metadata || {};

  if (!orderId) {
    logger.error("PaymentIntent metadata is missing orderId", { paymentIntentId: paymentIntent.id });
    throw new AppError("INVALID_METADATA", 400, "Missing orderId in payment metadata.");
  }

  let attendeesList = [];
  try {
    if (rawAttendees) {
      attendeesList = JSON.parse(rawAttendees);
    }
  } catch (err) {
    logger.warn("Could not parse attendees from payment metadata", { error: err.message });
  }

  let txOutcome;
  try {
    txOutcome = await db.$transaction(async (tx) => {
      // Raw SQL FOR UPDATE serializes webhook delivery, payment reconciliation, and duplicate calls.
      // eslint-disable-next-line no-restricted-syntax -- Row-level FOR UPDATE lock cannot be expressed via Prisma ORM
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId}::uuid FOR UPDATE`;

      const order = await tx.order.findUnique({
        where: { id: orderId },
        include: {
          hold: true,
          payment: true,
          items: { include: { ticketType: true } },
          event: { select: { id: true, organiserId: true, title: true, slug: true, status: true } }
        }
      });

      if (!order) {
        logger.error("Order not found during payment fulfillment", { orderId });
        throw new AppError("ORDER_NOT_FOUND", 404, `Order ${orderId} not found.`);
      }

      if (order.status === "PAID" || order.status === "REFUNDED" || order.status === "CANCELLED" || order.payment) {
        logger.info("Order already fulfilled or terminated, skipping duplicate fulfillment", {
          orderId,
          status: order.status
        });
        return { order, alreadyProcessed: true, outboxEventId: null };
      }

      if (order.event.status === "CANCELLED") {
        throw new InventoryUnavailableForFulfillmentError("Event was cancelled before payment fulfillment completed.");
      }

      // Lock all holds in the booking in deterministic order to preserve deadlock-free ordering (holds -> ticket_types)
      let holds = [];
      if (order.holdId) {
        const primaryHold = await tx.inventoryHold.findUnique({
          where: { id: order.holdId },
          select: { id: true, groupId: true }
        });

        if (primaryHold?.groupId) {
          // eslint-disable-next-line no-restricted-syntax -- Row-level FOR UPDATE lock cannot be expressed via Prisma ORM
          await tx.$queryRaw`SELECT id FROM inventory_holds WHERE group_id = ${primaryHold.groupId}::uuid ORDER BY id ASC FOR UPDATE`;
          holds = await tx.inventoryHold.findMany({
            where: { groupId: primaryHold.groupId },
            orderBy: { id: "asc" }
          });
        } else if (primaryHold) {
          // eslint-disable-next-line no-restricted-syntax -- Row-level FOR UPDATE lock cannot be expressed via Prisma ORM
          await tx.$queryRaw`SELECT id FROM inventory_holds WHERE id = ${primaryHold.id}::uuid FOR UPDATE`;
          const single = await tx.inventoryHold.findUnique({ where: { id: primaryHold.id } });
          if (single) holds = [single];
        }
      }

      const holdByTicketType = new Map();
      for (const h of holds) {
        holdByTicketType.set(h.ticketTypeId, h);
      }

      // Verify & secure inventory per order item
      for (const item of order.items) {
        const linkedHold = holdByTicketType.get(item.ticketTypeId);

        if (linkedHold && linkedHold.status === "ACTIVE") {
          const converted = await tx.inventoryHold.updateMany({
            where: { id: linkedHold.id, status: "ACTIVE" },
            data: { status: "CONVERTED" }
          });

          if (converted.count !== 1) {
            throw new InventoryUnavailableForFulfillmentError(`Hold ${linkedHold.id} changed state concurrently.`);
          }

          // Inventory was already reserved (available decremented) on hold creation
          await tx.ticketType.update({
            where: { id: item.ticketTypeId },
            data: { sold: { increment: item.quantity } }
          });
        } else if (linkedHold && linkedHold.status === "CONVERTED") {
          // Hold already converted for this order
          await tx.ticketType.update({
            where: { id: item.ticketTypeId },
            data: { sold: { increment: item.quantity } }
          });
        } else {
          // Hold already EXPIRED or RELEASED (or missing): never mutate EXPIRED -> CONVERTED;
          // atomically reacquire capacity from TicketType.available instead.
          const reacquire = await tx.ticketType.updateMany({
            where: {
              id: item.ticketTypeId,
              available: { gte: item.quantity }
            },
            data: {
              available: { decrement: item.quantity },
              sold: { increment: item.quantity }
            }
          });

          if (reacquire.count === 0) {
            throw new InventoryUnavailableForFulfillmentError(
              `Insufficient remaining inventory for ticket type ${item.ticketTypeId} after hold expiry.`
            );
          }

          logger.warn("Reacquired inventory after hold expiry for late-arriving Stripe payment", {
            orderId: order.id,
            ticketTypeId: item.ticketTypeId,
            quantity: item.quantity,
            previousHoldStatus: linkedHold?.status || "NONE"
          });
        }
      }

      const stripeFeeCents =
        paymentIntent.charges?.data?.[0]?.balance_transaction?.fee ||
        Math.round(order.totalCents * 0.017 + 30);
      const netCents = order.totalCents - stripeFeeCents;
      const cardCountry = paymentIntent.charges?.data?.[0]?.payment_method_details?.card?.country || "AU";

      const paidOrder = await tx.order.update({
        where: { id: order.id },
        data: {
          status: "PAID",
          stripePaymentIntentId: paymentIntent.id
        }
      });

      await tx.payment.create({
        data: {
          orderId: order.id,
          stripePaymentIntentId: paymentIntent.id,
          amountCents: paymentIntent.amount ?? order.totalCents,
          stripeFeeCents,
          netCents,
          cardCountry,
          status: "SUCCEEDED"
        }
      });

      await tx.ledgerEntry.create({
        data: {
          organiserId: order.event.organiserId,
          eventId: order.eventId,
          orderId: order.id,
          type: "SALE",
          amountCents: order.ticketTotalCents
        }
      });

      if (order.buyerFeeCents > 0) {
        await tx.ledgerEntry.create({
          data: {
            organiserId: order.event.organiserId,
            eventId: order.eventId,
            orderId: order.id,
            type: "BUYER_FEE",
            amountCents: order.buyerFeeCents
          }
        });
      }

      await tx.ledgerEntry.create({
        data: {
          organiserId: order.event.organiserId,
          eventId: order.eventId,
          orderId: order.id,
          type: "STRIPE_FEE",
          amountCents: -stripeFeeCents
        }
      });

      const outboxRecord = await recordOutboxEvent(tx, {
        aggregateType: "Order",
        aggregateId: order.id,
        queueName: "ticket.generate",
        payload: {
          orderId: order.id,
          attendees: attendeesList
        },
        jobOptions: {
          singletonKey: order.id
        }
      });

      if (order.event?.slug) {
        deleteCached(`availability:${order.event.slug}`);
      }

      return {
        order: paidOrder,
        alreadyProcessed: false,
        outboxEventId: outboxRecord.id
      };
    });
  } catch (err) {
    if (err instanceof InventoryUnavailableForFulfillmentError) {
      logger.error("Stripe payment succeeded but inventory could not be secured; routing order to refund recovery", {
        orderId,
        paymentIntentId: paymentIntent.id,
        reason: err.message
      });

      const recoveryOutcome = await db.$transaction(async (tx) => {
        // eslint-disable-next-line no-restricted-syntax -- Row-level FOR UPDATE lock cannot be expressed via Prisma ORM
        await tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId}::uuid FOR UPDATE`;

        const order = await tx.order.findUnique({
          where: { id: orderId },
          include: { payment: true, refund: true }
        });

        if (!order || order.status === "PAID" || order.status === "REFUNDED" || order.status === "CANCELLED") {
          return { order, outboxEventId: null };
        }

        const paidAmountCents = paymentIntent.amount ?? order.totalCents;
        const stripeFeeCents = Math.round(paidAmountCents * 0.017 + 30);

        const updatedOrder = await tx.order.update({
          where: { id: order.id },
          data: {
            status: "CANCELLED",
            refundRecoveryRequired: true,
            stripePaymentIntentId: paymentIntent.id
          }
        });

        const paymentRecord =
          order.payment ||
          (await tx.payment.create({
            data: {
              orderId: order.id,
              stripePaymentIntentId: paymentIntent.id,
              amountCents: paidAmountCents,
              stripeFeeCents,
              netCents: paidAmountCents - stripeFeeCents,
              status: "SUCCEEDED"
            }
          }));

        if (!order.refund) {
          await tx.refund.create({
            data: {
              orderId: order.id,
              paymentId: paymentRecord.id,
              amountCents: paidAmountCents,
              status: "PENDING",
              reason: "Auto-refund required: inventory unavailable after hold expiration"
            }
          });
        }

        await tx.auditLog.create({
          data: {
            actorId: null,
            action: "PAYMENT_REFUND_REQUIRED_NO_INVENTORY",
            entity: "Order",
            entityId: order.id,
            after: {
              orderNumber: order.orderNumber,
              paymentIntentId: paymentIntent.id,
              paidAmountCents,
              reason: err.message
            }
          }
        });

        const outboxRecord = await recordOutboxEvent(tx, {
          aggregateType: "Order",
          aggregateId: order.id,
          queueName: "order.refund",
          payload: {
            orderId: order.id,
            eventId: order.eventId,
            cancelReason: "Inventory sold out before payment settled",
            adminUserId: null,
            fullRefund: true
          },
          jobOptions: {
            singletonKey: order.id
          }
        });

        return { order: updatedOrder, outboxEventId: outboxRecord.id };
      });

      if (recoveryOutcome.outboxEventId && typeof outboxDispatchFn === "function") {
        await outboxDispatchFn(recoveryOutcome.outboxEventId).catch((dispatchErr) => {
          logger.warn("Immediate dispatch of refund recovery outbox deferred to relay", {
            orderId,
            outboxEventId: recoveryOutcome.outboxEventId,
            error: dispatchErr.message
          });
        });
      }

      return recoveryOutcome.order;
    }

    throw err;
  }

  if (txOutcome.alreadyProcessed) {
    return txOutcome.order;
  }

  logger.info("Order fulfillment transaction committed successfully", {
    orderId: txOutcome.order.id,
    orderNumber: txOutcome.order.orderNumber,
    totalCents: txOutcome.order.totalCents
  });

  if (txOutcome.outboxEventId && typeof outboxDispatchFn === "function") {
    await outboxDispatchFn(txOutcome.outboxEventId).catch((err) => {
      logger.warn("Immediate dispatch of ticket.generate outbox deferred to relay", {
        orderId: txOutcome.order.id,
        outboxEventId: txOutcome.outboxEventId,
        error: err.message
      });
    });
  }

  return txOutcome.order;
}

export async function handleFailedPayment(paymentIntent) {
  const { orderId } = paymentIntent.metadata || {};
  if (!orderId) return;

  await prisma.$transaction(async (tx) => {
    const order = await tx.order.findUnique({
      where: { id: orderId }
    });

    if (order && order.status === "PENDING") {
      await tx.order.update({
        where: { id: orderId },
        data: { status: "FAILED" }
      });

      if (order.holdId) {
        // Release every hold in the booking back to stock
        const primaryHold = await tx.inventoryHold.findUnique({
          where: { id: order.holdId }
        });
        const holds = primaryHold?.groupId
          ? await tx.inventoryHold.findMany({ where: { groupId: primaryHold.groupId } })
          : primaryHold
            ? [primaryHold]
            : [];
        for (const hold of holds) {
          if (hold.status !== "ACTIVE") continue;
          const released = await tx.inventoryHold.updateMany({
            where: { id: hold.id, status: "ACTIVE" },
            data: { status: "RELEASED" }
          });
          if (released.count === 1) {
            await tx.ticketType.update({
              where: { id: hold.ticketTypeId },
              data: { available: { increment: hold.quantity } }
            });
          }
        }
      }
    }
  });

  logger.info("Handled payment failure for order", { orderId });
}

export async function handleExternalRefund(charge) {
  const paymentIntentId = charge.payment_intent;
  if (!paymentIntentId) {
    logger.warn("Charge object missing payment_intent in charge.refunded event", { chargeId: charge.id });
    return;
  }

  const payment = await prisma.payment.findUnique({
    where: { stripePaymentIntentId: paymentIntentId },
    include: {
      order: {
        include: {
          event: {
            select: {
              id: true,
              organiserId: true
            }
          }
        }
      }
    }
  });

  if (!payment || !payment.order) {
    logger.warn("Payment or order not found for refunded charge", { paymentIntentId });
    return;
  }

  const order = payment.order;
  const stripeRefund = charge.refunds?.data?.[0];
  const refundAmountCents = stripeRefund?.amount || charge.amount_refunded || order.ticketTotalCents;
  const stripeRefundId = stripeRefund?.id || `re_${Date.now()}`;

  // If order and payment are already REFUNDED (e.g. from in-app admin cancellation), skip redundant operations
  if (order.status === "REFUNDED" && payment.status === "REFUNDED") {
    logger.info("Order and payment already marked REFUNDED, skipping duplicate handling", { orderId: order.id });
    return;
  }

  await prisma.$transaction(async (tx) => {
    // 1. Mark Order as REFUNDED
    await tx.order.update({
      where: { id: order.id },
      data: { status: "REFUNDED" }
    });

    // 2. Mark Payment as REFUNDED
    await tx.payment.update({
      where: { id: payment.id },
      data: { status: "REFUNDED" }
    });

    // 3. Void tickets
    await tx.ticket.updateMany({
      where: { orderId: order.id },
      data: { status: "CANCELLED" }
    });

    // 4. Upsert Refund record
    await tx.refund.upsert({
      where: { orderId: order.id },
      create: {
        orderId: order.id,
        paymentId: payment.id,
        stripeRefundId,
        amountCents: refundAmountCents,
        status: "SUCCEEDED",
        reason: stripeRefund?.reason || "Refunded via Stripe dashboard"
      },
      update: {
        stripeRefundId,
        amountCents: refundAmountCents,
        status: "SUCCEEDED",
        reason: stripeRefund?.reason || "Refunded via Stripe dashboard"
      }
    });

    // 5. Ensure at most ONE REFUND ledger entry is ever created for this order
    const existingLedger = await tx.ledgerEntry.findFirst({
      where: {
        orderId: order.id,
        type: "REFUND"
      }
    });

    if (!existingLedger) {
      try {
        await tx.ledgerEntry.create({
          data: {
            organiserId: order.event.organiserId,
            eventId: order.eventId,
            orderId: order.id,
            type: "REFUND",
            amountCents: -order.ticketTotalCents,
            description: `Stripe external refund for order ${order.orderNumber}`
          }
        });
      } catch (ledgerErr) {
        // If unique index idx_ledger_entries_unique_refund_order caught a concurrent insert, suppress duplicate
        if (ledgerErr.code === "P2002" || ledgerErr.message?.includes("idx_ledger_entries_unique_refund_order")) {
          logger.info("REFUND ledger entry already exists from concurrent execution, skipped duplicate insert", { orderId: order.id });
        } else {
          throw ledgerErr;
        }
      }
    }
  });

  logger.info("Successfully processed external charge.refunded event", {
    orderId: order.id,
    paymentIntentId,
    amountCents: refundAmountCents
  });
}

export async function handleDisputeCreated(dispute) {
  const paymentIntentId = dispute.payment_intent;
  let payment = null;

  if (paymentIntentId) {
    payment = await prisma.payment.findUnique({
      where: { stripePaymentIntentId: paymentIntentId },
      include: { order: true }
    });
  }

  if (!payment) {
    logger.warn("Payment not found for charge dispute", { disputeId: dispute.id, paymentIntentId });
    return;
  }

  const order = payment.order;

  await prisma.$transaction([
    prisma.payment.update({
      where: { id: payment.id },
      data: { status: "DISPUTED" }
    }),
    prisma.ticket.updateMany({
      where: { orderId: order.id },
      data: { status: "CANCELLED" }
    })
  ]);

  logger.warn("Recorded dispute for payment and revoked attendee tickets", {
    orderId: order.id,
    paymentIntentId,
    disputeId: dispute.id
  });
}

