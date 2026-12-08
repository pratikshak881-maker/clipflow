import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CreativeTools from "./CreativeTools";

function json(status: number, body: unknown) {
  return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });
}

describe("CreativeTools", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("searches transcripts and hands a chosen hit to the editor", async () => {
    const hit = { assetId: "a1", filename: "talk.mp4", start: 12, end: 18, text: "Our pricing is low", score: 2 };
    fetchMock.mockImplementation(() => json(200, { success: true, hits: [hit] }));
    const onUseSegment = vi.fn();
    const user = userEvent.setup();
    render(
      <CreativeTools projectId="p1" canEdit onSessionExpired={vi.fn()} onUseSegment={onUseSegment} onScriptVideoCreated={vi.fn()} />
    );
    await user.type(screen.getByLabelText("Search words and visuals"), "pricing");
    await user.click(screen.getByRole("button", { name: "Search" }));
    expect(await screen.findByText("Our pricing is low")).toBeTruthy();
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/search?q=pricing");
    await user.click(screen.getByRole("button", { name: /Add clip from talk.mp4/ }));
    expect(onUseSegment).toHaveBeenCalledWith(hit);
  });

  it("creates a script video and reports the new asset; viewers cannot create", async () => {
    fetchMock.mockImplementation(() => json(201, { success: true, asset: { id: "new-asset" } }));
    const onCreated = vi.fn();
    const user = userEvent.setup();
    const { rerender } = render(
      <CreativeTools projectId="p1" canEdit onSessionExpired={vi.fn()} onUseSegment={vi.fn()} onScriptVideoCreated={onCreated} />
    );
    await user.type(screen.getByLabelText("Script to video"), "Hello world");
    await user.click(screen.getByRole("button", { name: "Create video" }));
    await screen.findByLabelText("Script to video");
    expect(onCreated).toHaveBeenCalledWith("new-asset");
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      script: "Hello world",
      style: "midnight",
      generation: { generateVisuals: false, narrate: false, voice: "alloy" },
    });

    rerender(
      <CreativeTools projectId="p1" canEdit={false} onSessionExpired={vi.fn()} onUseSegment={vi.fn()} onScriptVideoCreated={onCreated} />
    );
    expect(screen.queryByLabelText("Script to video")).toBeNull();
  });

  it("sends AI visual and narration choices", async () => {
    fetchMock.mockImplementation(() => json(201, { success: true, asset: { id: "new-asset" } }));
    const user = userEvent.setup();
    render(
      <CreativeTools projectId="p1" canEdit onSessionExpired={vi.fn()} onUseSegment={vi.fn()} onScriptVideoCreated={vi.fn()} />
    );
    await user.type(screen.getByLabelText("Script to video"), "Narrate this scene.");
    await user.click(screen.getByLabelText("Generate AI visuals"));
    await user.click(screen.getByLabelText("Add AI narration"));
    await user.selectOptions(screen.getByLabelText("Narration voice"), "nova");
    await user.click(screen.getByRole("button", { name: "Create video" }));
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)).generation).toEqual({
      generateVisuals: true,
      narrate: true,
      voice: "nova",
    });
  });
});
