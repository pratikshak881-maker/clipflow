import type { PoolClient } from "pg";
import { pool } from "../config/database.js";
import { HttpError } from "../middleware/errorHandler.js";
import { isUuid } from "./authorizationService.js";

export const PLANS = {
  free: {
    name: "Free",
    amountInr: 0,
    interval: "free" as const,
    projectLimit: 3,
    monthlyExportLimit: 10,
    storageLimitBytes: 1024 ** 3,
    maximumQuality: "standard" as const,
  },
  pro_monthly: {
    name: "Pro Monthly",
    amountInr: 999,
    interval: "month" as const,
    projectLimit: 100,
    monthlyExportLimit: 250,
    storageLimitBytes: 100 * 1024 ** 3,
    maximumQuality: "master" as const,
  },
  pro_yearly: {
    name: "Pro Yearly",
    amountInr: 8999,
    interval: "year" as const,
    projectLimit: 250,
    monthlyExportLimit: 500,
    storageLimitBytes: 250 * 1024 ** 3,
    maximumQuality: "master" as const,
  },
} as const;

export type PlanId = keyof typeof PLANS;
type RenderQuality = "draft" | "standard" | "high" | "master";

interface SubscriptionRow {
  plan: PlanId;
  status: "active" | "pending" | "cancelled";
  amount_inr: number;
  interval_text: "free" | "month" | "year";
  created_at: Date;
}

export async function logAccountActivity(
  client: PoolClient | undefined,
  userId: string,
  type: string,
  title: string,
  details: Record<string, unknown> = {}
): Promise<void> {
  const executor = client ?? pool;
  await executor.query(
    `INSERT INTO account_activity (user_id, activity_type, title, details)
     VALUES ($1, $2, $3, $4::jsonb)`,
    [userId, type, title, JSON.stringify(details)]
  );
}

export async function getSubscription(userId: string) {
  const result = await pool.query<SubscriptionRow>(
    `SELECT plan, status, amount_inr, interval_text, created_at
     FROM account_subscriptions
     WHERE user_id = $1
       AND status != 'cancelled'
     ORDER BY CASE WHEN status = 'active' THEN 0 WHEN status = 'pending' THEN 1 ELSE 2 END,
              created_at DESC
     LIMIT 1`,
    [userId]
  );
  const row = result.rows[0];
  if (!row) {
    return {
      plan: "free",
      name: PLANS.free.name,
      status: "active",
      amountInr: 0,
      interval: "free",
      selectedAt: null,
    };
  }
  return {
    plan: row.plan,
    name: PLANS[row.plan].name,
    status: row.status,
    amountInr: row.amount_inr,
    interval: row.interval_text,
    selectedAt: row.created_at.toISOString(),
  };
}

export async function getEffectivePlan(userId: string, client?: PoolClient): Promise<PlanId> {
  const executor = client ?? pool;
  const result = await executor.query<{ plan: PlanId }>(
    `SELECT plan FROM account_subscriptions
     WHERE user_id = $1 AND status = 'active'
     ORDER BY created_at DESC LIMIT 1`,
    [userId]
  );
  return result.rows[0]?.plan ?? "free";
}

export async function selectSubscriptionPlan(userId: string, planInput: unknown) {
  if (typeof planInput !== "string" || !(planInput in PLANS)) {
    throw new HttpError(400, "INVALID_PLAN", "Choose a valid subscription plan");
  }
  const plan = planInput as PlanId;
  if (plan === "free") {
    await pool.query(
      `UPDATE account_subscriptions SET status = 'cancelled', updated_at = NOW()
       WHERE user_id = $1 AND status IN ('pending', 'active')`,
      [userId]
    );
    await logAccountActivity(undefined, userId, "subscription", "Free plan selected", {
      plan,
    });
    return getSubscription(userId);
  }
  await pool.query(
    `UPDATE account_subscriptions SET status = 'cancelled', updated_at = NOW()
     WHERE user_id = $1 AND status = 'pending'`,
    [userId]
  );
  await pool.query(
    `INSERT INTO account_subscriptions
       (user_id, plan, status, amount_inr, interval_text)
     VALUES ($1, $2, 'pending', $3, $4)`,
    [userId, plan, PLANS[plan].amountInr, PLANS[plan].interval]
  );
  await logAccountActivity(undefined, userId, "subscription", "Paid plan requested", {
    plan,
    payment: "pending",
  });
  return getSubscription(userId);
}

export async function getAccountProfile(userId: string) {
  const result = await pool.query<{
    id: string;
    email: string;
    display_name: string | null;
    profile: Record<string, unknown>;
    is_admin: boolean;
    created_at: Date;
  }>(
    `SELECT id, email, display_name, profile, is_admin, created_at
     FROM users WHERE id = $1`,
    [userId]
  );
  const row = result.rows[0];
  if (!row) throw new HttpError(404, "ACCOUNT_NOT_FOUND", "Account not found");
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    profile: row.profile,
    isAdmin: row.is_admin,
    createdAt: row.created_at.toISOString(),
  };
}

