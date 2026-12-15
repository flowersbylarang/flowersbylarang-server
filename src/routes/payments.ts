import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Router } from "express";
import { DateTime } from "luxon";
import mongoose from "mongoose";
import { z } from "zod";
import { Resend } from "resend";
import { env } from "../config/env.js";
import { makeReference, hashSecret } from "../lib/reference.js";
import { AddOn, CustomBouquetRequest, DeliveryArea, DeliveryState, Order, PaymentAttempt, PaymentWebhookEvent, Product, Promotion, StoreSettings } from "../models/index.js";
import { asyncHandler } from "../middleware/asyncHandler.js";
import { HttpError } from "../middleware/errorHandler.js";
import { notifyAdmins } from "../services/notifications.js";

export const paymentRouter = Router();

const phoneSchema = z.string().trim().regex(/^\+?[0-9]{7,15}$/);
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const requiresCarDeliveryForSize = (name: string) => ["large", "xl", "extra large"].includes(name.trim().toLowerCase());
const checkoutSchema = z.object({
  customer: z.object({ name: z.string().trim().min(2).max(120), email: z.string().email().max(254), phone: phoneSchema }).strict(),
  items: z.array(z.object({ productId: z.string().min(1), sizeId: z.string().min(1), addOnIds: z.array(z.string()).max(10).default([]), quantity: z.number().int().min(1).max(20) }).strict()).min(1).max(30),
  fulfillment: z.enum(["delivery", "pickup"]),
  deliveryAreaId: z.string().optional(),
  address: z.string().trim().max(500).optional(),
  preferredDate: dateSchema,
  customerNote: z.string().trim().max(300).optional().default(""),
}).strict();

function configuredForPayments() {
  if (!env.PAYSTACK_SECRET_KEY) throw new HttpError(503, "PAYMENTS_UNAVAILABLE", "Online payments are not configured yet.");
}

function koboToNaira(amountKobo: number) {
  return amountKobo / 100;
}

async function priceLine(item: z.infer<typeof checkoutSchema>["items"][number]) {
  const product = await Product.findOne({ _id: item.productId, status: "published" });
  if (!product) throw new HttpError(400, "PRODUCT_UNAVAILABLE", "A selected bouquet is no longer available.");
  const size = product.sizes.id(item.sizeId);
  if (!size || !size.inStock) throw new HttpError(400, "SIZE_UNAVAILABLE", `${product.name} is not available in the selected size.`);

  const uniqueAddOnIds = [...new Set(item.addOnIds)];
  if (uniqueAddOnIds.some((id) => !product.addOnIds.some((productAddOnId: { toString: () => string }) => productAddOnId.toString() === id))) {
    throw new HttpError(400, "ADD_ON_UNAVAILABLE", "A selected extra is not available for this bouquet.");
  }
  const addOns = uniqueAddOnIds.length ? await AddOn.find({ _id: { $in: uniqueAddOnIds }, active: true }) : [];
  if (addOns.length !== uniqueAddOnIds.length) throw new HttpError(400, "ADD_ON_UNAVAILABLE", "A selected extra is no longer available.");
  const addOnTotal = addOns.reduce((sum, addOn) => sum + addOn.priceKobo, 0);
  const requiresCarDelivery = requiresCarDeliveryForSize(size.name) || addOns.some((addOn) => Boolean(addOn.requiresCarDelivery));
  const baseSubtotal = (size.priceKobo + addOnTotal) * item.quantity;
  const now = new Date();
  const promotions = await Promotion.find({ productId: product._id, active: true, startsAt: { $lte: now }, endsAt: { $gte: now } });
  const discountPerUnit = promotions.reduce((best, promotion) => {
    const amount = promotion.type === "percentage"
      ? Math.round(size.priceKobo * promotion.amount / 100)
      : promotion.amount;
    return Math.max(best, Math.min(size.priceKobo, amount));
  }, 0);
  const promotion = discountPerUnit ? promotions
    .map((candidate) => ({ candidate, discount: Math.min(size.priceKobo, candidate.type === "percentage" ? Math.round(size.priceKobo * candidate.amount / 100) : candidate.amount) }))
    .sort((a, b) => b.discount - a.discount)[0]?.candidate : undefined;
  const lineDiscountKobo = discountPerUnit * item.quantity;
  return {
    subtotalKobo: baseSubtotal,
    discountKobo: lineDiscountKobo,
    snapshot: {
      productId: product._id,
      productName: product.name,
      productSlug: product.slug,
      sizeName: size.name,
      quantity: item.quantity,
      unitPriceKobo: size.priceKobo,
      addOns: addOns.map((addOn) => ({ addOnId: addOn._id, name: addOn.name, unitPriceKobo: addOn.priceKobo, requiresCarDelivery: Boolean(addOn.requiresCarDelivery) })),
      ...(promotion ? { promotion: { promotionId: promotion._id, name: promotion.name, discountKobo: discountPerUnit } } : {}),
      lineSubtotalKobo: baseSubtotal,
      lineDiscountKobo,
    },
    requiresCarDelivery,
  };
}

