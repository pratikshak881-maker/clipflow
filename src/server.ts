
import express from "express";
import type { Router } from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { PostgresRateLimitStore } from "./middleware/postgresRateLimitStore.js";

import jobsRouter from "./routes/jobs.js";
import uploadRouter from "./routes/upload.js";
import authRouter from "./routes/auth.js";
import workspacesRouter from "./routes/workspaces.js";
import projectsRouter from "./routes/projects.js";
import mediaRouter from "./routes/media.js";
import editingRouter from "./routes/editing.js";
import assistantRouter from "./routes/assistant.js";
import collaborationRouter from "./routes/collaboration.js";
import preferencesRouter from "./routes/preferences.js";
import accountRouter from "./routes/account.js";
import { verifyDatabaseSchema } from "./services/jobService.js";
import { cleanupAbandonedUploads } from "./services/uploadCleanupService.js";
import {
  startVideoWorker,
  stopVideoWorker,
} from "./workers/videoWorker.js";
import {
  startRenderWorker,
  stopRenderWorker,
} from "./workers/renderWorker.js";
import {
  startAiAgentWorker,
  stopAiAgentWorker,
} from "./workers/aiAgentWorker.js";
import { pool } from "./config/database.js";
import { env } from "./config/env.js";
import {
  errorHandler,
  notFoundHandler,
} from "./middleware/errorHandler.js";
import { logger } from "./utils/logger.js";
import { closeProjectEventStreams } from "./routes/collaboration.js";

const app = express();
app.set("trust proxy", env.trustProxy);

// HTTP security headers
app.use(helmet());

// General API rate limit
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 300,
  store: new PostgresRateLimitStore("api"),
  passOnStoreError: true,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many requests. Please try again later.",
  },
});

// Stricter upload rate limit
const uploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  store: new PostgresRateLimitStore("upload"),
  passOnStoreError: true,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    success: false,
    message: "Upload limit reached. Please try again later.",
  },
});

app.use(
  cors({
    origin: env.corsOrigins.length
      ? env.corsOrigins
      : env.isProduction
        ? false
        : true,
    credentials: true,
  })
);
app.use(express.json({ limit: "1mb" }));

app.get("/health", (_req, res) => {
  res.status(200).json({
    success: true,
    message: "CLIPFLOW backend is running!",
    timestamp: new Date().toISOString(),
  });
});

app.get("/ready", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.status(200).json({ success: true, ready: true });
  } catch (error) {
    logger.error("readiness_check_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    res.status(503).json({
      success: false,
      ready: false,
      message: "Database is unavailable",
    });
  }
});

const legacyApiRouter: Router = express.Router();
legacyApiRouter.use("/upload", uploadRouter);
legacyApiRouter.use("/jobs", jobsRouter);

const apiV1Router: Router = express.Router();
apiV1Router.get("/health", (_req, res) => {
  res.status(200).json({ success: true, message: "CLIPFLOW API is running" });
});
apiV1Router.use("/auth", authRouter);
apiV1Router.use("/workspaces", workspacesRouter);
apiV1Router.use("/", projectsRouter);
apiV1Router.use("/", mediaRouter);
apiV1Router.use("/", editingRouter);
apiV1Router.use("/", assistantRouter);
apiV1Router.use("/", collaborationRouter);
apiV1Router.use("/", preferencesRouter);
apiV1Router.use("/", accountRouter);

app.use("/api", apiLimiter);
app.use("/api/upload", uploadLimiter);
app.use("/api", legacyApiRouter);
app.use("/api/v1", apiV1Router);
app.use(notFoundHandler);
app.use(errorHandler);

const PORT = env.port;
let httpServer: ReturnType<typeof app.listen> | undefined;
let cleanupInterval: ReturnType<typeof setInterval> | undefined;
let cleanupInProgress: Promise<void> | undefined;
let shutdownPromise: Promise<void> | undefined;

function runCleanup(): Promise<void> {
  if (!cleanupInProgress) {
    cleanupInProgress = cleanupAbandonedUploads().finally(() => {
      cleanupInProgress = undefined;
    });
  }

  return cleanupInProgress;
}

function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shutdownPromise) return shutdownPromise;

  shutdownPromise = (async () => {
    logger.info("shutdown_started", { signal });

    if (cleanupInterval) {
      clearInterval(cleanupInterval);
      cleanupInterval = undefined;
    }

    const serverClosed = httpServer
      ? new Promise<void>((resolve, reject) => {
          httpServer?.close((error) => {
            if (error) reject(error);
            else resolve();
          });
        })
      : Promise.resolve();

    const shutdownErrors: unknown[] = [];
    const attemptShutdown = async (
      description: string,
      operation: () => Promise<unknown>
    ): Promise<void> => {
      try {
        await operation();
      } catch (error) {
        shutdownErrors.push(error);
        logger.error("shutdown_step_failed", {
          description,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    };

    await attemptShutdown("Video worker shutdown", stopVideoWorker);
    await attemptShutdown("Render worker shutdown", stopRenderWorker);
    await attemptShutdown("AI assistant worker shutdown", stopAiAgentWorker);
    closeProjectEventStreams();

    if (cleanupInProgress) {
      await attemptShutdown("Upload cleanup shutdown", () => cleanupInProgress!);
    }

    await attemptShutdown("HTTP server shutdown", () => serverClosed);
    await attemptShutdown("Database pool shutdown", () => pool.end());

    if (shutdownErrors.length > 0) {
      process.exitCode = 1;
    } else {
      logger.info("shutdown_completed");
    }
  })();

  return shutdownPromise;
}

function handleShutdownSignal(signal: NodeJS.Signals): void {
  void shutdown(signal).catch((error) => {
    logger.error("graceful_shutdown_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    process.exitCode = 1;
  });
}

process.once("SIGINT", () => handleShutdownSignal("SIGINT"));
process.once("SIGTERM", () => handleShutdownSignal("SIGTERM"));

async function startServer(): Promise<void> {
  try {
    await pool.query("SELECT NOW()");
    await verifyDatabaseSchema();
    logger.info("database_schema_verified");

    await runCleanup();
    cleanupInterval = setInterval(() => {
      void runCleanup().catch((error) => {
        logger.error("scheduled_upload_cleanup_failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }, 24 * 60 * 60 * 1000);

    await startVideoWorker();
    await startRenderWorker();
    await startAiAgentWorker();
    httpServer = app.listen(PORT, () => {
      logger.info("server_listening", { port: PORT });
    });
  } catch (error) {
    logger.error("server_startup_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    process.exitCode = 1;
  }
}

void startServer();
