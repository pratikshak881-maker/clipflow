import type { TranscriptionSegment } from "../ai/groqTranscriptionProvider.js";

export interface FillerRange {
  start: number;
  end: number;
  text: string;
}

export interface Chapter {
  start: number;
  end: number;
  title: string;
}

export interface ShortCandidate {
  start: number;
  end: number;
  duration: number;
  score: number;
  reasons: string[];
  text: string;
}

export interface TranscriptInsights {
  fillerWordCount: number;
  fillerOnlySegments: FillerRange[];
  chapters: Chapter[];
  shortCandidates: ShortCandidate[];
  retakes: Retake[];
}

const fillerWords = new Set(["um", "umm", "uh", "uhh", "er", "erm", "ah", "hmm", "mm", "mhm"]);

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}'\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function cleanSegments(segments: TranscriptionSegment[]): TranscriptionSegment[] {
  return segments
    .filter(
      (s) =>
        Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start && s.text.trim()
    )
    .sort((a, b) => a.start - b.start);
}

export function detectFillers(segments: TranscriptionSegment[]): {
  fillerWordCount: number;
  fillerOnlySegments: FillerRange[];
} {
  let fillerWordCount = 0;
  const fillerOnlySegments: FillerRange[] = [];
  for (const segment of cleanSegments(segments)) {
    const tokens = words(segment.text);
    const fillers = tokens.filter((token) => fillerWords.has(token)).length;
    fillerWordCount += fillers;
    if (tokens.length > 0 && tokens.length - fillers === 0) {
      fillerOnlySegments.push({
        start: round(segment.start),
        end: round(segment.end),
        text: segment.text.trim(),
      });
    }
  }
  return { fillerWordCount, fillerOnlySegments };
}

export function buildChapters(
  segments: TranscriptionSegment[],
  options: { minimumGapSeconds?: number; minimumChapterSeconds?: number } = {}
): Chapter[] {
  const minimumGap = options.minimumGapSeconds ?? 2;
  const minimumLength = options.minimumChapterSeconds ?? 30;
  const clean = cleanSegments(segments);
  if (clean.length === 0) return [];

  const chapters: Chapter[] = [];
  let chapterStart = clean[0]!;
  let previous = clean[0]!;
  const close = (end: number, first: TranscriptionSegment) => {
    chapters.push({
      start: round(first.start),
      end: round(end),
      title: words(first.text).slice(0, 6).join(" "),
    });
  };
  for (const segment of clean.slice(1)) {
    const pause = segment.start - previous.end;
    if (pause >= minimumGap && previous.end - chapterStart.start >= minimumLength) {
      close(previous.end, chapterStart);
      chapterStart = segment;
    }
    previous = segment;
  }
  close(previous.end, chapterStart);
  return chapters;
}

export function findShortCandidates(
  segments: TranscriptionSegment[],
  options: { minimumSeconds?: number; maximumSeconds?: number; count?: number } = {}
): ShortCandidate[] {
  const minimum = options.minimumSeconds ?? 15;
  const maximum = options.maximumSeconds ?? 60;
  const count = options.count ?? 5;
  const clean = cleanSegments(segments);
  const candidates: ShortCandidate[] = [];

  for (let startIndex = 0; startIndex < clean.length; startIndex += 1) {
    const first = clean[startIndex]!;
    for (let endIndex = startIndex; endIndex < clean.length; endIndex += 1) {
      const last = clean[endIndex]!;
      const duration = last.end - first.start;
      if (duration > maximum) break;
      if (duration < minimum || !/[.!?]["')\]]?\s*$/.test(last.text.trim())) continue;

      const windowSegments = clean.slice(startIndex, endIndex + 1);
      const text = windowSegments.map((s) => s.text.trim()).join(" ");
      const tokens = words(text);
      const fillers = tokens.filter((token) => fillerWords.has(token)).length;
      const wordsPerSecond = tokens.length / duration;
      const reasons: string[] = [];
      let score = Math.min(wordsPerSecond / 3, 1) * 50;
      if (/\?/.test(first.text) || /\d/.test(first.text)) {
        score += 20;
        reasons.push("opens with a question or specific figure");
      }
      if (wordsPerSecond >= 2) reasons.push("dense speech");
      if (fillers > 0) score -= Math.min(fillers * 5, 20);
      const pauses = windowSegments
        .slice(1)
        .reduce((sum, s, index) => sum + Math.max(0, s.start - windowSegments[index]!.end), 0);
      score -= Math.min((pauses / duration) * 40, 20);
      score += 10 - Math.abs(duration - 35) / 5;
      candidates.push({
        start: round(first.start),
        end: round(last.end),
        duration: round(duration),
        score: round(Math.max(0, score)),
        reasons,
        text: text.length > 240 ? `${text.slice(0, 237)}...` : text,
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score || a.start - b.start);
  const chosen: ShortCandidate[] = [];
  for (const candidate of candidates) {
    if (chosen.length >= count) break;
    if (chosen.every((c) => candidate.end <= c.start || candidate.start >= c.end)) {
      chosen.push(candidate);
    }
  }
  return chosen.sort((a, b) => a.start - b.start);
}

export const PLATFORM_PRESETS = {
  tiktok: { label: "TikTok", maximumSeconds: 60 },
  reels: { label: "Instagram Reels", maximumSeconds: 90 },
  shorts: { label: "YouTube Shorts", maximumSeconds: 60 },
} as const;
export type PlatformPreset = keyof typeof PLATFORM_PRESETS;

export interface Retake {
  start: number;
  end: number;
  text: string;
  repeatedAt: number;
}

function similarity(left: string[], right: string[]): number {
  const a = new Set(left);
  const b = new Set(right);
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return shared / (a.size + b.size - shared);
}

/**
 * Finds earlier takes that a speaker repeated shortly afterwards: a segment
 * whose wording is mostly repeated by a later segment within the window. The
 * earlier segment is reported as the retake to cut; the later one is kept.
 */
export function detectRetakes(
  segments: TranscriptionSegment[],
  options: { windowSeconds?: number; threshold?: number; minimumWords?: number } = {}
): Retake[] {
  const windowSeconds = options.windowSeconds ?? 20;
  const threshold = options.threshold ?? 0.7;
  const minimumWords = options.minimumWords ?? 4;
  const clean = cleanSegments(segments);
  const retakes: Retake[] = [];
  for (let index = 0; index < clean.length; index += 1) {
    const earlier = clean[index]!;
    const earlierWords = words(earlier.text);
    if (earlierWords.length < minimumWords) continue;
    for (let next = index + 1; next < clean.length; next += 1) {
      const later = clean[next]!;
      if (later.start - earlier.end > windowSeconds) break;
      if (similarity(earlierWords, words(later.text)) >= threshold) {
        retakes.push({
          start: round(earlier.start),
          end: round(earlier.end),
          text: earlier.text.trim(),
          repeatedAt: round(later.start),
        });
        break;
      }
    }
  }
  return retakes;
}

export function analyzeTranscript(
  segments: TranscriptionSegment[],
  options: { maximumSeconds?: number; count?: number } = {}
): TranscriptInsights {
  return {
    ...detectFillers(segments),
    chapters: buildChapters(segments),
    shortCandidates: findShortCandidates(segments, options),
    retakes: detectRetakes(segments),
  };
}
