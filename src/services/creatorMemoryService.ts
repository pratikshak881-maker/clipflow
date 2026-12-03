import { pool } from "../config/database.js";
import { HttpError } from "../middleware/errorHandler.js";
import { isUuid } from "./authorizationService.js";

export interface CreatorMemory {
  id: string;
  content: string;
  createdAt: string;
}

const maximumMemoriesPerUser = 200;

export function normalizeMemoryContent(value: unknown): string {
  if (typeof value !== "string") {
    throw new HttpError(400, "INVALID_MEMORY", "content must be a string");
  }
  const content = value.trim();
  if (content.length < 1 || content.length > 1000) {
    throw new HttpError(400, "INVALID_MEMORY", "content must be 1 to 1000 characters");
  }
  return content;
}

interface MemoryRow {
  id: string;
  content: string;
  created_at: Date;
}

function toMemory(row: MemoryRow): CreatorMemory {
  return { id: row.id, content: row.content, createdAt: row.created_at.toISOString() };
}

export async function listCreatorMemories(
  userId: string,
  query?: string
): Promise<CreatorMemory[]> {
  const search = query?.trim().slice(0, 200);
  const result = search
    ? await pool.query<MemoryRow>(
        `SELECT id, content, created_at FROM creator_memories
         WHERE user_id = $1
           AND (to_tsvector('simple', content) @@ plainto_tsquery('simple', $2)
                OR content ILIKE '%' || replace(replace(replace($2, '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%')
         ORDER BY created_at DESC LIMIT 50`,
        [userId, search]
      )
    : await pool.query<MemoryRow>(
        `SELECT id, content, created_at FROM creator_memories
         WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
        [userId]
      );
  return result.rows.map(toMemory);
}

export async function addCreatorMemory(userId: string, value: unknown): Promise<CreatorMemory> {
  const content = normalizeMemoryContent(value);
  const count = await pool.query<{ total: string }>(
    "SELECT count(*) AS total FROM creator_memories WHERE user_id = $1",
    [userId]
  );
  if (Number(count.rows[0]?.total ?? 0) >= maximumMemoriesPerUser) {
    throw new HttpError(409, "MEMORY_LIMIT", "Memory limit reached; delete older notes first");
  }
  const result = await pool.query<MemoryRow>(
    `INSERT INTO creator_memories (user_id, content) VALUES ($1, $2)
     RETURNING id, content, created_at`,
    [userId, content]
  );
  return toMemory(result.rows[0]!);
}

export async function deleteCreatorMemory(userId: string, id: string): Promise<void> {
  if (!isUuid(id)) {
    throw new HttpError(400, "INVALID_MEMORY_ID", "Memory ID must be a valid UUID");
  }
  const result = await pool.query("DELETE FROM creator_memories WHERE id = $1 AND user_id = $2", [
    id,
    userId,
  ]);
  if (result.rowCount === 0) {
    throw new HttpError(404, "MEMORY_NOT_FOUND", "Memory not found");
  }
}
