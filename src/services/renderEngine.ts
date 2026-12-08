import ffmpeg from "fluent-ffmpeg";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { EditingTimeline, TimelineClip, TimelineTrack } from "./timelineValidator.js";
import { validateTimeline } from "./timelineValidator.js";

export interface RenderAsset {
  storageKey: string;
  mimeType: string;
}

export interface RenderSettings {
  mode: "preview" | "export";
  format?: "mp4" | "mp3";
  width?: number;
  height?: number;
  burnInCaptions?: boolean;
  captionAssetId?: string;
  enhanceAudio?: boolean;
  quality?: "draft" | "standard" | "high" | "master";
}

export const AUDIO_ENHANCE_FILTER = "highpass=f=80,afftdn=nf=-25,loudnorm=I=-16:TP=-1.5:LRA=11";

export interface CaptionSegment {
  start: number;
  end: number;
  text: string;
}

export interface RenderResult {
  storageKey: string;
  mimeType: "video/mp4" | "audio/mpeg";
  sizeBytes: number;
  duration: number;
}

interface ProbeResult {
  format: { duration?: number };
  streams: Array<{ codec_type?: string }>;
}

interface VisualClip {
  track: TimelineTrack;
  clip: TimelineClip;
}

function safeMediaPath(storageKey: string): string {
  if (
    path.basename(storageKey) !== storageKey ||
    !/^[a-zA-Z0-9_-]+\.(mp4|mov|mkv|webm|mp3|m4a|wav|ogg|flac|aac|png|jpe?g|webp)$/i.test(storageKey)
  ) {
    throw new Error("Render source has an invalid storage key");
  }
  return path.resolve("uploads", storageKey);
}

function safeOutputName(value: string): string {
  if (!/^[0-9a-f-]{36}\.(mp4|mp3)$/i.test(value)) {
    throw new Error("Render output filename is invalid");
  }
  return value;
}

function numberText(value: number): string {
  return Number(value.toFixed(6)).toString();
}

export function escapeFilterPath(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/:/g, "\\:")
    .replace(/'/g, "\\'")
    .replace(/,/g, "\\,")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]");
}

export function videoEffectFilter(effect: unknown): string | undefined {
  switch (effect) {
    case "grayscale":
      return "hue=s=0";
    case "sepia":
      return "colorchannelmixer=.393:.769:.189:0:.349:.686:.168:0:.272:.534:.131";
    case "vignette":
      return "vignette=PI/4";
    case "cinematic":
      return "eq=contrast=1.12:saturation=0.9,colorbalance=rs=-0.06:bs=0.06:rh=0.07:bh=-0.07";
    case "vivid":
      return "eq=saturation=1.5:contrast=1.08";
    case "warm":
      return "colorbalance=rs=0.1:gs=0.02:bs=-0.1:rh=0.06:bh=-0.06";
    case "cool":
      return "colorbalance=rs=-0.1:bs=0.12:rh=-0.05:bh=0.07";
    case "noir":
      return "hue=s=0,eq=contrast=1.35:brightness=-0.04";
    default:
      return undefined;
  }
}

function atempoFilters(rate: number): string[] {
  const filters: string[] = [];
  let remainder = rate;
  while (remainder > 2) {
    filters.push("atempo=2");
    remainder /= 2;
  }
  while (remainder < 0.5) {
    filters.push("atempo=0.5");
    remainder /= 0.5;
  }
  filters.push(`atempo=${numberText(remainder)}`);
  return filters;
}

function durationOf(timeline: EditingTimeline): number {
  const duration = timeline.tracks.reduce(
    (maximum, track) =>
      Math.max(
        maximum,
        ...track.clips.map((clip) => clip.start + clip.duration)
      ),
    0
  );
  return Math.max(duration, 0.1);
}

