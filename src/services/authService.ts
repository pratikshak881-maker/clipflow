import {
  createHash,
  randomBytes,
} from "node:crypto";
import type { PoolClient } from "pg";
import { pool } from "../config/database.js";
import { HttpError } from "../middleware/errorHandler.js";
import {
  hashPassword,
  verifyPassword,
} from "./passwordService.js";
import { sendPasswordResetEmail } from "./emailService.js";

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DUMMY_PASSWORD_HASH = hashPassword("invalid-password-for-timing-check");

export interface AuthenticatedUser {
  id: string;
  email: string;
  displayName: string | null;
}

export interface AuthSession {
  user: AuthenticatedUser;
  token: string;
  expiresAt: Date;
}

interface UserRow {
  id: string;
  email: string;
  display_name: string | null;
  password_hash?: string;
  status?: string;
}

function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function createSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "23505"
  );
}

function validateCredentials(email: string, password: string): string {
  const normalizedEmail = email.trim().toLowerCase();
  if (
    normalizedEmail.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)
  ) {
    throw new HttpError(400, "INVALID_EMAIL", "Enter a valid email address");
  }

  if (password.length < 12 || password.length > 128) {
    throw new HttpError(
      400,
      "INVALID_PASSWORD",
      "Password must be between 12 and 128 characters"
    );
  }

  return normalizedEmail;
}

async function insertSession(
  client: PoolClient,
  userId: string,
  token: string,
  rotatedFromId?: string
): Promise<Date> {
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await client.query(
    `INSERT INTO auth_sessions
       (user_id, refresh_token_hash, expires_at, rotated_from_id)
     VALUES ($1, $2, $3, $4)`,
    [userId, hashSessionToken(token), expiresAt, rotatedFromId ?? null]
  );
  return expiresAt;
}

