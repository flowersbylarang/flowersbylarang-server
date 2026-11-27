import { Router } from "express";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { AdminUser } from "../models/index.js";
import { asyncHandler } from "../middleware/asyncHandler.js";
import { HttpError } from "../middleware/errorHandler.js";
import { requireAdmin } from "../middleware/requireAdmin.js";
import { hashSecret } from "../lib/reference.js";

export const authRouter = Router();

const loginSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(1).max(200),
}).strict();

authRouter.post("/login", asyncHandler(async (request, response) => {
  const parsed = loginSchema.safeParse(request.body);
  if (!parsed.success) throw new HttpError(400, "INVALID_LOGIN", "Enter a valid email and password.");
  const email = parsed.data.email.trim().toLowerCase();
  const admin = await AdminUser.findOne({ email, status: "active" }).select("+passwordHash");
  const valid = admin?.passwordHash && await bcrypt.compare(parsed.data.password, admin.passwordHash);
  if (!valid || !admin) throw new HttpError(401, "INVALID_CREDENTIALS", "Email or password is incorrect.");

  await new Promise<void>((resolve, reject) => {
    request.session.regenerate((error) => error ? reject(error) : resolve());
  });
  request.session.adminUserId = admin.id;
  await admin.updateOne({ lastLoginAt: new Date() });
  await new Promise<void>((resolve, reject) => {
    request.session.save((error) => error ? reject(error) : resolve());
  });
  response.json({ data: { id: admin.id, name: admin.name, email: admin.email } });
}));

authRouter.get("/me", requireAdmin, asyncHandler(async (request, response) => {
  const admin = await AdminUser.findById(request.session.adminUserId).select("name email status");
  if (!admin || admin.status !== "active") throw new HttpError(401, "SESSION_INVALID", "Sign in to continue.");
  response.json({ data: { id: admin.id, name: admin.name, email: admin.email } });
}));

authRouter.post("/logout", (request, response, next) => {
  request.session.destroy((error) => {
    if (error) return next(error);
    response.clearCookie("fbl.sid");
    response.status(204).end();
  });
});

authRouter.post("/setup", asyncHandler(async (request, response) => {
  const parsed = z.object({ token: z.string().min(20), password: z.string().min(12).max(200) }).safeParse(request.body);
  if (!parsed.success) throw new HttpError(400, "INVALID_SETUP", "Use a valid invitation link and a password of at least 12 characters.");
  const admin = await AdminUser.findOne({ status: "invited", inviteTokenHash: hashSecret(parsed.data.token), inviteExpiresAt: { $gt: new Date() } }).select("+inviteTokenHash");
  if (!admin) throw new HttpError(400, "INVITATION_EXPIRED", "This invitation link is invalid or expired.");
  admin.passwordHash = await bcrypt.hash(parsed.data.password, 12);
  admin.status = "active";
  admin.inviteTokenHash = undefined;
  admin.inviteExpiresAt = undefined;
  await admin.save();
  await new Promise<void>((resolve, reject) => {
    request.session.regenerate((error) => error ? reject(error) : resolve());
  });
  request.session.adminUserId = admin.id;
  await new Promise<void>((resolve, reject) => {
    request.session.save((error) => error ? reject(error) : resolve());
  });
  response.status(201).json({ data: { id: admin.id, name: admin.name, email: admin.email } });
}));
