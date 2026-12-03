import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ProjectComments from "./ProjectComments";

function jsonResponse(status: number, body: unknown) {
  return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });
}

describe("ProjectComments", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("lists comments, posts a new one with a timestamp, and refreshes", async () => {
    let comments = [
      {
        id: "c1",
        content: "Tighten the intro",
        timelineSeconds: 5,
        authorName: "sam",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        comments = [
          { id: "c2", content: "Great ending", timelineSeconds: 12.5, authorName: "me", createdAt: "2026-01-02T00:00:00.000Z" },
          ...comments,
        ];
        return jsonResponse(201, { success: true });
      }
      return jsonResponse(200, { success: true, comments });
    });

    const user = userEvent.setup();
    render(<ProjectComments projectId="p1" onSessionExpired={vi.fn()} pollMs={60000} />);

    expect(await screen.findByText("Tighten the intro")).toBeTruthy();
    await user.type(screen.getByLabelText("Comment"), "Great ending");
    await user.type(screen.getByLabelText("At second (optional)"), "12.5");
    await user.click(screen.getByRole("button", { name: "Post comment" }));

    expect(await screen.findByText("Great ending")).toBeTruthy();
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({
      content: "Great ending",
      timelineSeconds: 12.5,
    });
  });

  it("rejects a negative timestamp without calling the API", async () => {
    fetchMock.mockImplementation(() => jsonResponse(200, { success: true, comments: [] }));
    const user = userEvent.setup();
    render(<ProjectComments projectId="p1" onSessionExpired={vi.fn()} pollMs={60000} />);
    await screen.findByText("No comments yet.");
    await user.type(screen.getByLabelText("Comment"), "Hi");
    await user.type(screen.getByLabelText("At second (optional)"), "-3");
    await user.click(screen.getByRole("button", { name: "Post comment" }));
    expect((await screen.findByRole("alert")).textContent).toContain("non-negative");
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false)
    );
  });
});
