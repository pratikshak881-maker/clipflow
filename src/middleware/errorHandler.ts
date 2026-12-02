import type {
  ErrorRequestHandler,
  RequestHandler,
} from "express";
import { env } from "../config/env.js";
import { logger } from "../utils/logger.js";

export class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export const notFoundHandler: RequestHandler = (req, res) => {
  res.status(404).json({
    success: false,
    error: {
      code: "NOT_FOUND",
      message: `Route not found: ${req.method} ${req.path}`,
    },
  });
};

export const errorHandler: ErrorRequestHandler = (
  error: unknown,
  req,
  res,
  next
) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  const statusCode = error instanceof HttpError ? error.statusCode : 500;
  const code = error instanceof HttpError ? error.code : "INTERNAL_ERROR";
  const message =
    error instanceof HttpError
      ? error.message
      : "An unexpected error occurred";

  logger.error("http_request_failed", {
    method: req.method,
    path: req.path,
    statusCode,
    code,
    detail:
      !env.isProduction && error instanceof Error
        ? error.stack
        : undefined,
  });

  res.status(statusCode).json({
    success: false,
    error: {
      code,
      message,
    },
  });
};
