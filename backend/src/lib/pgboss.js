import PgBoss from "pg-boss";
import { env } from "../config/env.js";
import { logger } from "./logger.js";

export const DEAD_LETTER_QUEUE = "jobs.dead_letter";

/**
 * Authoritative PG-Boss v10.4.2 queue definitions.
 * Every queue explicitly defines policy, retry strategy, job expiration (<24h), retention, and DLQ.
 */
export const QUEUE_DEFINITIONS = Object.freeze({
  [DEAD_LETTER_QUEUE]: {
    policy: "standard",
    retryLimit: 0,
    retentionMinutes: 60 * 24 * 14 // 14 days
  },
  "hold.release": {
    policy: "standard",
    retryLimit: 3,
    retryDelay: 10,
    retryBackoff: true,
    expireInSeconds: 120,
    retentionMinutes: 60 * 24, // 1 day
    deadLetter: DEAD_LETTER_QUEUE
  },
  "hold.sweep": {
    policy: "singleton",
    retryLimit: 1,
    retryDelay: 10,
    retryBackoff: false,
    expireInSeconds: 120,
    retentionMinutes: 60 * 24
  },
  "ticket.generate": {
    policy: "stately",
    retryLimit: 5,
    retryDelay: 5,
    retryBackoff: true,
    expireInSeconds: 180,
    retentionMinutes: 60 * 24 * 7, // 7 days
    deadLetter: DEAD_LETTER_QUEUE
  },
  "email.send": {
    policy: "standard",
    retryLimit: 5,
    retryDelay: 15,
    retryBackoff: true,
    expireInSeconds: 120,
    retentionMinutes: 60 * 24 * 3, // 3 days (overridden per job for password resets)
    deadLetter: DEAD_LETTER_QUEUE
  },
  "payment.reconcile": {
    policy: "singleton",
    retryLimit: 2,
    retryDelay: 30,
    retryBackoff: false,
    expireInSeconds: 600,
    retentionMinutes: 60 * 24 * 3
  },
  "event.refund.batch": {
    policy: "singleton",
    retryLimit: 3,
    retryDelay: 30,
    retryBackoff: true,
    expireInSeconds: 600,
    retentionMinutes: 60 * 24 * 14,
    deadLetter: DEAD_LETTER_QUEUE
  },
  "order.refund": {
    policy: "stately",
    retryLimit: 5,
    retryDelay: 15,
    retryBackoff: true,
    expireInSeconds: 180,
    retentionMinutes: 60 * 24 * 14,
    deadLetter: DEAD_LETTER_QUEUE
  },
  "outbox.relay": {
    policy: "singleton",
    retryLimit: 1,
    retryDelay: 5,
    retryBackoff: false,
    expireInSeconds: 120,
    retentionMinutes: 60 * 24
  }
});

let bossInstance = null;
let startPromise = null;
let isBossStarted = false;
let lastQueueStates = null;
const queuePromises = new Map();

export function getBoss() {
  if (!bossInstance) {
    const config = {
      connectionString: env.DATABASE_URL,
      application_name: "mytix_jobs",
      max: env.PGBOSS_POOL_MAX
    };

    if (env.PGBOSS_MONITOR_INTERVAL_SECONDS > 0) {
      config.monitorStateIntervalSeconds = env.PGBOSS_MONITOR_INTERVAL_SECONDS;
    }

    bossInstance = new PgBoss(config);

    bossInstance.on("error", (error) => {
      logger.error("pg-boss encountered error", {
        error: error?.message || String(error),
        queue: error?.queue,
        worker: error?.worker
      });
    });

    bossInstance.on("monitor-states", (states) => {
      lastQueueStates = states;
      const backlog = (states.created || 0) + (states.retry || 0);
      const active = states.active || 0;
      const failed = states.failed || 0;

      if (failed > 0 || backlog > 200) {
        logger.warn("pg-boss queue alert: elevated backlog or failed jobs detected", {
          created: states.created || 0,
          retry: states.retry || 0,
          active,
          failed,
          queues: states.queues
        });
      } else if (backlog > 0 || active > 0) {
        logger.info("pg-boss queue states snapshot", {
          created: states.created || 0,
          retry: states.retry || 0,
          active,
          completed: states.completed || 0
        });
      }
    });
  }
  return bossInstance;
}

export async function ensureBossStarted() {
  const boss = getBoss();
  if (!startPromise) {
    startPromise = boss
      .start()
      .then((startedBoss) => {
        isBossStarted = true;
        return startedBoss;
      })
      .catch((err) => {
        startPromise = null;
        isBossStarted = false;
        throw err;
      });
  }
  await startPromise;
  return boss;
}

/**
 * Ensures a pg-boss v10 queue partition exists with its configured policy & retry defaults.
 * Creates the dead-letter queue first if referenced.
 */
export async function ensureQueue(name) {
  if (!queuePromises.has(name)) {
    const promise = (async () => {
      const boss = await ensureBossStarted();
      const options = QUEUE_DEFINITIONS[name] || {};
      if (options.deadLetter && options.deadLetter !== name) {
        await ensureQueue(options.deadLetter);
      }
      await boss.createQueue(name, options);
    })().catch((err) => {
      queuePromises.delete(name);
      throw err;
    });
    queuePromises.set(name, promise);
  }
  return queuePromises.get(name);
}

/**
 * Gracefully stops PG-Boss (including closing its internal pg.Pool even on publish-only API servers).
 */
export async function closeBoss(options = { graceful: true, timeout: 25000, wait: true }) {
  if (!bossInstance) {
    return;
  }
  try {
    if (startPromise) {
      await bossInstance.stop(options);
    }
  } finally {
    isBossStarted = false;
    startPromise = null;
    queuePromises.clear();
  }
}

export function getBossStatus() {
  return {
    initialized: Boolean(bossInstance),
    started: isBossStarted,
    configuredQueues: Object.keys(QUEUE_DEFINITIONS),
    lastMonitorSnapshot: lastQueueStates
      ? {
          created: lastQueueStates.created || 0,
          retry: lastQueueStates.retry || 0,
          active: lastQueueStates.active || 0,
          failed: lastQueueStates.failed || 0
        }
      : null
  };
}

export const pgboss = {
  async send(name, data, options) {
    const boss = await ensureBossStarted();
    await ensureQueue(name);
    return boss.send(name, data, options);
  },
  async insert(jobs, options) {
    const boss = await ensureBossStarted();
    const queueNames = [...new Set(jobs.map((j) => j.name))];
    for (const queueName of queueNames) {
      await ensureQueue(queueName);
    }
    return boss.insert(jobs, options);
  }
};
