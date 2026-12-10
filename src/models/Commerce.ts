import mongoose, { type Model } from "mongoose";

const contactSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  email: { type: String, required: true, lowercase: true, trim: true, maxlength: 254 },
  phone: { type: String, required: true, trim: true, maxlength: 20 },
}, { _id: false });

const addOnSnapshotSchema = new mongoose.Schema({
  addOnId: { type: mongoose.Schema.Types.ObjectId, ref: "AddOn", default: null },
  name: { type: String, required: true },
  unitPriceKobo: { type: Number, required: true, min: 0 },
  requiresCarDelivery: { type: Boolean, default: false },
}, { _id: false });

const orderItemSchema = new mongoose.Schema({
  productId: { type: mongoose.Schema.Types.ObjectId, ref: "Product", default: null },
  productName: { type: String, required: true, trim: true },
  productSlug: { type: String, default: null },
  sizeName: { type: String, default: null },
  quantity: { type: Number, required: true, min: 1, max: 50, validate: Number.isSafeInteger },
  unitPriceKobo: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
  addOns: { type: [addOnSnapshotSchema], default: [] },
  promotion: {
    promotionId: { type: mongoose.Schema.Types.ObjectId, ref: "Promotion" },
    name: { type: String },
    discountKobo: { type: Number, min: 0, default: 0 },
  },
  lineSubtotalKobo: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
  lineDiscountKobo: { type: Number, required: true, min: 0, default: 0, validate: Number.isSafeInteger },
}, { _id: false });

const deliverySnapshotSchema = new mongoose.Schema({
  city: { type: String },
  areaId: { type: mongoose.Schema.Types.ObjectId, ref: "DeliveryArea" },
  areaName: { type: String },
  address: { type: String },
  feeKobo: { type: Number, min: 0, default: 0 },
  requiresCarDelivery: { type: Boolean, default: false },
  estimatedFeeMinKobo: { type: Number, min: 0 },
  estimatedFeeMaxKobo: { type: Number, min: 0 },
  pickupAddress: { type: String },
}, { _id: false });

const historySchema = new mongoose.Schema({
  from: { type: String },
  to: { type: String, required: true },
  actorId: { type: mongoose.Schema.Types.ObjectId, ref: "AdminUser" },
  at: { type: Date, default: Date.now },
  note: { type: String, maxlength: 500 },
}, { _id: false });

const orderSchema = new mongoose.Schema({
  reference: { type: String, required: true, unique: true, index: true },
  accessTokenHash: { type: String, required: true, select: false },
  trackingTokenHash: { type: String, select: false },
  trackingEmailSentAt: { type: Date },
  source: { type: String, enum: ["catalog", "custom_quote"], required: true },
  customRequestId: { type: mongoose.Schema.Types.ObjectId, ref: "CustomBouquetRequest", unique: true, sparse: true },
  customer: { type: contactSchema, required: true },
  fulfillment: { type: String, enum: ["delivery", "pickup"], required: true },
  delivery: { type: deliverySnapshotSchema, required: true },
  preferredDate: { type: String, required: true },
  customerNote: { type: String, maxlength: 300, default: "" },
  items: { type: [orderItemSchema], required: true, validate: (items: unknown[]) => items.length > 0 },
  amounts: {
    currency: { type: String, enum: ["NGN"], default: "NGN" },
    itemsSubtotalKobo: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
    discountKobo: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
    deliveryFeeKobo: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
    totalKobo: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
  },
  paymentStatus: { type: String, enum: ["pending", "paid", "failed", "expired"], default: "pending", index: true },
  reconciliationStatus: { type: String, enum: ["not_required", "needed", "reviewed"], default: "not_required" },
  fulfillmentStatus: { type: String, enum: ["new", "preparing", "ready_for_pickup", "out_for_delivery", "completed"], default: "new", index: true },
  paidAt: { type: Date },
  expiresAt: { type: Date, index: true },
  statusHistory: { type: [historySchema], default: [] },
}, { timestamps: true });
orderSchema.index({ createdAt: -1 });
orderSchema.index({ preferredDate: 1, fulfillmentStatus: 1 });

const paymentAttemptSchema = new mongoose.Schema({
  orderId: { type: mongoose.Schema.Types.ObjectId, ref: "Order", required: true, index: true },
  provider: { type: String, enum: ["paystack"], default: "paystack" },
  method: { type: String, enum: ["card", "bank_transfer"] },
  providerReference: { type: String, required: true, unique: true, index: true },
  status: { type: String, enum: ["initialized", "pending", "succeeded", "failed", "expired"], default: "initialized", index: true },
  amountKobo: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
  customerPaidKobo: { type: Number, min: 0, validate: Number.isSafeInteger },
  gatewayFeeKobo: { type: Number, min: 0, validate: Number.isSafeInteger },
  reconciliationStatus: { type: String, enum: ["not_required", "needed", "reviewed"], default: "not_required" },
  authorizationUrl: { type: String },
  providerChannel: { type: String },
  providerData: { type: mongoose.Schema.Types.Mixed, default: {} },
  expiresAt: { type: Date, index: true },
  verifiedAt: { type: Date },
}, { timestamps: true });

const paymentWebhookEventSchema = new mongoose.Schema({
  providerEventKey: { type: String, required: true, unique: true },
  eventType: { type: String, required: true },
  providerReference: { type: String, required: true, index: true },
  receivedAt: { type: Date, default: Date.now },
  processedAt: { type: Date },
  processingStatus: { type: String, enum: ["received", "processed", "ignored", "failed"], default: "received" },
  failureSummary: { type: String, maxlength: 500 },
}, { timestamps: true });

export const Order = (mongoose.models.Order ?? mongoose.model("Order", orderSchema)) as unknown as Model<any>;
export const PaymentAttempt = (mongoose.models.PaymentAttempt ?? mongoose.model("PaymentAttempt", paymentAttemptSchema)) as unknown as Model<any>;
export const PaymentWebhookEvent = (mongoose.models.PaymentWebhookEvent ?? mongoose.model("PaymentWebhookEvent", paymentWebhookEventSchema)) as unknown as Model<any>;
