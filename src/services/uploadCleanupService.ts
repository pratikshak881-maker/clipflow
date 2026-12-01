
import fs from "fs/promises";
import path from "path";
import { pool } from "../config/database.js";

const uploadFolder = path.resolve("uploads");
const MAX_FILE_AGE_MS = 24 * 60 * 60 * 1000;
const DRY_RUN = true;

export async function cleanupAbandonedUploads(): Promise<void> {
  try {
    const result = await pool.query(
      "SELECT filename FROM video_jobs"
    );

    const referencedFiles = new Set<string>(
      result.rows.map((row: { filename: string }) => row.filename)
    );

    const files = await fs.readdir(uploadFolder, {
      withFileTypes: true,
    });

    const now = Date.now();

    for (const file of files) {
      if (!file.isFile()) continue;

      const filename = file.name;

      if (filename === "test-video.mp4") continue;

      if (
        !/^[a-zA-Z0-9_-]+\.(mp4|mov|mkv|webm)$/i.test(filename)
      ) {
        continue;
      }

      if (referencedFiles.has(filename)) continue;

      const filePath = path.join(uploadFolder, filename);
      const fileInfo = await fs.stat(filePath);

      const age = now - fileInfo.mtimeMs;

      if (age > MAX_FILE_AGE_MS) {
        if (DRY_RUN) {
          console.log(`Dry run: would remove abandoned upload: ${filename}`);
          continue;
        }

        await fs.unlink(filePath);
        console.log(`Removed abandoned upload: ${filename}`);
      }
    }

    console.log("Abandoned upload cleanup completed");
  } catch (error) {
    console.error("Upload cleanup failed:", error);
  }
}