export function keyframeExpression(
  clip: TimelineClip,
  property: TimelineClip["keyframes"][number]["property"],
  fallback: number,
  variable: string
): string | undefined {
  const keyframes = clip.keyframes.filter((entry) => entry.property === property);
  if (keyframes.length === 0) return undefined;
  if (keyframes.length === 1) return numberText(keyframes[0]!.value);
  let expression = numberText(keyframes[keyframes.length - 1]!.value);
  for (let index = keyframes.length - 2; index >= 0; index -= 1) {
    const from = keyframes[index]!;
    const to = keyframes[index + 1]!;
    const duration = Math.max(to.time - from.time, 0.001);
    const segment =
      `${numberText(from.value)}+(${numberText(to.value - from.value)})*` +
      `min(max((${variable}-${numberText(from.time)})/${numberText(duration)},0),1)`;
    expression = `if(lt(${variable}\\,${numberText(to.time)})\\,${segment}\\,${expression})`;
  }
  const first = keyframes[0]!;
  return `if(lt(${variable}\\,${numberText(first.time)})\\,${numberText(first.value)}\\,${expression})`;
}

export function coverCropFilter(
  width: number,
  height: number,
  faceFocusX = 0.5
): string {
  const focusX = Math.min(1, Math.max(0, faceFocusX));
  return (
    `scale=${width}:${height}:force_original_aspect_ratio=increase,` +
    `crop=${width}:${height}:x='min(max((iw-${width})*${numberText(focusX)},0),iw-${width})':` +
    "y='(ih-oh)/2'"
  );
}

function buildVideoFilters(
  clip: TimelineClip,
  inputIndex: number,
  outputWidth: number,
  outputHeight: number,
  frameRate: number,
  labelIndex: number
): { filters: string[]; outputLabel: string } {
  const properties = clip.properties;
  const filters: string[] = [];
  let previous = `${inputIndex}:v`;
  const pushFilter = (body: string): void => {
    const next = `v${labelIndex}_${filters.length}`;
    filters.push(`[${previous}]${body}[${next}]`);
    previous = next;
  };

  pushFilter(
    `trim=start=${numberText(clip.sourceStart)}:duration=${numberText(clip.sourceDuration)},setpts=PTS-STARTPTS`
  );
  if (properties.reverse === true) {
    pushFilter("reverse,setpts=PTS-STARTPTS");
  }
  if (clip.playbackRate !== 1) {
    pushFilter(`setpts=PTS/${numberText(clip.playbackRate)}`);
  }
  const crop = properties.crop as
    | { x: number; y: number; width: number; height: number }
    | undefined;
  if (crop) {
    pushFilter(
      `crop=iw*${numberText(crop.width)}:ih*${numberText(crop.height)}:iw*${numberText(crop.x)}:ih*${numberText(crop.y)}`
    );
  }
  const rotation =
    keyframeExpression(clip, "rotation", 0, "t") ??
    (typeof properties.rotation === "number"
      ? numberText(properties.rotation)
      : "0");
  if (rotation !== "0" || clip.keyframes.some((keyframe) => keyframe.property === "rotation")) {
    pushFilter(`rotate='PI*(${rotation})/180':ow=rotw(iw):oh=roth(ih):c=black`);
  }

  const width = typeof properties.width === "number" ? Math.round(properties.width) : outputWidth;
  const height = typeof properties.height === "number" ? Math.round(properties.height) : outputHeight;
  const zoom = keyframeExpression(clip, "scale", 1, `on/${frameRate}`);
  if (zoom) {
    pushFilter(
      `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,zoompan=z='${zoom}':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=1:s=${width}x${height}:fps=${frameRate}`
    );
  } else if (properties.fit === "cover") {
    const focusX =
      typeof properties.faceFocusX === "number" ? properties.faceFocusX : 0.5;
    pushFilter(coverCropFilter(width, height, focusX));
  } else {
    pushFilter(
      `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`
    );
  }
  if (properties.color && typeof properties.color === "object") {
    const color = properties.color as {
      brightness?: number;
      contrast?: number;
      saturation?: number;
    };
    pushFilter(
      `eq=brightness=${numberText(color.brightness ?? 0)}:contrast=${numberText(color.contrast ?? 1)}:saturation=${numberText(color.saturation ?? 1)}`
    );
  }
  pushFilter("format=rgba");
  if (typeof properties.blur === "number" && properties.blur > 0) {
    pushFilter(`gblur=sigma=${numberText(properties.blur)}`);
  }
  const effectFilter = videoEffectFilter(properties.effect);
  if (effectFilter) pushFilter(effectFilter);
  const opacity = keyframeExpression(clip, "opacity", 1, "t") ??
    (typeof properties.opacity === "number" ? numberText(properties.opacity) : undefined);
  if (opacity && opacity !== "1") {
    pushFilter(`colorchannelmixer=aa='${opacity}'`);
  }
  const fadeIn =
    typeof properties.fadeIn === "number"
      ? properties.fadeIn
      : (properties.transitionIn as { duration?: number } | undefined)?.duration;
  const fadeOut =
    typeof properties.fadeOut === "number"
      ? properties.fadeOut
      : (properties.transitionOut as { duration?: number } | undefined)?.duration;
  if (fadeIn && fadeIn > 0) {
    pushFilter(`fade=t=in:st=0:d=${numberText(fadeIn)}:alpha=1`);
  }
  if (fadeOut && fadeOut > 0) {
    pushFilter(
      `fade=t=out:st=${numberText(clip.duration - fadeOut)}:d=${numberText(fadeOut)}:alpha=1`
    );
  }
  pushFilter(`fps=${frameRate},format=rgba,setpts=PTS+${numberText(clip.start)}/TB`);
  return { filters, outputLabel: previous };
}