async function initializePaystack(input: { email: string; amountKobo: number; reference: string; callbackUrl: string }) {
  const result = await fetch("https://api.paystack.co/transaction/initialize", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.PAYSTACK_SECRET_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      email: input.email,
      amount: input.amountKobo,
      currency: "NGN",
      reference: input.reference,
      callback_url: input.callbackUrl,
      channels: ["card", "bank_transfer"],
      metadata: { order_reference: input.reference },
    }),
  });
  const payload = await result.json() as { status?: boolean; message?: string; data?: { authorization_url?: string; reference?: string } };
  if (!result.ok || !payload.status || !payload.data?.authorization_url) {
    throw new HttpError(502, "PAYSTACK_INITIALIZATION_FAILED", payload.message ?? "Paystack could not start checkout.");
  }
  return payload.data;
}

paymentRouter.post("/orders", asyncHandler(async (request, response) => {
  configuredForPayments();
  const parsed = checkoutSchema.safeParse(request.body);
  if (!parsed.success) throw new HttpError(400, "INVALID_CHECKOUT", "Check the order details and try again.", parsed.error.flatten());
  const today = DateTime.now().setZone("Africa/Lagos").toISODate()!;
  if (parsed.data.preferredDate < today) throw new HttpError(400, "DATE_IN_PAST", "Choose today or a future date.");

  const settings = await StoreSettings.findOne({ key: "store" });
  const priced = await Promise.all(parsed.data.items.map(priceLine));
  const requiresCarDelivery = parsed.data.fulfillment === "delivery" && priced.some((item) => item.requiresCarDelivery);
  let deliverySnapshot: Record<string, unknown> = { feeKobo: 0 };
  let deliveryFeeKobo = 0;
  let estimatedFeeMinKobo: number | undefined;
  let estimatedFeeMaxKobo: number | undefined;
  if (parsed.data.fulfillment === "delivery") {
    if (!parsed.data.deliveryAreaId || !parsed.data.address) throw new HttpError(400, "DELIVERY_DETAILS_REQUIRED", "Choose a delivery area and enter an address.");
    const area = await DeliveryArea.findOne({ _id: parsed.data.deliveryAreaId, deliverable: true });
    if (!area) throw new HttpError(400, "AREA_UNAVAILABLE", "Delivery is not available in the selected area.");
    if (requiresCarDelivery) {
      const stateRange = await DeliveryState.findOne({ stateOrTerritory: area.stateOrTerritory || area.city });
      estimatedFeeMinKobo = area.carDeliveryRangeIsOverride ? area.carDeliveryFeeMinKobo : stateRange?.carDeliveryFeeMinKobo;
      estimatedFeeMaxKobo = area.carDeliveryRangeIsOverride ? area.carDeliveryFeeMaxKobo : stateRange?.carDeliveryFeeMaxKobo;
    } else {
      deliveryFeeKobo = area.feeKobo;
    }
    deliverySnapshot = {
      city: area.stateOrTerritory,
      areaId: area._id,
      areaName: area.name,
      address: parsed.data.address,
      feeKobo: deliveryFeeKobo,
      requiresCarDelivery,
      ...(estimatedFeeMinKobo == null ? {} : { estimatedFeeMinKobo }),
      ...(estimatedFeeMaxKobo == null ? {} : { estimatedFeeMaxKobo }),
    };
  } else {
    if (!settings?.address) throw new HttpError(503, "PICKUP_UNAVAILABLE", "Shop pickup details are not configured yet.");
    deliverySnapshot = { pickupAddress: settings.address, feeKobo: 0 };
  }

  const itemsSubtotalKobo = priced.reduce((sum, item) => sum + item.subtotalKobo, 0);
  const discountKobo = priced.reduce((sum, item) => sum + item.discountKobo, 0);
  const totalKobo = itemsSubtotalKobo - discountKobo + deliveryFeeKobo;
  if (totalKobo < 5000) throw new HttpError(400, "ORDER_BELOW_MINIMUM", "Paystack checkout requires a minimum order amount of ₦50.");

  const accessToken = randomBytes(32).toString("base64url");
  const reference = makeReference("FL");
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const order = await Order.create({
    reference,
    accessTokenHash: hashSecret(accessToken),
    source: "catalog",
    customer: { ...parsed.data.customer, email: parsed.data.customer.email.toLowerCase() },
    fulfillment: parsed.data.fulfillment,
    delivery: deliverySnapshot,
    preferredDate: parsed.data.preferredDate,
    customerNote: parsed.data.customerNote,
    items: priced.map((item) => item.snapshot),
    amounts: { currency: "NGN", itemsSubtotalKobo, discountKobo, deliveryFeeKobo, totalKobo },
    paymentStatus: "pending",
    fulfillmentStatus: "new",
    expiresAt,
  });
  const attempt = await PaymentAttempt.create({ orderId: order._id, providerReference: reference, amountKobo: totalKobo, expiresAt });

  try {
    const callbackUrl = new URL("/payment/verify", env.FRONTEND_BASE_URL);
    callbackUrl.searchParams.set("ref", reference);
    const checkout = await initializePaystack({ email: order.customer.email, amountKobo: totalKobo, reference, callbackUrl: callbackUrl.toString() });
    attempt.authorizationUrl = checkout.authorization_url;
    attempt.status = "pending";
    await attempt.save();
    response.status(201).json({ data: {
      reference,
      accessToken,
      authorizationUrl: checkout.authorization_url,
      expiresAt,
      amount: { itemsSubtotal: koboToNaira(itemsSubtotalKobo), discount: koboToNaira(discountKobo), deliveryFee: koboToNaira(deliveryFeeKobo), total: koboToNaira(totalKobo) },
    } });
  } catch (error) {
    attempt.status = "failed";
    await attempt.save();
    order.paymentStatus = "failed";
    await order.save();
    throw error;
  }
}));

