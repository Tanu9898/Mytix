import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../utils/errors.js";
import { logger } from "../../lib/logger.js";
import { pgboss } from "../../lib/pgboss.js";
import { getPaymentProvider } from "../../providers/payment/index.js";
import { recordOutboxEvent, dispatchOutboxEvent } from "../jobs/outbox.service.js";

/**
 * Processes a refund for a single order with strict idempotency, row-level locking,
 * fresh state queries, Stripe reconciliation, and durable cancellation email queueing.
 */
export async function processSingleOrderRefund({
  orderId,
  event,
  cancelReason,
  paymentProvider,
  fullRefund = false,
  db = prisma,
  outboxDispatchFn = dispatchOutboxEvent
}) {
  const freshOrder = await db.order.findUnique({
    where: { id: orderId },
    include: {
      payment: true,
      refund: true,
      user: {
        select: {
          id: true,
          email: true,
          name: true
        }
      }
    }
  });

  if (!freshOrder) {
    logger.warn("Order not found during refund processing", { orderId });
    return { status: "SKIPPED_NOT_FOUND", amountCents: 0, retainedFeeCents: 0 };
  }

  const existingRefund = freshOrder.refund;

  if (freshOrder.status === "REFUNDED" || (existingRefund && existingRefund.status === "SUCCEEDED")) {
    logger.info("Order is already marked REFUNDED or has succeeded refund, skipping", { orderId: freshOrder.id });
    return { status: "SKIPPED_ALREADY_REFUNDED", amountCents: 0, retainedFeeCents: 0 };
  }

  // Refund full amount when order never secured tickets (refundRecoveryRequired), otherwise retain buyerFeeCents
  const isFullRefund = fullRefund || freshOrder.refundRecoveryRequired;
  const targetRefundCents = isFullRefund
    ? (freshOrder.payment?.amountCents ?? freshOrder.totalCents)
    : freshOrder.ticketTotalCents;
  const previousRefundAmount = existingRefund && existingRefund.status === "SUCCEEDED" ? existingRefund.amountCents : 0;
  const remainingRefundableAmount = targetRefundCents - previousRefundAmount;
  const retainedFeeCents = isFullRefund ? 0 : (freshOrder.buyerFeeCents || 0);

  if (remainingRefundableAmount <= 0) {
    logger.info("Order has no remaining refundable balance, skipping", { orderId: freshOrder.id });
    return { status: "SKIPPED_ZERO_BALANCE", amountCents: 0, retainedFeeCents: 0 };
  }

  const refundAmountCents = remainingRefundableAmount;
  const paymentIntentId = freshOrder.payment?.stripePaymentIntentId || freshOrder.stripePaymentIntentId;

  // Atomic database claim: raw SQL FOR UPDATE on parent Order row (which Prisma ORM cannot express)
  // serializes concurrent workers even when no Refund row exists yet or when reclaiming FAILED/expired PENDING locks.
  const CLAIM_TIMEOUT_MS = 2 * 60 * 1000;
  let acquiredClaim = false;

  if (freshOrder.payment) {
    try {
      acquiredClaim = await db.$transaction(async (tx) => {
        // eslint-disable-next-line no-restricted-syntax -- Row-level FOR UPDATE lock cannot be expressed via Prisma ORM
        await tx.$queryRaw`SELECT id FROM orders WHERE id = ${freshOrder.id}::uuid FOR UPDATE`;

        const latestOrder = await tx.order.findUnique({
          where: { id: freshOrder.id },
          select: { status: true }
        });
        if (!latestOrder || latestOrder.status === "REFUNDED") {
          return false;
        }

        const currentRefund = await tx.refund.findUnique({
          where: { orderId: freshOrder.id }
        });

        if (currentRefund) {
          if (currentRefund.status === "SUCCEEDED") {
            return false;
          }

          if (currentRefund.status === "PENDING") {
            const timeSinceUpdate = Date.now() - new Date(currentRefund.updatedAt).getTime();
            const isInitialRecoveryClaim =
              isFullRefund &&
              currentRefund.reason?.startsWith("Auto-refund required:") &&
              !currentRefund.stripeRefundId;

            if (!isInitialRecoveryClaim && timeSinceUpdate < CLAIM_TIMEOUT_MS) {
              logger.info("Order refund is currently locked and being processed by another worker", {
                orderId: freshOrder.id,
                timeSinceUpdateMs: timeSinceUpdate
              });
              return false;
            }
            logger.info("Order refund PENDING lease acquired/reclaimed for reconciliation", {
              orderId: freshOrder.id,
              timeSinceUpdateMs: timeSinceUpdate
            });
          }

          await tx.refund.update({
            where: { id: currentRefund.id },
            data: {
              status: "PENDING",
              amountCents: refundAmountCents,
              reason: `Claimed for cancellation refund: ${cancelReason}`.slice(0, 255),
              updatedAt: new Date()
            }
          });
          return true;
        }

        await tx.refund.create({
          data: {
            orderId: freshOrder.id,
            paymentId: freshOrder.payment.id,
            amountCents: refundAmountCents,
            status: "PENDING",
            reason: `Claimed for cancellation refund: ${cancelReason}`.slice(0, 255)
          }
        });
        return true;
      });
    } catch (claimErr) {
      logger.warn("Failed to acquire atomic refund claim, concurrent process won race", {
        orderId: freshOrder.id,
        error: claimErr.message
      });
      acquiredClaim = false;
    }
  } else {
    acquiredClaim = true;
  }

  if (!acquiredClaim) {
    logger.info("Skipping order refund processing as claim was not acquired", { orderId: freshOrder.id });
    return { status: "SKIPPED_LOCKED_OR_RESOLVED", amountCents: 0, retainedFeeCents: 0 };
  }

  const idempotencyKey = `refund_event_${event.id}_order_${freshOrder.id}`;
  let stripeRefundId = null;
  let isAmbiguousTimeout = false;
  let failureErrorMessage = null;

  // Reconcile against Stripe first so retries after ambiguous timeouts never create a second refund
  if (paymentIntentId && !paymentIntentId.startsWith("pi_demo_")) {
    try {
      if (typeof paymentProvider.getPaymentRefunds === "function") {
        const stripeRefunds = await paymentProvider.getPaymentRefunds(paymentIntentId);
        const matchedRefund = stripeRefunds.find(
          (r) => r.status === "succeeded" && Number(r.amount) === Number(refundAmountCents)
        );
        if (matchedRefund) {
          logger.info("Reconciliation matched verified existing Stripe refund for order", {
            orderId: freshOrder.id,
            stripeRefundId: matchedRefund.id,
            amount: matchedRefund.amount
          });
          stripeRefundId = matchedRefund.id;
        }
      }
    } catch (reconcileErr) {
      logger.warn("Reconciliation lookup encountered error, proceeding with deterministic idempotency key", {
        orderId: freshOrder.id,
        error: reconcileErr.message
      });
    }
  }

  if (!stripeRefundId) {
    if (paymentIntentId) {
      const isDemoIntent = paymentIntentId.startsWith("pi_demo_");
      try {
        const refundResult = await paymentProvider.createRefund({
          paymentIntentId,
          amountCents: refundAmountCents,
          reason: "requested_by_customer",
          idempotencyKey
        });
        stripeRefundId = refundResult?.id || null;
      } catch (err) {
        failureErrorMessage = err.message || "Payment provider refund call failed";
        const original = err.originalError || err;
        const errType = original.type || err.type;
        const errCode = original.code || err.code;

        const isDefinitiveFailure =
          errType === "StripeCardError" ||
          errType === "StripeInvalidRequestError" ||
          errType === "StripeIdempotencyError" ||
          errCode === "card_error" ||
          errCode === "resource_missing";

        const isNetworkOrTimeout =
          !isDefinitiveFailure &&
          (errCode === "ETIMEDOUT" ||
            errCode === "ECONNRESET" ||
            errCode === "ENOTFOUND" ||
            errCode === "ECONNREFUSED" ||
            err.name === "TimeoutError" ||
            errType === "StripeConnectionError" ||
            errType === "StripeTimeoutError" ||
            errType === "StripeAPIError" ||
            err.statusCode === 408 ||
            err.statusCode === 429 ||
            err.message?.toLowerCase().includes("timeout") ||
            err.message?.toLowerCase().includes("econnreset") ||
            err.message?.toLowerCase().includes("connection"));

        if (isNetworkOrTimeout) {
          isAmbiguousTimeout = true;
          logger.warn("Ambiguous network or provider error during Stripe refund execution", {
            orderId: freshOrder.id,
            paymentIntentId,
            error: err.message,
            type: errType
          });
        } else if (
          isDemoIntent ||
          err.code === "PAYMENT_GATEWAY_NOT_CONFIGURED" ||
          err.message?.includes("PAYMENT_GATEWAY_NOT_CONFIGURED")
        ) {
          stripeRefundId = `re_demo_${Date.now()}_${freshOrder.id.slice(0, 8)}`;
        } else {
          logger.error("Payment provider definitively rejected refund for order", {
            orderId: freshOrder.id,
            paymentIntentId,
            error: err.message,
            type: err.type
          });
        }
      }
    } else {
      stripeRefundId = `re_manual_${Date.now()}_${freshOrder.id.slice(0, 8)}`;
    }
  }

  if (stripeRefundId) {
    try {
      let emailOutboxId = null;

      await db.$transaction(async (tx) => {
        await tx.order.update({
          where: { id: freshOrder.id },
          data: {
            status: "REFUNDED",
            refundRecoveryRequired: false
          }
        });

        if (freshOrder.payment) {
          await tx.payment.update({
            where: { id: freshOrder.payment.id },
            data: { status: "REFUNDED" }
          });
        }

        await tx.ticket.updateMany({
          where: { orderId: freshOrder.id },
          data: { status: "CANCELLED" }
        });

        if (freshOrder.payment) {
          await tx.refund.upsert({
            where: { orderId: freshOrder.id },
            create: {
              orderId: freshOrder.id,
              paymentId: freshOrder.payment.id,
              stripeRefundId,
              amountCents: refundAmountCents,
              status: "SUCCEEDED",
              reason: cancelReason
            },
            update: {
              stripeRefundId,
              amountCents: refundAmountCents,
              status: "SUCCEEDED",
              reason: cancelReason
            }
          });
        }

        // Only debit organiser ledger if a SALE ledger entry was originally booked for this order
        const hasSaleLedger = await tx.ledgerEntry.findFirst({
          where: { orderId: freshOrder.id, type: "SALE" },
          select: { id: true }
        });

        if (hasSaleLedger) {
          const existingLedger = await tx.ledgerEntry.findFirst({
            where: { orderId: freshOrder.id, type: "REFUND" }
          });

          if (!existingLedger) {
            try {
              await tx.ledgerEntry.create({
                data: {
                  organiserId: event.organiserId,
                  eventId: event.id,
                  orderId: freshOrder.id,
                  type: "REFUND",
                  amountCents: -refundAmountCents,
                  description: `Event cancellation ticket refund for order ${freshOrder.orderNumber}`
                }
              });
            } catch (ledgerErr) {
              if (
                ledgerErr.code === "P2002" ||
                ledgerErr.message?.includes("idx_ledger_entries_unique_refund_order")
              ) {
                logger.info("REFUND ledger entry already exists from concurrent insert, skipping", {
                  orderId: freshOrder.id
                });
              } else {
                throw ledgerErr;
              }
            }
          }
        }

        if (freshOrder.user?.email) {
          const refundAud = (refundAmountCents / 100).toFixed(2);
          const outboxRecord = await recordOutboxEvent(tx, {
            aggregateType: "Order",
            aggregateId: freshOrder.id,
            queueName: "email.send",
            payload: {
              type: "EVENT_CANCELLATION",
              recipientEmail: freshOrder.user.email,
              recipientName: freshOrder.user.name || "Valued Customer",
              orderNumber: freshOrder.orderNumber,
              eventTitle: event.title,
              cancellationReason: cancelReason,
              refundAmountAud: refundAud,
              currency: freshOrder.currency || "AUD"
            },
            jobOptions: {
              singletonKey: `event-cancel-email:${freshOrder.id}`,
              singletonSeconds: 300
            }
          });
          emailOutboxId = outboxRecord.id;
        }
      });

      if (emailOutboxId && typeof outboxDispatchFn === "function") {
        await outboxDispatchFn(emailOutboxId).catch((emailErr) => {
          logger.warn("Cancellation email outbox dispatch deferred to relay", {
            orderId: freshOrder.id,
            outboxId: emailOutboxId,
            error: emailErr.message
          });
        });
      }

      return { status: "SUCCEEDED", amountCents: refundAmountCents, retainedFeeCents };
    } catch (dbErr) {
      logger.error("Database transaction failed for succeeded Stripe refund", {
        orderId: freshOrder.id,
        stripeRefundId,
        error: dbErr.message
      });
      return { status: "FAILED_DB", amountCents: 0, retainedFeeCents: 0 };
    }
  } else {
    try {
      if (freshOrder.payment) {
        const refundStatus = isAmbiguousTimeout ? "PENDING" : "FAILED";
        const reasonText = (
          isAmbiguousTimeout
            ? "Network timeout/ambiguous error during refund submission - pending reconciliation"
            : failureErrorMessage || "Payment provider definitively rejected refund"
        ).slice(0, 255);

        await db.refund.upsert({
          where: { orderId: freshOrder.id },
          create: {
            orderId: freshOrder.id,
            paymentId: freshOrder.payment.id,
            stripeRefundId: null,
            amountCents: refundAmountCents,
            status: refundStatus,
            reason: reasonText
          },
          update: {
            stripeRefundId: null,
            amountCents: refundAmountCents,
            status: refundStatus,
            reason: reasonText
          }
        });
      }
    } catch (persistErr) {
      logger.error("Failed to persist refund failure details to database", {
        orderId: freshOrder.id,
        error: persistErr.message
      });
    }

    return { status: isAmbiguousTimeout ? "TIMEOUT" : "FAILED", amountCents: 0, retainedFeeCents: 0 };
  }
}