function buildAudioFilters(
  clip: TimelineClip,
  track: TimelineTrack,
  inputIndex: number,
  labelIndex: number,
  totalDuration: number
): string {
  const chain = [
    `atrim=start=${numberText(clip.sourceStart)}:duration=${numberText(clip.sourceDuration)}`,
    "asetpts=PTS-STARTPTS",
  ];
  if (clip.properties.reverse === true) chain.push("areverse", "asetpts=PTS-STARTPTS");
  if (clip.playbackRate !== 1) chain.push(...atempoFilters(clip.playbackRate));
  const silence = clip.properties.silenceRemoval as
    | { thresholdDb: number; minimumSilence: number }
    | undefined;
  if (silence) {
    chain.push(
      `silenceremove=start_periods=1:start_threshold=${numberText(silence.thresholdDb)}dB:stop_periods=-1:stop_duration=${numberText(silence.minimumSilence)}:stop_threshold=${numberText(silence.thresholdDb)}dB`
    );
  }
  const volume = typeof clip.properties.volume === "number" ? clip.properties.volume : 1;
  const animatedVolume = keyframeExpression(clip, "volume", volume, "t");
  chain.push(
    `volume='${track.muted ? "0" : animatedVolume ?? numberText(volume)}':eval=frame`
  );
  const fadeIn =
    typeof clip.properties.fadeIn === "number"
      ? clip.properties.fadeIn
      : (clip.properties.transitionIn as { duration?: number } | undefined)?.duration;
  const fadeOut =
    typeof clip.properties.fadeOut === "number"
      ? clip.properties.fadeOut
      : (clip.properties.transitionOut as { duration?: number } | undefined)?.duration;
  if (fadeIn && fadeIn > 0) chain.push(`afade=t=in:st=0:d=${numberText(fadeIn)}`);
  if (fadeOut && fadeOut > 0) {
    chain.push(
      `afade=t=out:st=${numberText(clip.duration - fadeOut)}:d=${numberText(fadeOut)}`
    );
  }
  chain.push(`adelay=${Math.round(clip.start * 1000)}:all=1`);
  chain.push(`atrim=duration=${numberText(totalDuration)}`);
  return `[${inputIndex}:a]${chain.join(",")}[a${labelIndex}]`;
}

