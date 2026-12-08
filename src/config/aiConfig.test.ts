import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import {
  resolveAiConfiguration,
  resolveGroqTranscriptionConfiguration,
  resolveMediaGenerationConfiguration,
} from "./aiConfig.js";

const baseConfiguration = {
  nodeEnv: "development",
  provider: "openai-compatible",
  baseUrl: "https://api.openai.com/v1",
};

function loadEnvironment(
  overrides: Record<string, string>
): ReturnType<typeof spawnSync> {
  return spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      "const { env } = await import('./src/config/env.ts'); console.log(JSON.stringify({ provider: env.ai.provider, model: env.ai.model }));",
    ],
    {
      cwd: process.cwd(),
      encoding: "utf8",
      env: {
        ...process.env,
        DATABASE_URL: "postgresql://config-test.invalid/clipflow",
        NODE_ENV: "development",
        CORS_ORIGINS: "",
        AI_BASE_URL: "https://api.openai.com/v1",
        GROQ_BASE_URL: "https://api.groq.com/openai/v1",
        GROQ_TRANSCRIPTION_MODEL: "whisper-large-v3-turbo",
        GROQ_API_KEY: "",
        AI_PROVIDER: "openai-compatible",
        AI_API_KEY: "",
        OPENAI_API_KEY: "",
        AI_MODEL: "gpt-4.1-mini",
        ...overrides,
      },
    }
  );
}

test("OpenAI provider configuration requires an API key", () => {
  assert.throws(
    () => resolveAiConfiguration({
      ...baseConfiguration,
      model: "gpt-4.1-mini",
    }),
    /OPENAI_API_KEY must be set/
  );
});

test("startup reports a missing OPENAI_API_KEY without displaying a key", () => {
  const result = loadEnvironment({ OPENAI_API_KEY: "" });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;

  assert.notEqual(result.status, 0);
  assert.match(output, /OPENAI_API_KEY must be set/);
  assert.doesNotMatch(output, /unit-test-secret/);
});