export async function executeEventRefundBatch(eventId, cancelReason, adminUserId, orderIds, event, { fullRefund = true } = {}) {
  const paymentProvider = getPaymentProvider();
  let refundedCount = 0;
  let failedCount = 0;
  let timeoutCount = 0;
  let totalRefundedCents = 0;
  let totalRetainedFeesCents = 0;

  for (const orderId of orderIds) {
    try {
      const outcome = await processSingleOrderRefund({
        orderId,
        event,
        cancelReason,
        paymentProvider,
        fullRefund
      });

      if (outcome.status === "SUCCEEDED") {
        refundedCount++;
        totalRefundedCents += outcome.amountCents;
        totalRetainedFeesCents += outcome.retainedFeeCents;
      } else if (outcome.status === "TIMEOUT") {
        timeoutCount++;
      } else if (outcome.status === "FAILED" || outcome.status === "FAILED_DB") {
        failedCount++;
      }
    } catch (orderErr) {
      logger.error("Unexpected error processing refund for order", {
        orderId,
        error: orderErr.message
      });
      failedCount++;
    }
  }

  try {
    await prisma.auditLog.create({
      data: {
        actorId: adminUserId || null,
        action: "EVENT_CANCELLED",
        entity: "Event",
        entityId: event.id,
        after: {
          eventId: event.id,
          eventTitle: event.title,
          reason: cancelReason,
          totalOrdersProcessed: orderIds.length,
          refundedOrders: refundedCount,
          failedOrders: failedCount,
          timeoutOrders: timeoutCount,
          totalRefundedCents,
          totalRetainedFeesCents
        }
      }
    });
  } catch (auditErr) {
    logger.error("Failed to write audit log for event cancellation", { eventId, error: auditErr.message });
  }

  return {
    totalOrders: orderIds.length,
    refundedCount,
    failedCount,
    timeoutCount,
    totalRefundedCents,
    totalRetainedFeesCents
  };
}

