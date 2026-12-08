import { env } from "../config/env.js";

interface ImageGenerationResponse {
  data?: Array<{ b64_json?: unknown }>;
}

interface VisionResponse {
  choices?: Array<{
    message?: {
      content?: unknown;
    };
  }>;
}

interface EmbeddingResponse {
  data?: Array<{ embedding?: unknown }>;
}

export class MediaGenerationProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MediaGenerationProviderError";
  }
}

export interface GeneratedSpeech {
  bytes: Uint8Array;
  contentType: "audio/mpeg";
}

export interface GeneratedImage {
  bytes: Uint8Array;
  contentType: "image/png";
}

export interface StyleAnalysis {
  effect: "none" | "cinematic" | "vivid" | "warm" | "cool" | "noir";
  brightness: number;
  contrast: number;
  saturation: number;
  fadeSeconds: number;
  summary: string;
}

export function createOpenAiMediaProvider(
  options: {
    apiKey: string;
    baseUrl: string;
    imageModel: string;
    speechModel: string;
    visionModel?: string;
    embeddingModel?: string;
    fetchImplementation?: typeof fetch;
    timeoutMs?: number;
  } = {
    apiKey: env.mediaGeneration.apiKey,
    baseUrl: env.mediaGeneration.baseUrl,
    imageModel: env.mediaGeneration.imageModel,
    speechModel: env.mediaGeneration.speechModel,
    visionModel: env.mediaGeneration.visionModel,
    embeddingModel: env.mediaGeneration.embeddingModel,
  }
) {
  const apiKey = options.apiKey.trim();
  if (!apiKey) {
    throw new MediaGenerationProviderError(
      "AI media generation is not configured. Set AI_MEDIA_API_KEY or OPENAI_API_KEY."
    );
  }
  const fetchImplementation = options.fetchImplementation ?? fetch;
  const timeoutMs = options.timeoutMs ?? 120_000;

  async function postJson<T>(
    endpoint: string,
    body: Record<string, unknown>,
    parse: (response: Response) => Promise<T>
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      let response: Response;
      try {
        response = await fetchImplementation(
          `${options.baseUrl.replace(/\/+$/, "")}/${endpoint}`,
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${apiKey}`,
              "content-type": "application/json",
            },
            body: JSON.stringify(body),
            signal: controller.signal,
          }
        );
      } catch {
        throw new MediaGenerationProviderError(
          controller.signal.aborted
            ? "AI media generation timed out"
            : "AI media generation provider could not be reached"
        );
      }
      if (!response.ok) {
        throw new MediaGenerationProviderError(
          `AI media generation failed with HTTP ${response.status}`
        );
      }
      try {
        return await parse(response);
      } catch (error) {
        if (error instanceof MediaGenerationProviderError) throw error;
        throw new MediaGenerationProviderError(
          controller.signal.aborted
            ? "AI media generation timed out"
            : "AI media generation provider returned an invalid response"
        );
      }
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async generateImage(prompt: string): Promise<GeneratedImage> {
      const body = await postJson<ImageGenerationResponse>(
        "images/generations",
        {
          model: options.imageModel,
          prompt,
          n: 1,
          size: "1536x1024",
        },
        (response) => response.json() as Promise<ImageGenerationResponse>
      );
      const encoded = body.data?.[0]?.b64_json;
      if (typeof encoded !== "string" || !encoded) {
        throw new MediaGenerationProviderError(
          "Image generation provider returned no image"
        );
      }
      try {
        return {
          bytes: Uint8Array.from(Buffer.from(encoded, "base64")),
          contentType: "image/png",
        };
      } catch {
        throw new MediaGenerationProviderError(
          "Image generation provider returned invalid image data"
        );
      }
    },

    async generateSpeech(text: string, voice: string): Promise<GeneratedSpeech> {
      const bytes = await postJson(
        "audio/speech",
        {
          model: options.speechModel,
          input: text,
          voice,
          response_format: "mp3",
        },
        async (response) => new Uint8Array(await response.arrayBuffer())
      );
      if (bytes.byteLength === 0) {
        throw new MediaGenerationProviderError(
          "Speech generation provider returned no audio"
        );
      }
      return { bytes, contentType: "audio/mpeg" };
    },

    async detectFaceFocus(image: Uint8Array, mimeType: string): Promise<number | null> {
      const body = await postJson<VisionResponse>(
        "chat/completions",
        {
          model: options.visionModel ?? "gpt-4.1-mini",
          temperature: 0,
          response_format: { type: "json_object" },
          max_tokens: 80,
          messages: [
            {
              role: "system",
              content:
                "Locate the largest clearly visible human face in an image. " +
                "Return JSON only as {\"x\": number|null}, where x is the face center " +
                "from 0 (left edge) to 1 (right edge). Do not identify the person. " +
                "Return {\"x\":null} if no face is clear.",
            },
            {
              role: "user",
              content: [
                { type: "text", text: "Find the horizontal center of the largest face." },
                {
                  type: "image_url",
                  image_url: {
                    url: `data:${mimeType};base64,${Buffer.from(image).toString("base64")}`,
                  },
                },
              ],
            },
          ],
        },
        (response) => response.json() as Promise<VisionResponse>
      );
      const content = body.choices?.[0]?.message?.content;
      if (typeof content !== "string") {
        throw new MediaGenerationProviderError(
          "Face detection provider returned no result"
        );
      }
      let result: { x?: unknown };
      try {
        result = JSON.parse(content) as { x?: unknown };
      } catch {
        throw new MediaGenerationProviderError(
          "Face detection provider returned invalid JSON"
        );
      }
      if (result.x === null) return null;
      if (
        typeof result.x !== "number" ||
        !Number.isFinite(result.x) ||
        result.x < 0 ||
        result.x > 1
      ) {
        throw new MediaGenerationProviderError(
          "Face detection provider returned an invalid focus position"
        );
      }
      return result.x;
    },

    async describeImage(image: Uint8Array, mimeType: string): Promise<string> {
      const body = await postJson<VisionResponse>(
        "chat/completions",
        {
          model: options.visionModel ?? "gpt-4.1-mini",
          temperature: 0,
          max_tokens: 180,
          messages: [
            {
              role: "system",
              content:
                "Describe the visible scene in one concise paragraph for semantic video search. " +
                "Include people, actions, setting, objects, text when legible, and visual mood. " +
                "Do not identify real people or infer sensitive personal traits.",
            },
            {
              role: "user",
              content: [
                { type: "text", text: "Describe this video frame." },
                {
                  type: "image_url",
                  image_url: {
                    url: `data:${mimeType};base64,${Buffer.from(image).toString("base64")}`,
                  },
                },
              ],
            },
          ],
        },
        (response) => response.json() as Promise<VisionResponse>
      );
      const content = body.choices?.[0]?.message?.content;
      if (typeof content !== "string" || !content.trim()) {
        throw new MediaGenerationProviderError(
          "Visual understanding provider returned no description"
        );
      }
      return content.trim();
    },

    async embedText(text: string): Promise<number[]> {
      const body = await postJson<EmbeddingResponse>(
        "embeddings",
        {
          model: options.embeddingModel ?? "text-embedding-3-small",
          input: text,
        },
        (response) => response.json() as Promise<EmbeddingResponse>
      );
      const embedding = body.data?.[0]?.embedding;
      if (
        !Array.isArray(embedding) ||
        embedding.length === 0 ||
        embedding.some((value) => typeof value !== "number" || !Number.isFinite(value))
      ) {
        throw new MediaGenerationProviderError(
          "Embedding provider returned an invalid vector"
        );
      }
      return embedding as number[];
    },

    async analyzeStyle(descriptions: string[]): Promise<StyleAnalysis> {
      const body = await postJson<VisionResponse>(
        "chat/completions",
        {
          model: options.visionModel ?? "gpt-4.1-mini",
          temperature: 0,
          response_format: { type: "json_object" },
          max_tokens: 240,
          messages: [
            {
              role: "system",
              content:
                "Turn visual descriptions into an editable video style recommendation. " +
                "Return JSON only with effect one of none, cinematic, vivid, warm, cool, noir; " +
                "brightness from -0.25 to 0.25, contrast 0.7 to 1.5, saturation 0.5 to 1.7, " +
                "fadeSeconds 0 to 1.5, and a concise summary. Do not imitate a named creator or brand.",
            },
            {
              role: "user",
              content: `Reference frame descriptions: ${JSON.stringify(descriptions.slice(0, 12))}`,
            },
          ],
        },
        (response) => response.json() as Promise<VisionResponse>
      );
      const content = body.choices?.[0]?.message?.content;
      if (typeof content !== "string") {
        throw new MediaGenerationProviderError(
          "Style analysis provider returned no recommendation"
        );
      }
      let result: Record<string, unknown>;
      try {
        result = JSON.parse(content) as Record<string, unknown>;
      } catch {
        throw new MediaGenerationProviderError(
          "Style analysis provider returned invalid JSON"
        );
      }
      const effect = result.effect;
      const brightness = result.brightness;
      const contrast = result.contrast;
      const saturation = result.saturation;
      const fadeSeconds = result.fadeSeconds;
      const summary = result.summary;
      if (
        typeof effect !== "string" ||
        !["none", "cinematic", "vivid", "warm", "cool", "noir"].includes(effect) ||
        typeof brightness !== "number" || brightness < -0.25 || brightness > 0.25 ||
        typeof contrast !== "number" || contrast < 0.7 || contrast > 1.5 ||
        typeof saturation !== "number" || saturation < 0.5 || saturation > 1.7 ||
        typeof fadeSeconds !== "number" || fadeSeconds < 0 || fadeSeconds > 1.5 ||
        typeof summary !== "string" || !summary.trim() || summary.length > 500
      ) {
        throw new MediaGenerationProviderError(
          "Style analysis provider returned an invalid recommendation"
        );
      }
      return {
        effect: effect as StyleAnalysis["effect"],
        brightness,
        contrast,
        saturation,
        fadeSeconds,
        summary: summary.trim(),
      };
    },
  };
}
