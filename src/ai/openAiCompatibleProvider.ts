import { env } from "../config/env.js";
import type { AiCompletion, AiMessage, AiProvider } from "./types.js";

const requestTimeoutMs = 45_000;
const maxAttempts = 2;
const retryDelayMs = 250;

interface ProviderResponse {
  model?: unknown;
  usage?: {
    prompt_tokens?: unknown;
    completion_tokens?: unknown;
  };
  choices?: Array<{
    message?: {
      content?: unknown;
    };
  }>;
}

export class AiProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiProviderError";
  }
}

function retryAfterMs(response: Response, attempt: number): number {
  const retryAfter = response.headers.get("retry-after");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(1_000, seconds * 1_000);
    }

    const date = Date.parse(retryAfter);
    if (Number.isFinite(date)) {
      return Math.min(1_000, Math.max(0, date - Date.now()));
    }
  }
  return retryDelayMs * (attempt + 1);
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

export function createOpenAiCompatibleProvider(
  options: {
    baseUrl: string;
    model: string;
    apiKey?: string;
    apiKeyEnvironmentVariable?: string;
    providerName?: string;
    fetchImplementation?: typeof fetch;
    timeoutMs?: number;
  } = {
    baseUrl: env.ai.baseUrl,
    model: env.ai.model,
    apiKey: env.ai.apiKey,
  }
): AiProvider {
  const apiKey = options.apiKey?.trim();
  if (!apiKey) {
    throw new AiProviderError(
      `AI is not configured. Set ${options.apiKeyEnvironmentVariable ?? "OPENAI_API_KEY"} before using the provider.`
    );
  }
  if (!options.model) {
    throw new AiProviderError(
      "AI is not configured. Set AI_MODEL and configure a compatible provider."
    );
  }
  const fetchImplementation = options.fetchImplementation ?? fetch;
  const endpoint = `${options.baseUrl.replace(/\/+$/, "")}/chat/completions`;

  return {
    name: options.providerName ?? "openai-compatible",
    model: options.model,
    async complete(messages: AiMessage[]): Promise<AiCompletion> {
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        const controller = new AbortController();
        const timeout = setTimeout(
          () => controller.abort(),
          options.timeoutMs ?? requestTimeoutMs
        );
        let response: Response;
        try {
          response = await fetchImplementation(endpoint, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify({
              model: options.model,
              messages,
              temperature: 0.2,
              max_tokens: 3000,
              response_format: { type: "json_object" },
            }),
            signal: controller.signal,
          });
        } catch {
          clearTimeout(timeout);
          if (controller.signal.aborted) {
            throw new AiProviderError("AI provider request timed out");
          }
          if (attempt + 1 < maxAttempts) {
            await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
            continue;
          }
          throw new AiProviderError("AI provider could not be reached");
        }
        try {
          if (!response.ok) {
            if (isRetryableStatus(response.status) && attempt + 1 < maxAttempts) {
              const delay = retryAfterMs(response, attempt);
              await response.body?.cancel();
              await new Promise((resolve) => setTimeout(resolve, delay));
              continue;
            }
            throw new AiProviderError(
              `AI provider request failed with HTTP ${response.status}`
            );
          }

          let body: ProviderResponse;
          try {
            body = await response.json() as ProviderResponse;
          } catch {
            if (controller.signal.aborted) {
              throw new AiProviderError("AI provider request timed out");
            }
            throw new AiProviderError("AI provider returned invalid JSON");
          }
          const content = body.choices?.[0]?.message?.content;
          if (typeof content !== "string" || content.length === 0) {
            throw new AiProviderError("AI provider returned no structured response");
          }
          const inputTokens = body.usage?.prompt_tokens;
          const outputTokens = body.usage?.completion_tokens;
          return {
            content,
            model: typeof body.model === "string" ? body.model : options.model,
            usage: {
              ...(typeof inputTokens === "number" &&
                Number.isSafeInteger(inputTokens) &&
                inputTokens >= 0 && { inputTokens }),
              ...(typeof outputTokens === "number" &&
                Number.isSafeInteger(outputTokens) &&
                outputTokens >= 0 && { outputTokens }),
            },
          };
        } finally {
          clearTimeout(timeout);
        }
      }
      throw new AiProviderError("AI provider request failed after retry");
    },
  };
}
