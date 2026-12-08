import type { PoolClient } from "pg";
import { pool } from "../config/database.js";
import type { EditingTimeline } from "./timelineValidator.js";

export interface LearnedPreference {
  key: string;
  value: unknown;
  evidenceCount: number;
  confidence: number;
  lastSeenAt: string;
}

interface Signal {
  key: string;
  value: string | number;
}

function mode<T extends string | number>(values: T[]): T | undefined {
  if (values.length === 0) return undefined;
  const counts = new Map<T, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts.entries()].sort((left, right) => right[1] - left[1])[0]?.[0];
}

export function deriveCreatorSignals(timeline: EditingTimeline): Signal[] {
  const clips = timeline.tracks.flatMap((track) => track.clips);
  const visualClips = clips.filter((clip) => clip.type !== "audio");
  const textClips = clips.filter((clip) => clip.type === "text");
  const signals: Signal[] = [];
  signals.push({
    key: "aspect_ratio",
    value:
      timeline.width === timeline.height
        ? "1:1"
        : timeline.height > timeline.width
          ? "9:16"
          : "16:9",
  });
  const effect = mode(
    visualClips
      .map((clip) => clip.properties.effect)
      .filter((value): value is string =>
        typeof value === "string" && value !== "none"
      )
  );
  if (effect) signals.push({ key: "preferred_effect", value: effect });
  const fontSize = mode(
    textClips
      .map((clip) => clip.properties.fontSize)
      .filter((value): value is number => typeof value === "number")
  );
  if (fontSize !== undefined) {
    signals.push({ key: "caption_font_size", value: fontSize });
  }
  const animation = visualClips.some(
    (clip) => clip.keyframes.some((frame) => frame.property === "x")
  )
    ? "slide"
    : visualClips.some(
          (clip) => clip.keyframes.some((frame) => frame.property === "scale")
        )
      ? "pop"
      : visualClips.some(
            (clip) => clip.keyframes.some((frame) => frame.property === "opacity")
          )
        ? "fade"
        : undefined;
  if (animation) signals.push({ key: "preferred_animation", value: animation });
  const videoDurations = visualClips
    .filter((clip) => clip.type === "video")
    .map((clip) => clip.duration);
  if (videoDurations.length > 0) {
    const average = videoDurations.reduce((sum, value) => sum + value, 0) /
      videoDurations.length;
    signals.push({
      key: "clip_pace",
      value: average <= 5 ? "fast" : average <= 20 ? "balanced" : "deliberate",
    });
  }
  return signals;
}

export async function recordCreatorLearning(
  client: PoolClient,
  userId: string,
  timeline: EditingTimeline
): Promise<void> {
  const preference = await client.query<{ preferences: { learnFromEdits?: unknown } }>(
    `SELECT preferences FROM creator_preferences
     WHERE user_id = $1 AND workspace_id IS NULL`,
    [userId]
  );
  if (preference.rows[0]?.preferences.learnFromEdits !== true) return;
  for (const signal of deriveCreatorSignals(timeline)) {
    const valueLabel = String(signal.value);
    await client.query(
      `INSERT INTO learned_creator_preferences
         (user_id, preference_key, preference_value, evidence_count, confidence)
       VALUES ($1, $2, $3::jsonb, 1, 0.125)
       ON CONFLICT (user_id, preference_key)
       DO UPDATE SET
         evidence_count = learned_creator_preferences.evidence_count + 1,
         preference_value = jsonb_set(
           learned_creator_preferences.preference_value,
           ARRAY[$4],
           to_jsonb(COALESCE(
             (learned_creator_preferences.preference_value ->> $4)::integer,
             0
           ) + 1),
           true
         ),
         confidence = LEAST(
           1,
           (learned_creator_preferences.evidence_count + 1)::double precision / 8
         ),
         last_seen_at = NOW()`,
      [userId, signal.key, JSON.stringify({ [valueLabel]: 1 }), valueLabel]
    );
  }
}

export async function listLearnedPreferences(
  userId: string
): Promise<LearnedPreference[]> {
  const result = await pool.query<{
    preference_key: string;
    preference_value: unknown;
    evidence_count: number;
    confidence: number;
    last_seen_at: Date;
  }>(
    `SELECT preference_key, preference_value, evidence_count, confidence, last_seen_at
     FROM learned_creator_preferences
     WHERE user_id = $1
     ORDER BY confidence DESC, evidence_count DESC, preference_key`,
    [userId]
  );
  return result.rows.map((row) => {
    const counts = row.preference_value &&
      typeof row.preference_value === "object" &&
      !Array.isArray(row.preference_value)
      ? row.preference_value as Record<string, unknown>
      : {};
    const dominant = Object.entries(counts).sort(
      (left, right) => Number(right[1]) - Number(left[1])
    )[0];
    const dominantCount = Number(dominant?.[1] ?? 0);
    const rawValue = dominant?.[0] ?? null;
    const numericValue = rawValue !== null && /^-?\d+(?:\.\d+)?$/.test(rawValue)
      ? Number(rawValue)
      : rawValue;
    return {
      key: row.preference_key,
      value: numericValue,
      evidenceCount: row.evidence_count,
      confidence: Math.min(
        1,
        row.confidence * (row.evidence_count > 0 ? dominantCount / row.evidence_count : 0)
      ),
      lastSeenAt: row.last_seen_at.toISOString(),
    };
  });
}

export async function resetLearnedPreferences(userId: string): Promise<void> {
  await pool.query(
    "DELETE FROM learned_creator_preferences WHERE user_id = $1",
    [userId]
  );
}
