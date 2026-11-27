import mongoose, { type Model } from "mongoose";

const adminUserSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  email: { type: String, required: true, lowercase: true, trim: true, unique: true, index: true },
  passwordHash: { type: String, required: true, select: false },
  status: { type: String, enum: ["invited", "active", "disabled"], default: "active", index: true },
  inviteTokenHash: { type: String, select: false },
  inviteExpiresAt: { type: Date },
  resetTokenHash: { type: String, select: false },
  resetExpiresAt: { type: Date },
  lastLoginAt: { type: Date },
}, { timestamps: true });

export const AdminUser = (mongoose.models.AdminUser ?? mongoose.model("AdminUser", adminUserSchema)) as unknown as Model<any>;
