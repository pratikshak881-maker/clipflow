import type { ClientRateLimitInfo, Options, Store } from "express-rate-limit";
import { pool } from "../config/database.js";
import { logger } from "../utils/logger.js";

const CLEANUP_INTERVAL_MS = 5 * 60 * 1000;
let cleanupTimer: NodeJS.Timeout | undefined;

function startCleanup(): void {
  if (cleanupTimer) return;
  cleanupTimer = setInterval(() => {
    pool
      .query("DELETE FROM rate_limit_hits WHERE reset_at < now()")
      .catch((error: unknown) =>
        logger.error("rate_limit_cleanup_failed", {
          error: error instanceof Error ? error.message : String(error),
        })
      );
  }, CLEANUP_INTERVAL_MS);
  cleanupTimer.unref();
}

// Counters live in Postgres so limits survive API restarts and are shared
// across every API instance. Each limiter needs its own namespace.
export class PostgresRateLimitStore implements Store {
  private windowMs = 15 * 60 * 1000;

  constructor(private readonly namespace: string) {}

  init(options: Options): void {
    this.windowMs = options.windowMs;
    startCleanup();
  }

  private key(key: string): string {
    return `${this.namespace}:${key}`;
  }

  async get(key: string): Promise<ClientRateLimitInfo | undefined> {
    const result = await pool.query<{ hits: number; reset_at: Date }>(
      "SELECT hits, reset_at FROM rate_limit_hits WHERE key = $1 AND reset_at > now()",
      [this.key(key)]
    );
    const row = result.rows[0];
    return row ? { totalHits: row.hits, resetTime: row.reset_at } : undefined;
  }

  async increment(key: string): Promise<ClientRateLimitInfo> {
    const result = await pool.query<{ hits: number; reset_at: Date }>(
      `INSERT INTO rate_limit_hits (key, hits, reset_at)
       VALUES ($1, 1, now() + ($2::int * interval '1 millisecond'))
       ON CONFLICT (key) DO UPDATE SET
         hits = CASE WHEN rate_limit_hits.reset_at <= now() THEN 1 ELSE rate_limit_hits.hits + 1 END,
         reset_at = CASE WHEN rate_limit_hits.reset_at <= now()
           THEN now() + ($2::int * interval '1 millisecond')
           ELSE rate_limit_hits.reset_at END
       RETURNING hits, reset_at`,
      [this.key(key), this.windowMs]
    );
    const row = result.rows[0]!;
    return { totalHits: row.hits, resetTime: row.reset_at };
  }

  async decrement(key: string): Promise<void> {
    await pool.query(
      "UPDATE rate_limit_hits SET hits = GREATEST(hits - 1, 0) WHERE key = $1",
      [this.key(key)]
    );
  }

  async resetKey(key: string): Promise<void> {
    await pool.query("DELETE FROM rate_limit_hits WHERE key = $1", [this.key(key)]);
  }
}
