import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import CinematicIntro from "./CinematicIntro";

function jsonResponse(status: number, body: unknown) {
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    })
  );
}

describe("App authentication", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  async function skipIntro(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByRole("button", { name: /Enter CLIPFLOW/ }));
  }

  it("shows the sign-in form without an expiry alert when there is no session", async () => {
    fetchMock.mockImplementation(() => jsonResponse(401, { success: false }));
    const user = userEvent.setup();
    render(<App />);
    await skipIntro(user);

    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ credentials: "include" });
  });

  it("reports a backend connection failure", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));
    const user = userEvent.setup();
    render(<App />);
    await skipIntro(user);

    expect((await screen.findByRole("alert")).textContent).toMatch(/unable to connect/i);
  });

  it("switches to registration and enforces the minimum password length", async () => {
    fetchMock.mockImplementation(() => jsonResponse(401, { success: false }));
    const user = userEvent.setup();
    render(<App />);
    await skipIntro(user);

    await user.click(await screen.findByRole("button", { name: "Create an account" }));

    expect(screen.getByRole("heading", { name: "Create your account" })).toBeTruthy();
    expect(screen.getByLabelText("Password").getAttribute("minlength")).toBe("12");
  });

  it("surfaces server-side login errors without signing in", async () => {
    fetchMock.mockImplementation((url: string) =>
      String(url).endsWith("/auth/me")
        ? jsonResponse(401, { success: false })
        : jsonResponse(401, { success: false, error: { message: "Invalid credentials" } })
    );
    const user = userEvent.setup();
    render(<App />);
    await skipIntro(user);

    await user.type(await screen.findByLabelText("Email"), "a@example.com");
    await user.type(screen.getByLabelText("Password"), "wrong-password");
    await user.click(screen.getByRole("button", { name: "Sign in", hidden: false }));

    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe("Invalid credentials")
    );
    expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();
  });
});

describe("CinematicIntro", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("renders the brand overlay and a skip button before the login form appears", async () => {
    vi.stubGlobal("fetch", vi.fn(() => jsonResponse(401, { success: false })));
    render(<App />);

    expect(screen.getByText(/Enter CLIPFLOW/)).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Sign in" })).toBeNull();
  });

  it("reveals the login form once the user clicks skip", async () => {
    vi.stubGlobal("fetch", vi.fn(() => jsonResponse(401, { success: false })));
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: /Enter CLIPFLOW/ }));

    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeTruthy();
  });

  it("finishes after 26s even when the parent re-renders mid-intro", () => {
    vi.useFakeTimers();
    try {
      const onFinish = vi.fn();
      const { rerender } = render(<CinematicIntro onFinish={() => onFinish()} />);
      vi.advanceTimersByTime(20000);
      rerender(<CinematicIntro onFinish={() => onFinish()} />);
      vi.advanceTimersByTime(5999);
      expect(onFinish).not.toHaveBeenCalled();
      vi.advanceTimersByTime(2);
      expect(onFinish).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