function drawTextFilter(
  clip: TimelineClip,
  textFile: string,
  fontFile: string,
  outputLabel: string,
  outputIndex: number,
  width: number,
  height: number
): string {
  const properties = clip.properties;
  const x = typeof properties.x === "number"
    ? numberText(properties.x)
    : "(w-text_w)/2";
  const y = typeof properties.y === "number"
    ? numberText(properties.y)
    : "h-text_h-40";
  const color =
    typeof properties.fontColor === "string"
      ? `0x${properties.fontColor.slice(1)}`
      : "white";
  const size =
    typeof properties.fontSize === "number"
      ? Math.round(properties.fontSize)
      : Math.max(24, Math.round(height / 18));
  const box =
    typeof properties.backgroundColor === "string"
      ? `:box=1:boxcolor=0x${properties.backgroundColor.slice(1)}@0.8:boxborderw=8`
      : "";
  const output = `tx${outputIndex}`;
  const enable = `between(t,${numberText(clip.start)},${numberText(clip.start + clip.duration)})`;
  const animatedX = keyframeExpression(
    clip,
    "x",
    typeof properties.x === "number" ? properties.x : 0,
    `t-${numberText(clip.start)}`
  ) ?? x;
  const animatedY = keyframeExpression(
    clip,
    "y",
    typeof properties.y === "number" ? properties.y : 0,
    `t-${numberText(clip.start)}`
  ) ?? y;
  const scale = keyframeExpression(
    clip,
    "scale",
    1,
    `t-${numberText(clip.start)}`
  );
  const animatedSize = scale ? `${size}*(${scale})` : String(size);
  const opacity = keyframeExpression(
    clip,
    "opacity",
    1,
    `t-${numberText(clip.start)}`
  );
  return `[${outputLabel}]drawtext=fontfile='${escapeFilterPath(fontFile)}':textfile='${escapeFilterPath(textFile)}':fontcolor=${color}:fontsize='${animatedSize}':x='${animatedX}':y='${animatedY}':alpha='${opacity ?? "1"}':enable='${enable}'${box}[${output}]`;
}

