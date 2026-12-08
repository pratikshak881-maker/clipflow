import { describe, expect, it } from "vitest";
import {
  moveClip,
  pixelsToSeconds,
  snapClipStart,
  trimClipEnd,
  trimClipStart,
} from "./clipGeometry";

const video = { type: "video" as const, start: 10, duration: 5, sourceStart: 2, playbackRate: 1 };

describe("clipGeometry", () => {
  it("moves a clip but never before zero", () => {
    expect(moveClip(video, 3).start).toBe(13);
    expect(moveClip(video, -50).start).toBe(0);
  });

  it("trims the end with a minimum duration and scaled source duration", () => {
    expect(trimClipEnd(video, -2).duration).toBe(3);
    expect(trimClipEnd(video, -100).duration).toBe(0.1);
    expect(trimClipEnd({ ...video, playbackRate: 2 }, 1).sourceDuration).toBe(12);
  });

  it("trims the start, advancing the source in point", () => {
    expect(trimClipStart(video, 1)).toEqual({
      start: 11,
      duration: 4,
      sourceStart: 3,
      sourceDuration: 4,
    });
  });

  it("does not trim the start past the source beginning or the clip end", () => {
    expect(trimClipStart(video, -10).sourceStart).toBe(0);
    expect(trimClipStart(video, -10).start).toBe(8);
    expect(trimClipStart(video, 100).duration).toBe(0.1);
  });

  it("leaves the source offset alone for text clips", () => {
    const text = { type: "text" as const, start: 1, duration: 4, sourceStart: 0, playbackRate: 1 };
    expect(trimClipStart(text, -1).sourceStart).toBe(0);
  });

  it("shrinks fades and transitions that no longer fit a trimmed clip", () => {
    const faded = {
      ...video,
      properties: { fadeOut: 4, fadeIn: 0.5, transitionIn: { type: "fade", duration: 3 } },
    };
    const changes = trimClipEnd(faded, -3.5);
    expect(changes.duration).toBe(1.5);
    expect(changes.properties).toEqual({
      fadeOut: 1.5,
      fadeIn: 0.5,
      transitionIn: { type: "fade", duration: 1.5 },
    });
    expect(trimClipEnd(faded, 1).properties).toBeUndefined();
  });

  it("keeps duration and speed consistent for slow-motion clips", () => {
    const slow = { ...video, playbackRate: 0.05 };
    const changes = trimClipEnd(slow, -4.9);
    expect(Math.abs(changes.sourceDuration / changes.duration - 0.05)).toBeLessThan(0.001);
  });

  it("never pushes a clip past the four-hour timeline limit", () => {
    expect(moveClip(video, 100000).start + video.duration).toBeLessThanOrEqual(14400);
    expect(trimClipEnd(video, 100000).duration + video.start).toBeLessThanOrEqual(14400);
  });

  it("converts pixels to seconds safely", () => {
    expect(pixelsToSeconds(100, 400, 40)).toBe(10);
    expect(pixelsToSeconds(100, 0, 40)).toBe(0);
  });

  it("snaps the nearest moved or ending edge to a timeline boundary", () => {
    const moved = moveClip(video, -0.12);
    expect(snapClipStart(moved, [9.9, 14.9], 0.2).start).toBe(9.9);
    expect(snapClipStart(moved, [20], 0.2)).toEqual(moved);
  });
});
