import assert from "node:assert/strict";
import test from "node:test";
import { PLANS } from "./accountService.js";

test("subscription plans expose predictable limits and prices", () => {
  assert.equal(PLANS.free.amountInr, 0);
  assert.equal(PLANS.free.projectLimit, 3);
  assert.equal(PLANS.free.monthlyExportLimit, 10);
  assert.equal(PLANS.free.maximumQuality, "standard");
  assert.equal(PLANS.pro_monthly.amountInr, 999);
  assert.equal(PLANS.pro_yearly.amountInr, 8999);
  assert.equal(PLANS.pro_monthly.maximumQuality, "master");
  assert.ok(PLANS.pro_yearly.storageLimitBytes > PLANS.pro_monthly.storageLimitBytes);
});
