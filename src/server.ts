
import express from "express";
import cors from "cors";
import dotenv from "dotenv";

import jobsRouter from "./routes/jobs.js";
import uploadRouter from "./routes/upload.js";
import { initializeJobSchema } from "./services/jobService.js";
import { cleanupAbandonedUploads } from "./services/uploadCleanupService.js";
import { startVideoWorker } from "./workers/videoWorker.js";
import { pool } from "./config/database.js";

dotenv.config();

const app = express();

app.use(cors());
app.use(express.json());

app.get("/health", (_req, res) => {
  res.status(200).json({
    success: true,
    message: "CLIPFLOW backend is running!",
    timestamp: new Date().toISOString(),
  });
});

// Video upload API
app.use("/api/upload", uploadRouter);

// Job APIs
app.use("/api/jobs", jobsRouter);

const PORT = process.env.PORT || 5000;

async function startServer(): Promise<void> {
  try {
    await pool.query("SELECT NOW()");
    await initializeJobSchema();
    console.log("Database connection and schema check successful!");

    await cleanupAbandonedUploads();
    setInterval(() => {
      void cleanupAbandonedUploads();
    }, 24 * 60 * 60 * 1000);

    await startVideoWorker();
    app.listen(PORT, () => {
      console.log(`CLIPFLOW server running on port ${PORT}`);
    });
  } catch (error) {
    console.error(
      "Database initialization failed:",
      error instanceof Error ? error.message : String(error)
    );
    process.exitCode = 1;
  }
}

void startServer();
