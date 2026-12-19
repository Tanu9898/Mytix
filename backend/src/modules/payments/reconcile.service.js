import { prisma } from "../../lib/prisma.js";
import { getPaymentProvider } from "../../providers/payment/index.js";
import { fulfillOrderAfterPayment } from "./fulfillment.service.js";
import { releaseHoldIfActive, findHoldGroup } from "../holds/hold.service.js";
import { recordOutboxEvent, dispatchOutboxEvent } from "../jobs/outbox.service.js";
import { logger } from "../../lib/logger.js";

const TERMINAL_UNPAID_STRIPE_STATUSES = new Set(["canceled", "requires_payment_method"]);
const IN_FLIGHT_STRIPE_STATUSES = new Set(["processing", "requires_action", "requires_capture", "requires_confirmation"]);

/**
 * Reconciles stuck PENDING orders (> 30 minutes) against authoritative Stripe PaymentIntent status,
 * ensuring failed Stripe API calls or in-flight payments are never prematurely expired.
 */
export async function reconcileStuckOrders({
  db = prisma,
  paymentProvider = getPaymentProvider(),
  fulfillFn = fulfillOrderAfterPayment,
  releaseHoldFn = releaseHoldIfActive
} = {}) {
  const now = new Date();
  const thirtyMinutesAgo = new Date(now.getTime() - 30 * 60 * 1000);

  const stuckOrders = await db.order.findMany({
    where: {
      status: "PENDING",
      createdAt: { lt: thirtyMinutesAgo }
    },
    include: {
      hold: true,
      payment: true
    },
    orderBy: { createdAt: "asc" },
    take: 50
  });

  if (stuckOrders.length === 0) {
    return { checked: 0, reconciled: 0, expired: 0, deferred: 0 };
  }

  logger.info("Starting payment reconciliation scan for stuck orders", { count: stuckOrders.length });

  let reconciledCount = 0;
  let expiredCount = 0;
  let deferredCount = 0;

  for (const order of stuckOrders) {
    try {
      const paymentIntentId = order.stripePaymentIntentId || order.payment?.stripePaymentIntentId;
      const holdExpired = !order.hold || order.hold.status !== "ACTIVE" || order.hold.expiresAt < now;

      if (paymentIntentId && !paymentIntentId.startsWith("pi_demo_")) {
        let intent;
        try {
          intent = await paymentProvider.retrievePaymentIntent(paymentIntentId);
        } catch (stripeErr) {
          // NEVER treat a Stripe API timeout or network error as an unpaid/expired order
          logger.warn("Stripe lookup failed during order reconciliation, deferring order", {
            orderId: order.id,
            paymentIntentId,
            error: stripeErr.message
          });
          deferredCount++;
          continue;
        }

        if (!intent || !intent.status) {
          logger.warn("Stripe returned empty or statusless PaymentIntent, deferring order", {
            orderId: order.id,
            paymentIntentId
          });
          deferredCount++;
          continue;
        }

        if (intent.status === "succeeded") {
          await fulfillFn(intent);
          reconciledCount++;
          continue;
        }

        if (IN_FLIGHT_STRIPE_STATUSES.has(intent.status)) {
          logger.info("Stripe PaymentIntent still in progress, keeping order PENDING", {
            orderId: order.id,
            paymentIntentId,
            stripeStatus: intent.status
          });
          deferredCount++;
          continue;
        }

        if (TERMINAL_UNPAID_STRIPE_STATUSES.has(intent.status)) {
          if (!holdExpired) {
            deferredCount++;
            continue;
          }

          const updated = await db.order.updateMany({
            where: { id: order.id, status: "PENDING" },
            data: { status: "EXPIRED" }
          });

          if (updated.count === 1) {
            if (order.hold) {
              const group = await findHoldGroup(db, order.hold);
              for (const h of group) {
                await releaseHoldFn(h.id, "EXPIRED");
              }
            }
            expiredCount++;
          }
          continue;
        }

        logger.warn("Unknown Stripe PaymentIntent status during reconciliation, deferring order", {
          orderId: order.id,
          paymentIntentId,
          stripeStatus: intent.status
        });
        deferredCount++;
        continue;
      }

      // Order has no Stripe PaymentIntent (abandoned before PaymentIntent creation)
      if (holdExpired) {
        const updated = await db.order.updateMany({
          where: { id: order.id, status: "PENDING" },
          data: { status: "EXPIRED" }
        });
        if (updated.count === 1) {
          if (order.hold) {
            const group = await findHoldGroup(db, order.hold);
            for (const h of group) {
              await releaseHoldFn(h.id, "EXPIRED");
            }
          }
          expiredCount++;
        }
      } else {
        deferredCount++;
      }
    } catch (err) {
      logger.error("Failed to reconcile individual order", {
        orderId: order.id,
        error: err.message
      });
      deferredCount++;
    }
  }

  logger.info("Completed payment reconciliation cycle", {
    checked: stuckOrders.length,
    reconciled: reconciledCount,
    expired: expiredCount,
    deferred: deferredCount
  });

  return {
    checked: stuckOrders.length,
    reconciled: reconciledCount,
    expired: expiredCount,
    deferred: deferredCount
  };
}

