import { pool } from "../config/database.js";
import { env } from "../config/env.js";
import {
  createOpenAiMediaProvider,
  MediaGenerationProviderError,
} from "../ai/openAiMediaProvider.js";
import type { StyleAnalysis } from "../ai/openAiMediaProvider.js";
import { HttpError } from "../middleware/errorHandler.js";
import { getAuthorizedProjectScope } from "./authorizationService.js";
import { getProjectMediaAsset } from "./mediaAssetService.js";
import { buildVisualSemantics, cosineSimilarity } from "./visualSemanticService.js";

export const MEME_TEMPLATES = [
  {
    id: "reaction",
    name: "Reaction reveal",
    description: "A person reacts to something surprising or funny, followed by a reveal.",
    primaryText: "WAIT FOR IT",
    secondaryText: "THE REVEAL",
  },
  {
    id: "before-after",
    name: "Before / after",
    description: "A clear comparison between an initial state and an improved or changed result.",
    primaryText: "BEFORE",
    secondaryText: "AFTER",
  },
  {
    id: "expectation-reality",
    name: "Expectation / reality",
    description: "A contrast between an ideal expectation and a disappointing or amusing reality.",
    primaryText: "EXPECTATION",
    secondaryText: "REALITY",
  },
  {
    id: "tutorial-hook",
    name: "Tutorial hook",
    description: "A person or demonstration introduces a useful step-by-step tip or transformation.",
    primaryText: "3 STEPS",
    secondaryText: "SAVE THIS",
  },
  {
    id: "product-reveal",
    name: "Product reveal",
    description: "A product, object, food, or finished result is revealed prominently.",
    primaryText: "THE RESULT",
    secondaryText: "WORTH IT",
  },
] as const;

export interface StyleReference {
  id: string;
  title: string;
  referenceType: "image" | "video";
  style: StyleAnalysis;
  createdAt: string;
}

export async function analyzeStyleReference(
  userId: string,
  projectId: string,
  assetId: string
): Promise<StyleReference> {
  const scope = await getAuthorizedProjectScope(userId, projectId, "edit");
  const asset = await getProjectMediaAsset(userId, projectId, assetId);
  if (!asset || !asset.mimeType.startsWith("video/")) {
    throw new HttpError(404, "MEDIA_NOT_FOUND", "Video reference not found");
  }
  const existing = await pool.query<{ id: string }>(
    `SELECT id FROM style_references
     WHERE workspace_id = $1 AND project_id = $2 AND media_asset_id = $3
     ORDER BY created_at DESC, id DESC LIMIT 1`,
    [scope.workspaceId, projectId, assetId]
  );
  const semantics = await buildVisualSemantics(userId, projectId, assetId);
  try {
    const style = await createOpenAiMediaProvider().analyzeStyle(
      semantics.map((segment) => segment.description)
    );
    const result = await pool.query<{
      id: string;
      title: string;
      reference_type: "image" | "video";
      style_attributes: StyleAnalysis;
      created_at: Date;
    }>(
      `INSERT INTO style_references
         (workspace_id, project_id, media_asset_id, created_by, title, reference_type, style_attributes)
       VALUES ($1, $2, $3, $4, $5, 'video', $6::jsonb)
       RETURNING id, title, reference_type, style_attributes, created_at`,
      [
        scope.workspaceId,
        projectId,
        assetId,
        userId,
        `Style reference ${(existing.rowCount ?? 0) + 1}`,
        JSON.stringify(style),
      ]
    );
    const row = result.rows[0];
    if (!row) throw new Error("Style reference was not saved");
    return {
      id: row.id,
      title: row.title,
      referenceType: row.reference_type,
      style: row.style_attributes,
      createdAt: row.created_at.toISOString(),
    };
  } catch (error) {
    if (error instanceof MediaGenerationProviderError) {
      throw new HttpError(502, "STYLE_ANALYSIS_FAILED", error.message);
    }
    throw error;
  }
}

export async function listStyleReferences(
  userId: string,
  projectId: string
): Promise<StyleReference[]> {
  const scope = await getAuthorizedProjectScope(userId, projectId, "read");
  const result = await pool.query<{
    id: string;
    title: string;
    reference_type: "image" | "video";
    style_attributes: StyleAnalysis;
    created_at: Date;
  }>(
    `SELECT id, title, reference_type, style_attributes, created_at
     FROM style_references
     WHERE workspace_id = $1 AND project_id = $2
     ORDER BY created_at DESC, id DESC`,
    [scope.workspaceId, projectId]
  );
  return result.rows.map((row) => ({
    id: row.id,
    title: row.title,
    referenceType: row.reference_type,
    style: row.style_attributes,
    createdAt: row.created_at.toISOString(),
  }));
}

let templateEmbeddings: Promise<Array<{ id: string; embedding: number[] }>> | null = null;

async function getTemplateEmbeddings() {
  templateEmbeddings ??= Promise.all(
    MEME_TEMPLATES.map(async (template) => ({
      id: template.id,
      embedding: await createOpenAiMediaProvider().embedText(template.description),
    }))
  ).catch((error: unknown) => {
    templateEmbeddings = null;
    throw error;
  });
  return templateEmbeddings;
}

export async function matchMemeTemplates(
  userId: string,
  projectId: string,
  assetId: string
) {
  const scope = await getAuthorizedProjectScope(userId, projectId, "read");
  if (!env.mediaGeneration.enabled) {
    throw new HttpError(
      503,
      "AI_MEDIA_NOT_CONFIGURED",
      "Template matching requires AI_MEDIA_API_KEY or OPENAI_API_KEY."
    );
  }
  const result = await pool.query<{ embedding: number[] }>(
    `SELECT embedding
     FROM media_semantic_segments
     WHERE workspace_id = $1 AND project_id = $2 AND media_asset_id = $3
     ORDER BY start_seconds`,
    [scope.workspaceId, projectId, assetId]
  );
  if (result.rowCount === 0) {
    throw new HttpError(
      409,
      "VISUAL_INDEX_REQUIRED",
      "Index visual content before matching templates"
    );
  }
  try {
    const templates = await getTemplateEmbeddings();
    return templates
      .map((template) => ({
        ...MEME_TEMPLATES.find((candidate) => candidate.id === template.id)!,
        score: Math.max(
          ...result.rows.map((row) => cosineSimilarity(row.embedding, template.embedding))
        ),
      }))
      .sort((left, right) => right.score - left.score);
  } catch (error) {
    if (error instanceof MediaGenerationProviderError) {
      throw new HttpError(502, "TEMPLATE_MATCH_FAILED", error.message);
    }
    throw error;
  }
}
