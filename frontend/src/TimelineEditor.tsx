import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { API } from "./api";
import MediaInsightsPanel from "./MediaInsightsPanel";
import type {
  MemeTemplate,
  StyleRecommendation,
} from "./MediaInsightsPanel";
import CreativeTools from "./CreativeTools";
import type { SearchHit } from "./CreativeTools";
import ProjectComments from "./ProjectComments";
import {
  moveClip,
  pixelsToSeconds,
  snapClipStart,
  trimClipEnd,
  trimClipStart,
  type ClipChanges,
} from "./clipGeometry";

interface MediaAsset {
  id: string;
  original_filename: string;
  mime_type: string;
  size_bytes: number | string;
  status: string;
  duration_seconds: number | string | null;
  width: number | null;
  height: number | null;
}

interface TranscriptCaption {
  id: string;
  mediaAssetId: string;
  text: string;
  segments: { start: number; end: number; text: string }[];
  model: string;
  createdAt: string;
}

interface TimelineClip {
  id: string;
  type: "video" | "audio" | "image" | "text";
  assetId?: string;
  text?: string;
  start: number;
  duration: number;
  sourceStart: number;
  sourceDuration: number;
  playbackRate: number;
  layer: number;
  properties: Record<string, unknown>;
  keyframes: { property: string; time: number; value: number }[];
}

interface TimelineTrack {
  id: string;
  type: "video" | "audio" | "overlay";
  name: string;
  order: number;
  muted: boolean;
  hidden: boolean;
  clips: TimelineClip[];
}

interface Timeline {
  schemaVersion: 1;
  width: number;
  height: number;
  frameRate: number;
  tracks: TimelineTrack[];
}

interface TimelineState {
  revision: number;
  timeline: Timeline;
  undoStack: number[];
  redoStack: number[];
}

interface ProjectVersion {
  id: string;
  description: string | null;
  created_at: string;
}

interface RenderJob {
  id: string;
  status: "queued" | "processing" | "completed" | "failed" | "cancelled";
  progress: number;
  currentStage: string;
  error: string | null;
}

interface ApiResponse {
  success: boolean;
  error?: { message?: string };
  [key: string]: unknown;
}

class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function request<T>(
  url: string,
  onSessionExpired: () => void,
  init?: RequestInit
): Promise<T> {
  const response = await fetch(`${API}${url}`, {
    ...init,
    credentials: "include",
  });
  let data: ApiResponse;
  try {
    data = (await response.json()) as ApiResponse;
  } catch {
    throw new ApiError("The server returned an invalid response.", response.status);
  }
  if (response.status === 401) {
    onSessionExpired();
    throw new ApiError("Your session has expired. Please sign in again.", 401);
  }
  if (!response.ok || !data.success) {
    throw new ApiError(
      data.error?.message || "The requested project action failed.",
      response.status
    );
  }
  return data as T;
}

function mediaTrackType(asset: MediaAsset): TimelineTrack["type"] {
  if (asset.mime_type.startsWith("video/")) return "video";
  if (asset.mime_type.startsWith("audio/")) return "audio";
  return "overlay";
}

function displayTime(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const remainder = (seconds % 60).toFixed(1).padStart(4, "0");
  return `${minutes}:${remainder}`;
}

interface TimelineEditorProps {
  workspaceId: string;
  projectId: string;
  canEdit: boolean;
  onSessionExpired: () => void;
}

