import type { RequestHandler } from "express";
import { HttpError } from "./errorHandler.js";

export const requireAdmin: RequestHandler = (request, _response, next) => {
  if (!request.session?.adminUserId) {
    next(new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue."));
    return;
  }
  next();
};
