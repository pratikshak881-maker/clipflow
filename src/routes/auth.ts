import express from "express";
import type { Request, Response, Router } from "express";
import rateLimit from "express-rate-limit";
import { PostgresRateLimitStore } from "../middleware/postgresRateLimitStore.js";
import { env } from "../config/env.js";
import {
  assertTrustedOrigin,
  authenticate,
  readSessionToken,
} from "../middleware/authenticate.js";
import { HttpError } from "../middleware/errorHandler.js";
import {
  loginUser,
  registerUser,
  requestPasswordReset,
  resetPassword,
  revokeSession,
  rotateSession,
} from "../services/authService.js";
import { logger } from "../utils/logger.js";

const router: Router = express.Router();
const sessionCookieName = "clipflow_session";
const sessionCookiePath = "/api";
const sessionMaxAge = 7 * 24 * 60 * 60 * 1000;

const authenticationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  store: new PostgresRateLimitStore("auth"),
  passOnStoreError: true,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    success: false,
    error: {
      code: "AUTH_RATE_LIMITED",
      message: "Too many authentication attempts. Try again later.",
    },
  },
});

function requestObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(400, "INVALID_BODY", "A JSON request body is required");
  }
  return value as Record<string, unknown>;
}

function requiredString(
  body: Record<string, unknown>,
  key: string
): string {
  const value = body[key];
  if (typeof value !== "string") {
    throw new HttpError(400, "INVALID_FIELD", `${key} must be a string`);
  }
  return value;
}

function setSessionCookie(res: Response, token: string, expiresAt: Date): void {
  res.cookie(sessionCookieName, token, {
    httpOnly: true,
    secure: env.isProduction,
    sameSite: env.isProduction ? "none" : "lax",
    path: sessionCookiePath,
    expires: expiresAt,
  });
}

function clearSessionCookie(res: Response): void {
  res.clearCookie(sessionCookieName, {
    httpOnly: true,
    secure: env.isProduction,
    sameSite: env.isProduction ? "none" : "lax",
    path: sessionCookiePath,
  });
}

function validateOrigin(req: Request): void {
  assertTrustedOrigin(req);
}

router.post(
  "/register",
  authenticationLimiter,
  async (req, res, next) => {
    try {
      validateOrigin(req);
      const body = requestObject(req.body);
      const email = requiredString(body, "email");
      const password = requiredString(body, "password");
      const displayName =
        body.displayName === undefined
          ? undefined
          : requiredString(body, "displayName");
      const session = await registerUser(email, password, displayName);
      setSessionCookie(res, session.token, session.expiresAt);
      res.status(201).json({ success: true, user: session.user });
    } catch (error) {
      next(error);
    }
  }
);

router.post(
  "/login",
  authenticationLimiter,
  async (req, res, next) => {
    try {
      validateOrigin(req);
      const body = requestObject(req.body);
      const session = await loginUser(
        requiredString(body, "email"),
        requiredString(body, "password")
      );
      setSessionCookie(res, session.token, session.expiresAt);
      res.json({ success: true, user: session.user });
    } catch (error) {
      next(error);
    }
  }
);

router.post("/forgot-password", authenticationLimiter, async (req, res, next) => {
  try {
    validateOrigin(req);
    const body = requestObject(req.body);
    const email = requiredString(body, "email");
    try {
      await requestPasswordReset(email);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      logger.error("password_reset_email_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    res.json({
      success: true,
      message: "If an account exists for that email, a reset link has been sent.",
    });
  } catch (error) {
    next(error);
  }
});

router.post("/reset-password", authenticationLimiter, async (req, res, next) => {
  try {
    validateOrigin(req);
    const body = requestObject(req.body);
    await resetPassword(requiredString(body, "token"), requiredString(body, "password"));
    clearSessionCookie(res);
    res.json({ success: true });
  } catch (error) {
    next(error);
  }
});

router.post("/refresh", authenticationLimiter, async (req, res, next) => {
  try {
    validateOrigin(req);
    const token = readSessionToken(req);
    if (!token) {
      clearSessionCookie(res);
      res.status(401).json({
        success: false,
        error: {
          code: "INVALID_SESSION",
          message: "Session is invalid or expired",
        },
      });
      return;
    }

    const session = await rotateSession(token);
    setSessionCookie(res, session.token, session.expiresAt);
    res.json({ success: true, user: session.user });
  } catch (error) {
    next(error);
  }
});

router.post("/logout", authenticationLimiter, async (req, res, next) => {
  try {
    validateOrigin(req);
    const token = readSessionToken(req);
    if (token) await revokeSession(token);
    clearSessionCookie(res);
    res.json({ success: true });
  } catch (error) {
    next(error);
  }
});

router.get("/me", authenticate, (req, res) => {
  res.json({ success: true, user: req.authUser });
});

export default router;
