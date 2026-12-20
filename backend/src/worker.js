import { env } from "./config/env.js";
import { getBoss, ensureQueue, closeBoss, QUEUE_DEFINITIONS } from "./lib/pgboss.js";
import { logger } from "./lib/logger.js";
import { prisma } from "./lib/prisma.js";
import { releaseHoldIfActive, sweepExpiredHolds } from "./modules/holds/hold.service.js";
import { reconcileStuckOrders, recoverIncompletePaidOrders } from "./modules/payments/reconcile.service.js";
import { relayPendingOutboxEvents } from "./modules/jobs/outbox.service.js";
import {
  executeEventRefundBatchForEvent,
  processOrderRefundJob,
  resumeInterruptedEventRefunds
} from "./modules/admin/refund.service.js";
import { generateTicketsForOrder } from "./modules/tickets/ticket.service.js";
import {
  sendWelcomeNotification,
  sendPasswordResetNotification,
  sendPasswordChangedNotification,
  sendOrderConfirmationForOrder,
  sendEventCancellationNotification
} from "./modules/notifications/email.service.js";
import { decryptResetToken } from "./utils/tokenCipher.js";
import { NonRetryableJobError } from "./utils/jobErrors.js";

let isWorkerRunning = false;
let isWorkerStarting = false;
let lastWorkerError = null;
let activeJobCount = 0;
let outboxInterval = null;
let outboxRunning = false;

/**
 * Wraps individual job execution with structured timing, jobId, entity tracking,
 * and proper retry vs permanent-failure propagation.
 */
export async function runMeasuredJob(queueName, job, { getEntityId, handler }) {
  const executionStartedAt = new Date().toISOString();
  const startNs = process.hrtime.bigint();
  const entityId = getEntityId ? getEntityId(job?.data) : undefined;
  activeJobCount++;

  try {
    const result = await handler(job);
    const executionDurationMs = Number((process.hrtime.bigint() - startNs) / 1_000_000n);
    logger.info("Worker job completed", {
      jobId: job?.id,
      queueName,
      executionStartedAt,
      executionDurationMs,
      status: "SUCCEEDED",
      retryCount: job?.retryCount ?? 0,
      ...(entityId ? { entityId } : {})
    });
    return result;
  } catch (err) {
    const executionDurationMs = Number((process.hrtime.bigint() - startNs) / 1_000_000n);
    if (err?.isNonRetryable || err instanceof NonRetryableJobError) {
      logger.error("Worker job failed permanently (non-retryable); skipping further retries", {
        jobId: job?.id,
        queueName,
        executionStartedAt,
        executionDurationMs,
        status: "FAILED_PERMANENT",
        retryCount: job?.retryCount ?? 0,
        errorCode: err.code,
        error: err.message,
        ...(entityId ? { entityId } : {})
      });
      return { permanentFailure: true, code: err.code };
    }

    logger.error("Worker job failed and will be retried according to queue policy", {
      jobId: job?.id,
      queueName,
      executionStartedAt,
      executionDurationMs,
      status: "FAILED_RETRYABLE",
      retryCount: job?.retryCount ?? 0,
      error: err.message,
      ...(entityId ? { entityId } : {})
    });
    throw err;
  } finally {
    activeJobCount = Math.max(0, activeJobCount - 1);
  }
}

async function registerWorkers(boss, queueName, { concurrency = 1, pollingIntervalSeconds = 2, getEntityId, handler }) {
  for (let i = 0; i < concurrency; i++) {
    await boss.work(queueName, { batchSize: 1, pollingIntervalSeconds }, async (jobs) => {
      const jobList = Array.isArray(jobs) ? jobs : [jobs];
      for (const job of jobList) {
        await runMeasuredJob(queueName, job, { getEntityId, handler });
      }
    });
  }
}