paymentRouter.get("/custom-quotes/:token", asyncHandler(async (request, response) => {
  const tokenHash = hashSecret(String(request.params.token));
  const customRequest = await CustomBouquetRequest.findOne({ "quote.tokenHash": tokenHash, "quote.expiresAt": { $gt: new Date() }, status: "quoted" }).select("reference customer requestedFlowers notes fulfillment delivery preferredDate quote");
  if (!customRequest) throw new HttpError(404, "QUOTE_UNAVAILABLE", "This quote has expired or is no longer available.");
  let deliveryFeeKobo = customRequest.quote.deliveryFeeKobo ?? 0;
  if (customRequest.fulfillment === "delivery") {
    const area = await DeliveryArea.findOne({ _id: customRequest.delivery?.areaId, deliverable: true });
    if (!area) throw new HttpError(409, "AREA_UNAVAILABLE", "Delivery is no longer available for this area.");
    if (customRequest.quote.deliveryFeeKobo == null) deliveryFeeKobo = area.feeKobo;
  }
  response.json({ data: { reference: customRequest.reference, requestedFlowers: customRequest.requestedFlowers, notes: customRequest.notes, fulfillment: customRequest.fulfillment, delivery: customRequest.delivery, preferredDate: customRequest.preferredDate, bouquetAmountKobo: customRequest.quote.bouquetAmountKobo, deliveryFeeKobo, totalKobo: customRequest.quote.bouquetAmountKobo + deliveryFeeKobo, expiresAt: customRequest.quote.expiresAt } });
}));

