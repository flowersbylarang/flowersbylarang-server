import type { ErrorRequestHandler, RequestHandler } from "express";
import mongoose from "mongoose";

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export const notFoundHandler: RequestHandler = (_request, _response, next) => {
  next(new HttpError(404, "NOT_FOUND", "The requested resource was not found."));
};

export const errorHandler: ErrorRequestHandler = (error: unknown, _request, response, _next) => {
  if (response.headersSent) return;
  if (error instanceof mongoose.Error.ValidationError) {
    response.status(400).json({ error: { code: "VALIDATION_ERROR", message: "The submitted data is invalid." } });
    return;
  }
  if (error instanceof mongoose.Error.CastError) {
    response.status(400).json({ error: { code: "INVALID_ID", message: "The identifier is invalid." } });
    return;
  }
  if (error instanceof HttpError) {
    response.status(error.status).json({
      error: {
        code: error.code,
        message: error.message,
        ...(error.details === undefined ? {} : { details: error.details }),
      },
    });
    return;
  }
  if (error && typeof error === "object" && "code" in error && error.code === 11000) {
    response.status(409).json({ error: { code: "DUPLICATE_VALUE", message: "A record with that value already exists." } });
    return;
  }
  console.error("Unhandled request error", error);
  response.status(500).json({ error: { code: "INTERNAL_ERROR", message: "An unexpected server error occurred." } });
};
