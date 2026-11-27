import type { RequestHandler } from "express";
import { env } from "../config/env.js";
import { HttpError } from "./errorHandler.js";

const unsafeMethods = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export const originGuard: RequestHandler = (request, _response, next) => {
  const origin = request.get("origin");
  if (unsafeMethods.has(request.method) && origin && !env.allowedOrigins.includes(origin)) {
    next(new HttpError(403, "ORIGIN_NOT_ALLOWED", "This request origin is not allowed."));
    return;
  }
  next();
};