paymentRouter.post("/custom-quotes/:token/accept", asyncHandler(async (request, response) => {
  configuredForPayments();
  const tokenHash = hashSecret(String(request.params.token));
  const customRequest = await CustomBouquetRequest.findOne({ "quote.tokenHash": tokenHash, "quote.expiresAt": { $gt: new Date() }, status: "quoted" });
  if (!customRequest) throw new HttpError(404, "QUOTE_UNAVAILABLE", "This quote has expired or is no longer available.");
  let deliverySnapshot: Record<string, unknown>;
  let deliveryFeeKobo = customRequest.quote.deliveryFeeKobo ?? 0;
  if (customRequest.fulfillment === "delivery") {
    const area = await DeliveryArea.findOne({ _id: customRequest.delivery?.areaId, deliverable: true });
    if (!area) throw new HttpError(409, "AREA_UNAVAILABLE", "Delivery is no longer available for this area.");
    if (customRequest.quote.deliveryFeeKobo == null) deliveryFeeKobo = area.feeKobo;
    deliverySnapshot = { city: area.stateOrTerritory, areaId: area._id, areaName: area.name, address: customRequest.delivery.address, feeKobo: deliveryFeeKobo };
  } else {
    const settings = await StoreSettings.findOne({ key: "store" });
    if (!settings?.address) throw new HttpError(503, "PICKUP_UNAVAILABLE", "Shop pickup details are not configured yet.");
    deliverySnapshot = { pickupAddress: settings.address, feeKobo: 0 };
  }
  const amountKobo = customRequest.quote.bouquetAmountKobo + deliveryFeeKobo;
  const reference = makeReference("FL");
  const accessToken = randomBytes(32).toString("base64url");
  const order = await Order.create({
    reference, accessTokenHash: hashSecret(accessToken), source: "custom_quote", customRequestId: customRequest._id,
    customer: customRequest.customer, fulfillment: customRequest.fulfillment, delivery: deliverySnapshot,
    preferredDate: customRequest.preferredDate, customerNote: customRequest.notes,
    items: [{ productName: "Custom bouquet", quantity: 1, unitPriceKobo: customRequest.quote.bouquetAmountKobo, lineSubtotalKobo: customRequest.quote.bouquetAmountKobo, lineDiscountKobo: 0 }],
    amounts: { currency: "NGN", itemsSubtotalKobo: customRequest.quote.bouquetAmountKobo, discountKobo: 0, deliveryFeeKobo, totalKobo: amountKobo },
    paymentStatus: "pending", fulfillmentStatus: "new", expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
  });
  const attempt = await PaymentAttempt.create({ orderId: order._id, providerReference: reference, amountKobo, expiresAt: order.expiresAt });
  try {
    const callbackUrl = new URL("/payment/verify", env.FRONTEND_BASE_URL);
    callbackUrl.searchParams.set("ref", reference);
    const checkout = await initializePaystack({ email: order.customer.email, amountKobo, reference, callbackUrl: callbackUrl.toString() });
    attempt.authorizationUrl = checkout.authorization_url;
    attempt.status = "pending";
    await attempt.save();
    customRequest.status = "accepted";
    await customRequest.save();
    response.status(201).json({ data: { reference, accessToken, authorizationUrl: checkout.authorization_url } });
  } catch (error) {
    attempt.status = "failed";
    await attempt.save();
    await order.deleteOne();
    throw error;
  }
}));

async function fetchVerifiedTransaction(reference: string) {
  if (!env.PAYSTACK_SECRET_KEY) throw new HttpError(503, "PAYMENTS_UNAVAILABLE", "Online payments are not configured yet.");
  const result = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
    headers: { Authorization: `Bearer ${env.PAYSTACK_SECRET_KEY}` },
  });
  const payload = await result.json() as { status?: boolean; data?: { status?: string; reference?: string; amount?: number; requested_amount?: number; currency?: string; fees?: number; channel?: string }; message?: string };
  if (!result.ok || !payload.status || !payload.data) throw new HttpError(502, "PAYSTACK_VERIFY_FAILED", payload.message ?? "Unable to verify payment with Paystack.");
  return payload.data;
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[character]!);
}

function formatNaira(kobo: number) {
  return new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN", maximumFractionDigits: 0 }).format(kobo / 100);
}

