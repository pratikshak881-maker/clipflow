import assert from "node:assert/strict";
import test from "node:test";
import type { Request, Response } from "express";
import { errorHandler } from "./errorHandler.js";

function run(error: unknown): { status: number; code: string } {
  let status = 0;
  let body: { error?: { code?: string } } = {};
  const res = {
    headersSent: false,
    status(value: number) {
      status = value;
      return this;
    },
    json(value: typeof body) {
      body = value;
      return this;
    },
  } as unknown as Response;
  errorHandler(error, { method: "POST", path: "/x" } as Request, res, () => {});
  return { status, code: body.error?.code ?? "" };
}

test("oversized and malformed JSON bodies map to 413 and 400, not 500", () => {
  assert.deepEqual(run(Object.assign(new Error("big"), { type: "entity.too.large" })), {
    status: 413,
    code: "PAYLOAD_TOO_LARGE",
  });
  assert.deepEqual(run(Object.assign(new Error("bad"), { type: "entity.parse.failed" })), {
    status: 400,
    code: "INVALID_JSON",
  });
  assert.equal(run(new Error("boom")).status, 500);
});