export default function TimelineEditor({
  workspaceId,
  projectId,
  canEdit,
  onSessionExpired,
}: TimelineEditorProps) {
  const [timelineState, setTimelineState] = useState<TimelineState | null>(null);
  const [assets, setAssets] = useState<MediaAsset[]>([]);
  const [versions, setVersions] = useState<ProjectVersion[]>([]);
  const [selectedClipId, setSelectedClipId] = useState("");
  const [clipStart, setClipStart] = useState("");
  const [clipDuration, setClipDuration] = useState("");
  const [zoom, setZoom] = useState(1);
  const [dragPreview, setDragPreview] = useState<{ clipId: string; changes: ClipChanges } | null>(
    null
  );
  const dragRef = useRef<{
    clip: TimelineClip;
    mode: "move" | "trimStart" | "trimEnd";
    startX: number;
    laneWidth: number;
    moved: boolean;
  } | null>(null);
  const [textOverlay, setTextOverlay] = useState("");
  const [graphicAnimation, setGraphicAnimation] = useState("fade");
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [transcribingAssetId, setTranscribingAssetId] = useState("");
  const [insightsAssetId, setInsightsAssetId] = useState("");
  const [transcriptions, setTranscriptions] = useState<Record<string, TranscriptCaption>>({});
  const [saving, setSaving] = useState(false);
  const [exportJob, setExportJob] = useState<RenderJob | null>(null);
  const [editorError, setEditorError] = useState("");
  const [liveNotice, setLiveNotice] = useState("");
  const [collaborators, setCollaborators] = useState<
    Array<{ userId: string; displayName: string }>
  >([]);
  const [burnInCaptions, setBurnInCaptions] = useState(false);
  const [enhanceAudio, setEnhanceAudio] = useState(false);
  const [exportQuality, setExportQuality] = useState<
    "draft" | "standard" | "high" | "master"
  >("standard");
  const [captionAssetId, setCaptionAssetId] = useState("");
  const timelineStateRef = useRef<TimelineState | null>(null);

  const projectPath = `/api/v1/projects/${encodeURIComponent(projectId)}`;

  const loadProjectData = useCallback(async (): Promise<void> => {
    try {
      const [state, media, versionList, savedCaptions] = await Promise.all([
        request<TimelineState>(`${projectPath}/timeline`, onSessionExpired),
        request<{ assets: MediaAsset[] }>(
          `${projectPath}/media`,
          onSessionExpired
        ),
        request<{ versions: ProjectVersion[] }>(
          `${projectPath}/versions`,
          onSessionExpired
        ),
        // Saved captions are optional; the editor still works if they cannot be loaded.
        request<{ captions: TranscriptCaption[] }>(
          `${projectPath}/captions`,
          onSessionExpired
        ).catch(() => ({ captions: [] as TranscriptCaption[] })),
      ]);
      timelineStateRef.current = state;
      setTimelineState(state);
      setAssets(media.assets);
      setVersions(versionList.versions);
      setTranscriptions(
        Object.fromEntries(
          savedCaptions.captions.map((caption) => [caption.mediaAssetId, caption])
        )
      );
      setSelectedClipId("");
    } catch (loadError) {
      setEditorError(
        loadError instanceof Error ? loadError.message : "Unable to load the editor."
      );
    } finally {
      setLoading(false);
    }
  }, [projectPath, onSessionExpired]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadProjectData();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadProjectData]);

  // One authenticated stream provides presence, timeline revisions and comment updates.
  useEffect(() => {
    if (typeof EventSource === "undefined") return;
    let active = true;
    let checking = false;
    let lastCommentCount: number | null = null;
    const stream = new EventSource(`${API}${projectPath}/events`, {
      withCredentials: true,
    });
    stream.addEventListener("state", (event) => {
      const current = timelineStateRef.current;
      if (!active || !current) return;
      let live: {
        revision: number;
        commentCount: number;
        presence: Array<{ userId: string; displayName: string }>;
      };
      try {
        live = JSON.parse((event as MessageEvent).data) as typeof live;
      } catch {
        return;
      }
      setCollaborators(live.presence);
      if (
        lastCommentCount !== null &&
        live.commentCount !== lastCommentCount
      ) {
        window.dispatchEvent(
          new CustomEvent("clipflow:comments-changed", {
            detail: { projectId },
          })
        );
      }
      lastCommentCount = live.commentCount;
      if (
        checking ||
        dragRef.current ||
        live.revision <= (timelineStateRef.current?.revision ?? 0)
      ) return;
      checking = true;
      void request<TimelineState>(`${projectPath}/timeline`, onSessionExpired)
        .then((state) => {
          if (!active || state.revision <= (timelineStateRef.current?.revision ?? 0)) return;
          timelineStateRef.current = state;
          setTimelineState(state);
          setLiveNotice("Timeline updated by a collaborator.");
        })
        .finally(() => {
          checking = false;
        });
    });
    stream.onerror = () => {
      setCollaborators([]);
    };
    return () => {
      active = false;
      stream.close();
    };
  }, [onSessionExpired, projectId, projectPath]);

  const selectedClip = useMemo(
    () =>
      timelineState?.timeline.tracks
        .flatMap((track) => track.clips)
        .find((clip) => clip.id === selectedClipId),
    [timelineState, selectedClipId]
  );

  const exportJobId = exportJob?.id;
  const exportJobStatus = exportJob?.status;
  useEffect(() => {
    if (
      !exportJobId ||
      !exportJobStatus ||
      !["queued", "processing"].includes(exportJobStatus)
    ) {
      return;
    }
    let active = true;
    let checking = false;
    const timer = setInterval(() => {
      if (checking) return;
      checking = true;
      void request<{ export: RenderJob }>(
        `${projectPath}/exports/${encodeURIComponent(exportJobId)}`,
        onSessionExpired
      )
        .then((result) => {
          if (active) setExportJob(result.export);
        })
        .catch((pollError: unknown) => {
          if (active) {
            setEditorError(
              pollError instanceof Error
                ? pollError.message
                : "Unable to refresh export progress."
            );
          }
        })
        .finally(() => {
          checking = false;
        });
    }, 1500);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [exportJobId, exportJobStatus, onSessionExpired, projectPath]);

  async function applyOperation(operation: Record<string, unknown>): Promise<TimelineState> {
    const currentState = timelineStateRef.current;
    if (!currentState) throw new Error("Timeline has not loaded.");
    setSaving(true);
    setEditorError("");
    try {
      const updated = await request<TimelineState>(`${projectPath}/operations`, onSessionExpired, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          expectedRevision: currentState.revision,
          operation,
        }),
      });
      timelineStateRef.current = updated;
      setTimelineState(updated);
      return updated;
    } catch (operationError) {
      if (operationError instanceof ApiError && operationError.status === 409) {
        await loadProjectData();
      }
      setEditorError(
        operationError instanceof Error
          ? operationError.message
          : "Unable to save the timeline operation."
      );
      throw operationError;
    } finally {
      setSaving(false);
    }
  }

  async function ensureTrack(type: TimelineTrack["type"]): Promise<TimelineTrack> {
    const existing = timelineState?.timeline.tracks.find((track) => track.type === type);
    if (existing) return existing;
    const updated = await applyOperation({
      type: "addTrack",
      trackType: type,
      name:
        type === "video" ? "Video 1" : type === "audio" ? "Audio 1" : "Overlays 1",
    });
    const track = updated.timeline.tracks.find((candidate) => candidate.type === type);
    if (!track) throw new Error("The new timeline track was not returned.");
    return track;
  }

  async function addMediaToTimeline(asset: MediaAsset): Promise<void> {
    try {
      const type = mediaTrackType(asset);
      const track = await ensureTrack(type);
      const latestTrack =
        timelineState?.timeline.tracks.find((candidate) => candidate.id === track.id) ??
        track;
      const start = latestTrack.clips.reduce(
        (end, clip) => Math.max(end, clip.start + clip.duration),
        0
      );
      const durationValue = Number(asset.duration_seconds);
      const duration = Number.isFinite(durationValue) && durationValue > 0
        ? durationValue
        : type === "overlay"
          ? 5
          : 30;
      await applyOperation({
        type: "addClip",
        trackId: track.id,
        clip: {
          id: crypto.randomUUID(),
          type: type === "video" ? "video" : type === "audio" ? "audio" : "image",
          assetId: asset.id,
          start,
          duration,
          sourceStart: 0,
          sourceDuration: duration,
          playbackRate: 1,
          layer: 0,
          properties: {},
          keyframes: [],
        },
      });
    } catch {
      // The operation error is already shown by applyOperation.
    }
  }

  async function createShort(
    asset: MediaAsset,
    range: { start: number; duration: number }
  ): Promise<void> {
    try {
      await applyOperation({ type: "setCanvas", width: 1080, height: 1920, fitMode: "cover" });
      const focus = await request<{
        focusX: number;
        detected: boolean;
        source: "vision" | "center";
      }>(
        `${projectPath}/media/${encodeURIComponent(asset.id)}/face-focus`,
        onSessionExpired,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            start: range.start + range.duration / 2,
          }),
        }
      );
      const track = await ensureTrack("video");
      const latestTrack =
        timelineStateRef.current?.timeline.tracks.find((candidate) => candidate.id === track.id) ??
        track;
      const start = latestTrack.clips.reduce(
        (end, clip) => Math.max(end, clip.start + clip.duration),
        0
      );
      await applyOperation({
        type: "addClip",
        trackId: track.id,
        clip: {
          id: crypto.randomUUID(),
          type: "video",
          assetId: asset.id,
          start,
          duration: range.duration,
          sourceStart: range.start,
          sourceDuration: range.duration,
          playbackRate: 1,
          layer: 0,
          properties: { fit: "cover", faceFocusX: focus.focusX },
          keyframes: [],
        },
      });
      setLiveNotice(
        focus.detected
          ? "Short added with face-aware framing."
          : "Short added with centered framing; no clear face was detected."
      );
    } catch (error) {
      setEditorError(
        error instanceof Error ? error.message : "Could not create the Short."
      );
    }
  }

  async function applyReferenceStyle(style: StyleRecommendation): Promise<void> {
    const clips = timelineStateRef.current?.timeline.tracks
      .flatMap((track) => track.clips)
      .filter((clip) => clip.type === "video") ?? [];
    if (clips.length === 0) {
      setEditorError("Add a video clip before applying a reference style.");
      return;
    }
    for (const clip of clips) {
      await applyOperation({
        type: "updateClip",
        clipId: clip.id,
        changes: {
          properties: {
            ...clip.properties,
            effect: style.effect,
            color: {
              brightness: style.brightness,
              contrast: style.contrast,
              saturation: style.saturation,
            },
            fadeIn: style.fadeSeconds,
            fadeOut: style.fadeSeconds,
          },
        },
      });
    }
    setLiveNotice(`Applied reference style to ${clips.length} video clip(s).`);
  }

  async function applyMemeTemplate(template: MemeTemplate): Promise<void> {
    const timeline = timelineStateRef.current?.timeline;
    if (!timeline) {
      setEditorError("Timeline has not loaded.");
      return;
    }
    const duration = Math.max(
      0.1,
      ...timeline.tracks.flatMap((track) =>
        track.clips.map((clip) => clip.start + clip.duration)
      )
    );
    const overlayTrack = await ensureTrack("overlay");
    for (const [index, text] of [template.primaryText, template.secondaryText].entries()) {
      await applyOperation({
        type: "textOverlay",
        trackId: overlayTrack.id,
        start: index === 0 ? 0 : duration / 2,
        duration: Math.max(0.75, duration / 2),
        text,
        properties: {
          fontSize: timeline.width > timeline.height ? 64 : 74,
          fontColor: "#ffffff",
          backgroundColor: "#111111",
          textAlign: "center",
        },
      });
    }
    setLiveNotice(`Applied the original ${template.name} layout.`);
  }

  async function addSegmentToTimeline(hit: SearchHit): Promise<void> {
    const asset = assets.find((candidate) => candidate.id === hit.assetId);
    if (!asset) return;
    try {
      const type = mediaTrackType(asset);
      const track = await ensureTrack(type);
      const latestTrack =
        timelineStateRef.current?.timeline.tracks.find((candidate) => candidate.id === track.id) ??
        track;
      const start = latestTrack.clips.reduce(
        (end, clip) => Math.max(end, clip.start + clip.duration),
        0
      );
      const duration = Math.max(1, Math.round((hit.end - hit.start) * 1000) / 1000);
      await applyOperation({
        type: "addClip",
        trackId: track.id,
        clip: {
          id: crypto.randomUUID(),
          type: type === "video" ? "video" : "audio",
          assetId: asset.id,
          start,
          duration,
          sourceStart: hit.start,
          sourceDuration: duration,
          playbackRate: 1,
          layer: 0,
          properties: {},
          keyframes: [],
        },
      });
    } catch {
      // The operation error is already shown by applyOperation.
    }
  }

  async function addGeneratedVideo(assetId: string): Promise<void> {
    try {
      const media = await request<{ assets: MediaAsset[] }>(
        `${projectPath}/media`,
        onSessionExpired
      );
      setAssets(media.assets);
      const created = media.assets.find((asset) => asset.id === assetId);
      if (created) await addMediaToTimeline(created);
    } catch (mediaError) {
      setEditorError(
        mediaError instanceof Error ? mediaError.message : "Unable to refresh media."
      );
    }
  }

  async function uploadMedia(event: FormEvent<HTMLInputElement>): Promise<void> {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    setUploading(true);
    setEditorError("");
    try {
      const body = new FormData();
      body.append("media", file);
      await request(
        `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/projects/${encodeURIComponent(projectId)}/media`,
        onSessionExpired,
        { method: "POST", body }
      );
      const media = await request<{ assets: MediaAsset[] }>(
        `${projectPath}/media`,
        onSessionExpired
      );
      setAssets(media.assets);
    } catch (uploadError) {
      setEditorError(
        uploadError instanceof Error ? uploadError.message : "Unable to upload media."
      );
    } finally {
      setUploading(false);
    }
  }

  async function generateSubtitles(asset: MediaAsset): Promise<void> {
    setTranscribingAssetId(asset.id);
    setEditorError("");
    try {
      const result = await request<{ caption: TranscriptCaption }>(
        `${projectPath}/media/${encodeURIComponent(asset.id)}/transcription`,
        onSessionExpired,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        }
      );
      setTranscriptions((current) => ({
        ...current,
        [asset.id]: result.caption,
      }));
    } catch (transcriptionError) {
      setEditorError(
        transcriptionError instanceof Error
          ? transcriptionError.message
          : "Unable to generate subtitles."
      );
    } finally {
      setTranscribingAssetId("");
    }
  }

  async function addTextClip(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const text = textOverlay.trim();
    if (!text) return;
    try {
      const track = await ensureTrack("overlay");
      const latestTrack =
        timelineState?.timeline.tracks.find((candidate) => candidate.id === track.id) ??
        track;
      const start = latestTrack.clips.reduce(
        (end, clip) => Math.max(end, clip.start + clip.duration),
        0
      );
      const keyframes =
        graphicAnimation === "slide"
          ? [
              { property: "x", time: 0, value: -600 },
              { property: "x", time: 0.65, value: 80 },
              { property: "opacity", time: 0, value: 0 },
              { property: "opacity", time: 0.35, value: 1 },
            ]
          : graphicAnimation === "pop"
            ? [
                { property: "scale", time: 0, value: 0.35 },
                { property: "scale", time: 0.4, value: 1 },
                { property: "opacity", time: 0, value: 0 },
                { property: "opacity", time: 0.25, value: 1 },
              ]
            : [
                { property: "opacity", time: 0, value: 0 },
                { property: "opacity", time: 0.4, value: 1 },
              ];
      await applyOperation({
        type: "addClip",
        trackId: track.id,
        clip: {
          id: crypto.randomUUID(),
          type: "text",
          text,
          start,
          duration: 5,
          sourceStart: 0,
          sourceDuration: 5,
          playbackRate: 1,
          layer: 0,
          properties: {
            fontSize: 48,
            fontColor: "#ffffff",
            backgroundColor: "#000000",
            textAlign: "center",
          },
          keyframes,
        },
      });
      setTextOverlay("");
    } catch {
      // The operation error is already shown by applyOperation.
    }
  }

  async function addGraphicPreset(
    preset: "lower-third" | "chapter-title" | "callout"
  ): Promise<void> {
      try {
        const track = await ensureTrack("overlay");
        const latestTrack =
          timelineStateRef.current?.timeline.tracks.find(
            (candidate) => candidate.id === track.id
          ) ?? track;
        const start = latestTrack.clips.reduce(
          (end, clip) => Math.max(end, clip.start + clip.duration),
          0
        );
        const duration = preset === "lower-third" ? 5 : preset === "callout" ? 3 : 4;
        const text = preset === "lower-third"
          ? "NAME · TITLE"
          : preset === "chapter-title"
            ? "CHAPTER TITLE"
            : "IMPORTANT POINT";
        const properties =
          preset === "lower-third"
            ? {
                x: 96,
                y: 780,
                fontSize: 38,
                fontColor: "#ffffff",
                backgroundColor: "#111827",
              }
            : preset === "chapter-title"
              ? {
                  x: 130,
                  y: 420,
                  fontSize: 72,
                  fontColor: "#ffffff",
                  backgroundColor: "#202849",
                }
              : {
                  x: 700,
                  y: 180,
                  fontSize: 48,
                  fontColor: "#111827",
                  backgroundColor: "#e6c47c",
                };
        await applyOperation({
          type: "addClip",
          trackId: track.id,
          clip: {
            id: crypto.randomUUID(),
            type: "text",
            text,
            start,
            duration,
            sourceStart: 0,
            sourceDuration: duration,
            playbackRate: 1,
            layer: 10,
            properties,
            keyframes:
              preset === "chapter-title"
                ? [
                    { property: "opacity", time: 0, value: 0 },
                    { property: "opacity", time: 0.5, value: 1 },
                    { property: "opacity", time: duration - 0.5, value: 1 },
                    { property: "opacity", time: duration, value: 0 },
                  ]
                : [
                    { property: "x", time: 0, value: Math.max(-600, Number(properties.x) - 500) },
                    { property: "x", time: 0.55, value: Number(properties.x) },
                  ],
          },
        });
        setLiveNotice(`Added ${preset.replace("-", " ")} graphic.`);
      } catch {
        // The operation error is already displayed by applyOperation.
    }
  }

  async function setClipProperty(key: string, value: string | number): Promise<void> {
    if (!selectedClip) return;
    try {
      await applyOperation({
        type: "updateClip",
        clipId: selectedClip.id,
        changes: { properties: { ...selectedClip.properties, [key]: value } },
      });
    } catch {
      // The operation error is already shown by applyOperation.
    }
  }

  async function saveClipTiming(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!selectedClip) return;
    const start = Number(clipStart);
    const duration = Number(clipDuration);
    if (!Number.isFinite(start) || !Number.isFinite(duration) || duration <= 0) {
      setEditorError("Clip start and duration must be valid positive numbers.");
      return;
    }
    try {
      await applyOperation({
        type: "updateClip",
        clipId: selectedClip.id,
        changes: {
          start,
          duration,
          sourceDuration: duration * selectedClip.playbackRate,
        },
      });
    } catch {
      // The operation error is already shown by applyOperation.
    }
  }

  async function changeHistory(direction: "undo" | "redo"): Promise<void> {
    if (!timelineState) return;
    setSaving(true);
    setEditorError("");
    try {
      const result = await request<TimelineState>(
        `${projectPath}/${direction}`,
        onSessionExpired,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ expectedRevision: timelineState.revision }),
        }
      );
      timelineStateRef.current = result;
      setTimelineState(result);
      setSelectedClipId("");
    } catch (historyError) {
      setEditorError(
        historyError instanceof Error ? historyError.message : `Unable to ${direction}.`
      );
    } finally {
      setSaving(false);
    }
  }

  async function createVersion(): Promise<void> {
    if (!timelineState) return;
    setEditorError("");
    try {
      const result = await request<{ version: ProjectVersion }>(
        `${projectPath}/versions`,
        onSessionExpired,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({           description: `Saved at revision ${timelineState.revision}` }),
        }
      );
      setVersions((current) => [result.version, ...current]);
    } catch (versionError) {
      setEditorError(
        versionError instanceof Error ? versionError.message : "Unable to save a version."
      );
    }
  }

  async function restoreVersion(versionId: string): Promise<void> {
    if (!timelineState) return;
    setSaving(true);
    setEditorError("");
    try {
      const result = await request<TimelineState>(
        `${projectPath}/versions/${encodeURIComponent(versionId)}/restore`,
        onSessionExpired,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ expectedRevision: timelineState.revision }),
        }
      );
      timelineStateRef.current = result;
      setTimelineState(result);
      setSelectedClipId("");
    } catch (restoreError) {
      setEditorError(
        restoreError instanceof Error ? restoreError.message : "Unable to restore the version."
      );
    } finally {
      setSaving(false);
    }
  }

  async function submitExport(): Promise<void> {
    setEditorError("");
    if (burnInCaptions && !captionAssetId) {
      setEditorError("Choose a clip with a ready transcript to burn in captions.");
      return;
    }
    try {
      const result = await request<{ export: RenderJob }>(
        `${projectPath}/exports`,
        onSessionExpired,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "Idempotency-Key": crypto.randomUUID(),
          },
          body: JSON.stringify({
            ...(burnInCaptions ? { burnInCaptions: true, captionAssetId } : {}),
            ...(enhanceAudio ? { enhanceAudio: true } : {}),
            quality: exportQuality,
          }),
        }
      );
      setExportJob(result.export);
    } catch (exportError) {
      setEditorError(
        exportError instanceof Error ? exportError.message : "Unable to start export."
      );
    }
  }

  async function downloadExport(): Promise<void> {
    if (!exportJob) return;
    try {
      const response = await fetch(
        `${API}${projectPath}/exports/${encodeURIComponent(exportJob.id)}/download`,
        { credentials: "include" }
      );
      if (response.status === 401) {
        onSessionExpired();
        throw new Error("Your session has expired. Please sign in again.");
      }
      if (!response.ok) throw new Error("The completed export could not be downloaded.");
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = `clipflow-export-${exportJob.id}.mp4`;
      link.click();
      // Defer revocation: revoking immediately after click() can interrupt the
      // download in some browsers before they finish reading the blob URL.
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 30_000);
    } catch (downloadError) {
      setEditorError(
        downloadError instanceof Error ? downloadError.message : "Unable to download export."
      );
    }
  }

  async function retryExport(): Promise<void> {
    if (!exportJob) return;
    setEditorError("");
    try {
      const result = await request<{ export: RenderJob }>(
        `${projectPath}/exports/${encodeURIComponent(exportJob.id)}/retry`,
        onSessionExpired,
        { method: "POST" }
      );
      setExportJob(result.export);
    } catch (retryError) {
      setEditorError(
        retryError instanceof Error ? retryError.message : "Unable to retry the export."
      );
    }
  }

  const allClips = timelineState?.timeline.tracks.flatMap((track) => track.clips) ?? [];
  const timelineDuration = Math.max(
    30,
    ...allClips.map((clip) => clip.start + clip.duration)
  );
  const selectedAsset = assets.find((asset) => asset.id === selectedClip?.assetId);

  function beginDrag(
    event: React.PointerEvent<HTMLElement>,
    clip: TimelineClip,
    mode: "move" | "trimStart" | "trimEnd"
  ): void {
    if (!canEdit || saving || event.button !== 0) return;
    if (mode !== "move") event.stopPropagation();
    const lane = event.currentTarget.closest(".track-lane");
    if (!lane) return;
    dragRef.current = {
      clip,
      mode,
      startX: event.clientX,
      laneWidth: lane.getBoundingClientRect().width,
      moved: false,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  function updateDrag(event: React.PointerEvent<HTMLElement>): void {
    const drag = dragRef.current;
    if (!drag) return;
    if (Math.abs(event.clientX - drag.startX) < 4 && !drag.moved) return;
    drag.moved = true;
    setDragPreview({ clipId: drag.clip.id, changes: dragChangesFor(drag, event.clientX) });
  }

  async function endDrag(event: React.PointerEvent<HTMLElement>): Promise<void> {
    const drag = dragRef.current;
    dragRef.current = null;
    setDragPreview(null);
    if (!drag?.moved) return;
    const changes = dragChangesFor(drag, event.clientX);
    try {
      await applyOperation({ type: "updateClip", clipId: drag.clip.id, changes });
      setClipStart(String(changes.start));
      setClipDuration(String(changes.duration));
    } catch {
      // The operation error is already shown by applyOperation.
    }
  }

  function dragChangesFor(drag: NonNullable<typeof dragRef.current>, clientX: number): ClipChanges {
    const delta = pixelsToSeconds(clientX - drag.startX, drag.laneWidth, timelineDuration);
    const changes = drag.mode === "move"
      ? moveClip(drag.clip, delta)
      : drag.mode === "trimStart"
      ? trimClipStart(drag.clip, delta)
      : trimClipEnd(drag.clip, delta);
    if (!snapEnabled) return changes;
    const threshold = timelineDuration / Math.max(300, drag.laneWidth);
    const edges = allClips
      .filter((clip) => clip.id !== drag.clip.id)
      .flatMap((clip) => [clip.start, clip.start + clip.duration])
      .concat([0, timelineState?.timeline.tracks
        ? timelineDuration
        : 0]);
    return snapClipStart(changes, edges, threshold);
  }

  function handleClipKey(event: React.KeyboardEvent<HTMLElement>, clip: TimelineClip): void {
    if (!canEdit || saving) return;
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      void applyOperation({ type: "removeClip", clipId: clip.id })
        .then(() => setSelectedClipId(""))
        .catch(() => undefined);
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "d") {
      event.preventDefault();
      void applyOperation({ type: "duplicateClip", clipId: clip.id }).catch(() => undefined);
      return;
    }
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const step = (event.shiftKey ? 1 : 0.1) * (event.key === "ArrowLeft" ? -1 : 1);
    const changes = event.altKey ? trimClipEnd(clip, step) : moveClip(clip, step);
    void applyOperation({ type: "updateClip", clipId: clip.id, changes }).catch(() => undefined);
  }
  const previewUrl = selectedAsset
    ? `${API}${projectPath}/media/${encodeURIComponent(selectedAsset.id)}/stream`
    : "";

  return (
    <section className="editor-card" aria-labelledby="editor-heading">
    <div className="collaborator-presence" aria-label="Active collaborators" aria-live="polite">
      <span className="presence-dot" />
      {collaborators.length > 0
        ? `${collaborators.length} active · ${collaborators
            .map((person) => person.displayName)
            .join(", ")}`
        : "Live collaboration connected"}
    </div>
      <div className="section-heading">
        <div>
          <h2 id="editor-heading">Timeline editor</h2>
          <p className="editor-subtitle">
            {timelineState
              ? `Revision ${timelineState.revision} · ${timelineState.timeline.width} × ${timelineState.timeline.height} · ${timelineState.timeline.frameRate} fps`
              : "Loading project timeline"}
          </p>
        </div>
        <div className="editor-toolbar">
          <button
            type="button"
            className="editor-button"
            onClick={() => void changeHistory("undo")}
            disabled={!canEdit || saving || !timelineState?.undoStack.length}
          >
            Undo
          </button>
          <button
            type="button"
            className="editor-button"
            onClick={() => void changeHistory("redo")}
            disabled={!canEdit || saving || !timelineState?.redoStack.length}
          >
            Redo
          </button>
          <button
            type="button"
            className="editor-button editor-button-primary"
            onClick={() => void createVersion()}
            disabled={!canEdit || saving || !timelineState}
          >
            Save version
          </button>
        </div>
      </div>

      {editorError && <p className="error" role="alert">{editorError}</p>}
      {liveNotice && (
        <p className="collaboration-message" role="status">
          {liveNotice}{" "}
          <button type="button" className="editor-button" onClick={() => setLiveNotice("")}>
            Dismiss
          </button>
        </p>
      )}
      {loading ? (
        <p className="editor-muted">Loading timeline and project media...</p>
      ) : (
        <>
          <div className="editor-layout">
            <aside className="media-bin" aria-label="Project media">
              <div className="section-heading">
                <h3>Media bin</h3>
                <span>{assets.length} assets</span>
              </div>
              {canEdit && (
                <label className="editor-upload">
                  {uploading ? "Validating upload..." : "Add media"}
                  <input
                    type="file"
                    accept="video/*,audio/*,image/png,image/jpeg,image/webp"
                    onChange={(event) => void uploadMedia(event)}
                    disabled={uploading}
                  />
                </label>
              )}
              {assets.length === 0 && (
                <p className="editor-muted">Upload a video, audio file, or image to begin.</p>
              )}
              <div className="asset-list">
                {assets.map((asset) => (
                  <article className="asset-item" key={asset.id}>
                    <div className="asset-icon" aria-hidden="true">
                      {asset.mime_type.startsWith("video/")
                        ? "▶"
                        : asset.mime_type.startsWith("audio/")
                          ? "♫"
                          : "▧"}
                    </div>
                    <div className="asset-details">
                      <strong title={asset.original_filename}>{asset.original_filename}</strong>
                      <span>
                        {asset.duration_seconds
                          ? `${Number(asset.duration_seconds).toFixed(1)} sec`
                          : asset.mime_type.split("/")[0]}
                      </span>
                      {transcriptions[asset.id] && (
                        <span aria-live="polite">
                          Transcript ready ({transcriptions[asset.id].segments.length} timed segments):{" "}
                          {transcriptions[asset.id].text.slice(0, 180)}
                        </span>
                      )}
                    </div>
                    {canEdit &&
                      (asset.mime_type.startsWith("video/") ||
                        asset.mime_type.startsWith("audio/")) && (
                        <button
                          type="button"
                          className="editor-button"
                          onClick={() => void generateSubtitles(asset)}
                          disabled={
                            saving ||
                            uploading ||
                            asset.status !== "ready" ||
                            transcribingAssetId !== ""
                          }
                        >
                          {transcribingAssetId === asset.id
                            ? "Generating subtitles..."
                            : "Generate subtitles"}
                        </button>
                      )}
                    <button
                      type="button"
                      className="editor-button"
                      onClick={() =>
                        setInsightsAssetId(insightsAssetId === asset.id ? "" : asset.id)
                      }
                      disabled={asset.status !== "ready"}
                      aria-pressed={insightsAssetId === asset.id}
                      aria-label={`Insights for ${asset.original_filename}`}
                      hidden={
                        !(
                          asset.mime_type.startsWith("video/") ||
                          asset.mime_type.startsWith("audio/")
                        )
                      }
                    >
                      Insights
                    </button>
                    <button
                      type="button"
                      className="editor-button"
                      onClick={() => void addMediaToTimeline(asset)}
                      disabled={!canEdit || saving || asset.status !== "ready"}
                      aria-label={`Add ${asset.original_filename} to timeline`}
                    >
                      Add
                    </button>
                  </article>
                ))}
              </div>
              {insightsAssetId && assets.some((asset) => asset.id === insightsAssetId) && (
                <MediaInsightsPanel
                  key={insightsAssetId}
                  projectId={projectId}
                  assetId={insightsAssetId}
                  filename={
                    assets.find((asset) => asset.id === insightsAssetId)?.original_filename ?? ""
                  }
                  onSessionExpired={onSessionExpired}
                  {...(canEdit &&
                  assets.find((asset) => asset.id === insightsAssetId)?.mime_type.startsWith("video/")
                    ? {
                        onCreateShort: (range: { start: number; duration: number }) =>
                          createShort(assets.find((asset) => asset.id === insightsAssetId)!, range),
                        onApplyStyle: applyReferenceStyle,
                        onApplyMemeTemplate: applyMemeTemplate,
                      }
                    : {})}
                />
              )}
              <CreativeTools
                projectId={projectId}
                canEdit={canEdit}
                onSessionExpired={onSessionExpired}
                onUseSegment={(hit) => void addSegmentToTimeline(hit)}
                onScriptVideoCreated={(assetId) => void addGeneratedVideo(assetId)}
              />
              {canEdit && (
                <form className="text-clip-form" onSubmit={(event) => void addTextClip(event)}>
                  <label htmlFor="text-overlay">Add text overlay</label>
                  <input
                    id="text-overlay"
                    value={textOverlay}
                    maxLength={2000}
                    onChange={(event) => setTextOverlay(event.target.value)}
                    placeholder="Type a title or caption"
                  />
                  <label>
                    Animation
                    <select
                      value={graphicAnimation}
                      onChange={(event) => setGraphicAnimation(event.target.value)}
                    >
                      <option value="fade">Fade in</option>
                      <option value="slide">Slide in</option>
                      <option value="pop">Pop title</option>
                    </select>
                  </label>
                  <button
                    type="submit"
                    className="editor-button"
                    disabled={!textOverlay.trim() || saving}
                  >
                    Add overlay
                  </button>
                </form>
              )}
              {canEdit && (
                <div className="graphic-pack" aria-label="Long-form graphics package">
                  <strong>Graphics package</strong>
                  <p className="editor-muted">
                    Production-ready text graphics with motion and editable layers.
                  </p>
                  <div className="graphic-pack__actions">
                    <button
                      type="button"
                      className="editor-button"
                      onClick={() => void addGraphicPreset("lower-third")}
                    >
                      Lower third
                    </button>
                    <button
                      type="button"
                      className="editor-button"
                      onClick={() => void addGraphicPreset("chapter-title")}
                    >
                      Chapter title
                    </button>
                    <button
                      type="button"
                      className="editor-button"
                      onClick={() => void addGraphicPreset("callout")}
                    >
                      Callout
                    </button>
                  </div>
                </div>
              )}
            </aside>

            <div className="editor-main">
              <div className="editor-preview">
                {selectedClip?.type === "text" ? (
                  <div
                    className="text-preview"
                    style={{
                      fontSize: `${Number(selectedClip.properties.fontSize) || 32}px`,
                      color: String(selectedClip.properties.fontColor || "#ffffff"),
                    }}
                  >
                    {selectedClip.text}
                  </div>
                ) : selectedClip?.type === "audio" && previewUrl ? (
                  <audio src={previewUrl} controls />
                ) : previewUrl ? (
                  <video src={previewUrl} controls playsInline />
                ) : (
                  <p>Select a video, audio, or text clip to preview it.</p>
                )}
              </div>

              <label className="timeline-zoom">
                Zoom ({zoom}×)
                <input
                  type="range"
                  min="1"
                  max="8"
                  step="1"
                  value={zoom}
                  onChange={(event) => setZoom(Number(event.target.value))}
                />
              </label>
              <label className="timeline-snap">
                <input
                  type="checkbox"
                  checked={snapEnabled}
                  onChange={(event) => setSnapEnabled(event.target.checked)}
                />
                Snap clips to nearby edges
              </label>
              <div
                className="timeline-scroll"
                style={{ "--timeline-zoom": zoom } as React.CSSProperties}
                role="region"
                aria-label="Timeline tracks"
                tabIndex={0}
              >
                <div className="timeline-ruler" aria-hidden="true">
                  <span>0:00</span>
                  <span>{displayTime(timelineDuration / 2)}</span>
                  <span>{displayTime(timelineDuration)}</span>
                </div>
                {timelineState?.timeline.tracks.map((track) => (
                  <div
                    className="timeline-track"
                    key={track.id}
                    role="group"
                    aria-label={`${track.name} ${track.type} track`}
                  >
                    <div className="track-label">
                      <strong>{track.name}</strong>
                      <span>{track.type}</span>
                      {canEdit && (
                        <div className="track-controls" aria-label={`${track.name} controls`}>
                          <button
                            type="button"
                            className="track-control"
                            aria-pressed={track.hidden}
                            aria-label={`${track.hidden ? "Show" : "Hide"} ${track.name}`}
                            onClick={() =>
                              void applyOperation({
                                type: "updateTrack",
                                trackId: track.id,
                                changes: { hidden: !track.hidden },
                              })
                            }
                          >
                            {track.hidden ? "Show" : "Hide"}
                          </button>
                          <button
                            type="button"
                            className="track-control"
                            aria-pressed={track.muted}
                            aria-label={`${track.muted ? "Unmute" : "Mute"} ${track.name}`}
                            onClick={() =>
                              void applyOperation({
                                type: "updateTrack",
                                trackId: track.id,
                                changes: { muted: !track.muted },
                              })
                            }
                          >
                            {track.muted ? "Muted" : "Mute"}
                          </button>
                        </div>
                      )}
                    </div>
                    <div className="track-lane">
                      {track.clips.map((clip) => {
                        const preview =
                          dragPreview?.clipId === clip.id ? dragPreview.changes : undefined;
                        const shownStart = preview?.start ?? clip.start;
                        const shownDuration = preview?.duration ?? clip.duration;
                        return (
                        <button
                          type="button"
                          key={clip.id}
                          className={`timeline-clip ${clip.type} ${selectedClipId === clip.id ? "selected" : ""}`}
                          aria-pressed={selectedClipId === clip.id}
                          style={{
                            left: `${(shownStart / timelineDuration) * 100}%`,
                            width: `${Math.max((shownDuration / timelineDuration) * 100, 2)}%`,
                          }}
                          onPointerDown={(event) => beginDrag(event, clip, "move")}
                          onPointerMove={(event) => updateDrag(event)}
                          onPointerUp={(event) => void endDrag(event)}
                          onPointerCancel={() => {
                            dragRef.current = null;
                            setDragPreview(null);
                          }}
                          onClick={() => {
                            setSelectedClipId(clip.id);
                            setClipStart(String(clip.start));
                            setClipDuration(String(clip.duration));
                          }}
                          onKeyDown={(event) => handleClipKey(event, clip)}
                          title={`${clip.type}: ${displayTime(clip.start)} - ${displayTime(clip.start + clip.duration)}. Arrows move, Alt+Arrows trim the end, Delete removes.`}
                        >
                          {canEdit && (
                            <span
                              className="clip-handle clip-handle-start"
                              aria-hidden="true"
                              onPointerDown={(event) => beginDrag(event, clip, "trimStart")}
                            />
                          )}
                          {clip.type === "text"
                            ? clip.text
                            : assets.find((asset) => asset.id === clip.assetId)
                                ?.original_filename ?? clip.type}
                          {canEdit && (
                            <span
                              className="clip-handle clip-handle-end"
                              aria-hidden="true"
                              onPointerDown={(event) => beginDrag(event, clip, "trimEnd")}
                            />
                          )}
                        </button>
                        );
                      })}
                      {track.clips.length === 0 && (
                        <span className="empty-track">Drop media here using Add</span>
                      )}
                    </div>
                  </div>
                ))}
                {!timelineState?.timeline.tracks.length && (
                  <p className="editor-muted">Add an asset to create the first track.</p>
                )}
              </div>

              {selectedClip && (
                <div className="clip-inspector">
                  <div className="section-heading">
                    <h3>Selected clip · {selectedClip.type}</h3>
                    {canEdit && (
                      <button
                        type="button"
                        className="editor-button editor-button-danger"
                        disabled={saving}
                        onClick={() =>
                          void applyOperation({
                            type: "removeClip",
                            clipId: selectedClip.id,
                          }).then(() => setSelectedClipId("")).catch(() => undefined)
                        }
                      >
                        Remove clip
                      </button>
                    )}
                    {canEdit && (
                      <button
                        type="button"
                        className="editor-button"
                        disabled={saving}
                        onClick={() =>
                          void applyOperation({
                            type: "duplicateClip",
                            clipId: selectedClip.id,
                          }).catch(() => undefined)
                        }
                      >
                        Duplicate clip
                      </button>
                    )}
                    {canEdit && (
                      <button
                        type="button"
                        className="editor-button"
                        disabled={saving}
                        onClick={() =>
                          void applyOperation({
                            type: "rippleDelete",
                            clipId: selectedClip.id,
                          }).then(() => setSelectedClipId("")).catch(() => undefined)
                        }
                      >
                        Ripple delete
                      </button>
                    )}
                  </div>
                  <form className="clip-timing-form" onSubmit={(event) => void saveClipTiming(event)}>
                    <label>
                      Start (seconds)
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={clipStart}
                        onChange={(event) => setClipStart(event.target.value)}
                        disabled={!canEdit}
                      />
                    </label>
                    <label>
                      Duration (seconds)
                      <input
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={clipDuration}
                        onChange={(event) => setClipDuration(event.target.value)}
                        disabled={!canEdit}
                      />
                    </label>
                    {canEdit && (
                      <button type="submit" className="editor-button" disabled={saving}>
                        Apply timing
                      </button>
                    )}
                    {canEdit && selectedClip.type !== "text" && (
                      <button
                        type="button"
                        className="editor-button"
                        disabled={saving || selectedClip.duration < 0.02}
                        onClick={() =>
                          void applyOperation({
                            type: "split",
                            clipId: selectedClip.id,
                            at: selectedClip.start + selectedClip.duration / 2,
                          }).catch(() => undefined)
                        }
                      >
                        Split at midpoint
                      </button>
                    )}
                  </form>
                  {canEdit && (selectedClip.type === "audio" || selectedClip.type === "video") && (
                    <div className="clip-effects" role="group" aria-label="Clip audio">
                      <label>
                        Volume ({Math.round(Number(selectedClip.properties.volume ?? 1) * 100)}%)
                        <input
                          type="range"
                          min="0"
                          max="4"
                          step="0.05"
                          value={Number(selectedClip.properties.volume ?? 1)}
                          disabled={saving}
                          onChange={(event) =>
                            void setClipProperty("volume", Number(event.target.value))
                          }
                        />
                      </label>
                    </div>
                  )}
                  {canEdit && selectedClip.type !== "audio" && selectedClip.type !== "text" && (
                    <div className="clip-effects" role="group" aria-label="Clip effects">
                      <label>
                        Effect
                        <select
                          value={String(selectedClip.properties.effect ?? "none")}
                          disabled={saving}
                          onChange={(event) =>
                            void setClipProperty("effect", event.target.value)
                          }
                        >
                          <option value="none">None</option>
                          <option value="grayscale">Black &amp; white</option>
                          <option value="sepia">Sepia</option>
                          <option value="vignette">Vignette</option>
                          <option value="cinematic">Cinematic</option>
                          <option value="vivid">Vivid</option>
                          <option value="warm">Warm</option>
                          <option value="cool">Cool</option>
                          <option value="noir">Noir</option>
                        </select>
                      </label>
                      <label>
                        Blur ({Number(selectedClip.properties.blur ?? 0)})
                        <input
                          type="range"
                          min="0"
                          max="20"
                          step="1"
                          value={Number(selectedClip.properties.blur ?? 0)}
                          disabled={saving}
                          onChange={(event) =>
                            void setClipProperty("blur", Number(event.target.value))
                          }
                        />
                      </label>
                      <label>
                        Opacity ({Number(selectedClip.properties.opacity ?? 1)})
                        <input
                          type="range"
                          min="0"
                          max="1"
                          step="0.05"
                          value={Number(selectedClip.properties.opacity ?? 1)}
                          disabled={saving}
                          onChange={(event) =>
                            void setClipProperty("opacity", Number(event.target.value))
                          }
                        />
                      </label>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          <ProjectComments projectId={projectId} onSessionExpired={onSessionExpired} />

          <div className="editor-bottom">
            <div className="export-panel">
              <div className="section-heading">
                <h3>Export</h3>
                {exportJob && (
                  <span className={`status ${exportJob.status}`}>{exportJob.status}</span>
                )}
              </div>
              {exportJob && (
                <>
                  <p className="editor-muted">
                    {exportJob.currentStage} · {exportJob.progress}%
                  </p>
                  <div className="progress-track">
                    <div
                      className="progress-fill"
                      style={{ width: `${exportJob.progress}%` }}
                    />
                  </div>
                  {exportJob.error && <p className="error">{exportJob.error}</p>}
                  {exportJob.status === "completed" && (
                    <button
                      type="button"
                      className="editor-button editor-button-primary"
                      onClick={() => void downloadExport()}
                    >
                      Download MP4
                    </button>
                  )}
                  {exportJob.status === "failed" && canEdit && (
                    <button
                      type="button"
                      className="editor-button editor-button-primary"
                      onClick={() => void retryExport()}
                    >
                      Retry export
                    </button>
                  )}
                </>
              )}
              <label className="caption-toggle">
                <input
                  type="checkbox"
                  checked={enhanceAudio}
                  onChange={(event) => setEnhanceAudio(event.target.checked)}
                />
                Enhance audio (denoise + loudness)
              </label>
              <label className="caption-toggle">
                Export quality
                <select
                  value={exportQuality}
                  onChange={(event) =>
                    setExportQuality(
                      event.target.value as "draft" | "standard" | "high" | "master"
                    )
                  }
                >
                  <option value="draft">Draft — fastest</option>
                  <option value="standard">Standard — CRF 20</option>
                  <option value="high">High — CRF 18</option>
                  <option value="master">Master — CRF 16, highest audio quality</option>
                </select>
              </label>
              {Object.keys(transcriptions).length > 0 && (
                <div className="caption-export-controls">
                  <label className="caption-toggle">
                    <input
                      type="checkbox"
                      checked={burnInCaptions}
                      onChange={(event) => setBurnInCaptions(event.target.checked)}
                    />
                    Burn in captions
                  </label>
                  {burnInCaptions && (
                    <select
                      aria-label="Caption source clip"
                      value={captionAssetId}
                      onChange={(event) => setCaptionAssetId(event.target.value)}
                    >
                      <option value="">Select a transcribed clip…</option>
                      {assets
                        .filter((asset) => transcriptions[asset.id])
                        .map((asset) => (
                          <option key={asset.id} value={asset.id}>
                            {asset.original_filename}
                          </option>
                        ))}
                    </select>
                  )}
                </div>
              )}
              <button
                type="button"
                className="upload-button"
                onClick={() => void submitExport()}
                disabled={!canEdit || saving || !allClips.length || exportJob?.status === "processing" || exportJob?.status === "queued"}
              >
                {canEdit ? "Render project" : "View-only access"}
              </button>
            </div>

            <div className="versions-panel">
              <div className="section-heading">
                <h3>Project versions</h3>
                <span>{versions.length} saved</span>
              </div>
              {versions.length === 0 && (
                <p className="editor-muted">Save a version before trying a new edit.</p>
              )}
              <div className="version-list">
                {versions.slice(0, 5).map((version) => (
                  <div className="version-item" key={version.id}>
                    <span>
                      {version.description || "Saved version"}
                      <small>{new Date(version.created_at).toLocaleString()}</small>
                    </span>
                    <button
                      type="button"
                      className="editor-button"
                      onClick={() => void restoreVersion(version.id)}
                      disabled={!canEdit || saving}
                    >
                      Restore
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </>
      )}
      {saving && <p className="save-indicator" role="status">Saving timeline revision...</p>}
    </section>
  );
}