test("startup reports a missing AI_MODEL", () => {
  const result = loadEnvironment({
    OPENAI_API_KEY: "unit-test-secret",
    AI_MODEL: "",
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;

  assert.notEqual(result.status, 0);
  assert.match(output, /AI_MODEL must be set/);
  assert.doesNotMatch(output, /unit-test-secret/);
});

test("startup rejects an invalid model identifier", () => {
  const result = loadEnvironment({
    OPENAI_API_KEY: "unit-test-secret",
    AI_MODEL: "invalid model",
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;

  assert.notEqual(result.status, 0);
  assert.match(output, /AI_MODEL has an invalid model identifier format/);
  assert.doesNotMatch(output, /unit-test-secret/);
});

test("startup accepts OPENAI_API_KEY and AI_MODEL without printing credentials", () => {
  const result = loadEnvironment({
    OPENAI_API_KEY: "unit-test-secret",
    AI_MODEL: "gpt-4.1-mini",
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;

  assert.equal(result.status, 0, output);
  assert.match(output, /"provider":"openai-compatible"/);
  assert.match(output, /"model":"gpt-4.1-mini"/);
  assert.doesNotMatch(output, /unit-test-secret/);
});

test("startup selects mock mode when development credentials are absent", () => {
  const result = loadEnvironment({
    AI_PROVIDER: "",
    OPENAI_API_KEY: "",
    AI_API_KEY: "",
    AI_MODEL: "",
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;

  assert.equal(result.status, 0, output);
  assert.match(output, /"provider":"mock"/);
  assert.match(output, /"model":"mock-development"/);
});

test("OpenAI provider configuration requires a model", () => {
  assert.throws(
    () => resolveAiConfiguration({
      ...baseConfiguration,
      apiKey: "test-only-key",
    }),
    /AI_MODEL must be set/
  );
});

test("invalid model identifiers are rejected", () => {
  assert.throws(
    () => resolveAiConfiguration({
      ...baseConfiguration,
      apiKey: "test-only-key",
      model: "gpt 4.1 mini",
    }),
    /AI_MODEL has an invalid model identifier format/
  );
});

test("complete provider configuration is accepted without exposing the key in errors", () => {
  const configuration = resolveAiConfiguration({
    ...baseConfiguration,
    apiKey: "test-only-key",
    model: "gpt-4.1-mini",
  });

  assert.equal(configuration.provider, "openai-compatible");
  assert.equal(configuration.model, "gpt-4.1-mini");
  assert.equal(configuration.apiKey, "test-only-key");
  assert.equal(configuration.enabled, true);
});

test("development without provider credentials selects mock mode", () => {
  const configuration = resolveAiConfiguration({
    nodeEnv: "development",
    baseUrl: "https://api.openai.com/v1",
  });

  assert.equal(configuration.provider, "mock");
  assert.equal(configuration.model, "mock-development");
  assert.equal(configuration.apiKey, "");
  assert.equal(configuration.enabled, true);
});

test("production rejects missing provider credentials instead of falling back to mock", () => {
  assert.throws(
    () => resolveAiConfiguration({
      nodeEnv: "production",
      baseUrl: "https://api.openai.com/v1",
    }),
    /OPENAI_API_KEY must be set/
  );
});

test("legacy AI_API_KEY remains accepted for existing local configurations", () => {
  const configuration = resolveAiConfiguration({
    ...baseConfiguration,
    legacyApiKey: "legacy-test-only-key",
    model: "gpt-4.1-mini",
  });

  assert.equal(configuration.provider, "openai-compatible");
  assert.equal(configuration.apiKey, "legacy-test-only-key");
});

test("Groq configuration accepts the specified chat model without exposing its key", () => {
  const configuration = resolveAiConfiguration({
    nodeEnv: "development",
    provider: "groq",
    groqApiKey: "test-groq-secret",
    model: "openai/gpt-oss-20b",
    baseUrl: "https://api.groq.com/openai/v1",
  });

  assert.equal(configuration.provider, "groq");
  assert.equal(configuration.model, "openai/gpt-oss-20b");
  assert.equal(configuration.baseUrl, "https://api.groq.com/openai/v1");
  assert.equal(configuration.apiKey, "test-groq-secret");
});

test("Groq startup requires GROQ_API_KEY and does not reuse an OpenAI key", () => {
  assert.throws(
    () => resolveAiConfiguration({
      nodeEnv: "development",
      provider: "groq",
      apiKey: "preserved-openai-secret",
      model: "openai/gpt-oss-20b",
      baseUrl: "https://api.groq.com/openai/v1",
    }),
    (error: unknown) =>
      error instanceof Error &&
      error.message === "GROQ_API_KEY must be set when AI_PROVIDER=groq" &&
      !error.message.includes("preserved-openai-secret")
  );
});

test("Groq startup accepts exact provider and model settings without logging credentials", () => {
  const result = loadEnvironment({
    AI_PROVIDER: "groq",
    AI_MODEL: "openai/gpt-oss-20b",
    GROQ_BASE_URL: "https://api.groq.com/openai/v1",
    GROQ_TRANSCRIPTION_MODEL: "whisper-large-v3-turbo",
    GROQ_API_KEY: "test-groq-secret",
    OPENAI_API_KEY: "preserved-openai-secret",
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;

  assert.equal(result.status, 0, output);
  assert.match(output, /"provider":"groq"/);
  assert.match(output, /"model":"openai\/gpt-oss-20b"/);
  assert.doesNotMatch(output, /test-groq-secret|preserved-openai-secret/);
});

test("Groq transcription configuration keeps Whisper separate from the chat model", () => {
  const configuration = resolveGroqTranscriptionConfiguration({
    apiKey: "test-groq-secret",
    model: "whisper-large-v3-turbo",
    baseUrl: "https://api.groq.com/openai/v1",
  });
  assert.equal(configuration.provider, "groq");
  assert.equal(configuration.model, "whisper-large-v3-turbo");
  assert.equal(configuration.enabled, true);
  assert.throws(
    () => resolveGroqTranscriptionConfiguration({
      apiKey: "test-groq-secret",
      model: "not a valid model",
      baseUrl: "https://api.groq.com/openai/v1",
    }),
    /GROQ_TRANSCRIPTION_MODEL has an invalid or missing model identifier/
  );
});

test("media generation configuration is optional and validates separate models", () => {
  const disabled = resolveMediaGenerationConfiguration({
    baseUrl: "https://api.openai.com/v1",
  });
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.imageModel, "gpt-image-1");
  assert.equal(disabled.speechModel, "gpt-4o-mini-tts");

  const enabled = resolveMediaGenerationConfiguration({
    apiKey: "media-test-key",
    imageModel: "image-model",
    speechModel: "speech-model",
    visionModel: "vision-model",
    embeddingModel: "embedding-model",
    defaultVoice: "nova",
    baseUrl: "https://api.openai.com/v1",
  });
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.defaultVoice, "nova");
  assert.equal(enabled.visionModel, "vision-model");
  assert.equal(enabled.embeddingModel, "embedding-model");
  assert.throws(
    () => resolveMediaGenerationConfiguration({
      baseUrl: "https://api.openai.com/v1",
      imageModel: "invalid model",
    }),
    /AI_IMAGE_MODEL/
  );
});