function buildPaymentNotificationEmail(order: any, attempt: any) {
  const safe = (value: unknown) => escapeHtml(String(value ?? ""));
  const itemLines = order.items.map((item: any) => {
    const details = [item.sizeName, ...(item.addOns ?? []).map((addOn: any) => `Add-on: ${addOn.name}`)].filter(Boolean).join(" · ");
    const lineTotal = item.lineSubtotalKobo - item.lineDiscountKobo;
    return {
      html: `<tr><td style="padding:12px 0;border-bottom:1px solid #e7ece8"><strong>${safe(item.quantity)} × ${safe(item.productName)}</strong>${details ? `<br><span style="color:#687772;font-size:12px">${safe(details)}</span>` : ""}</td><td align="right" style="padding:12px 0;border-bottom:1px solid #e7ece8;white-space:nowrap">${formatNaira(lineTotal)}</td></tr>`,
      text: `${item.quantity} × ${item.productName}${details ? ` (${details})` : ""} — ${formatNaira(lineTotal)}`,
    };
  });
  const isPickup = order.fulfillment === "pickup";
  const fulfillmentDetails = isPickup
    ? order.delivery?.pickupAddress || "Pickup"
    : [order.delivery?.city, order.delivery?.areaName, order.delivery?.address].filter(Boolean).join(" · ");
  const paidAt = order.paidAt
    ? new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Lagos" }).format(order.paidAt)
    : "Confirmed";
  const method = attempt.method === "bank_transfer" ? "Bank transfer" : attempt.method === "card" ? "Card" : attempt.providerChannel || "Paystack";
  const orderTotal = formatNaira(order.amounts.totalKobo);
  const customerPaid = formatNaira(attempt.customerPaidKobo ?? order.amounts.totalKobo);
  const carDeliveryRequired = Boolean(order.delivery?.requiresCarDelivery);
  const carDeliveryEstimate = order.delivery?.estimatedFeeMinKobo != null && order.delivery?.estimatedFeeMaxKobo != null
    ? `${formatNaira(order.delivery.estimatedFeeMinKobo)}–${formatNaira(order.delivery.estimatedFeeMaxKobo)}`
    : "Not configured";
  const deliveryChargeLabel = isPickup ? "Pickup" : carDeliveryRequired ? "Car delivery (paid later)" : "Delivery";
  const deliveryChargeAmount = carDeliveryRequired ? "Not collected online" : formatNaira(order.amounts.deliveryFeeKobo);
  const carDeliveryText = carDeliveryRequired
    ? `CAR DELIVERY REQUIRED — ${carDeliveryEstimate} estimate, not included in payment. Contact the customer via WhatsApp to confirm the exact fee.`
    : "";
  const carDeliveryHtml = carDeliveryRequired
    ? `<p style="margin:16px 0 0;padding:12px;background:#fff4e8;border-radius:8px;color:#8c5a1d;font-size:13px;line-height:1.6"><strong>Car rider required.</strong> Estimated fee ${safe(carDeliveryEstimate)} is not included in the online payment. Contact the customer via WhatsApp to confirm the exact amount.</p>`
    : "";
  const fee = attempt.gatewayFeeKobo == null ? "" : `<tr><td style="padding:6px 0;color:#687772">Paystack processing fee</td><td align="right" style="padding:6px 0">${formatNaira(attempt.gatewayFeeKobo)}</td></tr>`;
  const feeText = attempt.gatewayFeeKobo == null ? "" : `Paystack processing fee: ${formatNaira(attempt.gatewayFeeKobo)}\n`;
  const customerNote = order.customerNote?.trim();
  const html = `<!doctype html><html><body style="margin:0;background:#f5f6f3;font-family:Arial,Helvetica,sans-serif;color:#173b39"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:28px 12px;background:#f5f6f3"><tr><td align="center"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:640px;background:#fff;border:1px solid #e3e9e4;border-radius:16px;overflow:hidden"><tr><td style="padding:24px 28px;background:#07555a;color:#fff"><p style="margin:0 0 8px;font-size:11px;font-weight:bold;letter-spacing:1.4px;text-transform:uppercase;color:#d5e7df">Payment confirmed · ${safe(paidAt)}</p><h1 style="margin:0;font-family:Georgia,serif;font-size:27px;font-weight:normal">New paid order</h1><p style="margin:8px 0 0;font-size:14px;color:#e5efea">Reference <strong>${safe(order.reference)}</strong></p></td></tr><tr><td style="padding:24px 28px"><h2 style="margin:0 0 12px;font-size:16px">Order items</h2><table role="presentation" width="100%" cellspacing="0" cellpadding="0">${itemLines.map((line: { html: string }) => line.html).join("")}</table><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-top:14px"><tr><td style="padding:6px 0;color:#687772">Items subtotal</td><td align="right" style="padding:6px 0">${formatNaira(order.amounts.itemsSubtotalKobo)}</td></tr><tr><td style="padding:6px 0;color:#687772">Discount</td><td align="right" style="padding:6px 0">−${formatNaira(order.amounts.discountKobo)}</td></tr><tr><td style="padding:6px 0;color:#687772">${deliveryChargeLabel}</td><td align="right" style="padding:6px 0">${deliveryChargeAmount}</td></tr><tr><td style="padding:10px 0;border-top:1px solid #dfe6e1;font-weight:bold">Order total</td><td align="right" style="padding:10px 0;border-top:1px solid #dfe6e1;font-weight:bold">${orderTotal}</td></tr><tr><td style="padding:6px 0;color:#687772">Customer paid via ${safe(method)}</td><td align="right" style="padding:6px 0">${customerPaid}</td></tr>${fee}</table><h2 style="margin:24px 0 10px;font-size:16px">Customer</h2><p style="margin:0;color:#42564f;font-size:14px;line-height:1.8"><strong>${safe(order.customer.name)}</strong><br><a href="mailto:${encodeURIComponent(order.customer.email)}" style="color:#07555a">${safe(order.customer.email)}</a><br><a href="tel:${encodeURIComponent(order.customer.phone)}" style="color:#07555a">${safe(order.customer.phone)}</a></p><h2 style="margin:24px 0 10px;font-size:16px">${isPickup ? "Pickup" : "Delivery"}</h2><p style="margin:0;color:#42564f;font-size:14px;line-height:1.8">${safe(fulfillmentDetails || (isPickup ? "Pickup address not recorded" : "Delivery address not recorded"))}<br>Preferred date: <strong>${safe(order.preferredDate)}</strong></p>${carDeliveryHtml}${customerNote ? `<h2 style="margin:24px 0 8px;font-size:16px">Customer note</h2><p style="margin:0;color:#42564f;font-size:14px;line-height:1.7">${safe(customerNote)}</p>` : ""}<p style="margin:24px 0 0;padding-top:16px;border-top:1px solid #e7ece8;color:#687772;font-size:12px;line-height:1.6">This payment was confirmed by Paystack. The order is now ready for the team to process.</p></td></tr></table></td></tr></table></body></html>`;
  const text = [
    `PAYMENT CONFIRMED — ${order.reference}`,
    `Paid at: ${paidAt}`,
    "",
    "ORDER ITEMS",
    ...itemLines.map((line: { text: string }) => line.text),
    "",
    `Items subtotal: ${formatNaira(order.amounts.itemsSubtotalKobo)}`,
    `Discount: ${formatNaira(order.amounts.discountKobo)}`,
    `${deliveryChargeLabel}: ${deliveryChargeAmount}`,
    carDeliveryText,
    `Order total: ${orderTotal}`,
    `Customer paid via ${method}: ${customerPaid}`,
    feeText.trim(),
    "",
    "CUSTOMER",
    order.customer.name,
    order.customer.email,
    order.customer.phone,
    "",
    isPickup ? "PICKUP" : "DELIVERY",
    fulfillmentDetails || (isPickup ? "Pickup address not recorded" : "Delivery address not recorded"),
    `Preferred date: ${order.preferredDate}`,
    ...(customerNote ? ["", `Customer note: ${customerNote}`] : []),
  ].filter(Boolean).join("\n");
  return { html, text };
}