export async function handleEmailJob(job) {
  const data = job.data || {};
  const { type, recipientEmail, recipientName } = data;

  if (!type || typeof type !== "string") {
    throw new NonRetryableJobError("Missing email job type.", "INVALID_JOB_PAYLOAD");
  }

  if (type === "ORDER_CONFIRMATION") {
    return sendOrderConfirmationForOrder(data.orderId);
  }

  if (!recipientEmail) {
    throw new NonRetryableJobError(`Missing recipientEmail for ${type} email.`, "INVALID_JOB_PAYLOAD");
  }

  if (type === "WELCOME") {
    return sendWelcomeNotification({
      email: recipientEmail,
      name: recipientName,
      exploreUrl: data.exploreUrl || `${env.FRONTEND_URL}/events`
    });
  }

  if (type === "PASSWORD_RESET") {
    let rawToken = null;
    if (data.encryptedResetToken) {
      try {
        rawToken = decryptResetToken(data.encryptedResetToken);
      } catch (decryptErr) {
        throw new NonRetryableJobError(`Failed to decrypt reset token envelope: ${decryptErr.message}`, "DECRYPT_FAILED");
      }
    } else if (data.resetToken) {
      rawToken = data.resetToken;
    }

    if (!rawToken) {
      throw new NonRetryableJobError("Missing password reset token in job payload.", "INVALID_JOB_PAYLOAD");
    }

    if (data.resetRecordId) {
      const resetRecord = await prisma.passwordReset.findUnique({
        where: { id: data.resetRecordId },
        select: { usedAt: true, expiresAt: true }
      });
      if (!resetRecord || resetRecord.usedAt || resetRecord.expiresAt <= new Date()) {
        logger.info("Skipping expired or already-used password reset email job", {
          jobId: job.id,
          resetRecordId: data.resetRecordId
        });
        return { skipped: true, reason: "RESET_TOKEN_STALE" };
      }
    }

    const cleanFrontendUrl = (env.FRONTEND_URL || "http://localhost:3000").replace(/\/+$/, "");
    return sendPasswordResetNotification({
      email: recipientEmail,
      name: recipientName,
      resetUrl: data.resetUrl || `${cleanFrontendUrl}/auth?mode=reset&token=${encodeURIComponent(rawToken)}`,
      expirationMinutes: env.PASSWORD_RESET_EXPIRATION_MINUTES
    });
  }

  if (type === "PASSWORD_CHANGED") {
    return sendPasswordChangedNotification({
      email: recipientEmail,
      name: recipientName
    });
  }

  if (type === "EVENT_CANCELLATION") {
    return sendEventCancellationNotification({
      recipientEmail,
      recipientName,
      orderNumber: data.orderNumber,
      eventTitle: data.eventTitle,
      cancellationReason: data.cancellationReason,
      refundAmountAud: data.refundAmountAud,
      currency: data.currency || "AUD"
    });
  }

  throw new NonRetryableJobError(`Unknown email.send job type: ${type}`, "UNKNOWN_EMAIL_TYPE");
}

