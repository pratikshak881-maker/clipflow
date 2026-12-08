import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import TimelineEditor from "./TimelineEditor";

function jsonResponse(status: number, body: unknown) {
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    })
  );
}

const baseTimeline = {
  success: true,
  revision: 1,
  timeline: {
    schemaVersion: 1,
    width: 1920,
    height: 1080,
    frameRate: 30,
    tracks: [
      {
        id: "track-1",
        type: "video",
        name: "Video",
        order: 0,
        muted: false,
        hidden: false,
        clips: [
          {
            id: "clip-1",
            type: "video",
            assetId: "asset-1",
            start: 0,
            duration: 5,
            sourceStart: 0,
            sourceDuration: 5,
            playbackRate: 1,
            layer: 0,
            properties: {},
            keyframes: [],
          },
        ],
      },
    ],
  },
  undoStack: [],
  redoStack: [],
};

describe("TimelineEditor export retry", () => {
  const fetchMock = vi.fn();
  const onSessionExpired = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    onSessionExpired.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("offers a retry button for a failed export and resubmits via the retry route", async () => {
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const target = String(url);
      if (target.endsWith("/timeline")) return jsonResponse(200, baseTimeline);
      if (target.endsWith("/media")) return jsonResponse(200, { success: true, assets: [] });
      if (target.endsWith("/versions")) return jsonResponse(200, { success: true, versions: [] });
      if (target.endsWith("/exports/job-1/retry")) {
        return jsonResponse(202, {
          success: true,
          export: { id: "job-1", status: "completed", progress: 100, currentStage: "done", error: null },
        });
      }
      if (target.endsWith("/exports") && init?.method === "POST") {
        return jsonResponse(202, {
          success: true,
          export: { id: "job-1", status: "failed", progress: 0, currentStage: "render", error: "ffmpeg crashed" },
        });
      }
      return jsonResponse(404, { success: false });
    });

    const user = userEvent.setup();
    render(
      <TimelineEditor
        workspaceId="ws-1"
        projectId="proj-1"
        canEdit={true}
        onSessionExpired={onSessionExpired}
      />
    );

    const renderButton = await screen.findByRole("button", { name: "Render project" });
    await waitFor(() => expect((renderButton as HTMLButtonElement).disabled).toBe(false));
    await user.click(renderButton);

    expect(await screen.findByText("ffmpeg crashed")).toBeTruthy();
    const retryButton = await screen.findByRole("button", { name: "Retry export" });

    await user.click(retryButton);

    expect(await screen.findByRole("button", { name: "Download MP4" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry export" })).toBeNull();
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).endsWith("/exports/job-1/retry"))
    ).toBe(true);
  });

  it("removes the focused clip when Delete is pressed and exposes accessible timeline semantics", async () => {
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const target = String(url);
      if (target.endsWith("/timeline")) return jsonResponse(200, baseTimeline);
      if (target.endsWith("/media")) return jsonResponse(200, { success: true, assets: [] });
      if (target.endsWith("/versions")) return jsonResponse(200, { success: true, versions: [] });
      if (target.endsWith("/operations") && init?.method === "POST") {
        return jsonResponse(200, {
          ...baseTimeline,
          revision: 2,
          timeline: {
            ...baseTimeline.timeline,
            tracks: [{ ...baseTimeline.timeline.tracks[0]!, clips: [] }],
          },
        });
      }
      return jsonResponse(404, { success: false });
    });

    const user = userEvent.setup();
    render(
      <TimelineEditor
        workspaceId="ws-1"
        projectId="proj-1"
        canEdit={true}
        onSessionExpired={onSessionExpired}
      />
    );

    expect(await screen.findByRole("region", { name: "Timeline tracks" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Video video track" })).toBeTruthy();
    const clip = await screen.findByRole("button", { name: /^video/ });
    expect(clip.getAttribute("aria-pressed")).toBe("false");
    clip.focus();
    await user.keyboard("{Delete}");

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/operations"));
      expect(JSON.parse(String(call?.[1]?.body)).operation).toEqual({
        type: "removeClip",
        clipId: "clip-1",
      });
    });
  });

  it("moves a focused clip with arrow keys and trims its end with Alt+Arrow", async () => {
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const target = String(url);
      if (target.endsWith("/timeline")) return jsonResponse(200, baseTimeline);
      if (target.endsWith("/media")) return jsonResponse(200, { success: true, assets: [] });
      if (target.endsWith("/versions")) return jsonResponse(200, { success: true, versions: [] });
      if (target.endsWith("/operations") && init?.method === "POST") {
        return jsonResponse(200, { ...baseTimeline, revision: 2 });
      }
      return jsonResponse(404, { success: false });
    });

    const user = userEvent.setup();
    render(
      <TimelineEditor
        workspaceId="ws-1"
        projectId="proj-1"
        canEdit={true}
        onSessionExpired={onSessionExpired}
      />
    );
    const clip = await screen.findByRole("button", { name: /^video/ });
    clip.focus();
    await user.keyboard("{Shift>}{ArrowRight}{/Shift}");
    await waitFor(() => {
      const bodies = fetchMock.mock.calls
        .filter(([url]) => String(url).endsWith("/operations"))
        .map(([, init]) => JSON.parse(String(init?.body)).operation);
      expect(bodies[0].changes.start).toBe(1);
    });
    await user.keyboard("{Alt>}{ArrowLeft}{/Alt}");
    await waitFor(() => {
      const bodies = fetchMock.mock.calls
        .filter(([url]) => String(url).endsWith("/operations"))
        .map(([, init]) => JSON.parse(String(init?.body)).operation);
      expect(bodies.at(-1).changes.duration).toBe(4.9);
    });
  });

  it("duplicates a selected clip through the inspector", async () => {
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const target = String(url);
      if (target.endsWith("/timeline")) return jsonResponse(200, baseTimeline);
      if (target.endsWith("/media")) return jsonResponse(200, { success: true, assets: [] });
      if (target.endsWith("/versions")) return jsonResponse(200, { success: true, versions: [] });
      if (target.endsWith("/operations") && init?.method === "POST") {
        return jsonResponse(200, { ...baseTimeline, revision: 2 });
      }
      return jsonResponse(404, { success: false });
    });
    const user = userEvent.setup();
    render(
      <TimelineEditor
        workspaceId="ws-1"
        projectId="proj-1"
        canEdit
        onSessionExpired={onSessionExpired}
      />
    );
    await user.click(await screen.findByRole("button", { name: /^video/ }));
    await user.click(screen.getByRole("button", { name: "Duplicate clip" }));
    const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/operations"));
    expect(JSON.parse(String(call?.[1]?.body)).operation.type).toBe("duplicateClip");
  });

  it("submits burnInCaptions and the chosen captionAssetId once a transcript exists", async () => {
    const asset = {
      id: "asset-1",
      original_filename: "clip.mp4",
      mime_type: "video/mp4",
      size_bytes: 1024,
      status: "ready",
      duration_seconds: 5,
      width: 1920,
      height: 1080,
    };

    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const target = String(url);
      if (target.endsWith("/timeline")) return jsonResponse(200, baseTimeline);
      if (target.endsWith("/media")) return jsonResponse(200, { success: true, assets: [asset] });
      if (target.endsWith("/versions")) return jsonResponse(200, { success: true, versions: [] });
      if (target.endsWith("/media/asset-1/transcription")) {
        return jsonResponse(200, {
          success: true,
          caption: {
            id: "caption-1",
            mediaAssetId: "asset-1",
            text: "hello world",
            segments: [{ start: 0, end: 1, text: "hello world" }],
            model: "whisper",
            createdAt: new Date().toISOString(),
          },
        });
      }
      if (target.endsWith("/exports") && init?.method === "POST") {
        return jsonResponse(202, {
          success: true,
          export: { id: "job-2", status: "queued", progress: 0, currentStage: "queued", error: null },
        });
      }
      return jsonResponse(404, { success: false });
    });

    const user = userEvent.setup();
    render(
      <TimelineEditor
        workspaceId="ws-1"
        projectId="proj-1"
        canEdit={true}
        onSessionExpired={onSessionExpired}
      />
    );

    const generateButton = await screen.findByRole("button", { name: "Generate subtitles" });
    await user.click(generateButton);
    await screen.findByText(/Transcript ready/);

    const burnInCheckbox = await screen.findByRole("checkbox", { name: "Burn in captions" });
    await user.click(burnInCheckbox);

    const captionSelect = await screen.findByRole("combobox", { name: "Caption source clip" });
    await user.selectOptions(captionSelect, "asset-1");

    const renderButton = await screen.findByRole("button", { name: "Render project" });
    await waitFor(() => expect((renderButton as HTMLButtonElement).disabled).toBe(false));
    await user.click(renderButton);

    await waitFor(() => {
      const exportCall = fetchMock.mock.calls.find(
        ([url, init2]) => String(url).endsWith("/exports") && (init2 as RequestInit | undefined)?.method === "POST"
      );
      expect(exportCall).toBeTruthy();
      const body = JSON.parse(String((exportCall?.[1] as RequestInit).body));
      expect(body).toEqual({
        burnInCaptions: true,
        captionAssetId: "asset-1",
        quality: "standard",
      });
    });
  });
});
