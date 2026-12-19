import express from "express";
import helmet from "helmet";
import cors from "cors";
import cookieParser from "cookie-parser";
import swaggerUi from "swagger-ui-express";
import { swaggerSpec } from "./config/swagger.js";
import { requestLogger } from "./middleware/requestLogger.js";
import { notFound } from "./middleware/notFound.js";
import { errorHandler } from "./middleware/errorHandler.js";
import apiRoutes from "./routes.js";
import { webhookRouter } from "./modules/webhooks/webhook.routes.js";
import { env } from "./config/env.js";
import { prisma } from "./lib/prisma.js";
import { getWorkerHealth } from "./worker.js";
import { getBossStatus } from "./lib/pgboss.js";

const app = express();

// Trust reverse proxy (required for Render so rate-limiters get real client IP)
app.set("trust proxy", 1);

// 1. Security Headers & CORS
app.use(helmet());

const allowedOrigins = [
  ...(env.ALLOWED_ORIGINS || "").split(","),
  ...(env.FRONTEND_URL || "").split(","),
  ...(env.ADMIN_URL || "").split(",")
]
  .map((origin) => origin.trim().replace(/\/+$/, ""))
  .filter(Boolean);

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (e.g. mobile apps, curl, server-to-server)
      if (!origin) return callback(null, true);
      const cleanOrigin = origin.replace(/\/+$/, "");

      // Allow development, localhost ports, and configured origins
      if (
        env.NODE_ENV === "development" ||
        cleanOrigin.startsWith("http://localhost:") ||
        cleanOrigin.startsWith("http://127.0.0.1:") ||
        allowedOrigins.includes(cleanOrigin)
      ) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: true
  })
);


// 2. Stripe Webhook mounted BEFORE express.json() to preserve raw body buffer
app.use("/api/v1/webhooks", webhookRouter);

// 3. Body Parsing & Cookies for application routes
app.use(express.json({ limit: "1mb" }));
app.use(cookieParser());

// 3. Structured Request Logging
app.use(requestLogger);

// 4. API Documentation & Health Checks
app.use("/api/docs", swaggerUi.serve, swaggerUi.setup(swaggerSpec));

app.get("/health/live", (_req, res) => {
  res.status(200).json({ status: "alive", timestamp: new Date().toISOString() });
});

async function handleReadinessCheck(_req, res) {
  let dbHealthy = false;
  try {
    await prisma.platformSettings.findFirst({ select: { key: true } });
    dbHealthy = true;
  } catch {
    dbHealthy = false;
  }

  const workerHealth = getWorkerHealth();
  const bossStatus = getBossStatus();
  const workerOk = !workerHealth.enabled || workerHealth.running || workerHealth.starting;
  const overallHealthy = dbHealthy && workerOk;

  res.status(overallHealthy ? 200 : 503).json({
    status: overallHealthy ? "healthy" : "unhealthy",
    db: dbHealthy ? "up" : "down",
    worker: {
      mode: workerHealth.enabled ? "in-process" : "external",
      status: !workerHealth.enabled
        ? "external"
        : workerHealth.running
          ? "up"
          : workerHealth.starting
            ? "starting"
            : "down",
      activeJobs: workerHealth.activeJobs
    },
    queue: {
      started: bossStatus.started
    },
    timestamp: new Date().toISOString()
  });
}

app.get("/health", handleReadinessCheck);
app.get("/health/ready", handleReadinessCheck);

// 5. Mount API v1 Routes
app.use("/api/v1", apiRoutes);

// 6. 404 and Global Error Handling
app.use(notFound);
app.use(errorHandler);

export default app;