/**
 * Fans out PAID orders of a cancelled event into bounded chunks of individual `order.refund` jobs
 * so large batches never exceed job expiration and each order retries independently.
 */
export async function executeEventRefundBatchForEvent(
  eventId,
  cancelReason,
  adminUserId,
  { db = prisma, insertJobsFn = pgboss.insert, fullRefund = true } = {}
) {
  const event = await db.event.findUnique({
    where: { id: eventId },
    select: { id: true, title: true, organiserId: true }
  });

  if (!event) {
    logger.warn("Event not found for background refund batch", { eventId });
    return { fannedOut: 0 };
  }

  const CHUNK_SIZE = 200;
  let cursorId = null;
  let totalFannedOut = 0;

  while (true) {
    const orders = await db.order.findMany({
      where: { eventId, status: "PAID" },
      select: { id: true },
      orderBy: { id: "asc" },
      take: CHUNK_SIZE,
      ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {})
    });

    if (orders.length === 0) break;

    const jobs = orders.map((order) => ({
      name: "order.refund",
      data: {
        orderId: order.id,
        eventId: event.id,
        cancelReason,
        adminUserId: adminUserId || null,
        fullRefund
      },
      singletonKey: order.id
    }));

    await insertJobsFn(jobs);
    totalFannedOut += orders.length;
    cursorId = orders[orders.length - 1].id;

    if (orders.length < CHUNK_SIZE) break;
  }

  if (totalFannedOut === 0) {
    logger.info("No remaining paid orders found for background refund batch", { eventId });
    return { fannedOut: 0 };
  }

  await db.auditLog
    .create({
      data: {
        actorId: adminUserId || null,
        action: "EVENT_CANCEL_REFUND_FANOUT",
        entity: "Event",
        entityId: event.id,
        after: {
          eventId: event.id,
          eventTitle: event.title,
          reason: cancelReason,
          fannedOutOrders: totalFannedOut
        }
      }
    })
    .catch((err) => logger.warn("Failed to write refund fanout audit log", { eventId, error: err.message }));

  logger.info("Fanned out individual order.refund jobs for cancelled event", {
    eventId,
    totalFannedOut
  });

  return { fannedOut: totalFannedOut };
}

