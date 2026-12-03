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

function bodyParserError(error: unknown): HttpError | undefined {
  const type = (error as { type?: unknown } | null)?.type;
  if (type === "entity.too.large") {
    return new HttpError(413, "PAYLOAD_TOO_LARGE", "Request body is too large");
  }
  if (type === "entity.parse.failed") {
    return new HttpError(400, "INVALID_JSON", "Request body is not valid JSON");
  }
  return undefined;
}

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

  const parserError = bodyParserError(error);
  const resolved = error instanceof HttpError ? error : parserError;
  const statusCode = resolved ? resolved.statusCode : 500;
  const code = resolved ? resolved.code : "INTERNAL_ERROR";
  const message = resolved ? resolved.message : "An unexpected error occurred";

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