/**
 * Recovers PAID orders left with missing tickets or unsent confirmation emails
 * (e.g., if ticket.generate or email.send failed or was interrupted).
 */
export async function recoverIncompletePaidOrders({
  db = prisma,
  outboxDispatchFn = dispatchOutboxEvent
} = {}) {
  const now = new Date();
  const twoMinutesAgo = new Date(now.getTime() - 2 * 60 * 1000);
  const fourteenDaysAgo = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000);

  const candidateOrders = await db.order.findMany({
    where: {
      status: "PAID",
      createdAt: {
        lt: twoMinutesAgo,
        gt: fourteenDaysAgo
      }
    },
    include: {
      items: { select: { quantity: true } },
      tickets: { select: { id: true } }
    },
    orderBy: { createdAt: "asc" },
    take: 50
  });

  let recoveredTicketsCount = 0;
  let recoveredEmailsCount = 0;
  const createdOutboxIds = [];

  for (const order of candidateOrders) {
    const expectedTotal = order.items.reduce((sum, item) => sum + item.quantity, 0);
    const actualTotal = order.tickets.length;

    if (expectedTotal > 0 && actualTotal < expectedTotal) {
      const existingOutbox = await db.outboxEvent.findFirst({
        where: {
          aggregateType: "Order",
          aggregateId: order.id,
          queueName: "ticket.generate",
          status: { in: ["PENDING", "PROCESSING"] }
        },
        select: { id: true }
      });

      if (!existingOutbox) {
        const outbox = await recordOutboxEvent(db, {
          aggregateType: "Order",
          aggregateId: order.id,
          queueName: "ticket.generate",
          payload: { orderId: order.id, attendees: [] },
          jobOptions: { singletonKey: order.id }
        });
        createdOutboxIds.push(outbox.id);
        recoveredTicketsCount++;
      }
      continue;
    }

    if (expectedTotal > 0 && actualTotal >= expectedTotal && !order.confirmationEmailSentAt) {
      const existingOutbox = await db.outboxEvent.findFirst({
        where: {
          aggregateType: "Order",
          aggregateId: order.id,
          queueName: "email.send",
          status: { in: ["PENDING", "PROCESSING"] }
        },
        select: { id: true }
      });

      if (!existingOutbox) {
        const outbox = await recordOutboxEvent(db, {
          aggregateType: "Order",
          aggregateId: order.id,
          queueName: "email.send",
          payload: { type: "ORDER_CONFIRMATION", orderId: order.id },
          jobOptions: { singletonKey: `order-confirm:${order.id}`, singletonSeconds: 300 }
        });
        createdOutboxIds.push(outbox.id);
        recoveredEmailsCount++;
      }
    }
  }

  for (const outboxId of createdOutboxIds) {
    await outboxDispatchFn(outboxId).catch((err) => {
      logger.warn("Recovery outbox dispatch deferred to relay", { outboxId, error: err.message });
    });
  }

  if (recoveredTicketsCount > 0 || recoveredEmailsCount > 0) {
    logger.info("Enqueued recovery jobs for incomplete PAID orders", {
      recoveredTicketsCount,
      recoveredEmailsCount
    });
  }

  return { recoveredTicketsCount, recoveredEmailsCount };
}