export async function updateAccountProfile(userId: string, input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new HttpError(400, "INVALID_PROFILE", "Profile must be an object");
  }
  const body = input as Record<string, unknown>;
  const allowed = new Set(["displayName", "bio", "website", "timezone"]);
  const unexpected = Object.keys(body).find((key) => !allowed.has(key));
  if (unexpected) throw new HttpError(400, "INVALID_PROFILE", `Unsupported field '${unexpected}'`);
  const displayName = body.displayName;
  if (
    displayName !== undefined &&
    (typeof displayName !== "string" || displayName.trim().length > 80)
  ) {
    throw new HttpError(400, "INVALID_DISPLAY_NAME", "Display name must be 80 characters or fewer");
  }
  const profile: Record<string, string> = {};
  for (const key of ["bio", "website", "timezone"] as const) {
    const value = body[key];
    if (value !== undefined) {
      if (typeof value !== "string" || value.length > (key === "bio" ? 500 : 200)) {
        throw new HttpError(400, "INVALID_PROFILE", `${key} is invalid`);
      }
      profile[key] = value.trim();
    }
  }
  await pool.query(
    `UPDATE users
     SET display_name = COALESCE($2, display_name),
         profile = profile || $3::jsonb,
         updated_at = NOW()
     WHERE id = $1`,
    [userId, displayName === undefined ? null : String(displayName).trim(), JSON.stringify(profile)]
  );
  await logAccountActivity(undefined, userId, "profile", "Profile updated");
  return getAccountProfile(userId);
}

export async function getAccountDashboard(userId: string) {
  const planId = await getEffectivePlan(userId);
  const plan = PLANS[planId];
  const [subscription, usage, activity] = await Promise.all([
    getSubscription(userId),
    pool.query<{
      projects: string;
      storage_bytes: string;
      exports: string;
    }>(
      `SELECT
         (SELECT count(*) FROM projects p
          JOIN workspace_members wm ON wm.workspace_id = p.workspace_id
          WHERE wm.user_id = $1 AND p.status != 'deleted')::text AS projects,
         COALESCE((SELECT sum(ma.size_bytes)::bigint
          FROM media_assets ma
          JOIN workspace_members wm ON wm.workspace_id = ma.workspace_id
          WHERE wm.user_id = $1 AND ma.status != 'deleted'), 0)::text AS storage_bytes,
         (SELECT count(*) FROM export_jobs ej
          WHERE ej.requested_by = $1
            AND ej.created_at >= date_trunc('month', NOW()))::text AS exports`,
      [userId]
    ),
    pool.query<{
      id: string;
      activity_type: string;
      title: string;
      details: Record<string, unknown>;
      created_at: Date;
    }>(
      `SELECT id, activity_type, title, details, created_at
       FROM account_activity WHERE user_id = $1
       ORDER BY created_at DESC, id DESC LIMIT 30`,
      [userId]
    ),
  ]);
  const counts = usage.rows[0] ?? { projects: "0", storage_bytes: "0", exports: "0" };
  return {
    subscription,
    limits: {
      projects: plan.projectLimit,
      monthlyExports: plan.monthlyExportLimit,
      storageBytes: plan.storageLimitBytes,
      maximumQuality: plan.maximumQuality,
    },
    usage: {
      projects: Number(counts.projects),
      monthlyExports: Number(counts.exports),
      storageBytes: Number(counts.storage_bytes),
    },
    activity: activity.rows.map((row) => ({
      id: row.id,
      type: row.activity_type,
      title: row.title,
      details: row.details,
      createdAt: row.created_at.toISOString(),
    })),
  };
}

export async function assertProjectCapacity(
  client: PoolClient,
  userId: string,
  workspaceId: string
) {
  const plan = PLANS[await getEffectivePlan(userId, client)];
  const result = await client.query<{ total: string }>(
    `SELECT count(*)::text AS total FROM projects
     WHERE workspace_id = $1 AND status != 'deleted'`,
    [workspaceId]
  );
  if (Number(result.rows[0]?.total ?? 0) >= plan.projectLimit) {
    throw new HttpError(
      403,
      "PLAN_PROJECT_LIMIT",
      `Your ${plan.name} plan allows ${plan.projectLimit} projects`
    );
  }
}

export async function assertStorageCapacity(
  client: PoolClient,
  userId: string,
  additionalBytes: number
) {
  const plan = PLANS[await getEffectivePlan(userId, client)];
  const result = await client.query<{ total: string }>(
    `SELECT COALESCE(sum(ma.size_bytes), 0)::text AS total
     FROM media_assets ma
     JOIN workspace_members wm ON wm.workspace_id = ma.workspace_id
     WHERE wm.user_id = $1 AND ma.status != 'deleted'`,
    [userId]
  );
  if (Number(result.rows[0]?.total ?? 0) + additionalBytes > plan.storageLimitBytes) {
    throw new HttpError(403, "PLAN_STORAGE_LIMIT", `Your ${plan.name} storage limit is reached`);
  }
}

