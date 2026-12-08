import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MediaInsightsPanel from "./MediaInsightsPanel";
import { formatTime } from "./formatTime";

const json = (status: number, body: unknown) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

describe("MediaInsightsPanel", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("formats times", () => {
    expect(formatTime(75.4)).toBe("1:15");
    expect(formatTime(-3)).toBe("0:00");
  });

  it("shows analysis, chapters and Shorts suggestions", async () => {
    fetchMock.mockImplementation((url: string) =>
      String(url).endsWith("/analysis")
        ? json(200, {
            success: true,
            analysis: {
              durationSeconds: 90,
              silences: [{ start: 10, end: 12 }],
              scenes: [{ start: 0, end: 90 }],
            },
          })
        : json(200, {
            success: true,
            insights: {
              fillerWordCount: 3,
              chapters: [{ start: 0, end: 90, title: "welcome to the show" }],
              shortCandidates: [
                { start: 5, end: 40, duration: 35, score: 72, reasons: [], text: "A strong hook." },
              ],
            },
          })
    );
    render(<MediaInsightsPanel projectId="p" assetId="a" filename="clip.mp4" onSessionExpired={() => {}} />);

    expect(await screen.findByText(/1 silent range/)).toBeTruthy();
    expect(screen.getByText("3 filler word(s) detected")).toBeTruthy();
    expect(screen.getByLabelText("Chapters").textContent).toContain("welcome to the show");
    expect(screen.getByLabelText("Shorts suggestions").textContent).toContain("A strong hook.");
  });

  it("creates a Short from a suggestion when allowed", async () => {
    fetchMock.mockImplementation((url: string) =>
      String(url).endsWith("/analysis")
        ? json(200, { success: true, analysis: { durationSeconds: 90, silences: [], scenes: [] } })
        : json(200, {
            success: true,
            insights: {
              fillerWordCount: 0,
              chapters: [],
              shortCandidates: [
                { start: 5, end: 40, duration: 35, score: 72, reasons: [], text: "A strong hook." },
              ],
            },
          })
    );
    const onCreateShort = vi.fn().mockResolvedValue(undefined);
    render(
      <MediaInsightsPanel
        projectId="p"
        assetId="a"
        filename="clip.mp4"
        onSessionExpired={() => {}}
        onCreateShort={onCreateShort}
      />
    );

    (await screen.findByRole("button", { name: "Create 9:16 Short" })).click();
    expect(onCreateShort).toHaveBeenCalledWith({ start: 5, duration: 35 });
  });

  it("prompts for subtitles when no transcript exists", async () => {
    fetchMock.mockImplementation((url: string) =>
      String(url).endsWith("/analysis")
        ? json(200, { success: true, analysis: { durationSeconds: 5, silences: [], scenes: [] } })
        : json(404, { success: false, error: { code: "TRANSCRIPT_NOT_FOUND" } })
    );
    render(<MediaInsightsPanel projectId="p" assetId="a" filename="clip.mp4" onSessionExpired={() => {}} />);

    expect(await screen.findByText(/Generate subtitles to unlock/)).toBeTruthy();
  });

  it("shows server errors as alerts", async () => {
    fetchMock.mockImplementation(() =>
      json(422, { success: false, error: { message: "Media could not be analyzed" } })
    );
    render(<MediaInsightsPanel projectId="p" assetId="a" filename="clip.mp4" onSessionExpired={() => {}} />);

    expect((await screen.findByRole("alert")).textContent).toBe("Media could not be analyzed");
  });

  it("indexes visual scenes for semantic search", async () => {
    fetchMock.mockImplementation((url: string) => {
      if (String(url).endsWith("/visual-index")) {
        return json(201, {
          success: true,
          segments: [{ start: 0, end: 5, description: "Presenter at a desk", source: "visual" }],
        });
      }
      if (String(url).endsWith("/analysis")) {
        return json(200, {
          success: true,
          analysis: { durationSeconds: 5, silences: [], scenes: [{ start: 0, end: 5 }] },
        });
      }
      return json(404, { success: false });
    });
    const user = userEvent.setup();
    render(
      <MediaInsightsPanel
        projectId="p"
        assetId="a"
        filename="clip.mp4"
        onSessionExpired={() => {}}
      />
    );
    await user.click(screen.getByRole("button", { name: "Index visual content" }));
    expect(await screen.findByText("Indexed 1 visual scene(s).")).toBeTruthy();
  });

  it("analyzes a reference style and offers it for application", async () => {
    const onApplyStyle = vi.fn().mockResolvedValue(undefined);
    fetchMock.mockImplementation((url: string) => {
      if (String(url).endsWith("/style-reference")) {
        return json(201, {
          success: true,
          reference: {
            style: {
              effect: "warm",
              brightness: 0.01,
              contrast: 1.1,
              saturation: 1.2,
              fadeSeconds: 0.3,
              summary: "Warm, punchy product footage.",
            },
          },
        });
      }
      if (String(url).endsWith("/analysis")) {
        return json(200, {
          success: true,
          analysis: { durationSeconds: 5, silences: [], scenes: [] },
        });
      }
      return json(404, { success: false });
    });
    const user = userEvent.setup();
    render(
      <MediaInsightsPanel
        projectId="p"
        assetId="a"
        filename="clip.mp4"
        onSessionExpired={() => {}}
        onApplyStyle={onApplyStyle}
      />
    );
    await user.click(screen.getByRole("button", { name: "Analyze reference style" }));
    expect(await screen.findByText("Warm, punchy product footage.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Apply style to video clips" }));
    expect(onApplyStyle).toHaveBeenCalledWith(expect.objectContaining({ effect: "warm" }));
  });

  it("matches and applies original meme layouts", async () => {
    const onApplyMemeTemplate = vi.fn().mockResolvedValue(undefined);
    fetchMock.mockImplementation((url: string) => {
      if (String(url).endsWith("/meme-templates")) {
        return json(200, {
          success: true,
          templates: [{
            id: "reaction",
            name: "Reaction reveal",
            description: "An original two-caption layout.",
            primaryText: "WAIT FOR IT",
            secondaryText: "THE REVEAL",
            score: 0.91,
          }],
        });
      }
      if (String(url).endsWith("/analysis")) {
        return json(200, {
          success: true,
          analysis: { durationSeconds: 5, silences: [], scenes: [] },
        });
      }
      return json(404, { success: false });
    });
    const user = userEvent.setup();
    render(
      <MediaInsightsPanel
        projectId="p"
        assetId="a"
        filename="clip.mp4"
        onSessionExpired={() => {}}
        onApplyMemeTemplate={onApplyMemeTemplate}
      />
    );
    await user.click(screen.getByRole("button", { name: "Match meme templates" }));
    await user.click(await screen.findByRole("button", { name: "Apply Reaction reveal" }));
    expect(onApplyMemeTemplate).toHaveBeenCalledWith(
      expect.objectContaining({ id: "reaction" })
    );
  });

  it("signals an expired session", async () => {
    fetchMock.mockImplementation(() => json(401, { success: false }));
    const onExpired = vi.fn();
    render(<MediaInsightsPanel projectId="p" assetId="a" filename="clip.mp4" onSessionExpired={onExpired} />);

    expect((await screen.findByRole("alert")).textContent).toMatch(/session has expired/i);
    expect(onExpired).toHaveBeenCalled();
  });
});
