import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { TranscriptionProviderError } from "../ai/groqTranscriptionProvider.js";
import { HttpError } from "../middleware/errorHandler.js";
import type {
  SpeechTranscriber,
  TranscriptionServiceDependencies,
} from "./transcriptionService.js";
import { listProjectCaptions, transcribeProjectMedia } from "./transcriptionService.js";

const userId = "test-user";
const projectId = "test-project";
const assetId = "test-asset";
const fixtureStorageKey = "test-video.mp4";

// Generates the media fixture when absent so the suite also runs on a clean checkout (CI).
test.before(async () => {
  const fixturePath = path.resolve("uploads", fixtureStorageKey);
  try {
    await fs.access(fixturePath);
    return;
  } catch {
    await fs.mkdir(path.dirname(fixturePath), { recursive: true });
  }
  execFileSync("ffmpeg", [
    "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "testsrc=size=320x240:rate=24",
    "-f", "lavfi", "-i", "sine=frequency=1000:sample_rate=48000",
    "-t", "2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
    "-y", fixturePath,
  ]);
});
const transcript = {
  text: "A test transcript.",
  segments: [{ start: 0, end: 1, text: "A test transcript." }],
  model: "test-whisper-model",
};

function dependencies(
  overrides: Partial<TranscriptionServiceDependencies> = {}
): TranscriptionServiceDependencies {
  const transcriber: SpeechTranscriber = {
    async transcribe(audio) {
      assert.ok(audio.byteLength > 0);
      return transcript;
    },
  };
  return {
    authorizeProjectScope: async (_userId, _projectId, permission) => {
      assert.equal(permission, "edit");
      return { workspaceId: "test-workspace", role: "owner" };
    },
    getProjectMediaAsset: async () => ({
      storageKey: fixtureStorageKey,
      mimeType: "video/mp4",
    }),
    transcriberFactory: () => transcriber,
    saveCaption: async () => ({
      id: "test-caption",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    }),
    ...overrides,
  };
}

async function transcriptionTempDirectories(): Promise<Set<string>> {
  const entries = await fs.readdir(os.tmpdir());
  return new Set(entries.filter((entry) => entry.startsWith("clipflow-transcription-")));
}

test("transcription extracts audio, returns timed text, persists its scoped caption, and cleans temporary files", async () => {
  const before = await transcriptionTempDirectories();
  let savedInput:
    | {
        workspaceId: string;
        projectId: string;
        assetId: string;
        userId: string;
        transcription: typeof transcript;
      }
    | undefined;
  const result = await transcribeProjectMedia(
    userId,
    projectId,
    assetId,
    dependencies({
      saveCaption: async (input) => {
        savedInput = input;
        return {
          id: "saved-caption",
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
        };
      },
    })
  );
  const after = await transcriptionTempDirectories();

  assert.deepEqual(result, {
    id: "saved-caption",
    projectId,
    mediaAssetId: assetId,
    text: transcript.text,
    segments: transcript.segments,
    model: transcript.model,
    createdAt: "2026-01-01T00:00:00.000Z",
  });
  assert.deepEqual(savedInput, {
    workspaceId: "test-workspace",
    projectId,
    assetId,
    userId,
    transcription: transcript,
  });
  assert.deepEqual([...after].filter((entry) => !before.has(entry)), []);
});

test("transcription rejects unsupported media types before invoking the provider", async () => {
  let providerCalled = false;
  await assert.rejects(
    transcribeProjectMedia(
      userId,
      projectId,
      assetId,
      dependencies({
        getProjectMediaAsset: async () => ({
          storageKey: fixtureStorageKey,
          mimeType: "image/png",
        }),
        transcriberFactory: () => {
          providerCalled = true;
          throw new Error("Provider must not be constructed");
        },
      })
    ),
    (error: unknown) =>
      error instanceof HttpError &&
      error.statusCode === 415 &&
      error.code === "MEDIA_TYPE_NOT_SUPPORTED"
  );
  assert.equal(providerCalled, false);
});

test("transcription denies unauthorized users before asset lookup", async () => {
  let assetLookupCalled = false;
  await assert.rejects(
    transcribeProjectMedia(
      userId,
      projectId,
      assetId,
      dependencies({
        authorizeProjectScope: async () => {
          throw new HttpError(403, "PROJECT_PERMISSION_DENIED", "Forbidden");
        },
        getProjectMediaAsset: async () => {
          assetLookupCalled = true;
          return undefined;
        },
      })
    ),
    (error: unknown) =>
      error instanceof HttpError && error.statusCode === 403
  );
  assert.equal(assetLookupCalled, false);
});

test("transcription provider failures are surfaced without persisting captions", async () => {
  let saveCalled = false;
  const failingTranscriber: SpeechTranscriber = {
    async transcribe() {
      throw new TranscriptionProviderError("Speech transcription failed with HTTP 429");
    },
  };
  await assert.rejects(
    transcribeProjectMedia(
      userId,
      projectId,
      assetId,
      dependencies({
        transcriberFactory: () => failingTranscriber,
        saveCaption: async () => {
          saveCalled = true;
          throw new Error("Caption persistence must not run");
        },
      })
    ),
    (error: unknown) =>
      error instanceof HttpError &&
      error.statusCode === 502 &&
      error.code === "TRANSCRIPTION_FAILED"
  );
  assert.equal(saveCalled, false);
});

test("database failures are propagated and temporary audio is cleaned", async () => {
  const before = await transcriptionTempDirectories();
  const databaseError = new Error("Database unavailable");
  await assert.rejects(
    transcribeProjectMedia(
      userId,
      projectId,
      assetId,
      dependencies({
        saveCaption: async () => {
          throw databaseError;
        },
      })
    ),
    (error: unknown) => error === databaseError
  );
  const after = await transcriptionTempDirectories();
  assert.deepEqual([...after].filter((entry) => !before.has(entry)), []);
});

test("saved captions are listed with read permission and malformed rows are skipped", async () => {
  const rows = [
    {
      id: "c1",
      project_id: projectId,
      media_asset_id: assetId,
      content: { ...transcript },
      created_at: new Date("2026-01-02T03:04:05.000Z"),
    },
    {
      id: "c2",
      project_id: projectId,
      media_asset_id: "other-asset",
      content: { text: "broken" },
      created_at: new Date("2026-01-02T03:04:05.000Z"),
    },
  ];
  let queried: unknown[] = [];
  const captions = await listProjectCaptions(userId, projectId, {
    authorizeProjectScope: async (_user, _project, permission) => {
      assert.equal(permission, "read");
      return { workspaceId: "test-workspace", role: "viewer" };
    },
    query: async (_sql, params) => {
      queried = params;
      return { rows };
    },
  });
  assert.deepEqual(queried, ["test-workspace", projectId]);
  assert.equal(captions.length, 1);
  assert.equal(captions[0]?.mediaAssetId, assetId);
  assert.equal(captions[0]?.segments.length, 1);
  assert.equal(captions[0]?.createdAt, "2026-01-02T03:04:05.000Z");
});
