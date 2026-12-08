export type AiProviderMode = "mock" | "openai-compatible" | "groq";

export interface AiConfiguration {
  provider: AiProviderMode;
  model: string;
  apiKey: string;
  baseUrl: string;
  enabled: boolean;
}

export interface TranscriptionConfiguration {
  provider: "groq";
  model: string;
  apiKey: string;
  baseUrl: string;
  enabled: boolean;
}

export interface MediaGenerationConfiguration {
  provider: "openai-compatible";
  apiKey: string;
  baseUrl: string;
  imageModel: string;
  speechModel: string;
  visionModel: string;
  embeddingModel: string;
  defaultVoice: string;
  enabled: boolean;
}

interface AiConfigurationInput {
  nodeEnv: string;
  provider?: string | undefined;
  apiKey?: string | undefined;
  legacyApiKey?: string | undefined;
  groqApiKey?: string | undefined;
  model?: string | undefined;
  baseUrl: string;
}

const modelIdentifierPattern = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;

export function resolveAiConfiguration(
  input: AiConfigurationInput
): AiConfiguration {
  const requestedProvider = input.provider?.trim();
  const openAiApiKey = input.apiKey?.trim() || input.legacyApiKey?.trim() || "";
  const groqApiKey = input.groqApiKey?.trim() || "";
  const provider = requestedProvider
    ? requestedProvider
    : input.nodeEnv === "production" || openAiApiKey || groqApiKey || input.model
      ? "openai-compatible"
      : "mock";
  const apiKey = provider === "groq" ? groqApiKey : openAiApiKey;
  const model = input.model?.trim() || "";

  if (provider !== "mock" && provider !== "openai-compatible" && provider !== "groq") {
    throw new Error("AI_PROVIDER must be mock, openai-compatible, or groq");
  }
  if (input.nodeEnv === "production" && provider === "mock") {
    throw new Error("AI_PROVIDER=mock is only available outside production");
  }
  if (model && !modelIdentifierPattern.test(model)) {
    throw new Error("AI_MODEL has an invalid model identifier format");
  }
  if (provider === "openai-compatible") {
    if (!apiKey) {
      throw new Error(
        "OPENAI_API_KEY must be set when AI_PROVIDER=openai-compatible"
      );
    }
    if (!model) {
      throw new Error(
        "AI_MODEL must be set when AI_PROVIDER=openai-compatible"
      );
    }
    if (/[\r\n]/.test(apiKey)) {
      throw new Error("OPENAI_API_KEY contains invalid newline characters");
    }
  }
  if (provider === "groq") {
    if (!apiKey) {
      throw new Error("GROQ_API_KEY must be set when AI_PROVIDER=groq");
    }
    if (!model) {
      throw new Error("AI_MODEL must be set when AI_PROVIDER=groq");
    }
    if (/[\r\n]/.test(apiKey)) {
      throw new Error("GROQ_API_KEY contains invalid newline characters");
    }
  }

  return Object.freeze({
    provider,
    model: provider === "mock" ? model || "mock-development" : model,
    apiKey: provider === "mock" ? "" : apiKey,
    baseUrl: input.baseUrl,
    enabled: true,
  });
}

export function resolveGroqTranscriptionConfiguration(input: {
  apiKey?: string | undefined;
  model?: string | undefined;
  baseUrl: string;
}): TranscriptionConfiguration {
  const model = input.model?.trim() || "";
  const apiKey = input.apiKey?.trim() || "";
  if (!model || !modelIdentifierPattern.test(model)) {
    throw new Error("GROQ_TRANSCRIPTION_MODEL has an invalid or missing model identifier");
  }
  if (/[\r\n]/.test(apiKey)) {
    throw new Error("GROQ_API_KEY contains invalid newline characters");
  }
  return Object.freeze({
    provider: "groq",
    model,
    apiKey,
    baseUrl: input.baseUrl,
    enabled: Boolean(apiKey),
  });
}

export function resolveMediaGenerationConfiguration(input: {
  apiKey?: string | undefined;
  imageModel?: string | undefined;
  speechModel?: string | undefined;
  visionModel?: string | undefined;
  embeddingModel?: string | undefined;
  defaultVoice?: string | undefined;
  baseUrl: string;
}): MediaGenerationConfiguration {
  const apiKey = input.apiKey?.trim() ?? "";
  const imageModel = input.imageModel?.trim() || "gpt-image-1";
  const speechModel = input.speechModel?.trim() || "gpt-4o-mini-tts";
  const visionModel = input.visionModel?.trim() || "gpt-4.1-mini";
  const embeddingModel = input.embeddingModel?.trim() || "text-embedding-3-small";
  const defaultVoice = input.defaultVoice?.trim() || "alloy";
  for (const [name, model] of [
    ["AI_IMAGE_MODEL", imageModel],
    ["AI_SPEECH_MODEL", speechModel],
    ["AI_VISION_MODEL", visionModel],
    ["AI_EMBEDDING_MODEL", embeddingModel],
  ] as const) {
    if (!modelIdentifierPattern.test(model)) {
      throw new Error(`${name} has an invalid model identifier`);
    }
  }
  if (/[\r\n]/.test(apiKey)) {
    throw new Error("AI_MEDIA_API_KEY or OPENAI_API_KEY contains invalid newline characters");
  }
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(defaultVoice)) {
    throw new Error("AI_SPEECH_VOICE has an invalid voice identifier");
  }
  return Object.freeze({
    provider: "openai-compatible",
    apiKey,
    baseUrl: input.baseUrl,
    imageModel,
    speechModel,
    visionModel,
    embeddingModel,
    defaultVoice,
    enabled: Boolean(apiKey),
  });
}
