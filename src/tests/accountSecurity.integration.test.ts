import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";

const apiBase = process.env.CLIPFLOW_TEST_API_URL;
const databaseUrl = process.env.DATABASE_URL;
const missingUuid = "00000000-0000-4000-8000-000000000001";

interface TestAccount {
  email: string;
  password: string;
  userId: string;
  cookie: string;
}

async function register(): Promise<TestAccount> {
  const email = `account-security-${randomUUID()}@example.invalid`;
  const password = `CLIPflow-${randomUUID()}!`;
  const response = await fetch(`${apiBase}/api/v1/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(response.status, 201);
  const data = (await response.json()) as { user: { id: string } };
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  return { email, password, userId: data.user.id, cookie };
}

async function call(
  account: TestAccount | undefined,
  method: string,
  path: string,
  body?: unknown
): Promise<{ status: number; data: any }> {
  const response = await fetch(`${apiBase}${path}`, {
    method,
    headers: {
      ...(account ? { cookie: account.cookie } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, data: await response.json().catch(() => null) };
}

async function createProject(account: TestAccount, title: string) {
  const workspaces = await call(account, "GET", "/api/v1/workspaces");
  assert.equal(workspaces.status, 200);
  const workspaceId = workspaces.data.workspaces[0].id as string;
  const created = await call(
    account,
    "POST",
    `/api/v1/workspaces/${workspaceId}/projects`,
    { title }
  );
  return { workspaceId, response: created };
}

test(
  "account, admin, plan, caption and live-event routes enforce authorization",
  { skip: !apiBase || !databaseUrl },
  async () => {
    const pool = new pg.Pool({ connectionString: databaseUrl });
    const accounts: TestAccount[] = [];
    try {
      // Anonymous callers are rejected everywhere.
      const protectedRoutes: [string, string, unknown?][] = [
        ["GET", "/api/v1/account/dashboard"],
        ["GET", "/api/v1/account/profile"],
        ["PATCH", "/api/v1/account/profile", { bio: "x" }],
        ["POST", "/api/v1/account/subscription", { plan: "free" }],
        ["GET", "/api/v1/admin/overview"],
        ["POST", `/api/v1/admin/users/${missingUuid}/subscription`, { plan: "pro_monthly" }],
        ["PATCH", `/api/v1/admin/users/${missingUuid}/status`, { status: "suspended" }],
        ["GET", `/api/v1/projects/${missingUuid}/captions`],
        ["GET", `/api/v1/projects/${missingUuid}/events`],
        ["GET", `/api/v1/projects/${missingUuid}/live`],
      ];
      for (const [method, path, body] of protectedRoutes) {
        const result = await call(undefined, method, path, body);
        assert.equal(result.status, 401, `${method} ${path}`);
      }

      const owner = await register();
      const other = await register();
      const target = await register();
      accounts.push(owner, other, target);

      // A normal user is never a platform administrator.
      assert.equal((await call(owner, "GET", "/api/v1/admin/overview")).status, 403);
      assert.equal(
        (
          await call(owner, "POST", `/api/v1/admin/users/${target.userId}/subscription`, {
            plan: "pro_yearly",
          })
        ).status,
        403
      );
      assert.equal(
        (
          await call(owner, "PATCH", `/api/v1/admin/users/${target.userId}/status`, {
            status: "suspended",
          })
        ).status,
        403
      );

      // Profile updates cannot escalate privileges or set unknown fields.
      for (const body of [{ isAdmin: true }, { is_admin: true }, { plan: "pro_yearly" }]) {
        assert.equal((await call(owner, "PATCH", "/api/v1/account/profile", body)).status, 400);
      }
      const profile = await call(owner, "PATCH", "/api/v1/account/profile", {
        displayName: "Security Tester",
        bio: "Hello",
      });
      assert.equal(profile.status, 200);
      assert.equal(profile.data.profile.isAdmin, false);

      // Selecting a paid plan only records a pending request; limits stay on Free.
      assert.equal(
        (await call(owner, "POST", "/api/v1/account/subscription", { plan: "platinum" })).status,
        400
      );
      const requested = await call(owner, "POST", "/api/v1/account/subscription", {
        plan: "pro_yearly",
      });
      assert.equal(requested.status, 200);
      assert.equal(requested.data.subscription.status, "pending");
      const dashboard = await call(owner, "GET", "/api/v1/account/dashboard");
      assert.equal(dashboard.status, 200);
      assert.equal(dashboard.data.dashboard.limits.projects, 3);

      // Free plan project limit is enforced on the server.
      const freeLimit = 3;
      let workspaceId = "";
      let firstProjectId = "";
      for (let index = 0; index < freeLimit; index += 1) {
        const created = await createProject(owner, `Plan limit ${index}`);
        assert.equal(created.response.status, 201);
        workspaceId = created.workspaceId;
        firstProjectId ||= created.response.data.project.id;
      }
      const blocked = await createProject(owner, "Over the limit");
      assert.equal(blocked.response.status, 403);
      assert.equal(blocked.response.data.error.code, "PLAN_PROJECT_LIMIT");
      assert.ok(workspaceId);

      // Saved captions and live events are tenant-scoped.
      const ownCaptions = await call(owner, "GET", `/api/v1/projects/${firstProjectId}/captions`);
      assert.equal(ownCaptions.status, 200);
      assert.deepEqual(ownCaptions.data.captions, []);
      const foreignCaptions = await call(other, "GET", `/api/v1/projects/${firstProjectId}/captions`);
      assert.ok([403, 404].includes(foreignCaptions.status));
      assert.equal(
        (await call(owner, "GET", "/api/v1/projects/not-a-uuid/captions")).status,
        400
      );
      const foreignLive = await call(other, "GET", `/api/v1/projects/${firstProjectId}/live`);
      assert.ok([403, 404].includes(foreignLive.status));
      const foreignEvents = await fetch(`${apiBase}/api/v1/projects/${firstProjectId}/events`, {
        headers: { cookie: other.cookie },
      });
      assert.ok([403, 404].includes(foreignEvents.status));
      const abort = new AbortController();
      const ownEvents = await fetch(`${apiBase}/api/v1/projects/${firstProjectId}/events`, {
        headers: { cookie: owner.cookie },
        signal: abort.signal,
      });
      assert.equal(ownEvents.status, 200);
      assert.match(ownEvents.headers.get("content-type") ?? "", /text\/event-stream/);
      abort.abort();

      // A database-assigned administrator can manage users, but not other administrators.
      await pool.query("UPDATE users SET is_admin = TRUE WHERE id = $1", [owner.userId]);
      const overview = await call(owner, "GET", "/api/v1/admin/overview");
      assert.equal(overview.status, 200);
      assert.ok(Array.isArray(overview.data.admin.users));
      assert.equal(
        (
          await call(owner, "POST", `/api/v1/admin/users/${target.userId}/subscription`, {
            plan: "invalid",
          })
        ).status,
        400
      );
      assert.equal(
        (
          await call(owner, "POST", "/api/v1/admin/users/not-a-uuid/subscription", {
            plan: "pro_monthly",
          })
        ).status,
        400
      );
      const unknownUser = await call(
        owner,
        "POST",
        `/api/v1/admin/users/${missingUuid}/subscription`,
        { plan: "pro_monthly" }
      );
      assert.equal(unknownUser.status, 404);
      const unknownStatus = await call(
        owner,
        "PATCH",
        `/api/v1/admin/users/${missingUuid}/status`,
        { status: "suspended" }
      );
      assert.equal(unknownStatus.status, 404);
      assert.equal(
        (
          await call(owner, "POST", `/api/v1/admin/users/${target.userId}/subscription`, {
            plan: "pro_monthly",
          })
        ).status,
        200
      );
      const upgraded = await call(target, "GET", "/api/v1/account/dashboard");
      assert.equal(upgraded.data.dashboard.limits.projects, 100);
      assert.equal(
        (
          await call(owner, "PATCH", `/api/v1/admin/users/${owner.userId}/status`, {
            status: "suspended",
          })
        ).status,
        409
      );
      assert.equal(
        (
          await call(owner, "PATCH", `/api/v1/admin/users/${target.userId}/status`, {
            status: "suspended",
          })
        ).status,
        200
      );
      assert.equal((await call(target, "GET", "/api/v1/account/profile")).status, 401);
      const suspendedLogin = await call(undefined, "POST", "/api/v1/auth/login", {
        email: target.email,
        password: target.password,
      });
      assert.notEqual(suspendedLogin.status, 200);
      assert.equal(
        (
          await call(owner, "PATCH", `/api/v1/admin/users/${target.userId}/status`, {
            status: "active",
          })
        ).status,
        200
      );
    } finally {
      const ids = accounts.map((account) => account.userId);
      if (ids.length > 0) {
        for (const table of [
          "export_jobs",
          "project_timeline_assets",
          "project_timeline_history_assets",
          "project_version_assets",
        ]) {
          await pool.query(
            `DELETE FROM ${table}
             WHERE workspace_id IN (
               SELECT id FROM workspaces WHERE owner_user_id = ANY($1::uuid[])
             )`,
            [ids]
          );
        }
        await pool.query("DELETE FROM workspaces WHERE owner_user_id = ANY($1::uuid[])", [ids]);
        await pool.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [ids]);
      }
      await pool.end();
    }
  }
);
