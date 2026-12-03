import assert from "node:assert/strict";
import test from "node:test";
import {
  AiProviderError,
  createOpenAiCompatibleProvider,
} from "./openAiCompatibleProvider.js";

test("OpenAI-compatible provider sends structured requests and parses the response", async () => {
  let capturedUrl = "";
  let capturedAuthorization = "";
  let capturedBody: Record<string, unknown> = {};
  const provider = createOpenAiCompatibleProvider({
    baseUrl: "https://provider.example/v1/",
    model: "test-model",
    apiKey: "test-only-key",
    fetchImplementation: async (input, init) => {
      capturedUrl = String(input);
      capturedAuthorization = new Headers(init?.headers).get("authorization") ?? "";
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({
        model: "resolved-model",
        usage: { prompt_tokens: 41, completion_tokens: 13 },
        choices: [{ message: { content: "{\"kind\":\"answer\",\"message\":\"Ready\",\"operations\":[]}" } }],
      }), { status: 200 });
    },
  });
  const completion = await provider.complete([
    { role: "user", content: "Inspect this project" },
  ]);

  assert.equal(capturedUrl, "https://provider.example/v1/chat/completions");
  assert.equal(capturedAuthorization, "Bearer test-only-key");
  assert.equal(capturedBody.model, "test-model");
  assert.deepEqual(capturedBody.response_format, { type: "json_object" });
  assert.equal(completion.model, "resolved-model");
  assert.deepEqual(completion.usage, { inputTokens: 41, outputTokens: 13 });
  assert.match(completion.content, /"kind":"answer"/);
});

test("Groq chat provider sends GPT OSS 20B to the Groq chat endpoint", async () => {
  let endpoint = "";
  let authorization = "";
  let model = "";
  const provider = createOpenAiCompatibleProvider({
    baseUrl: "https://api.groq.com/openai/v1",
    model: "openai/gpt-oss-20b",
    apiKey: "test-groq-secret",
    providerName: "groq",
    apiKeyEnvironmentVariable: "GROQ_API_KEY",
    fetchImplementation: async (input, init) => {
      endpoint = String(input);
      authorization = new Headers(init?.headers).get("authorization") ?? "";
      model = (JSON.parse(String(init?.body)) as { model: string }).model;
      return new Response(JSON.stringify({
        choices: [{ message: { content: "{\"kind\":\"answer\",\"message\":\"Ready\",\"operations\":[]}" } }],
      }), { status: 200 });
    },
  });

  await provider.complete([{ role: "user", content: "Return an answer" }]);
  assert.equal(provider.name, "groq");
  assert.equal(endpoint, "https://api.groq.com/openai/v1/chat/completions");
  assert.equal(model, "openai/gpt-oss-20b");
  assert.equal(authorization, "Bearer test-groq-secret");
});

test("provider failures are explicit and do not expose response bodies", async () => {
  let attempts = 0;
  const provider = createOpenAiCompatibleProvider({
    baseUrl: "https://provider.example/v1",
    model: "test-model",
    apiKey: "test-only-key",
    fetchImplementation: async () => {
      attempts += 1;
      return new Response("sensitive provider detail", { status: 401 });
    },
  });

  await assert.rejects(
    provider.complete([{ role: "user", content: "Hello" }]),
    (error: unknown) =>
      error instanceof AiProviderError &&
      error.message.includes("HTTP 401") &&
      !error.message.includes("sensitive")
  );
  assert.equal(attempts, 1);
});

test("provider retries a transient server response once", async () => {
  let attempts = 0;
  const provider = createOpenAiCompatibleProvider({
    baseUrl: "https://provider.example/v1",
    model: "test-model",
    apiKey: "test-only-key",
    fetchImplementation: async () => {
      attempts += 1;
      if (attempts === 1) {
        return new Response("temporary failure", {
          status: 503,
          headers: { "retry-after": "0" },
        });
      }
      return new Response(JSON.stringify({
        choices: [{ message: { content: "{\"kind\":\"answer\",\"message\":\"Ready\",\"operations\":[]}" } }],
      }), { status: 200 });
    },
  });

  const completion = await provider.complete([
    { role: "user", content: "Try again" },
  ]);
  assert.equal(attempts, 2);
  assert.match(completion.content, /"kind":"answer"/);
});