export async function startWorker() {
  if (isWorkerRunning || isWorkerStarting) {
    return;
  }
  isWorkerStarting = true;
  lastWorkerError = null;
  logger.info("Initializing pg-boss background worker service");

  try {
    const boss = getBoss();
    await boss.start();

    // Ensure all queues/partitions exist sequentially (DLQ created first inside ensureQueue)
    for (const queueName of Object.keys(QUEUE_DEFINITIONS)) {
      await ensureQueue(queueName);
    }

    await registerWorkers(boss, "hold.release", {
      concurrency: 2,
      pollingIntervalSeconds: 2,
      getEntityId: (d) => d?.holdId,
      handler: async (job) => {
        const holdId = job?.data?.holdId;
        if (!holdId || typeof holdId !== "string") {
          throw new NonRetryableJobError("Missing holdId in hold.release job.", "INVALID_JOB_PAYLOAD");
        }
        return releaseHoldIfActive(holdId, "EXPIRED");
      }
    });

    await boss.schedule("hold.sweep", "* * * * *");
    await registerWorkers(boss, "hold.sweep", {
      concurrency: 1,
      pollingIntervalSeconds: 5,
      handler: async () => sweepExpiredHolds()
    });

    await boss.schedule("payment.reconcile", "*/15 * * * *");
    await registerWorkers(boss, "payment.reconcile", {
      concurrency: 1,
      pollingIntervalSeconds: 5,
      handler: async () => {
        const reconcile = await reconcileStuckOrders();
        const paidRecovery = await recoverIncompletePaidOrders();
        await resumeInterruptedEventRefunds();
        return { reconcile, paidRecovery };
      }
    });

    await boss.schedule("outbox.relay", "* * * * *");
    await registerWorkers(boss, "outbox.relay", {
      concurrency: 1,
      pollingIntervalSeconds: 5,
      handler: async () => relayPendingOutboxEvents()
    });

    // Fast 15s outbox backup poll so deferred outbox jobs dispatch promptly without waiting a full minute
    outboxInterval = setInterval(async () => {
      if (outboxRunning || !isWorkerRunning) return;
      outboxRunning = true;
      try {
        await relayPendingOutboxEvents();
      } catch (err) {
        logger.warn("Periodic outbox relay tick error", { error: err.message });
      } finally {
        outboxRunning = false;
      }
    }, 15000);
    outboxInterval.unref?.();

    await registerWorkers(boss, "event.refund.batch", {
      concurrency: 1,
      pollingIntervalSeconds: 2,
      getEntityId: (d) => d?.eventId,
      handler: async (job) => {
        const { eventId, cancelReason, adminUserId, fullRefund = true } = job?.data || {};
        if (!eventId || typeof eventId !== "string") {
          throw new NonRetryableJobError("Missing eventId in event.refund.batch job.", "INVALID_JOB_PAYLOAD");
        }
        return executeEventRefundBatchForEvent(eventId, cancelReason, adminUserId, { fullRefund: fullRefund !== false });
      }
    });

    await registerWorkers(boss, "order.refund", {
      concurrency: 3,
      pollingIntervalSeconds: 2,
      getEntityId: (d) => d?.orderId,
      handler: async (job) => {
        const { orderId, eventId } = job?.data || {};
        if (!orderId || !eventId) {
          throw new NonRetryableJobError("Missing orderId or eventId in order.refund job.", "INVALID_JOB_PAYLOAD");
        }
        return processOrderRefundJob(job.data);
      }
    });

    await registerWorkers(boss, "ticket.generate", {
      concurrency: 3,
      pollingIntervalSeconds: 1,
      getEntityId: (d) => d?.orderId,
      handler: async (job) => {
        const { orderId, attendees } = job?.data || {};
        return generateTicketsForOrder(orderId, attendees);
      }
    });

    await registerWorkers(boss, "email.send", {
      concurrency: 3,
      pollingIntervalSeconds: 1,
      getEntityId: (d) => d?.orderId || d?.resetRecordId || d?.type,
      handler: handleEmailJob
    });

    isWorkerRunning = true;
    logger.info("Registered hardened PG-Boss queues, workers, outbox relay, and cron schedules");
  } catch (err) {
    lastWorkerError = err.message;
    logger.error("Failed to initialize PG-Boss background worker", { error: err.message });
    throw err;
  } finally {
    isWorkerStarting = false;
  }
}

export async function stopWorker() {
  if (outboxInterval) {
    clearInterval(outboxInterval);
    outboxInterval = null;
  }

  try {
    await closeBoss({ graceful: true, timeout: 25000, wait: true });
    isWorkerRunning = false;
    logger.info("Background worker and PG-Boss connections stopped cleanly");
  } catch (err) {
    lastWorkerError = err.message;
    logger.error("Error stopping background worker", { error: err.message });
  }
}

export function getWorkerHealth() {
  return {
    enabled: env.ENABLE_IN_PROCESS_WORKER,
    running: isWorkerRunning,
    starting: isWorkerStarting,
    activeJobs: activeJobCount,
    lastError: lastWorkerError
  };
}

// Standalone execution support: node src/worker.js
const isDirectRun = process.argv[1] && (process.argv[1].endsWith("worker.js") || process.argv[1].endsWith("worker"));
if (isDirectRun) {
  startWorker().catch((err) => {
    logger.error("Failed to start standalone background worker", { error: err.message, stack: err.stack });
    process.exit(1);
  });

  let standaloneShuttingDown = false;
  async function shutdownStandalone(signal) {
    if (standaloneShuttingDown) return;
    standaloneShuttingDown = true;
    logger.info(`Standalone worker received ${signal}, shutting down`);

    const forceTimer = setTimeout(() => {
      logger.error("Standalone worker forceful shutdown timeout exceeded");
      process.exit(1);
    }, 35000);
    forceTimer.unref?.();

    await stopWorker();
    await prisma.$disconnect();
    clearTimeout(forceTimer);
    process.exit(0);
  }

  process.on("SIGTERM", () => shutdownStandalone("SIGTERM"));
  process.on("SIGINT", () => shutdownStandalone("SIGINT"));
}
