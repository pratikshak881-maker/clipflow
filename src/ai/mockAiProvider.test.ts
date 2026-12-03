import assert from "node:assert/strict";
import test from "node:test";
import { createMockAiProvider } from "./mockAiProvider.js";

test("development mock provider returns a safe answer without network access", async () => {
  const provider = createMockAiProvider();
  const result = await provider.complete([{ role: "user", content: "Hello" }]);

  assert.equal(provider.name, "mock");
  assert.equal(provider.model, "mock-development");
  assert.deepEqual(JSON.parse(result.content), {
    kind: "answer",
    message:
      "Development mock AI is active. Configure a provider API key and AI_MODEL for provider-backed responses.",
    operations: [],
  });
});
