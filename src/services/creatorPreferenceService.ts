import { pool } from "../config/database.js";
import { HttpError } from "../middleware/errorHandler.js";

export interface CreatorPreferences {
  aspectRatio: "16:9" | "9:16" | "1:1";
  brandColor: string;
  captionFontSize: number;
  captionFontColor: string;
  captionBackgroundColor: string;
  editingGuidance: string;
  learnFromEdits: boolean;
}

const defaultPreferences: CreatorPreferences = {
  aspectRatio: "16:9",
  brandColor: "#777cff",
  captionFontSize: 48,
  captionFontColor: "#ffffff",
  captionBackgroundColor: "#000000",
  editingGuidance: "",
  learnFromEdits: false,
};

function objectValue(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(400, "INVALID_PREFERENCES", "A preferences object is required");
  }
  return value as Record<string, unknown>;
}

function validatePreferences(value: unknown): CreatorPreferences {
  const input = objectValue(value);
  const allowed = new Set([
    "aspectRatio",
    "brandColor",
    "captionFontSize",
    "captionFontColor",
    "captionBackgroundColor",
    "editingGuidance",
    "learnFromEdits",
  ]);
  const unexpected = Object.keys(input).find((key) => !allowed.has(key));
  if (unexpected) {
    throw new HttpError(400, "INVALID_PREFERENCES", `Unsupported preference '${unexpected}'`);
  }

  const aspectRatio = input.aspectRatio ?? defaultPreferences.aspectRatio;
  if (aspectRatio !== "16:9" && aspectRatio !== "9:16" && aspectRatio !== "1:1") {
    throw new HttpError(400, "INVALID_ASPECT_RATIO", "aspectRatio must be 16:9, 9:16, or 1:1");
  }

  const colorValues = {
    brandColor: input.brandColor ?? defaultPreferences.brandColor,
    captionFontColor: input.captionFontColor ?? defaultPreferences.captionFontColor,
    captionBackgroundColor:
      input.captionBackgroundColor ?? defaultPreferences.captionBackgroundColor,
  };
  for (const [label, color] of Object.entries(colorValues)) {
    if (typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color)) {
      throw new HttpError(
        400,
        "INVALID_PREFERENCE_COLOR",
        `${label} must be a six-digit hex color`
      );
    }
  }

  const captionFontSize = input.captionFontSize ?? defaultPreferences.captionFontSize;
  if (
    typeof captionFontSize !== "number" ||
    !Number.isInteger(captionFontSize) ||
    captionFontSize < 6 ||
    captionFontSize > 180
  ) {
    throw new HttpError(
      400,
      "INVALID_CAPTION_SIZE",
      "captionFontSize must be between 6 and 180"
    );
  }

  const editingGuidance = input.editingGuidance ?? defaultPreferences.editingGuidance;
  if (typeof editingGuidance !== "string" || editingGuidance.length > 1000) {
    throw new HttpError(
      400,
      "INVALID_EDITING_GUIDANCE",
      "editingGuidance must be 1000 characters or fewer"
    );
  }

  return {
    aspectRatio,
    brandColor: colorValues.brandColor as string,
    captionFontSize,
    captionFontColor: colorValues.captionFontColor as string,
    captionBackgroundColor: colorValues.captionBackgroundColor as string,
    editingGuidance: editingGuidance.trim(),
    learnFromEdits: input.learnFromEdits === undefined
      ? defaultPreferences.learnFromEdits
      : typeof input.learnFromEdits === "boolean"
        ? input.learnFromEdits
        : (() => {
            throw new HttpError(
              400,
              "INVALID_LEARNING_PREFERENCE",
              "learnFromEdits must be a boolean"
            );
          })(),
  };
}

export async function getCreatorPreferences(
  userId: string
): Promise<CreatorPreferences> {
  const result = await pool.query<{ preferences: unknown }>(
    `SELECT preferences
     FROM creator_preferences
     WHERE user_id = $1 AND workspace_id IS NULL`,
    [userId]
  );
  const stored = result.rows[0]?.preferences;
  return stored === undefined
    ? { ...defaultPreferences }
    : validatePreferences(stored);
}

export async function saveCreatorPreferences(
  userId: string,
  value: unknown
): Promise<CreatorPreferences> {
  const preferences = validatePreferences(value);
  const result = await pool.query<{ preferences: unknown }>(
    `INSERT INTO creator_preferences (user_id, workspace_id, preferences)
     VALUES ($1, NULL, $2::jsonb)
     ON CONFLICT (user_id) WHERE workspace_id IS NULL
     DO UPDATE SET preferences = EXCLUDED.preferences, updated_at = NOW()
     RETURNING preferences`,
    [userId, JSON.stringify(preferences)]
  );
  const stored = result.rows[0]?.preferences;
  if (stored === undefined) throw new Error("Creator preferences were not saved");
  return validatePreferences(stored);
}