export async function assertRenderCapacity(
  client: PoolClient,
  userId: string,
  quality: RenderQuality
) {
  const plan = PLANS[await getEffectivePlan(userId, client)];
  const result = await client.query<{ total: string }>(
    `SELECT count(*)::text AS total FROM export_jobs
     WHERE requested_by = $1 AND created_at >= date_trunc('month', NOW())`,
    [userId]
  );
  if (Number(result.rows[0]?.total ?? 0) >= plan.monthlyExportLimit) {
    throw new HttpError(
      403,
      "PLAN_EXPORT_LIMIT",
      `Your ${plan.name} plan includes ${plan.monthlyExportLimit} exports this month`
    );
  }
  const rank: Record<RenderQuality, number> = {
    draft: 0, standard: 1, high: 2, master: 3,
  };
  if (rank[quality] > rank[plan.maximumQuality]) {
    throw new HttpError(
      403,
      "PLAN_QUALITY_LIMIT",
      `Your ${plan.name} plan supports ${plan.maximumQuality} quality or lower`
    );
  }
}

export async function requirePlatformAdmin(userId: string) {
  const result = await pool.query<{ is_admin: boolean }>(
    "SELECT is_admin FROM users WHERE id = $1",
    [userId]
  );
  if (result.rows[0]?.is_admin !== true) {
    throw new HttpError(403, "ADMIN_REQUIRED", "Platform administrator access is required");
  }
}

export async function getAdminOverview(userId: string) {
  await requirePlatformAdmin(userId);
  const [users, counts] = await Promise.all([
    pool.query(
      `SELECT u.id, u.email, u.display_name, u.status, u.is_admin, u.created_at,
              COALESCE(s.plan, 'free') AS plan,
              COALESCE(s.status, 'active') AS subscription_status
       FROM users u
       LEFT JOIN LATERAL (
         SELECT plan, status FROM account_subscriptions
         WHERE user_id = u.id
         ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END,
                  created_at DESC LIMIT 1
       ) s ON true
       ORDER BY u.created_at DESC LIMIT 100`
    ),
    pool.query<{ users: string; projects: string; exports: string; media_bytes: string }>(
      `SELECT
         (SELECT count(*) FROM users)::text AS users,
         (SELECT count(*) FROM projects WHERE status != 'deleted')::text AS projects,
         (SELECT count(*) FROM export_jobs)::text AS exports,
         COALESCE((SELECT sum(size_bytes) FROM media_assets WHERE status != 'deleted'), 0)::text AS media_bytes`
    ),
  ]);
  return { totals: counts.rows[0], users: users.rows };
}

export async function adminActivateSubscription(
  adminId: string,
  targetUserId: unknown,
  planInput: unknown
) {
  await requirePlatformAdmin(adminId);
  if (typeof targetUserId !== "string" || !isUuid(targetUserId)) {
    throw new HttpError(400, "INVALID_USER_ID", "User ID must be a valid UUID");
  }
  if (typeof planInput !== "string" || !(planInput in PLANS)) {
    throw new HttpError(400, "INVALID_PLAN", "Plan is invalid");
  }
  const plan = planInput as PlanId;
  const existing = await pool.query("SELECT 1 FROM users WHERE id = $1", [targetUserId]);
  if (existing.rowCount === 0) {
    throw new HttpError(404, "USER_NOT_FOUND", "User not found");
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE account_subscriptions
       SET status = 'cancelled', updated_at = NOW()
       WHERE user_id = $1 AND status IN ('active', 'pending')`,
      [targetUserId]
    );
    await client.query(
      `INSERT INTO account_subscriptions
         (user_id, plan, status, amount_inr, interval_text)
       VALUES ($1, $2, 'active', $3, $4)`,
      [targetUserId, plan, PLANS[plan].amountInr, PLANS[plan].interval]
    );
    await logAccountActivity(client, targetUserId, "subscription", "Plan activated by administrator", {
      plan,
    });
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function adminSetUserStatus(
  adminId: string,
  targetUserId: unknown,
  statusInput: unknown
) {
  await requirePlatformAdmin(adminId);
  if (typeof targetUserId !== "string" || !isUuid(targetUserId)) {
    throw new HttpError(400, "INVALID_USER_ID", "User ID must be a valid UUID");
  }
  if (statusInput !== "active" && statusInput !== "suspended") {
    throw new HttpError(400, "INVALID_USER_STATUS", "Status must be active or suspended");
  }
  const result = await pool.query<{ id: string }>(
    `UPDATE users
     SET status = $2, updated_at = NOW()
     WHERE id = $1 AND is_admin = FALSE
     RETURNING id`,
    [targetUserId, statusInput]
  );
  if (result.rowCount === 0) {
    const existing = await pool.query("SELECT 1 FROM users WHERE id = $1", [targetUserId]);
    if (existing.rowCount === 0) {
      throw new HttpError(404, "USER_NOT_FOUND", "User not found");
    }
    throw new HttpError(
      409,
      "USER_STATUS_UNCHANGED",
      "Administrators cannot be suspended through this interface"
    );
  }
  if (statusInput === "suspended") {
    await pool.query(
      "UPDATE auth_sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL",
      [targetUserId]
    );
  }
  await logAccountActivity(
    undefined,
    targetUserId,
    "account",
    statusInput === "suspended" ? "Account suspended by administrator" : "Account restored"
  );
}
