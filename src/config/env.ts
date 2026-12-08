import dotenv from "dotenv";
import {
  resolveAiConfiguration,
  resolveGroqTranscriptionConfiguration,
  resolveMediaGenerationConfiguration,
} from "./aiConfig.js";

dotenv.config();

// "true" trusts exactly one proxy hop (the bundled nginx); a number sets the hop count.
function parseTrustProxy(value: string | undefined): boolean | number {
  const trimmed = value?.trim().toLowerCase();
  if (trimmed === "true") return 1;
  const hops = Number(trimmed);
  return trimmed && Number.isInteger(hops) && hops > 0 ? hops : false;
}

const databaseUrl = process.env.DATABASE_URL?.trim();
if (!databaseUrl) {
  throw new Error("DATABASE_URL must be set");
}

const nodeEnv = process.env.NODE_ENV ?? "development";
if (!["development", "test", "production"].includes(nodeEnv)) {
  throw new Error("NODE_ENV must be development, test, or production");
}

const portValue = process.env.PORT ?? "5000";
const port = Number(portValue);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be an integer between 1 and 65535");
}

const corsOrigins = (process.env.CORS_ORIGINS ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

for (const origin of corsOrigins) {
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    throw new Error(`CORS_ORIGINS contains an invalid origin: ${origin}`);
  }

  if (
    !["http:", "https:"].includes(parsedOrigin.protocol) ||
    parsedOrigin.origin !== origin
  ) {
    throw new Error(`CORS_ORIGINS must contain origins only: ${origin}`);
  }
}

if (nodeEnv === "production" && corsOrigins.length === 0) {
  throw new Error("CORS_ORIGINS must be set in production");
}

function validatedBaseUrl(value: string, settingName: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${settingName} must be a valid HTTP(S) URL`);
  }
  if (
    !["http:", "https:"].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error(`${settingName} must use HTTP or HTTPS without credentials or query values`);
  }
  return parsed.toString().replace(/\/+$/, "");
}

const groqBaseUrl = validatedBaseUrl(
  process.env.GROQ_BASE_URL?.trim() || "https://api.groq.com/openai/v1",
  "GROQ_BASE_URL"
);
const aiBaseUrl = validatedBaseUrl(
  process.env.AI_BASE_URL?.trim() || "https://api.openai.com/v1",
  "AI_BASE_URL"
);
const mediaBaseUrl = validatedBaseUrl(
  process.env.AI_MEDIA_BASE_URL?.trim() || "https://api.openai.com/v1",
  "AI_MEDIA_BASE_URL"
);
const provider = process.env.AI_PROVIDER;
const aiConfiguration = resolveAiConfiguration({
  nodeEnv,
  provider,
  apiKey: process.env.OPENAI_API_KEY,
  legacyApiKey: process.env.AI_API_KEY,
  groqApiKey: process.env.GROQ_API_KEY,
  model: process.env.AI_MODEL,
  baseUrl: provider?.trim() === "groq" ? groqBaseUrl : aiBaseUrl,
});
const transcriptionConfiguration = resolveGroqTranscriptionConfiguration({
  apiKey: process.env.GROQ_API_KEY,
  model: process.env.GROQ_TRANSCRIPTION_MODEL?.trim() || "whisper-large-v3-turbo",
  baseUrl: groqBaseUrl,
});
const mediaGenerationConfiguration = resolveMediaGenerationConfiguration({
  apiKey: process.env.AI_MEDIA_API_KEY || process.env.OPENAI_API_KEY,
  imageModel: process.env.AI_IMAGE_MODEL,
  speechModel: process.env.AI_SPEECH_MODEL,
  visionModel: process.env.AI_VISION_MODEL,
  embeddingModel: process.env.AI_EMBEDDING_MODEL,
  defaultVoice: process.env.AI_SPEECH_VOICE,
  baseUrl: mediaBaseUrl,
});

export const env = Object.freeze({
  databaseUrl,
  nodeEnv,
  isProduction: nodeEnv === "production",
  port,
  corsOrigins,
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
  ai: aiConfiguration,
  transcription: transcriptionConfiguration,
  mediaGeneration: mediaGenerationConfiguration,
});
