import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  MONGODB_URI: z.string().min(1),
  SESSION_SECRET: z.string().min(32),
  ALLOWED_ORIGINS: z
    .string()
    .default("http://localhost:5173,http://localhost:5174"),
  FRONTEND_BASE_URL: z.string().url().default("http://localhost:5173"),
  ADMIN_CLIENT_URL: z.string().url().default("http://localhost:5174"),
  ADMIN_BOOTSTRAP_EMAIL: z.string().email().optional().or(z.literal("")),
  ADMIN_BOOTSTRAP_PASSWORD: z.string().min(12).optional().or(z.literal("")),
  PAYSTACK_SECRET_KEY: z.string().optional().or(z.literal("")),
  PAYSTACK_WEBHOOK_SECRET: z.string().optional().or(z.literal("")),
  RESEND_API_KEY: z.string().optional().or(z.literal("")),
  RESEND_FROM_EMAIL: z.string().optional().or(z.literal("")),
  CLOUDINARY_CLOUD_NAME: z.string().optional().or(z.literal("")),
  CLOUDINARY_API_KEY: z.string().optional().or(z.literal("")),
  CLOUDINARY_API_SECRET: z.string().optional().or(z.literal("")),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  const issues = parsed.error.issues
    .map(({ path, message }) => `${path.join(".")}: ${message}`)
    .join("; ");
  throw new Error(`Invalid server environment: ${issues}`);
}

export const env = {
  ...parsed.data,
  allowedOrigins: parsed.data.ALLOWED_ORIGINS.split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
  isProduction: parsed.data.NODE_ENV === "production",
};
