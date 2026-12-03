import type { AiProvider } from "./types.js";

export function createMockAiProvider(): AiProvider {
  return {
    name: "mock",
    model: "mock-development",
    async complete() {
      return {
        content: JSON.stringify({
          kind: "answer",
          message:
            "Development mock AI is active. Configure a provider API key and AI_MODEL for provider-backed responses.",
          operations: [],
        }),
        model: "mock-development",
      };
    },
  };
}
