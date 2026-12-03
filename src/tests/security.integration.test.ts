import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { unlink } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import pg from "pg";
import ffmpeg from "fluent-ffmpeg";
import type { AiProvider } from "../ai/types.js";
import type { TranscriptionResult } from "../ai/groqTranscriptionProvider.js";
import type { SpeechTranscriber } from "../services/transcriptionService.js";

const apiBase = process.env.CLIPFLOW_TEST_API_URL;
const databaseUrl = process.env.DATABASE_URL;
const pool =
  apiBase && databaseUrl
    ? new pg.Pool({ connectionString: databaseUrl })
    : undefined;

interface TestAccount {
  email: string;
  password: string;
  userId?: string;
  cookie?: string;
}

async function responseJson(response: Response): Promise<any> {
  return response.json();
}

async function registerAccount(account: TestAccount): Promise<void> {
  const response = await fetch(`${apiBase}/api/v1/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: account.email, password: account.password }),
  });
  assert.equal(response.status, 201);
  const data = await responseJson(response);
  account.userId = data.user.id;
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  account.cookie = cookie;
}

async function createProject(account: TestAccount): Promise<{
  workspaceId: string;
  projectId: string;
}> {
  const response = await fetch(`${apiBase}/api/v1/workspaces`, {
    headers: { cookie: account.cookie! },
  });
  assert.equal(response.status, 200);
  const data = await responseJson(response);
  const workspaceId = data.workspaces[0]?.id as string | undefined;
  assert.ok(workspaceId);

  const projectResponse = await fetch(
    `${apiBase}/api/v1/workspaces/${workspaceId}/projects`,
    {
      method: "POST",
      headers: {
        cookie: account.cookie!,
        "content-type": "application/json",
      },
      body: JSON.stringify({ title: "Security integration project" }),
    }
  );
  assert.equal(projectResponse.status, 201);
  const projectData = await responseJson(projectResponse);
  return { workspaceId, projectId: projectData.project.id as string };
}

test(
  "legacy upload and job media routes require authentication and enforce tenant access",
  { skip: !apiBase || !databaseUrl },
  async () => {
    const accounts: TestAccount[] = [0, 1].map(() => ({
      email: `security-test-${randomUUID()}@example.invalid`,
      password: `CLIPflow-${randomUUID()}!`,
    }));
    const createdFiles = new Set<string>();
    const createdOutputs = new Set<string>();
    const renderJobs = new Map<string, { account: TestAccount; projectId: string }>();

    try {
      const {
        processAssistantWorkflow,
        processPendingAssistantRenders,
      } = await import("../services/aiEditingService.js");
      const { transcribeProjectMedia } = await import(
        "../services/transcriptionService.js"
      );
      const unauthenticatedUpload = await fetch(
        `${apiBase}/api/upload?workspaceId=00000000-0000-4000-8000-000000000001&projectId=00000000-0000-4000-8000-000000000002`,
        { method: "POST" }
      );
      assert.equal(unauthenticatedUpload.status, 401);
      assert.equal(
        (await fetch(`${apiBase}/api/jobs`)).status,
        401
      );
      assert.equal(
        (
          await fetch(
            `${apiBase}/api/v1/projects/00000000-0000-4000-8000-000000000001/timeline`
          )
        ).status,
        401
      );
      assert.equal(
        (
          await fetch(
            `${apiBase}/api/v1/projects/00000000-0000-4000-8000-000000000001/media/00000000-0000-4000-8000-000000000002/transcription`,
            { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }
          )
        ).status,
        401
      );
      assert.equal(
        (
          await fetch(
            `${apiBase}/api/v1/projects/00000000-0000-4000-8000-000000000001/assistant/messages`,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ prompt: "Trim the opening" }),
            }
          )
        ).status,
        401
      );

      await registerAccount(accounts[0]!);
      await registerAccount(accounts[1]!);
      const firstScope = await createProject(accounts[0]!);
      const secondScope = await createProject(accounts[1]!);
      assert.equal(
        (
          await fetch(
            `${apiBase}/api/v1/projects/${firstScope.projectId}/media/not-a-uuid/transcription`,
            {
              method: "POST",
              headers: {
                cookie: accounts[0]!.cookie!,
                "content-type": "application/json",
              },
              body: "{}",
            }
          )
        ).status,
        400
      );
      assert.equal(
        (
          await fetch(`${apiBase}/api/v1/workspaces/not-a-uuid/projects`, {
            headers: { cookie: accounts[0]!.cookie! },
          })
        ).status,
        400
      );
      assert.equal(
        (
          await fetch(
            `${apiBase}/api/upload?workspaceId=${firstScope.workspaceId}&projectId=not-a-uuid`,
            { method: "POST", headers: { cookie: accounts[0]!.cookie! } }
          )
        ).status,
        400
      );

      const fixturePath = path.resolve("uploads", "test-video.mp4");
      const fixture = await (await import("node:fs/promises")).readFile(fixturePath);
      const form = new FormData();
      form.append("video", new Blob([fixture], { type: "video/mp4" }), "fixture.mp4");
      const uploadResponse = await fetch(
        `${apiBase}/api/upload?workspaceId=${firstScope.workspaceId}&projectId=${firstScope.projectId}`,
        { method: "POST", headers: { cookie: accounts[0]!.cookie! }, body: form }
      );
      assert.equal(uploadResponse.status, 201);
      const uploadData = await responseJson(uploadResponse);
      const job = uploadData.job as { id: string; filename: string; thumbnail?: string };
      createdFiles.add(job.filename);

      const foreignUpload = await fetch(
        `${apiBase}/api/upload?workspaceId=${firstScope.workspaceId}&projectId=${firstScope.projectId}`,
        { method: "POST", headers: { cookie: accounts[1]!.cookie! } }
      );
      assert.equal(foreignUpload.status, 404);

      const jobUrl = `${apiBase}/api/jobs/${job.id}`;
      assert.equal(
        (await fetch(jobUrl, { headers: { cookie: accounts[1]!.cookie! } })).status,
        404
      );
      const listResponse = await fetch(`${apiBase}/api/jobs`, {
        headers: { cookie: accounts[1]!.cookie! },
      });
      assert.equal(listResponse.status, 200);
      assert.equal((await responseJson(listResponse)).jobs.length, 0);

      const foreignVideoUrl = `${apiBase}/api/jobs/video/${encodeURIComponent(job.filename)}`;
      assert.equal(
        (
          await fetch(foreignVideoUrl, {
            headers: { cookie: accounts[1]!.cookie! },
          })
        ).status,
        404
      );
      assert.ok(
        (
          await fetch(
            `${apiBase}/api/jobs/video/${encodeURIComponent("..\\secret.mp4")}`,
            { headers: { cookie: accounts[0]!.cookie! } }
          )
        ).status >= 400
      );

      const ownJobResponse = await fetch(jobUrl, {
        headers: { cookie: accounts[0]!.cookie! },
      });
      assert.equal(ownJobResponse.status, 200);
      const ownJobData = await responseJson(ownJobResponse);
      assert.equal(ownJobData.job.id, job.id);

      let completedJob = ownJobData.job as typeof job & { status: string };
      for (let attempt = 0; attempt < 30 && completedJob.status !== "completed"; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        const statusResponse = await fetch(jobUrl, {
          headers: { cookie: accounts[0]!.cookie! },
        });
        assert.equal(statusResponse.status, 200);
        completedJob = (await responseJson(statusResponse)).job;
        if (completedJob.status === "failed") {
          assert.fail("Authorized video upload did not process successfully");
        }
      }
      assert.equal(completedJob.status, "completed");
      if (completedJob.thumbnail) {
        createdFiles.add(path.basename(completedJob.thumbnail));
        const thumbnailUrl = `${apiBase}/api/jobs/download-thumbnail/${encodeURIComponent(path.basename(completedJob.thumbnail))}`;
        assert.equal(
          (
            await fetch(thumbnailUrl, {
              headers: { cookie: accounts[1]!.cookie! },
            })
          ).status,
          404
        );
        assert.equal(
          (
            await fetch(thumbnailUrl, {
              headers: { cookie: accounts[0]!.cookie! },
            })
          ).status,
          200
        );
      }

      const rangeResponse = await fetch(
        `${apiBase}/api/jobs/video/${encodeURIComponent(job.filename)}`,
        {
          headers: { cookie: accounts[0]!.cookie!, range: "bytes=0-9" },
        }
      );
      assert.equal(rangeResponse.status, 206);
      assert.equal((await rangeResponse.arrayBuffer()).byteLength, 10);
      assert.ok(secondScope.workspaceId !== firstScope.workspaceId);

      assert.ok(pool);
      const assetResult = await pool.query<{ id: string }>(
        `SELECT id FROM media_assets
         WHERE workspace_id = $1 AND project_id = $2 AND storage_key = $3`,
        [firstScope.workspaceId, firstScope.projectId, job.filename]
      );
      const assetId = assetResult.rows[0]?.id;
      assert.ok(assetId);
      const projectApi = `/api/v1/projects/${firstScope.projectId}`;
      const transcriptionPath = `${projectApi}/media/${assetId}/transcription`;
      const foreignTranscription = await fetch(`${apiBase}${transcriptionPath}`, {
        method: "POST",
        headers: {
          cookie: accounts[1]!.cookie!,
          "content-type": "application/json",
        },
        body: "{}",
      });
      assert.equal(foreignTranscription.status, 404);
      const testTranscriber: SpeechTranscriber = {
        async transcribe(audio): Promise<TranscriptionResult> {
          assert.ok(audio.byteLength > 0);
          return {
            text: "A verified integration transcript.",
            segments: [{ start: 0, end: 1, text: "A verified integration transcript." }],
            model: "test-whisper-model",
          };
        },
      };
      const generatedCaption = await transcribeProjectMedia(
        accounts[0]!.userId!,
        firstScope.projectId,
        assetId,
        { transcriberFactory: () => testTranscriber }
      );
      assert.equal(generatedCaption.text, "A verified integration transcript.");
      const savedCaption = await pool.query<{
        content: { text?: string; segments?: unknown[] };
        source: string;
      }>(
        `SELECT content, source FROM captions
         WHERE workspace_id = $1 AND project_id = $2 AND media_asset_id = $3
         ORDER BY created_at DESC LIMIT 1`,
        [firstScope.workspaceId, firstScope.projectId, assetId]
      );
      assert.equal(savedCaption.rows[0]?.source, "groq-whisper-test-whisper-model");
      assert.equal(savedCaption.rows[0]?.content.text, "A verified integration transcript.");
      assert.equal(savedCaption.rows[0]?.content.segments?.length, 1);
      const requestJson = (
        account: TestAccount,
        route: string,
        method: string,
        body?: unknown,
        extraHeaders: Record<string, string> = {}
      ) =>
        fetch(`${apiBase}${route}`, {
          method,
          headers: {
            cookie: account.cookie!,
            ...(body !== undefined && { "content-type": "application/json" }),
            ...extraHeaders,
          },
          ...(body !== undefined && { body: JSON.stringify(body) }),
        });

      const defaultPreferencesResponse = await requestJson(
        accounts[0]!,
        "/api/v1/preferences",
        "GET"
      );
      assert.equal(defaultPreferencesResponse.status, 200);
      assert.equal(
        (await responseJson(defaultPreferencesResponse)).preferences.aspectRatio,
        "16:9"
      );
      const savedPreferencesResponse = await requestJson(
        accounts[0]!,
        "/api/v1/preferences",
        "PUT",
        {
          aspectRatio: "9:16",
          brandColor: "#123456",
          captionFontSize: 64,
          captionFontColor: "#ffffff",
          captionBackgroundColor: "#000000",
          editingGuidance: "Use concise titles.",
        }
      );
      assert.equal(savedPreferencesResponse.status, 200);
      assert.equal(
        (await responseJson(savedPreferencesResponse)).preferences.aspectRatio,
        "9:16"
      );
      const invalidPreferencesResponse = await requestJson(
        accounts[0]!,
        "/api/v1/preferences",
        "PUT",
        { aspectRatio: "4:3" }
      );
      assert.equal(invalidPreferencesResponse.status, 400);

      const projectUpdate = await requestJson(
        accounts[0]!,
        `/api/v1/projects/${firstScope.projectId}`,
        "PATCH",
        { title: "Timeline integration project", description: "Editing test" }
      );
      assert.equal(projectUpdate.status, 200);

      const timelineResponse = await requestJson(
        accounts[0]!,
        `${projectApi}/timeline`,
        "GET"
      );
      assert.equal(timelineResponse.status, 200);
      let timelineState = await responseJson(timelineResponse);
      assert.equal(timelineState.revision, 0);

      const addVideoTrackResponse = await requestJson(
        accounts[0]!,
        `${projectApi}/operations`,
        "POST",
        {
          expectedRevision: 0,
          operation: { type: "addTrack", trackType: "video", name: "Video" },
        }
      );
      assert.equal(addVideoTrackResponse.status, 200);
      timelineState = await responseJson(addVideoTrackResponse);
      const videoTrackId = timelineState.timeline.tracks[0].id as string;
      const clipId = randomUUID();
      const addClipResponse = await requestJson(
        accounts[0]!,
        `${projectApi}/operations`,
        "POST",
        {
          expectedRevision: timelineState.revision,
          operation: {
            type: "addClip",
            trackId: videoTrackId,
            clip: {
              id: clipId,
              type: "video",
              assetId,
              start: 0,
              duration: 1,
              sourceStart: 0,
              sourceDuration: 1,
              playbackRate: 1,
            },
          },
        }
      );
      assert.equal(addClipResponse.status, 200);
      timelineState = await responseJson(addClipResponse);

      const splitResponse = await requestJson(
        accounts[0]!,
        `${projectApi}/operations`,
        "POST",
        {
          expectedRevision: timelineState.revision,
          operation: { type: "split", clipId, at: 0.5 },
        }
      );
      assert.equal(splitResponse.status, 200);
      timelineState = await responseJson(splitResponse);
      assert.equal(timelineState.timeline.tracks[0].clips.length, 2);

      const undoResponse = await requestJson(
        accounts[0]!,
        `${projectApi}/undo`,
        "POST",
        { expectedRevision: timelineState.revision }
      );
      assert.equal(undoResponse.status, 200);
      timelineState = await responseJson(undoResponse);
      assert.equal(timelineState.timeline.tracks[0].clips.length, 1);
      const redoResponse = await requestJson(
        accounts[0]!,
        `${projectApi}/redo`,
        "POST",
        { expectedRevision: timelineState.revision }
      );
      assert.equal(redoResponse.status, 200);
      timelineState = await responseJson(redoResponse);

      const addOverlayTrackResponse = await requestJson(
        accounts[0]!,
        `${projectApi}/operations`,
        "POST",
        {
          expectedRevision: timelineState.revision,
          operation: { type: "addTrack", trackType: "overlay", name: "Titles" },
        }
      );
      assert.equal(addOverlayTrackResponse.status, 200);
      timelineState = await responseJson(addOverlayTrackResponse);
      const overlayTrackId = timelineState.timeline.tracks[1].id as string;
      const addTextResponse = await requestJson(
        accounts[0]!,
        `${projectApi}/operations`,
        "POST",
        {
          expectedRevision: timelineState.revision,
          operation: {
            type: "textOverlay",
            trackId: overlayTrackId,
            start: 0,
            duration: 1,
            text: "CLIPFLOW",
            properties: { fontSize: 24, x: 40, y: 40 },
          },
        }
      );
      assert.equal(addTextResponse.status, 200);
      timelineState = await responseJson(addTextResponse);

      const versionResponse = await requestJson(
        accounts[0]!,
        `${projectApi}/versions`,
        "POST",
        { description: "Before color adjustment" }
      );
      assert.equal(versionResponse.status, 201);
      const versionId = (await responseJson(versionResponse)).version.id as string;
      const colorResponse = await requestJson(
        accounts[0]!,
        `${projectApi}/operations`,
        "POST",
        {
          expectedRevision: timelineState.revision,
          operation: { type: "color", clipId, brightness: 0.1, contrast: 1.1 },
        }
      );
      assert.equal(colorResponse.status, 200);
      timelineState = await responseJson(colorResponse);
      const restoreResponse = await requestJson(
        accounts[0]!,
        `${projectApi}/versions/${versionId}/restore`,
        "POST",
        { expectedRevision: timelineState.revision }
      );
      assert.equal(restoreResponse.status, 200);
      timelineState = await responseJson(restoreResponse);

      const addAudioTrackResponse = await requestJson(
        accounts[0]!,
        `${projectApi}/operations`,
        "POST",
        {
          expectedRevision: timelineState.revision,
          operation: { type: "addTrack", trackType: "audio", name: "Extracted audio" },
        }
      );
      assert.equal(addAudioTrackResponse.status, 200);
      timelineState = await responseJson(addAudioTrackResponse);
      const audioTrackId = timelineState.timeline.tracks[2].id as string;
      const extractAudioResponse = await requestJson(
        accounts[0]!,
        `${projectApi}/operations`,
        "POST",
        {
          expectedRevision: timelineState.revision,
          operation: {
            type: "extractAudio",
            videoClipId: clipId,
            audioTrackId,
          },
        }
      );
      assert.equal(extractAudioResponse.status, 200);
      timelineState = await responseJson(extractAudioResponse);

      const assistantPrompt = await pool.query<{ id: string }>(
        `INSERT INTO prompts (workspace_id, project_id, user_id, prompt_text)
         VALUES ($1, $2, $3, 'Trim the opening clip slightly')
         RETURNING id`,
        [firstScope.workspaceId, firstScope.projectId, accounts[0]!.userId]
      );
      const assistantWorkflow = await pool.query<{ id: string }>(
        `INSERT INTO ai_workflows
           (workspace_id, project_id, prompt_id, user_id, provider, model, status)
         VALUES ($1, $2, $3, $4, 'test-provider', 'test-model', 'planning')
         RETURNING id`,
        [
          firstScope.workspaceId,
          firstScope.projectId,
          assistantPrompt.rows[0]!.id,
          accounts[0]!.userId,
        ]
      );
      const testAiProvider: AiProvider = {
        name: "test-provider",
        model: "test-model",
        async complete(messages) {
          const systemMessage = messages.find((message) => message.role === "system");
          assert.ok(systemMessage?.content.includes("A verified integration transcript."));
          return {
            model: "test-model",
            usage: { inputTokens: 34, outputTokens: 12 },
            content: JSON.stringify({
              kind: "edit",
              message: "Trimmed the opening clip.",
              operations: [
                { type: "trim", clipId, start: 0, duration: 0.4 },
                { type: "setCanvas", width: 1080, height: 1920, fitMode: "cover" },
              ],
            }),
          };
        },
      };
      await processAssistantWorkflow(
        assistantWorkflow.rows[0]!.id,
        () => testAiProvider
      );
      let completedAssistant: {
        status: string;
        plan: {
          message?: string;
          render?: { id: string; status: string; downloadUrl: string };
        };
      } | undefined;
      for (let attempt = 0; attempt < 120; attempt++) {
        await processPendingAssistantRenders();
        const result = await pool.query<{
          status: string;
          plan: {
            message?: string;
            render?: { id: string; status: string; downloadUrl: string };
          };
        }>(
          "SELECT status, plan FROM ai_workflows WHERE id = $1",
          [assistantWorkflow.rows[0]!.id]
        );
        completedAssistant = result.rows[0];
        if (completedAssistant?.status === "completed" || completedAssistant?.status === "failed") {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      assert.equal(completedAssistant?.status, "completed");
      assert.equal(completedAssistant?.plan.message, "Trimmed the opening clip.");
      assert.equal(completedAssistant?.plan.render?.status, "completed");
      assert.ok(completedAssistant?.plan.render?.downloadUrl);
      const assistantRenderId = completedAssistant?.plan.render?.id;
      assert.ok(assistantRenderId);
      const assistantExport = await pool.query<{ output_filename: string | null }>(
        "SELECT output_filename FROM export_jobs WHERE id = $1 AND project_id = $2",
        [assistantRenderId, firstScope.projectId]
      );
      const assistantOutputFilename = assistantExport.rows[0]?.output_filename;
      assert.ok(assistantOutputFilename);
      createdOutputs.add(assistantOutputFilename);
      const assistantOutputProbe = await new Promise<{
        streams: Array<{ codec_type?: string }>;
      }>((resolve, reject) => {
        ffmpeg.ffprobe(
          path.resolve("outputs", assistantOutputFilename!),
          (error, metadata) => {
            if (error) reject(error);
            else resolve(metadata as { streams: Array<{ codec_type?: string }> });
          }
        );
      });
      assert.ok(assistantOutputProbe.streams.some((stream) => stream.codec_type === "video"));
      const assistantExportPath =
        `${projectApi}/exports/${assistantRenderId}/download`;
      assert.equal(
        (
          await requestJson(accounts[1]!, assistantExportPath, "GET")
        ).status,
        404
      );
      const assistantDownload = await fetch(`${apiBase}${assistantExportPath}`, {
        headers: { cookie: accounts[0]!.cookie!, range: "bytes=0-9" },
      });
      assert.equal(assistantDownload.status, 206);
      assert.equal((await assistantDownload.arrayBuffer()).byteLength, 10);
      const assistantUsage = await pool.query<{
        units: string;
        details: { provider: string; model: string; unitType: string; inputTokens: number; outputTokens: number };
      }>(
        `SELECT units, details FROM usage_records
         WHERE workspace_id = $1 AND project_id = $2 AND user_id = $3
           AND operation = 'ai_prompt' AND details->>'provider' = 'test-provider'
         ORDER BY created_at DESC LIMIT 1`,
        [firstScope.workspaceId, firstScope.projectId, accounts[0]!.userId]
      );
      assert.equal(assistantUsage.rows[0]?.units, "46");
      assert.deepEqual(assistantUsage.rows[0]?.details, {
        provider: "test-provider",
        model: "test-model",
        unitType: "tokens",
        inputTokens: 34,
        outputTokens: 12,
      });
      const assistantStep = await pool.query<{ status: string }>(
        "SELECT status FROM ai_workflow_steps WHERE workflow_id = $1",
        [assistantWorkflow.rows[0]!.id]
      );
      assert.deepEqual(assistantStep.rows.map((step) => step.status), [
        "completed",
        "completed",
        "completed",
      ]);
      const timelineAfterAssistant = await requestJson(
        accounts[0]!,
        `${projectApi}/timeline`,
        "GET"
      );
      assert.equal(timelineAfterAssistant.status, 200);
      timelineState = await responseJson(timelineAfterAssistant);
      const trimmedClip = timelineState.timeline.tracks[0].clips.find(
        (clip: { id: string }) => clip.id === clipId
      );
      assert.equal(trimmedClip.duration, 0.4);

      const invalidAssistantPrompt = await pool.query<{ id: string }>(
        `INSERT INTO prompts (workspace_id, project_id, user_id, prompt_text)
         VALUES ($1, $2, $3, 'Run a shell command')
         RETURNING id`,
        [firstScope.workspaceId, firstScope.projectId, accounts[0]!.userId]
      );
      const invalidAssistantWorkflow = await pool.query<{ id: string }>(
        `INSERT INTO ai_workflows
           (workspace_id, project_id, prompt_id, user_id, provider, model, status)
         VALUES ($1, $2, $3, $4, 'test-provider', 'test-model', 'planning')
         RETURNING id`,
        [
          firstScope.workspaceId,
          firstScope.projectId,
          invalidAssistantPrompt.rows[0]!.id,
          accounts[0]!.userId,
        ]
      );
      const invalidToolProvider: AiProvider = {
        name: "test-provider",
        model: "test-model",
        async complete() {
          return {
            model: "test-model",
            content: JSON.stringify({
              kind: "edit",
              message: "Attempting an unsupported action.",
              operations: [{ type: "executeShellCommand", command: "ffmpeg" }],
            }),
          };
        },
      };
      await processAssistantWorkflow(
        invalidAssistantWorkflow.rows[0]!.id,
        () => invalidToolProvider
      );
      const failedAssistant = await pool.query<{ status: string }>(
        "SELECT status FROM ai_workflows WHERE id = $1",
        [invalidAssistantWorkflow.rows[0]!.id]
      );
      assert.equal(failedAssistant.rows[0]?.status, "failed");
      const timelineAfterRejectedPlan = await requestJson(
        accounts[0]!,
        `${projectApi}/timeline`,
        "GET"
      );
      assert.equal(
        (await responseJson(timelineAfterRejectedPlan)).revision,
        timelineState.revision
      );

      const foreignTimeline = await requestJson(
        accounts[1]!,
        `${projectApi}/timeline`,
        "GET"
      );
      assert.equal(foreignTimeline.status, 404);
      const foreignVersions = await requestJson(
        accounts[1]!,
        `${projectApi}/versions`,
        "GET"
      );
      assert.equal(foreignVersions.status, 404);

      const operationsResponse = await requestJson(
        accounts[0]!,
        `${projectApi}/operations`,
        "GET"
      );
      assert.equal(operationsResponse.status, 200);
      assert.ok((await responseJson(operationsResponse)).operations.length >= 8);

      const previewIdempotencyKey = `preview-${randomUUID()}`;
      const previewResponse = await requestJson(
        accounts[0]!,
        `${projectApi}/previews`,
        "POST",
        { width: 1080, height: 1920 },
        { "Idempotency-Key": previewIdempotencyKey }
      );
      assert.equal(previewResponse.status, 202);
      const previewJob = (await responseJson(previewResponse)).export as {
        id: string;
        outputFilename: string | null;
      };
      assert.ok(previewJob.outputFilename);
      createdOutputs.add(previewJob.outputFilename!);
      renderJobs.set(previewJob.id, { account: accounts[0]!, projectId: firstScope.projectId });
      const duplicatePreviewResponse = await requestJson(
        accounts[0]!,
        `${projectApi}/previews`,
        "POST",
        { width: 1080, height: 1920 },
        { "Idempotency-Key": previewIdempotencyKey }
      );
      assert.equal(duplicatePreviewResponse.status, 202);
      assert.equal(
        (await responseJson(duplicatePreviewResponse)).export.id,
        previewJob.id
      );

      const audioExportResponse = await requestJson(
        accounts[0]!,
        `${projectApi}/audio-extractions`,
        "POST",
        {}
      );
      assert.equal(audioExportResponse.status, 202);
      const audioJob = (await responseJson(audioExportResponse)).export as {
        id: string;
        outputFilename: string | null;
      };
      assert.ok(audioJob.outputFilename?.endsWith(".mp3"));
      createdOutputs.add(audioJob.outputFilename!);
      renderJobs.set(audioJob.id, { account: accounts[0]!, projectId: firstScope.projectId });

      const waitForExport = async (exportId: string) => {
        let current:
          | { status: string; progress: number; error: string | null; currentStage: string }
          | undefined;
        for (let attempt = 0; attempt < 90; attempt++) {
          const response = await requestJson(
            accounts[0]!,
            `${projectApi}/exports/${exportId}`,
            "GET"
          );
          assert.equal(response.status, 200);
          current = (await responseJson(response)).export;
          if (current?.status === "completed" || current?.status === "failed") break;
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
        return current;
      };
      const previewResult = await waitForExport(previewJob.id);
      assert.equal(previewResult?.status, "completed", JSON.stringify(previewResult));
      const previewProbe = await new Promise<{
        streams: Array<{ codec_type?: string; width?: number; height?: number }>;
      }>((resolve, reject) => {
        ffmpeg.ffprobe(
          path.resolve("outputs", previewJob.outputFilename!),
          (error, metadata) => {
            if (error) reject(error);
            else resolve(metadata as {
              streams: Array<{ codec_type?: string; width?: number; height?: number }>;
            });
          }
        );
      });
      const previewVideo = previewProbe.streams.find((stream) => stream.codec_type === "video");
      assert.equal(previewVideo?.width, 1080);
      assert.equal(previewVideo?.height, 1920);
      const audioResult = await waitForExport(audioJob.id);
      assert.equal(audioResult?.status, "completed", JSON.stringify(audioResult));
      const foreignDownload = await requestJson(
        accounts[1]!,
        `${projectApi}/exports/${previewJob.id}/download`,
        "GET"
      );
      assert.equal(foreignDownload.status, 404);
      const renderedRange = await fetch(
        `${apiBase}${projectApi}/exports/${previewJob.id}/download`,
        {
          headers: {
            cookie: accounts[0]!.cookie!,
            range: "bytes=0-9",
          },
        }
      );
      assert.equal(renderedRange.status, 206);
      assert.equal((await renderedRange.arrayBuffer()).byteLength, 10);

      const invitationResponse = await requestJson(
        accounts[0]!,
        `/api/v1/workspaces/${firstScope.workspaceId}/invitations`,
        "POST",
        { email: accounts[1]!.email, role: "viewer" }
      );
      assert.equal(invitationResponse.status, 201);
      const invitation = (await responseJson(invitationResponse)).invitation as {
        id: string;
        token: string;
      };
      assert.ok(invitation.token);
      const invitationList = await requestJson(
        accounts[0]!,
        `/api/v1/workspaces/${firstScope.workspaceId}/invitations`,
        "GET"
      );
      assert.equal(invitationList.status, 200);
      assert.equal(
        JSON.stringify(await responseJson(invitationList)).includes(invitation.token),
        false
      );
      const mismatchedInvitation = await requestJson(
        accounts[0]!,
        "/api/v1/invitations/accept",
        "POST",
        { token: invitation.token }
      );
      assert.equal(mismatchedInvitation.status, 403);
      const acceptedInvitation = await requestJson(
        accounts[1]!,
        "/api/v1/invitations/accept",
        "POST",
        { token: invitation.token }
      );
      assert.equal(acceptedInvitation.status, 200);
      const workspaceMembers = await requestJson(
        accounts[0]!,
        `/api/v1/workspaces/${firstScope.workspaceId}/members`,
        "GET"
      );
      assert.equal(workspaceMembers.status, 200);
      assert.ok(
        (await responseJson(workspaceMembers)).members.some(
          (member: { id: string; role: string }) =>
            member.id === accounts[1]!.userId && member.role === "viewer"
        )
      );
      const viewerInvitation = await requestJson(
        accounts[1]!,
        `/api/v1/workspaces/${firstScope.workspaceId}/invitations`,
        "GET"
      );
      assert.equal(viewerInvitation.status, 403);

      const viewerUpload = await fetch(
        `${apiBase}/api/upload?workspaceId=${firstScope.workspaceId}&projectId=${firstScope.projectId}`,
        { method: "POST", headers: { cookie: accounts[1]!.cookie! } }
      );
      assert.equal(viewerUpload.status, 403);
      const viewerTranscription = await requestJson(
        accounts[1]!,
        transcriptionPath,
        "POST",
        {}
      );
      assert.equal(viewerTranscription.status, 403);
      const viewerEdit = await requestJson(
        accounts[1]!,
        `${projectApi}/operations`,
        "POST",
        {
          expectedRevision: timelineState.revision,
          operation: { type: "addTrack", trackType: "audio", name: "Denied" },
        }
      );
      assert.equal(viewerEdit.status, 403);
      const viewerAssistantPrompt = await requestJson(
        accounts[1]!,
        `${projectApi}/assistant/messages`,
        "POST",
        { prompt: "Trim the opening clip" }
      );
      assert.equal(viewerAssistantPrompt.status, 403);

      const privatePrompt = await pool.query<{ id: string }>(
        `INSERT INTO prompts (workspace_id, project_id, user_id, prompt_text, status)
         VALUES ($1, $2, $3, 'Private assistant history', 'failed')
         RETURNING id`,
        [firstScope.workspaceId, firstScope.projectId, accounts[0]!.userId]
      );
      const privateWorkflow = await pool.query<{ id: string }>(
        `INSERT INTO ai_workflows
           (workspace_id, project_id, prompt_id, user_id, provider, status, error)
         VALUES ($1, $2, $3, $4, 'test', 'failed', 'test record')
         RETURNING id`,
        [
          firstScope.workspaceId,
          firstScope.projectId,
          privatePrompt.rows[0]!.id,
          accounts[0]!.userId,
        ]
      );
      const foreignAssistantWorkflow = await requestJson(
        accounts[1]!,
        `${projectApi}/assistant/workflows/${privateWorkflow.rows[0]!.id}`,
        "GET"
      );
      assert.equal(foreignAssistantWorkflow.status, 404);
      const privateConversation = await requestJson(
        accounts[1]!,
        `${projectApi}/assistant/conversations`,
        "GET"
      );
      assert.equal(
        (await responseJson(privateConversation)).conversations.length,
        0
      );

      const projectRoleUpdate = await requestJson(
        accounts[0]!,
        `${projectApi}/members/${accounts[1]!.userId}`,
        "PUT",
        { role: "editor" }
      );
      assert.equal(projectRoleUpdate.status, 200);
      const projectMembers = await requestJson(
        accounts[0]!,
        `${projectApi}/members`,
        "GET"
      );
      assert.equal(projectMembers.status, 200);
      assert.ok(
        (await responseJson(projectMembers)).members.some(
          (member: { id: string; project_role: string }) =>
            member.id === accounts[1]!.userId && member.project_role === "editor"
        )
      );
      const editorForm = new FormData();
      editorForm.append(
        "video",
        new Blob([fixture], { type: "video/mp4" }),
        "editor-upload.mp4"
      );
      const editorUpload = await fetch(
        `${apiBase}/api/upload?workspaceId=${firstScope.workspaceId}&projectId=${firstScope.projectId}`,
        {
          method: "POST",
          headers: { cookie: accounts[1]!.cookie! },
          body: editorForm,
        }
      );
      assert.equal(editorUpload.status, 201);
      const editorJob = (await responseJson(editorUpload)).job as {
        id: string;
        filename: string;
        status: string;
        thumbnail?: string;
      };
      createdFiles.add(editorJob.filename);
      for (let attempt = 0; attempt < 30 && editorJob.status !== "completed"; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        const statusResponse = await fetch(
          `${apiBase}/api/jobs/${editorJob.id}`,
          { headers: { cookie: accounts[1]!.cookie! } }
        );
        assert.equal(statusResponse.status, 200);
        const statusData = await responseJson(statusResponse);
        editorJob.status = statusData.job.status;
        editorJob.thumbnail = statusData.job.thumbnail;
      }
      assert.equal(editorJob.status, "completed");
      if (editorJob.thumbnail) {
        createdFiles.add(path.basename(editorJob.thumbnail));
      }
      const editorEdit = await requestJson(
        accounts[1]!,
        `${projectApi}/operations`,
        "POST",
        {
          expectedRevision: timelineState.revision,
          operation: { type: "addTrack", trackType: "overlay", name: "Editor track" },
        }
      );
      assert.equal(editorEdit.status, 200);
      assert.ok((await responseJson(editorEdit)).revision > timelineState.revision);
    } finally {
      for (const [renderId, context] of renderJobs) {
        const jobUrl = `${apiBase}/api/v1/projects/${context.projectId}/exports/${renderId}`;
        try {
          const statusResponse = await fetch(jobUrl, {
            headers: { cookie: context.account.cookie! },
          });
          if (statusResponse.ok) {
            const statusData = await responseJson(statusResponse);
            if (
              statusData.export.status === "queued" ||
              statusData.export.status === "processing"
            ) {
              await fetch(`${jobUrl}/cancel`, {
                method: "POST",
                headers: { cookie: context.account.cookie! },
              });
              for (let attempt = 0; attempt < 20; attempt++) {
                const nextResponse = await fetch(jobUrl, {
                  headers: { cookie: context.account.cookie! },
                });
                if (!nextResponse.ok) break;
                const nextData = await responseJson(nextResponse);
                if (
                  nextData.export.status !== "queued" &&
                  nextData.export.status !== "processing"
                ) break;
                await new Promise((resolve) => setTimeout(resolve, 250));
              }
            }
          }
        } catch (error) {
          console.error("Could not stop test render before cleanup", error);
          throw error;
        }
      }

      if (pool) {
        const ids = accounts.flatMap((account) =>
          account.userId ? [account.userId] : []
        );
        let filesFromDb: { filename: string; thumbnail: string | null }[] = [];
        let outputsFromDb: { output_filename: string | null }[] = [];
        if (ids.length > 0) {
          const result = await pool.query<{ filename: string; thumbnail: string | null }>(
            `SELECT filename, thumbnail
             FROM video_jobs
             WHERE requested_by = ANY($1::uuid[])`,
            [ids]
          );
          filesFromDb = result.rows;
          const outputResult = await pool.query<{ output_filename: string | null }>(
            `SELECT output_filename
             FROM export_jobs
             WHERE requested_by = ANY($1::uuid[])`,
            [ids]
          );
          outputsFromDb = outputResult.rows;
          await pool.query(
            `DELETE FROM export_jobs
             WHERE workspace_id IN (
               SELECT id FROM workspaces WHERE owner_user_id = ANY($1::uuid[])
             )`,
            [ids]
          );
          await pool.query(
            `DELETE FROM project_timeline_assets
             WHERE workspace_id IN (
               SELECT id FROM workspaces WHERE owner_user_id = ANY($1::uuid[])
             )`,
            [ids]
          );
          await pool.query(
            `DELETE FROM project_timeline_history_assets
             WHERE workspace_id IN (
               SELECT id FROM workspaces WHERE owner_user_id = ANY($1::uuid[])
             )`,
            [ids]
          );
          await pool.query(
            `DELETE FROM project_version_assets
             WHERE workspace_id IN (
               SELECT id FROM workspaces WHERE owner_user_id = ANY($1::uuid[])
             )`,
            [ids]
          );
          await pool.query(
            "DELETE FROM workspaces WHERE owner_user_id = ANY($1::uuid[])",
            [ids]
          );
          await pool.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [ids]);
        }
        await pool.end();

        for (const row of filesFromDb) {
          createdFiles.add(row.filename);
          if (row.thumbnail) createdFiles.add(path.basename(row.thumbnail));
        }
        for (const row of outputsFromDb) {
          if (row.output_filename) createdOutputs.add(row.output_filename);
        }
      }

      for (const filename of createdFiles) {
        if (/^[a-zA-Z0-9_-]+\.(mp4|mov|mkv|webm|png)$/i.test(filename)) {
          const directory = filename.toLowerCase().endsWith(".png")
            ? "thumbnails"
            : "uploads";
          try {
            await unlink(path.resolve(directory, filename));
          } catch (error) {
            if (
              typeof error !== "object" ||
              error === null ||
              !("code" in error) ||
              error.code !== "ENOENT"
            ) {
              throw error;
            }

            for (const filename of createdOutputs) {
              if (/^[0-9a-f-]{36}\.(mp4|mp3)$/i.test(filename)) {
                try {
                  await unlink(path.resolve("outputs", filename));
                } catch (error) {
                  if (
                    typeof error !== "object" ||
                    error === null ||
                    !("code" in error) ||
                    error.code !== "ENOENT"
                  ) {
                    throw error;
                  }
                }
              }
            }
          }
        }
      }
    }
  }
);
