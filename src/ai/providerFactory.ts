import { env } from "../config/env.js";
import { createOpenAiCompatibleProvider } from "./openAiCompatibleProvider.js";
import { createMockAiProvider } from "./mockAiProvider.js";
import type { AiProvider } from "./types.js";

export function createConfiguredAiProvider(): AiProvider {
  if (env.ai.provider === "mock") {
    return createMockAiProvider();
  }
  if (env.ai.provider === "groq") {
    return createOpenAiCompatibleProvider({
      baseUrl: env.ai.baseUrl,
      model: env.ai.model,
      apiKey: env.ai.apiKey,
      apiKeyEnvironmentVariable: "GROQ_API_KEY",
      providerName: "groq",
    });
  }
  return createOpenAiCompatibleProvider();
}