async function sendOrderConfirmationEmail(order: any) {
  if (order.trackingEmailSentAt || !env.RESEND_API_KEY || !env.RESEND_FROM_EMAIL) return false;
  const trackingToken = randomBytes(32).toString("base64url");
  const claimed = await Order.findOneAndUpdate(
    { _id: order._id, trackingEmailSentAt: { $exists: false }, trackingTokenHash: { $exists: false } },
    { $set: { trackingTokenHash: hashSecret(trackingToken) } },
    { new: true },
  );
  if (!claimed) return false;

  const trackingUrl = new URL("/order-tracking", env.FRONTEND_BASE_URL);
  trackingUrl.searchParams.set("ref", order.reference);
  trackingUrl.searchParams.set("token", trackingToken);
  const settings = await StoreSettings.findOne({ key: "store" }).select("phone email");
  const phone = settings?.phone || "+2348106976410";
  const email = settings?.email;
  const whatsappUrl = `https://wa.me/${phone.replace(/\D/g, "")}`;
  const logoUrl = new URL("/flowers-by-lara-logo.png", env.FRONTEND_BASE_URL).toString();
  const firstName = escapeHtml(order.customer.name.split(/\s+/)[0] || "there");
  const ref = escapeHtml(order.reference);
  const status = order.fulfillment === "pickup" ? "Preparing your order" : "Preparing your flowers";
  const resend = new Resend(env.RESEND_API_KEY);
  try {
    const result = await resend.emails.send({
      from: env.RESEND_FROM_EMAIL,
      to: [order.customer.email],
      subject: `Your Flowers by Lara order ${order.reference} is confirmed`,
      html: `<!doctype html><html><body style="margin:0;background:#f7f6f3;font-family:Arial,Helvetica,sans-serif;color:#173b39"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f7f6f3;padding:32px 12px"><tr><td align="center"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background:#fff;border:1px solid #e4e9e4;border-radius:18px;overflow:hidden"><tr><td align="center" style="padding:28px 24px 18px"><img src="${logoUrl}" width="190" alt="Flowers by Lara" style="display:block;width:190px;max-width:75%;height:auto;border:0"></td></tr><tr><td style="padding:12px 32px 34px"><p style="margin:0 0 10px;color:#07555a;font-size:12px;font-weight:bold;letter-spacing:1.5px;text-transform:uppercase">Payment received</p><h1 style="margin:0 0 16px;color:#173b39;font-family:Georgia,serif;font-size:30px;font-weight:normal;line-height:1.2">Thank you, ${firstName}.</h1><p style="margin:0 0 20px;color:#53635d;font-size:15px;line-height:1.7">Your order is confirmed. ${status}; our team will coordinate your exact fulfillment time with you.</p><div style="margin:22px 0;padding:16px;background:#f5f8f4;border-radius:12px"><p style="margin:0 0 6px;color:#687772;font-size:12px">ORDER REFERENCE</p><p style="margin:0;color:#173b39;font-size:18px;font-weight:bold;letter-spacing:.5px">${ref}</p></div><table role="presentation" cellspacing="0" cellpadding="0" style="margin:26px 0"><tr><td bgcolor="#07555a" style="border-radius:10px"><a href="${trackingUrl.toString()}" style="display:inline-block;padding:14px 22px;color:#fff;text-decoration:none;font-size:14px;font-weight:bold">Track your order</a></td></tr></table><p style="margin:0 0 18px;color:#53635d;font-size:14px;line-height:1.7">You can also visit our order tracking page and enter your reference with the email address used at checkout.</p><div style="height:1px;background:#e4e9e4;margin:24px 0"></div><p style="margin:0 0 12px;color:#173b39;font-size:14px;font-weight:bold">Need a hand?</p><p style="margin:0;color:#53635d;font-size:13px;line-height:1.9"><a href="${whatsappUrl}" style="color:#07555a">WhatsApp support</a>${email ? ` &nbsp;·&nbsp; <a href="mailto:${encodeURIComponent(email)}" style="color:#07555a">Email us</a>` : ""}<br><a href="https://www.instagram.com/flowersbylarang/" style="color:#07555a">Instagram</a></p></td></tr><tr><td align="center" style="padding:18px 24px;background:#f8faf7;color:#7a8982;font-size:11px;line-height:1.6">Flowers by Lara · Thoughtful flowers, arranged with care.</td></tr></table></td></tr></table></body></html>`,
    });
    if (result.error) throw new Error(result.error.message);
    await Order.updateOne({ _id: order._id }, { $set: { trackingEmailSentAt: new Date() } });
    order.trackingEmailSentAt = new Date();
    return true;
  } catch (error) {
    await Order.updateOne({ _id: order._id, trackingEmailSentAt: { $exists: false } }, { $unset: { trackingTokenHash: 1 } });
    console.error("Order confirmation email failed", error);
    return false;
  }
}

