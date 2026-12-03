import assert from "node:assert/strict";
import test from "node:test";
import {
  createGroqTranscriptionProvider,
  TranscriptionProviderError,
} from "./groqTranscriptionProvider.js";

test("Groq transcription uses its independent endpoint and configured Whisper model", async () => {
  let endpoint = "";
  let authorization = "";
  let model = "";
  let responseFormat = "";
  let fileName = "";
  const provider = createGroqTranscriptionProvider({
    baseUrl: "https://api.groq.com/openai/v1/",
    model: "whisper-large-v3-turbo",
    apiKey: "test-groq-secret",
    fetchImplementation: async (input, init) => {
      endpoint = String(input);
      authorization = new Headers(init?.headers).get("authorization") ?? "";
      const form = init?.body as FormData;
      model = String(form.get("model"));
      responseFormat = String(form.get("response_format"));
      fileName = (form.get("file") as File).name;
      return new Response(JSON.stringify({
        text: "Hello there",
        segments: [{ start: 0, end: 1.2, text: "Hello there" }],
      }), { status: 200 });
    },
  });

  const result = await provider.transcribe(
    new Uint8Array([1, 2, 3]),
    "speech.wav",
    "audio/wav"
  );
  assert.equal(endpoint, "https://api.groq.com/openai/v1/audio/transcriptions");
  assert.equal(authorization, "Bearer test-groq-secret");
  assert.equal(model, "whisper-large-v3-turbo");
  assert.equal(responseFormat, "verbose_json");
  assert.equal(fileName, "speech.wav");
  assert.deepEqual(result, {
    text: "Hello there",
    segments: [{ start: 0, end: 1.2, text: "Hello there" }],
    model: "whisper-large-v3-turbo",
  });
});

test("Groq transcription errors do not expose provider response bodies", async () => {
  const provider = createGroqTranscriptionProvider({
    baseUrl: "https://api.groq.com/openai/v1",
    model: "whisper-large-v3-turbo",
    apiKey: "test-groq-secret",
    fetchImplementation: async () =>
      new Response("private provider failure", { status: 401 }),
  });

  await assert.rejects(
    provider.transcribe(new Uint8Array([1]), "speech.wav", "audio/wav"),
    (error: unknown) =>
      error instanceof TranscriptionProviderError &&
      error.message === "Speech transcription failed with HTTP 401" &&
      !error.message.includes("private")
  );
});
