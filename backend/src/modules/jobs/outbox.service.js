import { prisma } from "../../lib/prisma.js";
import { pgboss } from "../../lib/pgboss.js";
import { logger } from "../../lib/logger.js";

const STALE_LOCK_MS = 60 * 1000; // Reclaim PROCESSING outbox rows older than 60s
const MAX_OUTBOX_ATTEMPTS = 20;
const OUTBOX_RETENTION_DAYS = 7;

/**
 * Records a critical background job inside an existing Prisma database transaction.
 * Guarantees the outbox intent commits atomically alongside the business state change.
 */
export async function recordOutboxEvent(tx, { aggregateType, aggregateId, queueName, payload, jobOptions = null }) {
  return tx.outboxEvent.create({
    data: {
      aggregateType,
      aggregateId,
      queueName,
      payload,
      jobOptions,
      status: "PENDING",
      nextAttemptAt: new Date()
    }
  });
}

/**
 * Atomically claims and publishes a single OutboxEvent to PG-Boss.
 * Uses the OutboxEvent UUID as the PG-Boss job ID so duplicate relay attempts are idempotent.
 */
export async function dispatchOutboxEvent(outboxId, { sendFn = pgboss.send, db = prisma } = {}) {
  const now = new Date();
  const claim = await db.outboxEvent.updateMany({
    where: {
      id: outboxId,
      status: "PENDING"
    },
    data: {
      status: "PROCESSING",
      lockedAt: now,
      attempts: { increment: 1 }
    }
  });

  if (claim.count === 0) {
    return { dispatched: false, reason: "NOT_PENDING" };
  }

  const record = await db.outboxEvent.findUnique({ where: { id: outboxId } });
  if (!record) {
    return { dispatched: false, reason: "NOT_FOUND" };
  }

  try {
    const options = {
      ...(record.jobOptions && typeof record.jobOptions === "object" ? record.jobOptions : {}),
      id: record.id // Deterministic job UUID ensures PG-Boss ON CONFLICT DO NOTHING deduplication
    };

    const jobId = await sendFn(record.queueName, record.payload, options);

    await db.outboxEvent.update({
      where: { id: record.id },
      data: {
        status: "PUBLISHED",
        publishedAt: new Date(),
        lockedAt: null,
        lastError: null
      }
    });

    logger.info("Dispatched outbox event to pg-boss", {
      outboxId: record.id,
      queueName: record.queueName,
      aggregateType: record.aggregateType,
      aggregateId: record.aggregateId,
      jobId: jobId || record.id
    });

    return { dispatched: true, jobId: jobId || record.id };
  } catch (err) {
    const exhausted = record.attempts >= MAX_OUTBOX_ATTEMPTS;
    const backoffSeconds = Math.min(300, 5 * 2 ** Math.min(6, Math.max(0, record.attempts - 1)));
    const nextAttemptAt = new Date(Date.now() + backoffSeconds * 1000);

    await db.outboxEvent.update({
      where: { id: record.id },
      data: {
        status: exhausted ? "FAILED" : "PENDING",
        lockedAt: null,
        nextAttemptAt,
        lastError: (err?.message || "Unknown outbox publish error").slice(0, 512)
      }
    }).catch((updateErr) => {
      logger.error("Failed to update outbox event after publish failure", {
        outboxId: record.id,
        error: updateErr.message
      });
    });

    logger.warn("Outbox event dispatch deferred after failure", {
      outboxId: record.id,
      queueName: record.queueName,
      attempts: record.attempts,
      exhausted,
      error: err?.message
    });

    return { dispatched: false, error: err?.message };
  }
}

/**
 * Relays due PENDING outbox events, reclaims crashed PROCESSING locks, and prunes old published rows.
 */
export async function relayPendingOutboxEvents({ batchSize = 50, sendFn = pgboss.send, db = prisma } = {}) {
  const now = new Date();
  const staleCutoff = new Date(now.getTime() - STALE_LOCK_MS);

  // Recover outbox events whose publisher crashed mid-flight
  const reclaimed = await db.outboxEvent.updateMany({
    where: {
      status: "PROCESSING",
      lockedAt: { lt: staleCutoff }
    },
    data: {
      status: "PENDING",
      lockedAt: null,
      nextAttemptAt: now
    }
  });

  if (reclaimed.count > 0) {
    logger.warn("Reclaimed stale PROCESSING outbox events", { count: reclaimed.count });
  }

  const pendingEvents = await db.outboxEvent.findMany({
    where: {
      status: "PENDING",
      nextAttemptAt: { lte: now }
    },
    orderBy: { createdAt: "asc" },
    take: batchSize,
    select: { id: true }
  });

  let dispatchedCount = 0;
  let failedCount = 0;

  for (const evt of pendingEvents) {
    const res = await dispatchOutboxEvent(evt.id, { sendFn, db });
    if (res.dispatched) {
      dispatchedCount++;
    } else if (res.error) {
      failedCount++;
    }
  }

  // Cleanup published outbox records older than 7 days
  const retentionCutoff = new Date(now.getTime() - OUTBOX_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const pruned = await db.outboxEvent.deleteMany({
    where: {
      status: "PUBLISHED",
      publishedAt: { lt: retentionCutoff }
    }
  });

  return {
    reclaimed: reclaimed.count,
    checked: pendingEvents.length,
    dispatched: dispatchedCount,
    failed: failedCount,
    pruned: pruned.count
  };
}