function orderTrackingDto(order: any) {
  return {
    reference: order.reference,
    customer: { name: order.customer.name },
    fulfillment: order.fulfillment,
    delivery: order.delivery,
    preferredDate: order.preferredDate,
    customerNote: order.customerNote,
    items: order.items,
    amounts: order.amounts,
    paymentStatus: order.paymentStatus,
    fulfillmentStatus: order.fulfillmentStatus,
    trackingEmailSent: Boolean(order.trackingEmailSentAt),
    updatedAt: order.updatedAt,
  };
}

async function settleVerifiedPayment(reference: string) {
  const transaction = await fetchVerifiedTransaction(reference);
  if (transaction.status !== "success" || transaction.reference !== reference || transaction.currency !== "NGN") {
    return { paid: false, transaction };
  }
  const attempt = await PaymentAttempt.findOne({ providerReference: reference });
  if (!attempt) throw new HttpError(404, "PAYMENT_NOT_FOUND", "The payment reference was not found.");
  // Paystack may add its processing fee to the amount charged to the customer.
  // requested_amount is the original amount our server initialized; amount is
  // the final customer-paid amount and can therefore be higher.
  const requestedAmount = transaction.requested_amount ?? transaction.amount;
  if (typeof transaction.amount !== "number" || requestedAmount !== attempt.amountKobo || transaction.amount < attempt.amountKobo) {
    throw new HttpError(409, "PAYMENT_AMOUNT_MISMATCH", "The verified order amount does not match the amount initialized for Paystack.");
  }
  const order = await Order.findById(attempt.orderId);
  if (!order) throw new HttpError(404, "ORDER_NOT_FOUND", "The order for this payment was not found.");
  if (attempt.status !== "succeeded") {
    attempt.status = "succeeded";
    attempt.method = transaction.channel === "bank_transfer" ? "bank_transfer" : transaction.channel === "card" ? "card" : undefined;
    attempt.providerChannel = transaction.channel;
    attempt.customerPaidKobo = transaction.amount;
    attempt.gatewayFeeKobo = transaction.fees;
    attempt.verifiedAt = new Date();
    if (order.expiresAt && order.expiresAt.getTime() < Date.now()) {
      attempt.reconciliationStatus = "needed";
      order.reconciliationStatus = "needed";
    }
    await attempt.save();
    order.paymentStatus = "paid";
    order.paidAt = new Date();
    await order.save();
    if (order.customRequestId) await CustomBouquetRequest.updateOne({ _id: order.customRequestId }, { $set: { status: "paid" } });
    const paymentEmail = buildPaymentNotificationEmail(order, attempt);
    await notifyAdmins({
      type: "payment_succeeded",
      entityType: "order",
      entityId: order.id,
      title: `Payment received for order ${order.reference}`,
      message: `${order.customer.name}'s order has been paid through Paystack.`,
      emailHtml: paymentEmail.html,
      emailText: paymentEmail.text,
    });
  }
  if (order.paymentStatus === "paid" && !order.trackingEmailSentAt) await sendOrderConfirmationEmail(order);
  return { paid: true, transaction, order, attempt };
}