export async function registerUser(
  email: string,
  password: string,
  displayName: string | undefined
): Promise<AuthSession> {
  const normalizedEmail = validateCredentials(email, password);
  const normalizedDisplayName = displayName?.trim() || null;
  if (normalizedDisplayName && normalizedDisplayName.length > 80) {
    throw new HttpError(
      400,
      "INVALID_DISPLAY_NAME",
      "Display name must be 80 characters or fewer"
    );
  }

  const passwordHash = await hashPassword(password);
  const token = createSessionToken();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const userResult = await client.query<UserRow>(
      `INSERT INTO users (email, password_hash, display_name)
       VALUES ($1, $2, $3)
       RETURNING id, email, display_name`,
      [normalizedEmail, passwordHash, normalizedDisplayName]
    );
    const user = userResult.rows[0];
    if (!user) throw new Error("User registration returned no user");

    const workspaceResult = await client.query<{ id: string }>(
      `INSERT INTO workspaces (name, slug, owner_user_id)
       VALUES ($1, $2, $3)
       RETURNING id`,
      [
        normalizedDisplayName
          ? `${normalizedDisplayName}'s workspace`
          : "My workspace",
        `workspace-${user.id}`,
        user.id,
      ]
    );
    const workspace = workspaceResult.rows[0];
    if (!workspace) throw new Error("Workspace creation returned no workspace");

    await client.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role)
       VALUES ($1, $2, 'owner')`,
      [workspace.id, user.id]
    );

    const expiresAt = await insertSession(client, user.id, token);
    await client.query("COMMIT");

    return {
      user: {
        id: user.id,
        email: user.email,
        displayName: user.display_name,
      },
      token,
      expiresAt,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    if (isUniqueViolation(error)) {
      throw new HttpError(409, "EMAIL_IN_USE", "An account already uses this email");
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function loginUser(
  email: string,
  password: string
): Promise<AuthSession> {
  const normalizedEmail = email.trim().toLowerCase();
  if (
    normalizedEmail.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)
  ) {
    throw new HttpError(400, "INVALID_EMAIL", "Enter a valid email address");
  }
  if (password.length === 0 || password.length > 128) {
    throw new HttpError(400, "INVALID_PASSWORD", "Password length is invalid");
  }

  const result = await pool.query<UserRow>(
    `SELECT id, email, display_name, password_hash, status
     FROM users
     WHERE lower(email) = $1`,
    [normalizedEmail]
  );
  const user = result.rows[0];
  const passwordHash = user?.password_hash ?? (await DUMMY_PASSWORD_HASH);
  const passwordMatches = await verifyPassword(password, passwordHash);

  if (!user || !passwordMatches) {
    throw new HttpError(401, "INVALID_CREDENTIALS", "Invalid email or password");
  }
  if (user.status !== "active") {
    throw new HttpError(403, "ACCOUNT_DISABLED", "This account is unavailable");
  }

  const token = createSessionToken();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const expiresAt = await insertSession(client, user.id, token);
    await client.query("COMMIT");
    return {
      user: {
        id: user.id,
        email: user.email,
        displayName: user.display_name,
      },
      token,
      expiresAt,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function getUserForSession(
  token: string
): Promise<AuthenticatedUser | undefined> {
  const result = await pool.query<UserRow>(
    `SELECT u.id, u.email, u.display_name
     FROM auth_sessions AS s
     JOIN users AS u ON u.id = s.user_id
     WHERE s.refresh_token_hash = $1
       AND s.revoked_at IS NULL
       AND s.expires_at > NOW()
       AND u.status = 'active'`,
    [hashSessionToken(token)]
  );
  const user = result.rows[0];
  return user
    ? { id: user.id, email: user.email, displayName: user.display_name }
    : undefined;
}

export async function rotateSession(token: string): Promise<AuthSession> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query<UserRow & { session_id: string }>(
      `SELECT s.id AS session_id, u.id, u.email, u.display_name
       FROM auth_sessions AS s
       JOIN users AS u ON u.id = s.user_id
       WHERE s.refresh_token_hash = $1
         AND s.revoked_at IS NULL
         AND s.expires_at > NOW()
         AND u.status = 'active'
       FOR UPDATE OF s`,
      [hashSessionToken(token)]
    );
    const user = result.rows[0];
    if (!user) {
      throw new HttpError(401, "INVALID_SESSION", "Session is invalid or expired");
    }

    await client.query(
      "UPDATE auth_sessions SET revoked_at = NOW(), last_used_at = NOW() WHERE id = $1",
      [user.session_id]
    );
    const nextToken = createSessionToken();
    const expiresAt = await insertSession(
      client,
      user.id,
      nextToken,
      user.session_id
    );
    await client.query("COMMIT");

    return {
      user: {
        id: user.id,
        email: user.email,
        displayName: user.display_name,
      },
      token: nextToken,
      expiresAt,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

const RESET_TTL_MINUTES = 30;

export async function requestPasswordReset(email: string): Promise<void> {
  const normalizedEmail = email.trim().toLowerCase();
  if (
    normalizedEmail.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)
  ) {
    throw new HttpError(400, "INVALID_EMAIL", "Enter a valid email address");
  }

  const result = await pool.query<{ id: string }>(
    "SELECT id FROM users WHERE lower(email) = $1 AND status = 'active'",
    [normalizedEmail]
  );
  const user = result.rows[0];
  if (!user) return;

  const token = randomBytes(32).toString("base64url");
  await pool.query(
    `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
     VALUES ($1, $2, NOW() + make_interval(mins => $3))`,
    [user.id, hashSessionToken(token), RESET_TTL_MINUTES]
  );
  await sendPasswordResetEmail(normalizedEmail, token, RESET_TTL_MINUTES);
}

export async function resetPassword(
  token: string,
  newPassword: string
): Promise<void> {
  if (token.length === 0 || token.length > 200) {
    throw new HttpError(400, "INVALID_RESET_TOKEN", "Reset link is invalid or expired");
  }
  if (newPassword.length < 12 || newPassword.length > 128) {
    throw new HttpError(
      400,
      "INVALID_PASSWORD",
      "Password must be between 12 and 128 characters"
    );
  }

  const passwordHash = await hashPassword(newPassword);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const claimed = await client.query<{ user_id: string }>(
      `UPDATE password_reset_tokens
       SET used_at = NOW()
       WHERE token_hash = $1 AND used_at IS NULL AND expires_at > NOW()
       RETURNING user_id`,
      [hashSessionToken(token)]
    );
    const userId = claimed.rows[0]?.user_id;
    if (!userId) {
      throw new HttpError(400, "INVALID_RESET_TOKEN", "Reset link is invalid or expired");
    }
    await client.query(
      "UPDATE users SET password_hash = $2, updated_at = NOW() WHERE id = $1",
      [userId, passwordHash]
    );
    await client.query(
      `UPDATE auth_sessions SET revoked_at = COALESCE(revoked_at, NOW())
       WHERE user_id = $1`,
      [userId]
    );
    await client.query(
      `UPDATE password_reset_tokens SET used_at = COALESCE(used_at, NOW())
       WHERE user_id = $1`,
      [userId]
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function revokeSession(token: string): Promise<void> {
  await pool.query(
    `UPDATE auth_sessions
     SET revoked_at = COALESCE(revoked_at, NOW()), last_used_at = NOW()
     WHERE refresh_token_hash = $1`,
    [hashSessionToken(token)]
  );
}
