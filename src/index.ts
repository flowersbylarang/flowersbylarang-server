import bcrypt from "bcryptjs";
import app from "./app.js";
import { env } from "./config/env.js";
import { connectDatabase } from "./db.js";
import { AdminUser, Order, PaymentAttempt } from "./models/index.js";

async function bootstrapAdmin() {
  const email = env.ADMIN_BOOTSTRAP_EMAIL;
  const password = env.ADMIN_BOOTSTRAP_PASSWORD;
  if ((!email && password) || (email && !password)) {
    throw new Error("Set both ADMIN_BOOTSTRAP_EMAIL and ADMIN_BOOTSTRAP_PASSWORD to bootstrap the first staff user.");
  }
  if (!email || !password) return;
  const count = await AdminUser.countDocuments();
  if (count > 0) return;
  const passwordHash = await bcrypt.hash(password, 12);
  await AdminUser.create({ name: "Store administrator", email: email.toLowerCase(), passwordHash, status: "active" });
  console.info("Initial admin account created from bootstrap environment settings.");
}

async function expireUnpaidOrders() {
  const now = new Date();
  const expiredOrders = await Order.find({ paymentStatus: "pending", expiresAt: { $lte: now } }).select("_id");
  if (!expiredOrders.length) return;
  const ids = expiredOrders.map((order) => order._id);
  await Promise.all([
    Order.updateMany({ _id: { $in: ids }, paymentStatus: "pending" }, { $set: { paymentStatus: "expired" } }),
    PaymentAttempt.updateMany({ orderId: { $in: ids }, status: { $in: ["initialized", "pending"] } }, { $set: { status: "expired" } }),
  ]);
}

async function start() {
  await connectDatabase();
  await bootstrapAdmin();
  const server = app.listen(env.PORT, () => console.info(`Flowers by Lara API listening on port ${env.PORT}`));
  const expiryTimer = setInterval(() => {
    void expireUnpaidOrders().catch((error) => console.error("Order expiry job failed", error));
  }, 60_000);
  expiryTimer.unref();

  const shutdown = () => {
    clearInterval(expiryTimer);
    server.close(() => process.exit(0));
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

start().catch((error) => {
  console.error("Could not start Flowers by Lara API", error);
  process.exitCode = 1;
});
