import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";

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

  it("shows the sign-in form with an expiry alert when the session is invalid", async () => {
    fetchMock.mockImplementation(() => jsonResponse(401, { success: false }));
    render(<App />);

    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeTruthy();
    expect((await screen.findByRole("alert")).textContent).toMatch(/session has expired/i);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ credentials: "include" });
  });

  it("reports a backend connection failure", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));
    render(<App />);

    expect((await screen.findByRole("alert")).textContent).toMatch(/unable to connect/i);
  });

  it("switches to registration and enforces the minimum password length", async () => {
    fetchMock.mockImplementation(() => jsonResponse(401, { success: false }));
    const user = userEvent.setup();
    render(<App />);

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

    await user.type(await screen.findByLabelText("Email"), "a@example.com");
    await user.type(screen.getByLabelText("Password"), "wrong-password");
    await user.click(screen.getByRole("button", { name: "Sign in", hidden: false }));

    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe("Invalid credentials")
    );
    expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();
  });
});
