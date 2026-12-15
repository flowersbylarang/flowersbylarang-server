import cors from "cors";
import express from "express";
import session from "express-session";
import MongoStore from "connect-mongo";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import mongoose from "mongoose";
import { env } from "./config/env.js";
import { asyncHandler } from "./middleware/asyncHandler.js";
import { errorHandler, HttpError, notFoundHandler } from "./middleware/errorHandler.js";
import { originGuard } from "./middleware/originGuard.js";
import { authRouter } from "./routes/auth.js";
import { adminRouter } from "./routes/admin.js";
import { intakeRouter } from "./routes/intake.js";
import { paymentRouter, handlePaystackWebhook } from "./routes/payments.js";
import { publicRouter } from "./routes/public.js";

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", env.isProduction ? 1 : false);

app.use(helmet());
app.use(cors({
  origin(origin, callback) {
    if (!origin || env.allowedOrigins.includes(origin)) callback(null, true);
    else callback(new HttpError(403, "ORIGIN_NOT_ALLOWED", "This request origin is not allowed."));
  },
  credentials: true,
}));
app.use(originGuard);

app.post("/api/payments/paystack/webhook", express.raw({ type: "application/json", limit: "256kb" }), asyncHandler(async (request, response) => {
  await handlePaystackWebhook(Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0), request.get("x-paystack-signature"));
  response.status(200).json({ received: true });
}));

app.use(express.json({ limit: "1mb" }));
app.use(session({
  name: "fbl.sid",
  secret: env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  store: MongoStore.create({ mongoUrl: env.MONGODB_URI, collectionName: "sessions", ttl: 8 * 60 * 60 }),
  cookie: {
    httpOnly: true,
    secure: env.isProduction,
    sameSite: env.isProduction ? "none" : "lax",
    maxAge: 8 * 60 * 60 * 1000,
  },
}));

const submitLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 15, standardHeaders: "draft-8", legacyHeaders: false });
const paymentLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 8, standardHeaders: "draft-8", legacyHeaders: false });
const orderReadLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 120, standardHeaders: "draft-8", legacyHeaders: false });

app.get("/health", (_request, response) => {
  const connected = mongoose.connection.readyState === 1;
  response.status(connected ? 200 : 503).json({ status: connected ? "ok" : "unavailable", database: connected ? "connected" : "disconnected" });
});
app.use("/api/auth", authRouter);
app.use("/api", publicRouter);
app.use("/api/admin", adminRouter);
app.use("/api/custom-requests", submitLimiter);
app.use("/api/enquiries", submitLimiter);
app.use("/api/reviews", submitLimiter);
app.use("/api/custom-quotes", paymentLimiter);
app.use("/api", intakeRouter);
app.use("/api/orders", (request, response, next) => {
  if (request.method === "GET") return orderReadLimiter(request, response, next);
  return paymentLimiter(request, response, next);
});
app.use("/api", paymentRouter);

app.use(notFoundHandler);
app.use(errorHandler);

export default app;
