import type { Request, Response, NextFunction } from "express";
import { ZodError } from "zod";
import { MulterError } from "multer";
import type { ApiResponse } from "../types";
import { HttpError } from "../libs/httpError";

/** Maps the error messages thrown by helpers/services to HTTP status codes. */
export function statusForError(msg: string): number {
  if (msg === "Unauthorized") return 401;
  if (msg === "Forbidden" || msg.startsWith("Forbidden")) return 403;
  if (msg === "UserNotFound" || msg.startsWith("User not found") || msg === "Not found") return 404;
  return 400;
}

/**
 * Global error handler. Thanks to `express-async-errors` (imported in app.ts),
 * errors thrown inside async route handlers also end up here instead of
 * becoming unhandled promise rejections that crash the process.
 */
export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (res.headersSent) return;

  if (err instanceof HttpError) {
    res.status(err.status).json({ success: false, error: err.message } satisfies ApiResponse);
    return;
  }

  if (err instanceof MulterError) {
    const tooBig = err.code === "LIMIT_FILE_SIZE";
    res.status(tooBig ? 413 : 400).json({
      success: false,
      error: tooBig ? "File is too large" : "Invalid upload",
    } satisfies ApiResponse);
    return;
  }

  if (err instanceof ZodError) {
    const body: ApiResponse = {
      success: false,
      error: "Validation error",
      message: err.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join("; "),
    };
    res.status(400).json(body);
    return;
  }

  // Postgres: invalid input syntax (e.g. a malformed UUID in a URL param)
  const pgCode = (err as { code?: string } | null)?.code;
  if (pgCode === "23503") {
    res.status(400).json({ success: false, error: "Referenced item does not exist" } satisfies ApiResponse);
    return;
  }
  if (pgCode === "22P02") {
    res.status(400).json({ success: false, error: "Invalid id" } satisfies ApiResponse);
    return;
  }

  if (err instanceof Error) {
    const status = statusForError(err.message);
    if (status !== 400 || err.message === "Unauthorized") {
      res.status(status).json({ success: false, error: err.message } satisfies ApiResponse);
      return;
    }
  }

  const message = err instanceof Error ? err.message : "Unknown error";
  console.error("[ErrorHandler]", err);

  res.status(500).json({
    success: false,
    error: process.env.NODE_ENV === "production" ? "Internal server error" : message,
  } satisfies ApiResponse);
}