/**
 * Worker handler for individual `order.refund` jobs.
 * Propagates transient/DB failures so PG-Boss retries cleanly.
 */
export async function processOrderRefundJob(
  { orderId, eventId, cancelReason, fullRefund = false },
  { db = prisma, paymentProvider = getPaymentProvider(), outboxDispatchFn = dispatchOutboxEvent } = {}
) {
  const event = await db.event.findUnique({
    where: { id: eventId },
    select: { id: true, title: true, organiserId: true }
  });

  if (!event) {
    logger.warn("Event not found for order.refund job", { orderId, eventId });
    return { status: "SKIPPED_NO_EVENT" };
  }

  const outcome = await processSingleOrderRefund({
    orderId,
    event,
    cancelReason: cancelReason || "Event cancelled / inventory recovery refund",
    paymentProvider,
    fullRefund,
    db,
    outboxDispatchFn
  });

  if (outcome.status === "TIMEOUT" || outcome.status === "FAILED_DB") {
    throw new Error(`Retryable refund failure (${outcome.status}) for order ${orderId}`);
  }

  return outcome;
}

/**
 * Cancels an event and refunds every paid order. Used by both the admin and the event's own organiser.
 * Because the show is not going ahead, buyers get everything back, booking fee included (fullRefund).
 */
