import "dotenv/config";
import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pg from "pg";

const emailDomain = "@example.invalid";
const password = `CLIPflow-${randomUUID()}!`;
const email = `e2e-${randomUUID()}${emailDomain}`;
const fixtureDirectory = mkdtempSync(path.join(tmpdir(), "clipflow-e2e-"));
const fixturePath = path.join(fixtureDirectory, "e2e-clip.mp4");

async function enterApp(page: Page): Promise<void> {
  await page.goto("/");
  await page.getByRole("button", { name: /Enter CLIPFLOW/ }).click();
}

test.beforeAll(() => {
  execFileSync("ffmpeg", [
    "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "testsrc=size=640x360:rate=24",
    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
    "-t", "3", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
    "-y", fixturePath,
  ]);
});

test.afterAll(async () => {
  rmSync(fixtureDirectory, { recursive: true, force: true });
  if (!process.env.DATABASE_URL) return;
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const users = await pool.query<{ id: string }>(
      "SELECT id FROM users WHERE email = $1",
      [email]
    );
    const ids = users.rows.map((row) => row.id);
    if (ids.length === 0) return;
    const outputs = await pool.query<{ output_filename: string | null }>(
      "SELECT output_filename FROM export_jobs WHERE requested_by = ANY($1::uuid[])",
      [ids]
    );
    const media = await pool.query<{ storage_key: string }>(
      `SELECT storage_key FROM media_assets
       WHERE workspace_id IN (SELECT id FROM workspaces WHERE owner_user_id = ANY($1::uuid[]))`,
      [ids]
    );
    for (const table of [
      "export_jobs",
      "project_timeline_assets",
      "project_timeline_history_assets",
      "project_version_assets",
    ]) {
      await pool.query(
        `DELETE FROM ${table}
         WHERE workspace_id IN (SELECT id FROM workspaces WHERE owner_user_id = ANY($1::uuid[]))`,
        [ids]
      );
    }
    await pool.query("DELETE FROM workspaces WHERE owner_user_id = ANY($1::uuid[])", [ids]);
    await pool.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [ids]);
    for (const row of outputs.rows) {
      if (row.output_filename && /^[\w-]+\.(mp4|mov|webm)$/i.test(row.output_filename)) {
        rmSync(path.resolve("outputs", row.output_filename), { force: true });
      }
    }
    for (const row of media.rows) {
      if (/^[\w-]+\.(mp4|mov|mkv|webm|mp3|m4a|wav|png|jpg|webp)$/i.test(row.storage_key)) {
        rmSync(path.resolve("uploads", row.storage_key), { force: true });
      }
    }
  } finally {
    await pool.end();
  }
});

test("sign-in rejects a wrong password without opening the studio", async ({ page }) => {
  await enterApp(page);
  await page.getByLabel("Email").fill(`nobody-${randomUUID()}${emailDomain}`);
  await page.getByLabel("Password", { exact: true }).fill("not-the-right-password");
  await page.locator("form.auth-card").getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});

test("new creator can register, manage their account, edit and export a video", async ({ page }) => {
  await enterApp(page);

  // Registration lands on the profile page.
  await page.getByRole("button", { name: "Create an account" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByLabel("Display name")).toBeVisible();

  await page.getByLabel("Display name").fill("E2E Creator");
  await page.getByLabel("Bio").fill("Automated browser test");
  await page.getByRole("button", { name: "Save profile" }).click();
  await expect(page.getByRole("heading", { name: "E2E Creator", level: 1 })).toBeVisible();

  // A reload keeps the session (regression for the repeated "session expired" loop).
  await page.reload();
  await page.getByRole("button", { name: /Enter CLIPFLOW/ }).click();
  await expect(page.getByRole("heading", { name: "E2E Creator", level: 1 })).toBeVisible();

  // Dashboard shows the Free plan limits.
  const accountTabs = page.getByRole("navigation", { name: "Account pages" });
  await accountTabs.getByRole("button", { name: "Dashboard" }).click();
  await expect(page.locator(".account-stat", { hasText: "Current plan" })).toContainText("Free");
  await expect(page.locator(".account-stat", { hasText: "Projects" })).toContainText("/ 3");

  // Choosing a paid plan is recorded as pending; payment stays disabled.
  await accountTabs.getByRole("button", { name: "Subscription" }).click();
  await expect(page.getByText("Online payment is intentionally disabled")).toBeVisible();
  await page
    .locator(".subscription-card", { hasText: "₹999" })
    .getByRole("button", { name: "Select plan" })
    .click();
  await expect(page.getByRole("status")).toContainText("Payment is not enabled yet");

  // History and settings pages render.
  await accountTabs.getByRole("button", { name: "History" }).click();
  await expect(page.getByRole("heading", { name: "Production history" })).toBeVisible();
  await expect(page.getByText("Paid plan requested")).toBeVisible();
  await accountTabs.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { name: "Production history" })).toBeHidden();

  // Upload, edit and export in the studio.
  await page.getByRole("button", { name: "Open production studio" }).click();
  await page.locator('.editor-upload input[type="file"]').setInputFiles(fixturePath);
  const addButton = page.getByRole("button", { name: "Add e2e-clip.mp4 to timeline" });
  await expect(addButton).toBeEnabled({ timeout: 60_000 });
  await addButton.click();
  await expect(page.getByRole("button", { name: "Render project" })).toBeEnabled();

  await page.getByRole("button", { name: "Render project" }).click();
  await expect(page.getByRole("button", { name: "Download MP4" })).toBeVisible({
    timeout: 180_000,
  });

  // Signing out returns to the gateway.
  await page.getByRole("button", { name: "Sign out" }).first().click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});

test("the same creator can sign back in", async ({ page }) => {
  await enterApp(page);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.locator("form.auth-card").getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("navigation", { name: "Account pages" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "E2E Creator", level: 1 })).toBeVisible();
});
