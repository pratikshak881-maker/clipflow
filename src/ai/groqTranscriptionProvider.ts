import { env } from "../config/env.js";

export interface TranscriptionSegment {
  start: number;
  end: number;
  text: string;
}

export interface TranscriptionResult {
  text: string;
  segments: TranscriptionSegment[];
  model: string;
}

interface GroqTranscriptionResponse {
  text?: unknown;
  segments?: unknown;
}

export class TranscriptionProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TranscriptionProviderError";
  }
}

export function createGroqTranscriptionProvider(
  options: {
    baseUrl: string;
    model: string;
    apiKey?: string;
    fetchImplementation?: typeof fetch;
    timeoutMs?: number;
  } = {
    baseUrl: env.transcription.baseUrl,
    model: env.transcription.model,
    apiKey: env.transcription.apiKey,
  }
) {
  const apiKey = options.apiKey?.trim();
  if (!apiKey) {
    throw new TranscriptionProviderError(
      "Speech transcription is not configured. Set GROQ_API_KEY."
    );
  }
  if (!options.model) {
    throw new TranscriptionProviderError(
      "Speech transcription is not configured. Set GROQ_TRANSCRIPTION_MODEL."
    );
  }
  const fetchImplementation = options.fetchImplementation ?? fetch;
  const endpoint = `${options.baseUrl.replace(/\/+$/, "")}/audio/transcriptions`;

  return {
    name: "groq-transcription" as const,
    model: options.model,
    async transcribe(
      audio: Uint8Array,
      filename: string,
      mimeType: string
    ): Promise<TranscriptionResult> {
      if (audio.byteLength === 0 || !filename.trim() || !mimeType.trim()) {
        throw new TranscriptionProviderError(
          "A non-empty audio file, filename, and MIME type are required"
        );
      }

      const form = new FormData();
      form.append("model", options.model);
      form.append("response_format", "verbose_json");
      form.append(
        "file",
        new Blob([Uint8Array.from(audio)], { type: mimeType }),
        filename
      );

      const controller = new AbortController();
      const timeout = setTimeout(
        () => controller.abort(),
        options.timeoutMs ?? 120_000
      );
      try {
        let response: Response;
        try {
          response = await fetchImplementation(endpoint, {
            method: "POST",
            headers: { Authorization: `Bearer ${apiKey}` },
            body: form,
            signal: controller.signal,
          });
        } catch {
          if (controller.signal.aborted) {
            throw new TranscriptionProviderError("Speech transcription timed out");
          }
          throw new TranscriptionProviderError(
            "Speech transcription provider could not be reached"
          );
        }

        if (!response.ok) {
          throw new TranscriptionProviderError(
            `Speech transcription failed with HTTP ${response.status}`
          );
        }

        let body: GroqTranscriptionResponse;
        try {
          body = await response.json() as GroqTranscriptionResponse;
        } catch {
          if (controller.signal.aborted) {
            throw new TranscriptionProviderError("Speech transcription timed out");
          }
          throw new TranscriptionProviderError(
            "Speech transcription provider returned invalid JSON"
          );
        }
        if (typeof body.text !== "string") {
          throw new TranscriptionProviderError(
            "Speech transcription provider returned no transcript"
          );
        }
        const segments = Array.isArray(body.segments)
          ? body.segments.flatMap((item): TranscriptionSegment[] => {
              if (
                typeof item !== "object" ||
                item === null ||
                !("start" in item) ||
                !("end" in item) ||
                !("text" in item) ||
                typeof item.start !== "number" ||
                !Number.isFinite(item.start) ||
                typeof item.end !== "number" ||
                !Number.isFinite(item.end) ||
                item.end < item.start ||
                typeof item.text !== "string"
              ) {
                return [];
              }
              return [{ start: item.start, end: item.end, text: item.text }];
            })
          : [];
        return { text: body.text, segments, model: options.model };
      } finally {
        clearTimeout(timeout);
      }
    },
  };
}
