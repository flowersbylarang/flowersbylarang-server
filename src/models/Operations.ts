import mongoose, { type Model } from "mongoose";

const requestContactSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  email: { type: String, required: true, lowercase: true, trim: true, maxlength: 254 },
  phone: { type: String, required: true, trim: true, maxlength: 20 },
}, { _id: false });

const historySchema = new mongoose.Schema({
  from: { type: String },
  to: { type: String, required: true },
  actorId: { type: mongoose.Schema.Types.ObjectId, ref: "AdminUser" },
  at: { type: Date, default: Date.now },
  note: { type: String, maxlength: 500 },
}, { _id: false });

const customBouquetRequestSchema = new mongoose.Schema({
  reference: { type: String, required: true, unique: true, index: true },
  customer: { type: requestContactSchema, required: true },
  requestedFlowers: { type: [{ type: String, trim: true, maxlength: 100 }], required: true, validate: (flowers: string[]) => flowers.length > 0 },
  notes: { type: String, maxlength: 1000, default: "" },
  fulfillment: { type: String, enum: ["delivery", "pickup"], required: true },
  delivery: {
    city: { type: String },
    areaId: { type: mongoose.Schema.Types.ObjectId, ref: "DeliveryArea" },
    areaName: { type: String },
    address: { type: String, maxlength: 500 },
  },
  preferredDate: { type: String, required: true },
  startingPriceKoboAtSubmission: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
  status: { type: String, enum: ["new", "reviewing", "quoted", "accepted", "paid", "closed", "expired"], default: "new", index: true },
  quote: {
    bouquetAmountKobo: { type: Number, min: 1, validate: Number.isSafeInteger },
    deliveryFeeKobo: { type: Number, min: 0, default: 0, validate: Number.isSafeInteger },
    version: { type: Number, min: 1 },
    issuedAt: { type: Date },
    expiresAt: { type: Date },
    tokenHash: { type: String, select: false },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "AdminUser" },
  },
  orderId: { type: mongoose.Schema.Types.ObjectId, ref: "Order", unique: true, sparse: true },
  statusHistory: { type: [historySchema], default: [] },
}, { timestamps: true });

const enquirySchema = new mongoose.Schema({
  reference: { type: String, required: true, unique: true, index: true },
  name: { type: String, required: true, trim: true, maxlength: 120 },
  email: { type: String, required: true, lowercase: true, trim: true, maxlength: 254 },
  phone: { type: String, trim: true, maxlength: 20 },
  topic: { type: String, enum: ["existing_order", "custom_bouquet", "delivery_or_pickup", "other"], required: true },
  message: { type: String, required: true, trim: true, maxlength: 2000 },
  status: { type: String, enum: ["new", "replied", "closed"], default: "new", index: true },
}, { timestamps: true });

const reviewSchema = new mongoose.Schema({
  authorName: { type: String, required: true, trim: true, maxlength: 120 },
  email: { type: String, lowercase: true, trim: true, maxlength: 254 },
  productId: { type: mongoose.Schema.Types.ObjectId, ref: "Product" },
  productNameSnapshot: { type: String, trim: true, maxlength: 140 },
  rating: { type: Number, required: true, min: 1, max: 5, validate: Number.isSafeInteger },
  text: { type: String, required: true, trim: true, maxlength: 1000 },
  source: { type: String, enum: ["customer_submission", "admin_testimonial"], required: true },
  status: { type: String, enum: ["pending", "published", "declined"], default: "pending", index: true },
  submittedAt: { type: Date, default: Date.now },
  moderatedAt: { type: Date },
  moderatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "AdminUser" },
}, { timestamps: true });

const promotionSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  type: { type: String, enum: ["percentage", "fixed"], required: true },
  amount: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
  productId: { type: mongoose.Schema.Types.ObjectId, ref: "Product", required: true, index: true },
  startsAt: { type: Date, required: true },
  endsAt: { type: Date, required: true },
  active: { type: Boolean, default: true, index: true },
}, { timestamps: true });
promotionSchema.index({ active: 1, startsAt: 1, endsAt: 1 });

const announcementSchema = new mongoose.Schema({
  message: { type: String, required: true, trim: true, maxlength: 160 },
  active: { type: Boolean, default: true, index: true },
  position: { type: Number, default: 0 },
}, { timestamps: true });

const faqSchema = new mongoose.Schema({
  question: { type: String, required: true, trim: true, maxlength: 300 },
  answer: { type: String, required: true, trim: true, maxlength: 2000 },
  position: { type: Number, default: 0 },
}, { _id: true });

const storeSettingsSchema = new mongoose.Schema({
  key: { type: String, default: "store", unique: true },
  phone: { type: String, default: "", trim: true },
  email: { type: String, default: "", lowercase: true, trim: true },
  address: { type: String, default: "", trim: true },
  instagram: { type: String, default: "", trim: true },
  hours: {
    timeZone: { type: String, default: "Africa/Lagos" },
    openDays: { type: [Number], default: [1, 2, 3, 4, 5, 6] },
    openTime: { type: String, default: "09:00" },
    closeTime: { type: String, default: "19:00" },
  },
  customStartingPriceKobo: { type: Number, min: 0, validate: Number.isSafeInteger },
  faqs: { type: [faqSchema], default: [] },
  policies: { type: String, default: "", maxlength: 10000 },
}, { timestamps: true });

const adminNotificationSchema = new mongoose.Schema({
  type: { type: String, required: true, index: true },
  entityType: { type: String, required: true },
  entityId: { type: mongoose.Schema.Types.ObjectId, required: true },
  title: { type: String, required: true, maxlength: 160 },
  message: { type: String, required: true, maxlength: 1000 },
  channels: [{
    channel: { type: String, enum: ["dashboard", "email"], required: true },
    status: { type: String, enum: ["pending", "sent", "failed"], default: "pending" },
    sentAt: { type: Date },
    errorCode: { type: String, maxlength: 100 },
  }],
  readAt: { type: Date },
}, { timestamps: true });

export const CustomBouquetRequest = (mongoose.models.CustomBouquetRequest ?? mongoose.model("CustomBouquetRequest", customBouquetRequestSchema)) as unknown as Model<any>;
export const Enquiry = (mongoose.models.Enquiry ?? mongoose.model("Enquiry", enquirySchema)) as unknown as Model<any>;
export const Review = (mongoose.models.Review ?? mongoose.model("Review", reviewSchema)) as unknown as Model<any>;
export const Promotion = (mongoose.models.Promotion ?? mongoose.model("Promotion", promotionSchema)) as unknown as Model<any>;
export const Announcement = (mongoose.models.Announcement ?? mongoose.model("Announcement", announcementSchema)) as unknown as Model<any>;
export const StoreSettings = (mongoose.models.StoreSettings ?? mongoose.model("StoreSettings", storeSettingsSchema)) as unknown as Model<any>;
export const AdminNotification = (mongoose.models.AdminNotification ?? mongoose.model("AdminNotification", adminNotificationSchema)) as unknown as Model<any>;