export async function cancelEventAndRefundOrders(eventId, reason, adminUserId, { fullRefund = true } = {}) {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    include: {
      organiser: {
        select: { id: true, businessName: true, contactEmail: true }
      }
    }
  });

  if (!event) {
    throw new AppError("NOT_FOUND", 404, "Event not found.");
  }

  const cancelReason = reason || "This event has been cancelled.";

  if (event.status === "CANCELLED") {
    const remainingPaidCount = await prisma.order.count({
      where: { eventId, status: "PAID" }
    });

    if (remainingPaidCount === 0) {
      throw new AppError("CONFLICT", 409, "This event has already been cancelled and all orders have been processed.");
    }

    logger.info("Retrying refunds for already-cancelled event with unresolved paid orders", {
      eventId,
      remainingPaidCount
    });
  }

  const paidOrders = await prisma.order.findMany({
    where: { eventId, status: "PAID" },
    select: { id: true }
  });

  const orderIds = paidOrders.map((o) => o.id);
  const ASYNC_THRESHOLD = 5;

  if (orderIds.length > ASYNC_THRESHOLD) {
    const outboxEventId = await prisma.$transaction(async (tx) => {
      if (event.status !== "CANCELLED") {
        await tx.event.update({
          where: { id: eventId },
          data: { status: "CANCELLED" }
        });
        await tx.inventoryHold.updateMany({
          where: { ticketType: { eventId }, status: "ACTIVE" },
          data: { status: "RELEASED" }
        });
      }

      const outboxRecord = await recordOutboxEvent(tx, {
        aggregateType: "Event",
        aggregateId: eventId,
        queueName: "event.refund.batch",
        payload: { eventId, cancelReason, adminUserId, fullRefund },
        jobOptions: { singletonKey: eventId, retryLimit: 3, retryDelay: 30 }
      });

      return outboxRecord.id;
    });

    await dispatchOutboxEvent(outboxEventId).catch((queueErr) => {
      logger.warn("Immediate dispatch of event.refund.batch deferred to outbox relay", {
        eventId,
        outboxEventId,
        error: queueErr.message
      });
    });

    return {
      eventId: event.id,
      eventTitle: event.title,
      status: "CANCELLED",
      reason: cancelReason,
      isBackground: true,
      summary: {
        totalPaidOrders: orderIds.length,
        status: "PROCESSING",
        message: `Event cancellation initiated. Processing refunds for ${orderIds.length} orders via durable background worker.`,
        currency: "AUD"
      }
    };
  }

  if (event.status !== "CANCELLED") {
    await prisma.$transaction([
      prisma.event.update({
        where: { id: eventId },
        data: { status: "CANCELLED" }
      }),
      prisma.inventoryHold.updateMany({
        where: { ticketType: { eventId }, status: "ACTIVE" },
        data: { status: "RELEASED" }
      })
    ]);
  }

  if (orderIds.length === 0) {
    return {
      eventId: event.id,
      eventTitle: event.title,
      status: "CANCELLED",
      reason: cancelReason,
      isBackground: false,
      summary: {
        totalPaidOrders: 0,
        refundedOrders: 0,
        failedOrders: 0,
        totalRefundedAmountCents: 0,
        retainedFeeAmountCents: 0,
        currency: "AUD",
        message: "No paid orders require refunds."
      }
    };
  }

  const batchResult = await executeEventRefundBatch(eventId, cancelReason, adminUserId, orderIds, event, { fullRefund });

  return {
    eventId: event.id,
    eventTitle: event.title,
    status: "CANCELLED",
    reason: cancelReason,
    isBackground: false,
    summary: {
      totalPaidOrders: orderIds.length,
      refundedOrders: batchResult.refundedCount,
      failedOrders: batchResult.failedCount,
      totalRefundedAmountCents: batchResult.totalRefundedCents,
      retainedFeeAmountCents: batchResult.totalRetainedFeesCents,
      currency: "AUD"
    }
  };
}

