import fs from "node:fs/promises";
import path from "node:path";
import type { PoolClient } from "pg";
import { pool } from "../config/database.js";

const migrationDirectory = path.resolve("migrations");
const migrationLockId = 742193801;

async function applyMigrations(client: PoolClient): Promise<void> {
  const files = (await fs.readdir(migrationDirectory))
    .filter((name) => /^\d+_[a-z0-9_]+\.up\.sql$/.test(name))
    .sort();

  for (const filename of files) {
    const name = filename.replace(/\.up\.sql$/, "");
    const applied = await client.query(
      "SELECT 1 FROM schema_migrations WHERE name = $1",
      [name]
    );

    if (applied.rowCount) continue;

    await client.query("BEGIN");
    try {
      const sql = await fs.readFile(
        path.join(migrationDirectory, filename),
        "utf8"
      );
      await client.query(sql);
      await client.query(
        "INSERT INTO schema_migrations (name) VALUES ($1)",
        [name]
      );
      await client.query("COMMIT");
      console.log(`Applied migration: ${name}`);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }
}

async function rollbackLatestMigration(
  client: PoolClient
): Promise<void> {
  const result = await client.query<{ name: string }>(
    "SELECT name FROM schema_migrations ORDER BY name DESC LIMIT 1"
  );
  const name = result.rows[0]?.name;

  if (!name) {
    console.log("No applied migration to roll back");
    return;
  }

  const filename = `${name}.down.sql`;
  const sql = await fs.readFile(path.join(migrationDirectory, filename), "utf8");

  await client.query("BEGIN");
  try {
    await client.query(sql);
    await client.query("DELETE FROM schema_migrations WHERE name = $1", [name]);
    await client.query("COMMIT");
    console.log(`Rolled back migration: ${name}`);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

async function run(): Promise<void> {
  const command = process.argv[2] ?? "up";
  if (command !== "up" && command !== "down") {
    throw new Error("Usage: npm run db:migrate | npm run db:rollback");
  }

  const client = await pool.connect();
  let lockAcquired = false;

  try {
    await client.query("SELECT pg_advisory_lock($1)", [migrationLockId]);
    lockAcquired = true;
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    if (command === "up") {
      await applyMigrations(client);
    } else {
      await rollbackLatestMigration(client);
    }
  } finally {
    if (lockAcquired) {
      await client.query("SELECT pg_advisory_unlock($1)", [migrationLockId]);
    }
    client.release();
    await pool.end();
  }
}

run().catch((error: unknown) => {
  console.error("Database migration failed:", error);
  process.exitCode = 1;
});