test("provider retries a rate-limited response once", async () => {
  let attempts = 0;
  const provider = createOpenAiCompatibleProvider({
    baseUrl: "https://provider.example/v1",
    model: "test-model",
    apiKey: "test-only-key",
    fetchImplementation: async () => {
      attempts += 1;
      if (attempts === 1) {
        return new Response("rate limited", {
          status: 429,
          headers: { "retry-after": "0" },
        });
      }
      return new Response(JSON.stringify({
        choices: [{ message: { content: "{\"kind\":\"answer\",\"message\":\"Ready\",\"operations\":[]}" } }],
      }), { status: 200 });
    },
  });

  const completion = await provider.complete([
    { role: "user", content: "Try again" },
  ]);
  assert.equal(attempts, 2);
  assert.match(completion.content, /"kind":"answer"/);
});

test("provider reports a bounded request timeout without leaking details", async () => {
  const provider = createOpenAiCompatibleProvider({
    baseUrl: "https://provider.example/v1",
    model: "test-model",
    apiKey: "test-only-key",
    timeoutMs: 5,
    fetchImplementation: async (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new Error("private timeout detail"));
        }, { once: true });
      }),
  });

  await assert.rejects(
    provider.complete([{ role: "user", content: "Wait" }]),
    (error: unknown) =>
      error instanceof AiProviderError &&
      error.message === "AI provider request timed out"
  );
});

test("provider retries a transient connection failure once", async () => {
  let attempts = 0;
  const provider = createOpenAiCompatibleProvider({
    baseUrl: "https://provider.example/v1",
    model: "test-model",
    apiKey: "test-only-key",
    fetchImplementation: async () => {
      attempts += 1;
      if (attempts === 1) throw new TypeError("private network detail");
      return new Response(JSON.stringify({
        choices: [{ message: { content: "{\"kind\":\"answer\",\"message\":\"Ready\",\"operations\":[]}" } }],
      }), { status: 200 });
    },
  });

  const completion = await provider.complete([
    { role: "user", content: "Try again" },
  ]);
  assert.equal(attempts, 2);
  assert.match(completion.content, /"kind":"answer"/);
});

test("provider cannot be constructed without an explicitly configured model", () => {
  assert.throws(
    () => createOpenAiCompatibleProvider({
      baseUrl: "https://provider.example/v1",
      model: "",
      apiKey: "test-only-key",
    }),
    (error: unknown) =>
      error instanceof AiProviderError &&
      error.message.includes("AI_MODEL")
  );
});

test("provider cannot be constructed without an API key", () => {
  let requests = 0;
  assert.throws(
    () => createOpenAiCompatibleProvider({
      baseUrl: "https://provider.example/v1",
      model: "test-model",
      fetchImplementation: async () => {
        requests += 1;
        return new Response("unexpected", { status: 200 });
      },
    }),
    (error: unknown) =>
      error instanceof AiProviderError &&
      error.message.includes("OPENAI_API_KEY")
  );
  assert.equal(requests, 0);
});

test("provider rejects malformed response bodies without returning invented content", async () => {
  const provider = createOpenAiCompatibleProvider({
    baseUrl: "https://provider.example/v1",
    model: "test-model",
    apiKey: "test-only-key",
    fetchImplementation: async () => new Response("not-json", { status: 200 }),
  });

  await assert.rejects(
    provider.complete([{ role: "user", content: "Edit this project" }]),
    (error: unknown) =>
      error instanceof AiProviderError &&
      error.message === "AI provider returned invalid JSON"
  );
});