paymentRouter.get("/orders/:reference/verify", asyncHandler(async (request, response) => {
  const token = request.get("x-order-access-token") ?? "";
  const order = await Order.findOne({ reference: request.params.reference }).select("+accessTokenHash");
  if (!order || !token || hashSecret(token) !== order.accessTokenHash) throw new HttpError(404, "ORDER_NOT_FOUND", "The order could not be found.");
  if (order.paymentStatus === "paid") {
    if (!order.trackingEmailSentAt) await sendOrderConfirmationEmail(order);
    response.json({ data: { reference: order.reference, paymentStatus: order.paymentStatus, fulfillmentStatus: order.fulfillmentStatus, amountKobo: order.amounts.totalKobo } });
    return;
  }
  await settleVerifiedPayment(String(request.params.reference));
  const updated = await Order.findById(order._id).select("reference paymentStatus fulfillmentStatus amounts");
  response.json({ data: { reference: updated?.reference, paymentStatus: updated?.paymentStatus, fulfillmentStatus: updated?.fulfillmentStatus, amountKobo: updated?.amounts.totalKobo } });
}));

paymentRouter.get("/orders/:reference", asyncHandler(async (request, response) => {
  const token = request.get("x-order-access-token") ?? "";
  const order = await Order.findOne({ reference: String(request.params.reference) }).select("+accessTokenHash +trackingTokenHash");
  const tokenHash = token ? hashSecret(token) : "";
  const authorized = order && tokenHash && (tokenHash === order.accessTokenHash || tokenHash === order.trackingTokenHash);
  if (!order || !authorized) throw new HttpError(404, "ORDER_NOT_FOUND", "The order could not be found.");
  response.json({ data: orderTrackingDto(order) });
}));

paymentRouter.post("/orders/track", asyncHandler(async (request, response) => {
  const parsed = z.object({ reference: z.string().trim().min(4).max(40), email: z.string().trim().email().max(254) }).strict().safeParse(request.body);
  if (!parsed.success) throw new HttpError(400, "INVALID_TRACKING_DETAILS", "Enter the order reference and checkout email.");
  const order = await Order.findOne({ reference: parsed.data.reference, "customer.email": parsed.data.email.toLowerCase() });
  if (!order) throw new HttpError(404, "ORDER_NOT_FOUND", "We couldn’t find an order with that reference and email. Check the details and try again.");
  response.json({ data: orderTrackingDto(order) });
}));

export async function handlePaystackWebhook(rawBody: Buffer, signature: string | undefined) {
  const webhookSecret = env.PAYSTACK_WEBHOOK_SECRET || env.PAYSTACK_SECRET_KEY;
  if (!webhookSecret || !signature) throw new HttpError(401, "INVALID_WEBHOOK_SIGNATURE", "The webhook signature is invalid.");
  const expected = createHmac("sha512", webhookSecret).update(rawBody).digest("hex");
  const expectedBuffer = Buffer.from(expected, "hex");
  const suppliedBuffer = Buffer.from(signature, "hex");
  if (expectedBuffer.length !== suppliedBuffer.length || !timingSafeEqual(expectedBuffer, suppliedBuffer)) {
    throw new HttpError(401, "INVALID_WEBHOOK_SIGNATURE", "The webhook signature is invalid.");
  }
  const payload = JSON.parse(rawBody.toString("utf8")) as { event?: string; data?: { reference?: string } };
  const event = payload.event ?? "unknown";
  const reference = payload.data?.reference;
  if (!reference) return;
  const providerEventKey = `${event}:${reference}`;
  let eventRecord: any;
  try {
    eventRecord = await PaymentWebhookEvent.create({ providerEventKey, eventType: event, providerReference: reference });
  } catch (error) {
    if (!(error instanceof mongoose.mongo.MongoServerError && error.code === 11000)) throw error;
    eventRecord = await PaymentWebhookEvent.findOne({ providerEventKey });
    if (!eventRecord || ["processed", "ignored"].includes(eventRecord.processingStatus)) return;
    eventRecord.processingStatus = "received";
  }
  try {
    if (event === "charge.success") await settleVerifiedPayment(reference);
    else eventRecord.processingStatus = "ignored";
    if (eventRecord.processingStatus !== "ignored") eventRecord.processingStatus = "processed";
    eventRecord.processedAt = new Date();
    await eventRecord.save();
  } catch (error) {
    eventRecord.processingStatus = "failed";
    eventRecord.failureSummary = error instanceof Error ? error.message.slice(0, 500) : "Unknown error";
    await eventRecord.save();
    throw error;
  }
}