export async function findFontFile(): Promise<string> {
  const candidates = [
    process.env.CLIPFLOW_FONT_FILE,
    process.platform === "win32"
      ? path.join(process.env.WINDIR ?? "C:\\Windows", "Fonts", "arial.ttf")
      : undefined,
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/liberation2/LiberationSans-Regular.ttf",
    "/System/Library/Fonts/Supplemental/Arial.ttf",
  ].filter((candidate): candidate is string => Boolean(candidate));
  for (const candidate of candidates) {
    try {
      if ((await fs.stat(candidate)).isFile()) return candidate;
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
  throw new Error(
    "Text overlays require an installed font; set CLIPFLOW_FONT_FILE or install Arial/DejaVu Sans"
  );
}

function srtTimestamp(seconds: number): string {
  const clamped = Math.max(0, seconds);
  const wholeMs = Math.round(clamped * 1000);
  const hours = Math.floor(wholeMs / 3_600_000);
  const minutes = Math.floor((wholeMs % 3_600_000) / 60_000);
  const secs = Math.floor((wholeMs % 60_000) / 1000);
  const millis = wholeMs % 1000;
  const pad = (value: number, size: number) => String(value).padStart(size, "0");
  return `${pad(hours, 2)}:${pad(minutes, 2)}:${pad(secs, 2)},${pad(millis, 3)}`;
}

/**
 * Builds SRT subtitle file contents from transcript segments, for the FFmpeg
 * `subtitles` filter to burn into the exported video. Exported for unit
 * testing; segments are sorted by start time and blank/invalid ones skipped.
 */
export function buildSrt(segments: CaptionSegment[]): string {
  const usable = segments
    .filter((segment) => segment.text.trim().length > 0 && segment.end > segment.start)
    .sort((left, right) => left.start - right.start);
  return usable
    .map((segment, index) => {
      const text = segment.text.trim().replace(/\r\n|\r/g, "\n");
      return `${index + 1}\n${srtTimestamp(segment.start)} --> ${srtTimestamp(segment.end)}\n${text}\n`;
    })
    .join("\n");
}

function ffprobe(filePath: string): Promise<ProbeResult> {
  return new Promise((resolve, reject) => {
    ffmpeg.ffprobe(filePath, (error, metadata) => {
      if (error) reject(error);
      else resolve(metadata as ProbeResult);
    });
  });
}

async function removeIfExists(filePath: string): Promise<void> {
  try {
    await fs.unlink(filePath);
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOENT"
    ) return;
    throw error;
  }
}

export async function renderTimeline(
  timelineInput: unknown,
  assets: Map<string, RenderAsset>,
  outputFilename: string,
  settings: RenderSettings,
  signal: AbortSignal,
  onProgress: (progress: number) => void,
  captionSegments?: CaptionSegment[]
): Promise<RenderResult> {
  const timeline = validateTimeline(timelineInput);
  const filename = safeOutputName(outputFilename);
  const outputWidth = settings.width ?? timeline.width;
  const outputHeight = settings.height ?? timeline.height;
  const format = settings.format ?? "mp4";
  const audioOnly = format === "mp3";
  if (!audioOnly && (
    !Number.isInteger(outputWidth) ||
    !Number.isInteger(outputHeight) ||
    outputWidth % 2 !== 0 ||
    outputHeight % 2 !== 0 ||
    outputWidth < 64 ||
    outputHeight < 64 ||
    outputWidth > 3840 ||
    outputHeight > 2160
  )) {
    throw new Error("Render dimensions are outside the supported range");
  }
  const timelineDuration = durationOf(timeline);
  const outputFolder = path.resolve("outputs");
  await fs.mkdir(outputFolder, { recursive: true });
  const finalPath = path.join(outputFolder, filename);
  const tempPath = path.join(outputFolder, `.${filename}.tmp.${format}`);
  await removeIfExists(tempPath);
  await removeIfExists(finalPath);

  const clips = timeline.tracks.flatMap((track) =>
    track.hidden ? [] : track.clips.map((clip) => ({ track, clip }))
  );
  const visualClips = clips
    .filter(({ clip }) => ["video", "image", "text"].includes(clip.type))
    .sort(
      (left, right) =>
        left.track.order - right.track.order ||
        left.clip.layer - right.clip.layer ||
        left.clip.start - right.clip.start ||
        left.clip.id.localeCompare(right.clip.id)
    );
  const audioClips = clips.filter(({ track, clip }) =>
    !track.muted && (clip.type === "audio" || clip.type === "video")
  );
  let totalDuration = audioOnly
    ? audioClips.reduce(
        (maximum, { clip }) => Math.max(maximum, clip.start + clip.duration),
        0
      )
    : timelineDuration;
  if (!audioOnly && totalDuration <= 0) {
    throw new Error("Audio extraction requires at least one audio-capable clip");
  }

  const assetInputs = new Map<string, { index: number; filePath: string; mimeType: string }>();
  for (const { clip } of clips) {
    if (!clip.assetId || assetInputs.has(clip.assetId)) continue;
    const asset = assets.get(clip.assetId);
    if (!asset) throw new Error("Render plan references a missing media asset");
    const filePath = safeMediaPath(asset.storageKey);
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) throw new Error("Render source is not a regular file");
    assetInputs.set(clip.assetId, {
      index: assetInputs.size + (audioOnly ? 0 : 1),
      filePath,
      mimeType: asset.mimeType,
    });
  }
  const assetProbes = new Map<string, ProbeResult>();
  for (const [assetId, asset] of assetInputs) {
    assetProbes.set(assetId, await ffprobe(asset.filePath));
  }
  if (audioOnly) {
    totalDuration = audioClips.reduce((maximum, { clip }) => {
      if (clip.type === "video" && clip.properties.muteAudio === true) {
        return maximum;
      }
      const hasAudio = clip.assetId
        ? assetProbes
            .get(clip.assetId)
            ?.streams.some((stream) => stream.codec_type === "audio")
        : false;
      return hasAudio ? Math.max(maximum, clip.start + clip.duration) : maximum;
    }, 0);
    if (totalDuration <= 0) {
      throw new Error("Audio extraction requires at least one source audio stream");
    }
  }

  const textFiles: string[] = [];
  const fontFile = !audioOnly && visualClips.some(({ clip }) => clip.type === "text")
    ? await findFontFile()
    : undefined;
  let captionFile: string | undefined;
  if (!audioOnly && settings.burnInCaptions && captionSegments?.length) {
    captionFile = path.join(os.tmpdir(), `clipflow-captions-${randomUUID()}.srt`);
    await fs.writeFile(captionFile, buildSrt(captionSegments), { encoding: "utf8", flag: "wx" });
    textFiles.push(captionFile);
  }
  const quality = settings.quality ?? "standard";
  const profile = quality === "draft"
    ? { preset: "veryfast", crf: "28", audio: "160k" }
    : quality === "standard"
      ? { preset: "medium", crf: "20", audio: "192k" }
      : quality === "master"
        ? { preset: "slow", crf: "16", audio: "320k" }
        : { preset: "medium", crf: "18", audio: "256k" };
  const args: string[] = [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
  ];
  if (!audioOnly) {
    args.push(
      "-f",
      "lavfi",
      "-i",
      `color=c=black:s=${outputWidth}x${outputHeight}:r=${timeline.frameRate}:d=${numberText(totalDuration)}`
    );
  }
  for (const asset of assetInputs.values()) {
    if (asset.mimeType.startsWith("image/")) {
      args.push("-loop", "1", "-framerate", String(timeline.frameRate), "-i", asset.filePath);
    } else {
      args.push("-i", asset.filePath);
    }
  }

  const filters: string[] = [];
  let currentVideo = "0:v";
  let visualIndex = 0;
  for (const { track, clip } of visualClips) {
    if (audioOnly) continue;
    if (clip.type === "text") {
      if (!fontFile) throw new Error("Text overlay font could not be resolved");
      const textFilename = path.join(os.tmpdir(), `clipflow-text-${randomUUID()}.txt`);
      await fs.writeFile(textFilename, clip.text ?? "", { encoding: "utf8", flag: "wx" });
      textFiles.push(textFilename);
      const label = drawTextFilter(
        clip,
        textFilename,
        fontFile,
        currentVideo,
        visualIndex,
        outputWidth,
        outputHeight
      );
      currentVideo = `tx${visualIndex}`;
      filters.push(label);
      visualIndex += 1;
      continue;
    }
    if (!clip.assetId) throw new Error("A visual media clip has no asset ID");
    const input = assetInputs.get(clip.assetId);
    if (!input) throw new Error("A visual media clip has no resolved input");
    const built = buildVideoFilters(
      clip,
      input.index,
      outputWidth,
      outputHeight,
      timeline.frameRate,
      visualIndex
    );
    filters.push(...built.filters);
    const output = `composite${visualIndex}`;
    const x = keyframeExpression(
      clip,
      "x",
      typeof clip.properties.x === "number" ? clip.properties.x : 0,
      `t-${numberText(clip.start)}`
    ) ?? (typeof clip.properties.x === "number" ? numberText(clip.properties.x) : "0");
    const y = keyframeExpression(
      clip,
      "y",
      typeof clip.properties.y === "number" ? clip.properties.y : 0,
      `t-${numberText(clip.start)}`
    ) ?? (typeof clip.properties.y === "number" ? numberText(clip.properties.y) : "0");
    filters.push(
      `[${currentVideo}][${built.outputLabel}]overlay=x='${x}':y='${y}':eof_action=pass:repeatlast=0:shortest=0:enable='between(t,${numberText(clip.start)},${numberText(clip.start + clip.duration)})'[${output}]`
    );
    currentVideo = output;
    visualIndex += 1;
  }

  const audioLabels: string[] = [];
  let audioIndex = 0;
  for (const { track, clip } of audioClips) {
    if (!clip.assetId) continue;
    const probe = assetProbes.get(clip.assetId);
    const asset = assetInputs.get(clip.assetId);
    if (!asset) throw new Error("Audio clip has no resolved input");
    if (!probe?.streams.some((stream) => stream.codec_type === "audio")) {
      if (clip.type === "video") continue;
      throw new Error("Audio clip source has no audio stream");
    }
    if (clip.type === "video" && clip.properties.muteAudio === true) continue;
    const chain = buildAudioFilters(
      clip,
      track,
      asset.index,
      audioIndex,
      totalDuration
    );
    filters.push(chain);
    audioLabels.push(`[a${audioIndex}]`);
    audioIndex += 1;
  }

  if (audioLabels.length > 0) {
    filters.push(
      `${audioLabels.join("")}amix=inputs=${audioLabels.length}:duration=longest:dropout_transition=0,atrim=duration=${numberText(totalDuration)}${settings.enhanceAudio ? `,${AUDIO_ENHANCE_FILTER}` : ""}[aout]`
    );
  }
  if (!audioOnly && captionFile) {
    const style =
      "FontName=DejaVu Sans,Fontsize=20,PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,BorderStyle=3,Outline=1,Shadow=0,MarginV=42";
    filters.push(
      `[${currentVideo}]subtitles=filename='${escapeFilterPath(captionFile)}':force_style='${style}'[captioned]`
    );
    currentVideo = "captioned";
  }
  if (!audioOnly) filters.push(`[${currentVideo}]format=yuv420p[vout]`);
  if (audioOnly && audioLabels.length === 0) {
    throw new Error("Audio extraction requires a source audio stream");
  }

  args.push(
    "-filter_complex",
    filters.join(";")
  );
  if (!audioOnly) args.push("-map", "[vout]");
  if (audioLabels.length > 0) args.push("-map", "[aout]");
  args.push(
    "-t",
    numberText(totalDuration),
  );
  if (!audioOnly) {
    args.push(
      "-c:v",
      "libx264",
      "-preset",
      settings.mode === "preview" ? "ultrafast" : profile.preset,
      "-crf",
      settings.mode === "preview" ? "30" : profile.crf,
      "-pix_fmt",
      "yuv420p"
    );
  }
  if (audioOnly) {
    args.push("-vn", "-c:a", "libmp3lame", "-q:a", "2");
  } else if (audioLabels.length > 0) {
    const audioBitrate = settings.mode === "preview" ? "96k" : profile.audio;
    args.push("-c:a", "aac", "-b:a", audioBitrate);
  }
  if (!audioOnly) args.push("-movflags", "+faststart");
  args.push("-progress", "pipe:1", "-nostats", tempPath);

  let child: ReturnType<typeof spawn> | undefined;
  let stderr = "";
  let stdoutBuffer = "";
  const removeAbortListener = (): void => {
    signal.removeEventListener("abort", onAbort);
  };
  const onAbort = (): void => {
    child?.kill();
  };

  try {
    if (signal.aborted) throw new Error("Render was cancelled");
    const exitCode = await new Promise<number>((resolve, reject) => {
      const spawned = spawn("ffmpeg", args, { windowsHide: true });
      child = spawned;
      if (!spawned.stdout || !spawned.stderr) {
        reject(new Error("FFmpeg process output streams could not be opened"));
        return;
      }
      spawned.once("error", reject);
      spawned.stdout.setEncoding("utf8");
      spawned.stderr.setEncoding("utf8");
      spawned.stdout.on("data", (chunk: string) => {
        stdoutBuffer += chunk;
        const lines = stdoutBuffer.split(/\r?\n/);
        stdoutBuffer = lines.pop() ?? "";
        for (const line of lines) {
          const match = /^out_time_ms=(\d+)$/.exec(line);
          if (!match) continue;
          const seconds = Number(match[1]) / 1_000_000;
          const progress = Math.min(95, Math.max(1, Math.round(seconds / totalDuration * 95)));
          onProgress(progress);
        }
      });
      spawned.stderr.on("data", (chunk: string) => {
        stderr = (stderr + chunk).slice(-4000);
      });
      signal.addEventListener("abort", onAbort, { once: true });
      spawned.once("close", (code) => {
        removeAbortListener();
        if (signal.aborted) {
          reject(new Error("Render was cancelled"));
        } else if (code === 0) {
          resolve(0);
        } else {
          reject(new Error(`FFmpeg exited with code ${String(code)}: ${stderr.trim()}`));
        }
      });
    });
    if (exitCode !== 0) throw new Error("FFmpeg render did not complete");
    const metadata = await ffprobe(tempPath);
    const file = await fs.stat(tempPath);
    if (
      (!audioOnly &&
        !metadata.streams.some((stream) => stream.codec_type === "video")) ||
      (audioOnly &&
        !metadata.streams.some((stream) => stream.codec_type === "audio")) ||
      !metadata.format.duration ||
      file.size <= 0 ||
      Math.abs(metadata.format.duration - totalDuration) >
        Math.max(0.5, 2 / timeline.frameRate)
    ) {
      throw new Error("Rendered output failed media verification");
    }
    await fs.rename(tempPath, finalPath);
    onProgress(100);
    return {
      storageKey: filename,
      mimeType: audioOnly ? "audio/mpeg" : "video/mp4",
      sizeBytes: file.size,
      duration: metadata.format.duration,
    };
  } finally {
    removeAbortListener();
    for (const textFile of textFiles) await removeIfExists(textFile);
    await removeIfExists(tempPath);
  }
}
