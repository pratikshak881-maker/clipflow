import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { validateSettings } from "./renderService.js";

test("validateSettings accepts burnInCaptions with a valid captionAssetId on mp4", () => {
  const captionAssetId = randomUUID();
  const result = validateSettings({
    mode: "export",
    format: "mp4",
    burnInCaptions: true,
    captionAssetId,
  });
  assert.equal(result.burnInCaptions, true);
  assert.equal(result.captionAssetId, captionAssetId);
});

test("validateSettings rejects burnInCaptions without a captionAssetId", () => {
  assert.throws(
    () => validateSettings({ mode: "export", format: "mp4", burnInCaptions: true }),
    /captionAssetId is required/
  );
});

test("validateSettings preserves explicit production export quality", () => {
  assert.equal(
    validateSettings({ mode: "export", quality: "master" }).quality,
    "master"
  );
  assert.throws(
    () => validateSettings({ mode: "export", quality: "maximum" as "master" }),
    /quality is invalid/
  );
});

test("validateSettings rejects burnInCaptions on a non-mp4 format", () => {
  assert.throws(
    () =>
      validateSettings({
        mode: "export",
        format: "mp3",
        burnInCaptions: true,
        captionAssetId: randomUUID(),
      }),
    /burnInCaptions requires the mp4 format/
  );
});

test("validateSettings rejects an invalid captionAssetId", () => {
  assert.throws(
    () =>
      validateSettings({
        mode: "export",
        format: "mp4",
        burnInCaptions: true,
        captionAssetId: "not-a-uuid",
      }),
    /captionAssetId is invalid/
  );
});

test("validateSettings keeps enhanceAudio and rejects non-boolean values", () => {
  assert.equal(validateSettings({ mode: "export", enhanceAudio: true }).enhanceAudio, true);
  assert.throws(
    () => validateSettings({ mode: "export", enhanceAudio: "yes" as unknown as boolean }),
    /enhanceAudio must be a boolean/
  );
});

test("validateSettings omits caption fields when burnInCaptions is not set", () => {
  const result = validateSettings({ mode: "export", format: "mp4" });
  assert.equal(result.burnInCaptions, undefined);
  assert.equal(result.captionAssetId, undefined);
});