/**
 * Scans PostgreSQL on startup and in recurring cron for:
 * 1. CANCELLED events with remaining PAID orders
 * 2. Individual CANCELLED orders flagged with refundRecoveryRequired=true
 */
export async function resumeInterruptedEventRefunds({ db = prisma, sendJobFn = pgboss.send } = {}) {
  try {
    const cancelledEventsWithPaidOrders = await db.event.findMany({
      where: {
        status: "CANCELLED",
        orders: { some: { status: "PAID" } }
      },
      select: { id: true, title: true }
    });

    for (const evt of cancelledEventsWithPaidOrders) {
      try {
        await sendJobFn(
          "event.refund.batch",
          {
            eventId: evt.id,
            // Customer-facing (goes in the refund email): keep it plain.
            cancelReason: "This event has been cancelled.",
            adminUserId: null,
            fullRefund: true
          },
          { singletonKey: evt.id, retryLimit: 3, retryDelay: 30 }
        );
        logger.info(`Enqueued recovery job for cancelled event: ${evt.title} (${evt.id})`);
      } catch (err) {
        logger.error("Error enqueueing recovery refund job", { eventId: evt.id, error: err.message });
      }
    }

    const recoveryOrders = await db.order.findMany({
      where: {
        refundRecoveryRequired: true,
        status: "CANCELLED"
      },
      select: { id: true, eventId: true },
      take: 50
    });

    for (const ord of recoveryOrders) {
      try {
        await sendJobFn(
          "order.refund",
          {
            orderId: ord.id,
            eventId: ord.eventId,
            cancelReason: "Automated recovery refund: inventory unavailable after hold expiry",
            adminUserId: null,
            fullRefund: true
          },
          { singletonKey: ord.id }
        );
      } catch (err) {
        logger.error("Error enqueueing recovery order.refund job", { orderId: ord.id, error: err.message });
      }
    }
  } catch (err) {
    logger.error("Failed to run resumeInterruptedEventRefunds sweep", { error: err.message });
  }
}
