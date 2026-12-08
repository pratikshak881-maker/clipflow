import { pool } from "../config/database.js";
import { HttpError } from "../middleware/errorHandler.js";
import { getAuthorizedProjectScope } from "./authorizationService.js";
import { cosineSimilarity, embedSearchQuery } from "./visualSemanticService.js";
import { logger } from "../utils/logger.js";

export interface SearchSegment {
  start: number;
  end: number;
  text: string;
}

export interface SearchHit extends SearchSegment {
  score: number;
}

export interface ProjectSearchHit extends SearchHit {
  assetId: string;
  filename: string;
  source: "transcript" | "visual";
}

const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "but", "by", "for", "from", "has", "have",
  "i", "in", "is", "it", "its", "of", "on", "or", "so", "that", "the", "this", "to",
  "was", "we", "were", "with", "you", "your",
]);

// Light suffix stripping so "editing", "edits" and "edited" all match "edit".
export function stem(word: string): string {
  let result = word;
  for (const suffix of ["ing", "ed", "es", "s"]) {
    if (result.length > suffix.length + 2 && result.endsWith(suffix)) {
      result = result.slice(0, -suffix.length);
      break;
    }
  }
  return result;
}

export function tokenize(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9']+/g) ?? [])
    .map((word) => word.replace(/'/g, ""))
    .filter((word) => word.length > 1 && !STOP_WORDS.has(word))
    .map(stem);
}

// TF-IDF style ranking over segments, with a bonus when the raw phrase appears verbatim.
export function rankSegments(
  segments: SearchSegment[],
  query: string,
  limit = 10
): SearchHit[] {
  const queryTerms = [...new Set(tokenize(query))];
  if (queryTerms.length === 0) return [];
  const tokenized = segments.map((segment) => tokenize(segment.text));
  const documentFrequency = new Map<string, number>();
  for (const tokens of tokenized) {
    for (const term of new Set(tokens)) {
      documentFrequency.set(term, (documentFrequency.get(term) ?? 0) + 1);
    }
  }
  const phrase = query.trim().toLowerCase();
  const hits: SearchHit[] = [];
  segments.forEach((segment, index) => {
    const tokens = tokenized[index]!;
    if (tokens.length === 0) return;
    let score = 0;
    let matched = 0;
    for (const term of queryTerms) {
      const frequency = tokens.filter((token) => token === term).length;
      if (frequency === 0) continue;
      matched += 1;
      const idf = Math.log(1 + segments.length / (documentFrequency.get(term) ?? 1));
      score += idf * (1 + Math.log(frequency));
    }
    if (matched === 0) return;
    score *= matched / queryTerms.length;
    if (phrase.length > 2 && segment.text.toLowerCase().includes(phrase)) score *= 1.5;
    hits.push({
      start: segment.start,
      end: segment.end,
      text: segment.text,
      score: Math.round(score * 1000) / 1000,
    });
  });
  return hits.sort((a, b) => b.score - a.score || a.start - b.start).slice(0, limit);
}

function validSegments(value: unknown): SearchSegment[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (segment): segment is SearchSegment =>
      typeof segment === "object" &&
      segment !== null &&
      Number.isFinite((segment as SearchSegment).start) &&
      Number.isFinite((segment as SearchSegment).end) &&
      typeof (segment as SearchSegment).text === "string"
  );
}

export async function searchProjectTranscripts(
  userId: string,
  projectId: string,
  query: string,
  limit = 10
): Promise<ProjectSearchHit[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2 || trimmed.length > 200) {
    throw new HttpError(400, "INVALID_SEARCH_QUERY", "Search text must be 2 to 200 characters");
  }
  const scope = await getAuthorizedProjectScope(userId, projectId, "read");
  const result = await pool.query<{
    media_asset_id: string;
    original_filename: string;
    content: { segments?: unknown };
  }>(
    `SELECT DISTINCT ON (c.media_asset_id)
            c.media_asset_id, m.original_filename, c.content
     FROM captions c
     JOIN media_assets m ON m.id = c.media_asset_id
     WHERE c.workspace_id = $1 AND c.project_id = $2
     ORDER BY c.media_asset_id, c.created_at DESC, c.id DESC`,
    [scope.workspaceId, projectId]
  );
  const hits: ProjectSearchHit[] = [];
  for (const row of result.rows) {
    for (const hit of rankSegments(validSegments(row.content?.segments), trimmed, limit)) {
      hits.push({
        ...hit,
        assetId: row.media_asset_id,
        filename: row.original_filename,
        source: "transcript",
      });
    }
  }
  let queryEmbedding: number[] | null = null;
  try {
    queryEmbedding = await embedSearchQuery(trimmed);
  } catch (error) {
    logger.warn("semantic_search_fallback", {
      projectId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  if (queryEmbedding) {
    const semanticRows = await pool.query<{
      media_asset_id: string;
      original_filename: string;
      start_seconds: number | string;
      end_seconds: number | string;
      content: string;
      embedding: number[];
    }>(
      `SELECT s.media_asset_id, m.original_filename, s.start_seconds,
              s.end_seconds, s.content, s.embedding
       FROM media_semantic_segments s
       JOIN media_assets m ON m.id = s.media_asset_id
       WHERE s.workspace_id = $1 AND s.project_id = $2
       ORDER BY s.start_seconds
       LIMIT 500`,
      [scope.workspaceId, projectId]
    );
    for (const row of semanticRows.rows) {
      const score = cosineSimilarity(queryEmbedding, row.embedding);
      if (score <= 0.2) continue;
      hits.push({
        start: Number(row.start_seconds),
        end: Number(row.end_seconds),
        text: row.content,
        score: Math.round(score * 1000) / 1000,
        assetId: row.media_asset_id,
        filename: row.original_filename,
        source: "visual",
      });
    }
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}
