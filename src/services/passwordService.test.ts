import assert from "node:assert/strict";
import test from "node:test";
import { hashPassword, verifyPassword } from "./passwordService.js";

test("password hashes are salted and verify only the matching password", async () => {
  const password = "correct horse battery staple";
  const firstHash = await hashPassword(password);
  const secondHash = await hashPassword(password);

  assert.notEqual(firstHash, password);
  assert.notEqual(firstHash, secondHash);
  assert.equal(await verifyPassword(password, firstHash), true);
  assert.equal(await verifyPassword("different password", firstHash), false);
});

test("malformed password hashes are rejected", async () => {
  assert.equal(await verifyPassword("password", "malformed"), false);
  assert.equal(await verifyPassword("password", "short.short"), false);
});
