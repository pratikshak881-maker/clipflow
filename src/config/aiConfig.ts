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
