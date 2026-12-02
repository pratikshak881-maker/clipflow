import type { Request, RequestHandler } from "express";
import { env } from "../config/env.js";
import { HttpError } from "./errorHandler.js";
import { getUserForSession } from "../services/authService.js";

export function readSessionToken(req: Request): string | undefined {
  const authorization = req.get("authorization");
  if (authorization?.startsWith("Bearer ")) {
    return authorization.slice("Bearer ".length).trim() || undefined;
  }

  const cookieHeader = req.get("cookie");
  if (!cookieHeader) return undefined;

  for (const cookie of cookieHeader.split(";")) {
    const separator = cookie.indexOf("=");
    if (separator < 0) continue;

    const name = cookie.slice(0, separator).trim();
    if (name !== "clipflow_session") continue;

    try {
      return decodeURIComponent(cookie.slice(separator + 1).trim());
    } catch {
      return undefined;
    }
  }

  return undefined;
}

export function assertTrustedOrigin(req: Request): void {
  const origin = req.get("origin");
  if (!origin) return;
  if (!env.isProduction && env.corsOrigins.length === 0) return;

  const sameOrigin = `${req.protocol}://${req.get("host")}`;
  if (origin !== sameOrigin && !env.corsOrigins.includes(origin)) {
    throw new HttpError(403, "UNTRUSTED_ORIGIN", "Request origin is not allowed");
  }
}

export const authenticate: RequestHandler = async (req, _res, next) => {
  try {
    const token = readSessionToken(req);
    if (!token) {
      throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
    }

    if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
      assertTrustedOrigin(req);
    }

    const user = await getUserForSession(token);
    if (!user) {
      throw new HttpError(401, "INVALID_SESSION", "Session is invalid or expired");
    }

    req.authUser = user;
    next();
  } catch (error) {
    next(error);
  }
};
