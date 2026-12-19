import app from "./app.js";
import { env } from "./config/env.js";
import { logger } from "./lib/logger.js";
import { prisma } from "./lib/prisma.js";
import { closeBoss } from "./lib/pgboss.js";
import { startWorker, stopWorker } from "./worker.js";
import { resumeInterruptedEventRefunds } from "./modules/admin/refund.service.js";
import { relayPendingOutboxEvents } from "./modules/jobs/outbox.service.js";

const server = app.listen(env.PORT, async () => {
  logger.info(`Server started listening on port ${env.PORT}`, {
    port: env.PORT,
    environment: env.NODE_ENV,
    inProcessWorkerEnabled: env.ENABLE_IN_PROCESS_WORKER
  });

  if (env.ENABLE_IN_PROCESS_WORKER) {
    try {
      await startWorker();
    } catch (err) {
      logger.error("Failed to start background worker service", { error: err.message });
    }

    try {
      await relayPendingOutboxEvents();
      await resumeInterruptedEventRefunds();
    } catch (err) {
      logger.error("Failed to resume interrupted jobs on startup", { error: err.message });
    }
  } else {
    logger.info("In-process PG-Boss worker disabled via ENABLE_IN_PROCESS_WORKER=false (API-only mode)");
  }
});

let isShuttingDown = false;

async function gracefulShutdown(signal) {
  if (isShuttingDown) {
    logger.warn(`Duplicate ${signal} received while shutdown already in progress`);
    return;
  }
  isShuttingDown = true;
  logger.info(`Received ${signal}, initiating graceful shutdown`);

  // Forceful timeout (35s) is strictly greater than PG-Boss graceful drain timeout (25s)
  const forceTimer = setTimeout(() => {
    logger.error("Forceful shutdown after 35s timeout limit reached");
    process.exit(1);
  }, 35000);
  forceTimer.unref?.();

  server.close(async () => {
    logger.info("HTTP server closed");
    try {
      if (env.ENABLE_IN_PROCESS_WORKER) {
        await stopWorker();
      } else {
        await closeBoss({ graceful: true, timeout: 10000, wait: true });
      }
      await prisma.$disconnect();
      clearTimeout(forceTimer);
      logger.info("Worker, PG-Boss pool, and database disconnected cleanly");
      process.exit(0);
    } catch (err) {
      clearTimeout(forceTimer);
      logger.error("Error during shutdown cleanup", { error: err.message });
      process.exit(1);
    }
  });

  // Close idle keep-alive sockets immediately so server.close() finishes promptly
  server.closeIdleConnections?.();
}

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));

process.on("uncaughtException", (err) => {
  logger.error("Uncaught exception occurred", { error: err.message, stack: err.stack });
  process.exit(1);
});

process.on("unhandledRejection", (reason) => {
  logger.error("Unhandled promise rejection", {
    reason: reason instanceof Error ? reason.message : reason,
    stack: reason instanceof Error ? reason.stack : undefined
  });
  process.exit(1);
});
