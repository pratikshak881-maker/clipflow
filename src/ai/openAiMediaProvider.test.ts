import assert from "node:assert/strict";
import test from "node:test";
import { createOpenAiMediaProvider } from "./openAiMediaProvider.js";

const base = {
  apiKey: "test-key",
  baseUrl: "https://provider.example/v1",
  imageModel: "image-model",
  speechModel: "speech-model",
  visionModel: "vision-model",
  embeddingModel: "embedding-model",
};

test("media provider generates a base64 image and sends the expected model", async () => {
  const fetchImplementation: typeof fetch = async (url, init) => {
    assert.equal(url, "https://provider.example/v1/images/generations");
    assert.equal((init?.headers as Record<string, string>).authorization, "Bearer test-key");
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    assert.equal(body.model, "image-model");
    return new Response(JSON.stringify({
      data: [{ b64_json: Buffer.from("image-bytes").toString("base64") }],
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const provider = createOpenAiMediaProvider({ ...base, fetchImplementation });
  const image = await provider.generateImage("A clean product scene");
  assert.equal(Buffer.from(image.bytes).toString(), "image-bytes");
});

test("media provider returns speech bytes and propagates provider failures", async () => {
  const successFetch: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    assert.equal(body.voice, "nova");
    assert.equal(body.model, "speech-model");
    return new Response(Uint8Array.from([1, 2, 3]), { status: 200 });
  };
  const success = createOpenAiMediaProvider({
    ...base,
    fetchImplementation: successFetch,
  });
  assert.deepEqual([...((await success.generateSpeech("Hello", "nova")).bytes)], [1, 2, 3]);

  const failure = createOpenAiMediaProvider({
    ...base,
    fetchImplementation: async () => new Response("no", { status: 429 }),
  });
  await assert.rejects(
    () => failure.generateImage("Scene"),
    /HTTP 429/
  );
});

test("media provider requires a configured API key", () => {
  assert.throws(
    () => createOpenAiMediaProvider({ ...base, apiKey: "" }),
    /not configured/
  );
});

test("media provider returns a normalized largest-face focus position", async () => {
  const provider = createOpenAiMediaProvider({
    ...base,
    fetchImplementation: async (url, init) => {
      assert.equal(url, "https://provider.example/v1/chat/completions");
      const body = JSON.parse(String(init?.body)) as {
        model: string;
        messages: Array<{ role: string }>;
      };
      assert.equal(body.model, "vision-model");
      assert.equal(body.messages[0]?.role, "system");
      return new Response(JSON.stringify({
        choices: [{ message: { content: "{\"x\":0.72}" } }],
      }), { status: 200 });
    },
  });
  assert.equal(
    await provider.detectFaceFocus(Uint8Array.from([1, 2]), "image/jpeg"),
    0.72
  );
});

test("face focus validation rejects out-of-range provider coordinates", async () => {
  const provider = createOpenAiMediaProvider({
    ...base,
    fetchImplementation: async () => new Response(JSON.stringify({
      choices: [{ message: { content: "{\"x\":1.2}" } }],
    }), { status: 200 }),
  });
  await assert.rejects(
    () => provider.detectFaceFocus(Uint8Array.from([1]), "image/jpeg"),
    /invalid focus position/
  );
});

test("media provider describes frames and creates embeddings", async () => {
  const provider = createOpenAiMediaProvider({
    ...base,
    fetchImplementation: async (url) => {
      if (String(url).endsWith("/chat/completions")) {
        return new Response(JSON.stringify({
          choices: [{ message: { content: "A presenter beside a laptop in a bright studio." } }],
        }), { status: 200 });
      }
      assert.equal(String(url), "https://provider.example/v1/embeddings");
      return new Response(JSON.stringify({
        data: [{ embedding: [0.1, 0.2, 0.3] }],
      }), { status: 200 });
    },
  });
  assert.match(
    await provider.describeImage(Uint8Array.from([1]), "image/jpeg"),
    /presenter/
  );
  assert.deepEqual(await provider.embedText("presenter"), [0.1, 0.2, 0.3]);
});

test("style analysis validates editable recommendations", async () => {
  const provider = createOpenAiMediaProvider({
    ...base,
    fetchImplementation: async () => new Response(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            effect: "cinematic",
            brightness: -0.02,
            contrast: 1.18,
            saturation: 0.9,
            fadeSeconds: 0.4,
            summary: "Low saturation with subtle contrast and short fades.",
          }),
        },
      }],
    }), { status: 200 }),
  });
  assert.deepEqual(await provider.analyzeStyle(["A moody studio"]), {
    effect: "cinematic",
    brightness: -0.02,
    contrast: 1.18,
    saturation: 0.9,
    fadeSeconds: 0.4,
    summary: "Low saturation with subtle contrast and short fades.",
  });
});

test("style analysis rejects unsupported generated effects", async () => {
  const provider = createOpenAiMediaProvider({
    ...base,
    fetchImplementation: async () => new Response(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            effect: "custom-lut",
            brightness: 0,
            contrast: 1,
            saturation: 1,
            fadeSeconds: 0,
            summary: "Unsupported",
          }),
        },
      }],
    }), { status: 200 }),
  });
  await assert.rejects(
    () => provider.analyzeStyle(["A frame"]),
    /invalid recommendation/
  );
});
