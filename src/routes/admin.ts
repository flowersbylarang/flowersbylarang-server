import { randomBytes } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { Resend } from "resend";
import { env } from "../config/env.js";
import { hashSecret, makeReference, makeSecret } from "../lib/reference.js";
import { asyncHandler } from "../middleware/asyncHandler.js";
import { HttpError } from "../middleware/errorHandler.js";
import { requireAdmin } from "../middleware/requireAdmin.js";
import { AddOn, AdminNotification, AdminUser, Announcement, Category, CustomBouquetRequest, DeliveryArea, DeliveryState, Enquiry, Order, PaymentAttempt, Product, Promotion, Review, StoreSettings } from "../models/index.js";
import { PRODUCT_OCCASIONS } from "../models/Catalog.js";

export const adminRouter = Router();
adminRouter.use(requireAdmin);

const toKobo = (amount: number) => Math.round(amount * 100);
const toNaira = (amount: number) => Math.round(amount / 100);
const slugify = (value: string) => value.trim().toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

adminRouter.get("/dashboard", asyncHandler(async (_request, response) => {
  const [orders, requests, enquiries, reviews, products, unreadNotifications] = await Promise.all([
    Order.countDocuments(),
    CustomBouquetRequest.countDocuments({ status: { $nin: ["paid", "closed", "expired"] } }),
    Enquiry.countDocuments({ status: "new" }),
    Review.countDocuments({ status: "pending" }),
    Product.countDocuments({ status: "published" }),
    AdminNotification.countDocuments({ readAt: { $exists: false } }),
  ]);
  response.json({ data: { orders, openCustomRequests: requests, newEnquiries: enquiries, pendingReviews: reviews, publishedProducts: products, unreadNotifications } });
}));

adminRouter.get("/workspace", asyncHandler(async (_request, response) => {
  const [orders, requests, enquiries, reviews, products, categories, addOns, areas, deliveryStates, announcements, promotions, settings, staff] = await Promise.all([
    Order.find().sort({ createdAt: -1 }).limit(200),
    CustomBouquetRequest.find().sort({ createdAt: -1 }).limit(200).select("-quote.tokenHash"),
    Enquiry.find().sort({ createdAt: -1 }).limit(300),
    Review.find().populate("productId", "name slug").sort({ submittedAt: -1 }).limit(300),
    Product.find().populate("categoryId", "name slug").populate("addOnIds", "name priceKobo active").sort({ updatedAt: -1 }),
    Category.find().sort({ name: 1 }),
    AddOn.find().sort({ name: 1 }),
    DeliveryArea.find().sort({ city: 1, name: 1 }),
    DeliveryState.find(),
    Announcement.find().sort({ position: 1, createdAt: -1 }),
    Promotion.find().populate("productId", "name slug").sort({ startsAt: -1 }),
    StoreSettings.findOne({ key: "store" }),
    AdminUser.find().select("name email status").sort({ createdAt: 1 }),
  ]);
  const zoneMap = new Map<string, { id: string; state: string; fee: number | null; carDeliveryFeeMin: number | null; carDeliveryFeeMax: number | null; towns: { id: string; name: string; deliverable: boolean; fee: number; carDeliveryFeeMin: number | null; carDeliveryFeeMax: number | null; carDeliveryRangeIsOverride: boolean }[] }>();
  const deliveryStateMap = new Map(deliveryStates.map((item: any) => [item.stateOrTerritory, item]));
  for (const area of areas) {
    const state = area.stateOrTerritory || area.city;
    const stateRange = deliveryStateMap.get(state) as any;
    const current = zoneMap.get(state) ?? { id: state, state, fee: null, carDeliveryFeeMin: stateRange?.carDeliveryFeeMinKobo == null ? null : toNaira(stateRange.carDeliveryFeeMinKobo), carDeliveryFeeMax: stateRange?.carDeliveryFeeMaxKobo == null ? null : toNaira(stateRange.carDeliveryFeeMaxKobo), towns: [] as { id: string; name: string; deliverable: boolean; fee: number; carDeliveryFeeMin: number | null; carDeliveryFeeMax: number | null; carDeliveryRangeIsOverride: boolean }[] };
    current.towns.push({ id: area.id, name: area.name, deliverable: area.deliverable, fee: toNaira(area.feeKobo), carDeliveryFeeMin: area.carDeliveryRangeIsOverride && area.carDeliveryFeeMinKobo != null ? toNaira(area.carDeliveryFeeMinKobo) : null, carDeliveryFeeMax: area.carDeliveryRangeIsOverride && area.carDeliveryFeeMaxKobo != null ? toNaira(area.carDeliveryFeeMaxKobo) : null, carDeliveryRangeIsOverride: Boolean(area.carDeliveryRangeIsOverride) });
    zoneMap.set(state, current);
  }
  const statusLabels: Record<string, string> = { new: "New", preparing: "Preparing", ready_for_pickup: "Ready for pickup", out_for_delivery: "Out for delivery", completed: "Completed", pending: "Awaiting payment", paid: "Paid", failed: "Payment failed", expired: "Payment failed", reviewing: "Reviewing", quoted: "Quote sent", accepted: "Quote sent", closed: "Closed", replied: "Replied", published: "Published", declined: "Declined" };
  response.json({ data: {
    orders: orders.map((order) => ({ id: order.id, reference: order.reference, name: order.customer.name, phone: order.customer.phone, email: order.customer.email, city: order.delivery.city ?? "", area: order.delivery.areaName ?? "", address: order.delivery.address ?? order.delivery.pickupAddress ?? "", fulfillment: order.fulfillment === "delivery" ? "Delivery" : "Pickup", requiresCarDelivery: Boolean(order.delivery.requiresCarDelivery), estimatedFeeMin: order.delivery.estimatedFeeMinKobo == null ? null : toNaira(order.delivery.estimatedFeeMinKobo), estimatedFeeMax: order.delivery.estimatedFeeMaxKobo == null ? null : toNaira(order.delivery.estimatedFeeMaxKobo), date: order.preferredDate, created: order.createdAt, total: toNaira(order.amounts.totalKobo), payment: order.reconciliationStatus === "needed" ? "Needs review" : statusLabels[order.paymentStatus], status: statusLabels[order.fulfillmentStatus], items: order.items.map((item: any) => `${item.quantity} × ${item.productName}${item.sizeName ? ` · ${item.sizeName}` : ""}${item.addOns?.length ? ` · Add-ons: ${item.addOns.map((addOn: any) => addOn.name).join(", ")}` : ""}`), note: order.customerNote })),
    products: products.map((product) => ({ id: product.id, name: product.name, category: (product.categoryId as any)?.name ?? "", categoryId: (product.categoryId as any)?.id ?? "", price: toNaira(product.sizes[0]?.priceKobo ?? 0), image: product.images[0]?.secureUrl ?? "", images: product.images.map((image: any) => image.secureUrl), imagePublicIds: product.images.map((image: any) => image.cloudinaryPublicId ?? ""), description: product.description, occasions: product.occasions ?? [], status: product.status === "published" ? "Published" : "Draft", sizes: product.sizes.map((size: any) => ({ name: size.name, price: toNaira(size.priceKobo), inStock: size.inStock })), addOnIds: product.addOnIds.map((item: any) => item.id) })),
    requests: requests.map((item) => ({ id: item.id, name: item.customer.name, phone: item.customer.phone, email: item.customer.email, city: item.delivery?.city ?? "", area: item.delivery?.areaName ?? "", date: item.preferredDate, flowers: item.requestedFlowers, notes: item.notes, status: statusLabels[item.status], quote: item.quote?.bouquetAmountKobo ? toNaira(item.quote.bouquetAmountKobo) : 0 })),
    enquiries: enquiries.map((item) => ({ id: item.id, name: item.name, email: item.email, phone: item.phone ?? "", topic: item.topic, message: item.message, created: item.createdAt, status: statusLabels[item.status] })),
    reviews: reviews.map((item) => ({ id: item.id, name: item.authorName, product: (item.productId as any)?.name ?? item.productNameSnapshot ?? "", rating: item.rating, text: item.text, date: item.submittedAt, status: statusLabels[item.status] })),
    zones: [...zoneMap.values()],
    announcements: announcements.map((item) => ({ id: item.id, message: item.message, active: item.active })),
    promotions: promotions.map((item) => ({ id: item.id, name: item.name, type: item.type === "percentage" ? "Percentage" : "Fixed amount", amount: item.type === "percentage" ? item.amount : toNaira(item.amount), starts: item.startsAt, ends: item.endsAt, product: (item.productId as any)?.name ?? "", productId: (item.productId as any)?.id, active: item.active })),
    categories: categories.filter((category) => category.active).map((category) => category.name),
    categoryRecords: categories.map((category) => ({ id: category.id, name: category.name, active: category.active })),
    addons: addOns.map((item) => ({ id: item.id, name: item.name, price: toNaira(item.priceKobo), active: item.active, requiresCarDelivery: Boolean(item.requiresCarDelivery) })),
    settings: settings ? { phone: settings.phone, email: settings.email, address: settings.address, hours: `${settings.hours.openTime}–${settings.hours.closeTime}`, faqs: settings.faqs.map((faq: any) => `${faq.question} — ${faq.answer}`).join("\n"), policies: settings.policies, customStartingPrice: settings.customStartingPriceKobo == null ? null : toNaira(settings.customStartingPriceKobo) } : { phone: "", email: "", address: "", hours: "09:00–19:00", faqs: "", policies: "", customStartingPrice: null },
    staff: staff.map((member) => ({ id: member.id, name: member.name, email: member.email, status: member.status === "active" ? "Active" : member.status === "invited" ? "Invite pending" : "Disabled", initials: member.name.split(/\s+/).map((part: string) => part[0]).join("").slice(0, 2).toUpperCase() })),
  } });
}));

// Lightweight screen resources for admin clients that only need one section.
adminRouter.get("/screen/:resource", asyncHandler(async (request, response) => {
  const resource = String(request.params.resource);
  const routes: Record<string, string> = {
    orders: "/orders", requests: "/custom-requests", enquiries: "/enquiries",
    reviews: "/reviews", products: "/products", categories: "/categories",
    addons: "/add-ons", delivery: "/delivery-areas", announcements: "/announcements",
    promotions: "/promotions", website: "/store-settings", staff: "/staff",
  };
  const path = routes[resource];
  if (!path) throw new HttpError(404, "ADMIN_RESOURCE_NOT_FOUND", "Admin resource not found.");
  response.redirect(307, `/api/admin${path}`);
}));

adminRouter.get("/orders", asyncHandler(async (request, response) => {
  const filter: Record<string, unknown> = {};
  if (request.query.paymentStatus) filter.paymentStatus = request.query.paymentStatus;
  if (request.query.fulfillmentStatus) filter.fulfillmentStatus = request.query.fulfillmentStatus;
  if (request.query.city) filter["delivery.city"] = request.query.city;
  const orders = await Order.find(filter).sort({ createdAt: -1 }).limit(200).select("reference source customer fulfillment delivery preferredDate customerNote items amounts paymentStatus reconciliationStatus fulfillmentStatus createdAt paidAt");
  response.json({ data: orders });
}));

adminRouter.get("/orders/:id", asyncHandler(async (request, response) => {
  const order = await Order.findById(request.params.id);
  if (!order) throw new HttpError(404, "ORDER_NOT_FOUND", "Order not found.");
  response.json({ data: order });
}));

adminRouter.patch("/orders/:id/fulfillment", asyncHandler(async (request, response) => {
  const parsed = z.object({ status: z.enum(["new", "preparing", "ready_for_pickup", "out_for_delivery", "completed"]) }).safeParse(request.body);
  if (!parsed.success) throw new HttpError(400, "INVALID_ORDER_STATUS", "The fulfillment status is invalid.");
  const order = await Order.findById(request.params.id);
  if (!order) throw new HttpError(404, "ORDER_NOT_FOUND", "Order not found.");
  if (order.paymentStatus !== "paid") throw new HttpError(409, "ORDER_NOT_PAID", "Only paid orders can move through fulfillment.");
  if (parsed.data.status === "ready_for_pickup" && order.fulfillment !== "pickup") throw new HttpError(400, "INVALID_FULFILLMENT_STATUS", "This order is for delivery.");
  if (parsed.data.status === "out_for_delivery" && order.fulfillment !== "delivery") throw new HttpError(400, "INVALID_FULFILLMENT_STATUS", "This order is for pickup.");
  const previous = order.fulfillmentStatus;
  if (previous === parsed.data.status) {
    response.json({ data: order });
    return;
  }
  order.fulfillmentStatus = parsed.data.status;
  order.statusHistory.push({ from: previous, to: parsed.data.status, actorId: request.session.adminUserId, at: new Date() });
  await order.save();
  void sendOrderStatusEmail(order, parsed.data.status).catch((error) => console.error("Order status email failed", error));
  response.json({ data: order });
}));

function escapeEmailHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[character]!);
}

async function sendOrderStatusEmail(order: any, status: string) {
  if (!env.RESEND_API_KEY || !env.RESEND_FROM_EMAIL) return;
  const [settings] = await Promise.all([StoreSettings.findOne({ key: "store" }).select("phone email")]);
  const phone = settings?.phone;
  const supportEmail = settings?.email;
  const logoUrl = new URL("/flowers-by-lara-logo.png", env.FRONTEND_BASE_URL).toString();
  const trackingUrl = new URL("/order-tracking", env.FRONTEND_BASE_URL);
  trackingUrl.searchParams.set("ref", order.reference);
  const name = escapeEmailHtml(order.customer.name.split(/\s+/)[0] || "there");
  const reference = escapeEmailHtml(order.reference);
  const labels: Record<string, string> = { new: "Order received", preparing: "Your flowers are being prepared", ready_for_pickup: "Ready for pickup", out_for_delivery: "Out for delivery", completed: "Order completed" };
  const statusLabel = labels[status] ?? "Order updated";
  const support = [phone ? `<a href="https://wa.me/${phone.replace(/\D/g, "")}" style="color:#07555a">WhatsApp support</a>` : "", supportEmail ? `<a href="mailto:${encodeURIComponent(supportEmail)}" style="color:#07555a">Email us</a>` : ""].filter(Boolean).join(" &nbsp;·&nbsp; ");
  const resend = new Resend(env.RESEND_API_KEY);
  const result = await resend.emails.send({
    from: env.RESEND_FROM_EMAIL,
    to: [order.customer.email],
    subject: `${statusLabel} · Order ${order.reference}`,
    html: `<!doctype html><html><body style="margin:0;background:#f7f6f3;font-family:Arial,Helvetica,sans-serif;color:#173b39"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f7f6f3;padding:32px 12px"><tr><td align="center"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background:#fff;border:1px solid #e4e9e4;border-radius:18px;overflow:hidden"><tr><td align="center" style="padding:28px 24px 18px"><img src="${logoUrl}" width="190" alt="Flowers by Lara" style="display:block;width:190px;max-width:75%;height:auto;border:0"></td></tr><tr><td style="padding:12px 32px 34px"><p style="margin:0 0 10px;color:#07555a;font-size:12px;font-weight:bold;letter-spacing:1.5px;text-transform:uppercase">Order update</p><h1 style="margin:0 0 16px;color:#173b39;font-family:Georgia,serif;font-size:30px;font-weight:normal;line-height:1.2">${statusLabel}</h1><p style="margin:0 0 20px;color:#53635d;font-size:15px;line-height:1.7">Hello ${name}, your order status has changed. You can check the latest progress using the tracking link below.</p><div style="margin:22px 0;padding:16px;background:#f5f8f4;border-radius:12px"><p style="margin:0 0 6px;color:#687772;font-size:12px">ORDER REFERENCE</p><p style="margin:0;color:#173b39;font-size:18px;font-weight:bold;letter-spacing:.5px">${reference}</p></div><table role="presentation" cellspacing="0" cellpadding="0" style="margin:26px 0"><tr><td bgcolor="#07555a" style="border-radius:10px"><a href="${trackingUrl.toString()}" style="display:inline-block;padding:14px 22px;color:#fff;text-decoration:none;font-size:14px;font-weight:bold">Track your order</a></td></tr></table>${support ? `<p style="margin:0;color:#53635d;font-size:13px;line-height:1.9">Need help? ${support}</p>` : ""}</td></tr><tr><td align="center" style="padding:18px 24px;background:#f8faf7;color:#7a8982;font-size:11px;line-height:1.6">Flowers by Lara · Thoughtful flowers, arranged with care.</td></tr></table></td></tr></table></body></html>`,
  });
  if (result.error) throw new Error(result.error.message);
}

adminRouter.get("/custom-requests", asyncHandler(async (_request, response) => {
  const requests = await CustomBouquetRequest.find().sort({ createdAt: -1 }).limit(200).select("-quote.tokenHash");
  response.json({ data: requests });
}));

const quoteSchema = z.object({ bouquetAmount: z.number().positive().max(10000000) }).strict();
adminRouter.post("/custom-requests/:id/quote", asyncHandler(async (request, response) => {
  const parsed = quoteSchema.safeParse(request.body);
  if (!parsed.success) throw new HttpError(400, "INVALID_QUOTE", "Enter a valid bouquet quote.");
  const customRequest = await CustomBouquetRequest.findById(request.params.id);
  if (!customRequest) throw new HttpError(404, "CUSTOM_REQUEST_NOT_FOUND", "Custom request not found.");
  if (["paid", "closed", "expired"].includes(customRequest.status)) throw new HttpError(409, "QUOTE_NOT_EDITABLE", "This request can no longer be quoted.");
  const previousUnpaidOrder = await Order.findOne({ customRequestId: customRequest._id, paymentStatus: "pending" });
  if (previousUnpaidOrder) {
    await PaymentAttempt.updateMany({ orderId: previousUnpaidOrder._id, status: { $in: ["initialized", "pending"] } }, { $set: { status: "expired", reconciliationStatus: "needed" } });
    previousUnpaidOrder.customRequestId = undefined;
    previousUnpaidOrder.paymentStatus = "expired";
    previousUnpaidOrder.reconciliationStatus = "needed";
    await previousUnpaidOrder.save();
  }
  const secret = makeSecret();
  const previous = customRequest.status;
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  const version = (customRequest.quote?.version ?? 0) + 1;
  customRequest.quote = {
    bouquetAmountKobo: toKobo(parsed.data.bouquetAmount),
    version,
    issuedAt: new Date(),
    expiresAt,
    tokenHash: secret.hash,
    updatedBy: request.session.adminUserId,
  } as typeof customRequest.quote;
  customRequest.status = "quoted";
  customRequest.statusHistory.push({ from: previous, to: "quoted", actorId: request.session.adminUserId, at: new Date() });
  await customRequest.save();
  const quoteUrl = new URL("/custom-bouquet/quote", env.FRONTEND_BASE_URL);
  quoteUrl.searchParams.set("token", secret.value);
  const deliveryArea = customRequest.fulfillment === "delivery"
    ? await DeliveryArea.findOne({ _id: customRequest.delivery?.areaId, deliverable: true }).select("feeKobo")
    : null;
  const bouquetAmountKobo = customRequest.quote.bouquetAmountKobo;
  const deliveryFeeKobo = deliveryArea?.feeKobo ?? 0;
  const totalKobo = bouquetAmountKobo + deliveryFeeKobo;
  const requestedFlowers = customRequest.requestedFlowers as string[];
  const quoteMessage = [
    `Hello ${customRequest.customer.name}, your Flowers by Lara custom bouquet quote is ready.`,
    `Requested flowers: ${requestedFlowers.join(", ")}`,
    `Bouquet: ${new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN", maximumFractionDigits: 0 }).format(bouquetAmountKobo / 100)}`,
    ...(customRequest.fulfillment === "delivery" ? [`Delivery to ${customRequest.delivery?.areaName ?? customRequest.delivery?.city ?? "your area"}: ${new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN", maximumFractionDigits: 0 }).format(deliveryFeeKobo / 100)}`] : []),
    `Total: ${new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN", maximumFractionDigits: 0 }).format(totalKobo / 100)}`,
    `Preferred date: ${customRequest.preferredDate}`,
  ].join("\n");
  const whatsappPhone = customRequest.customer.phone.replace(/\D/g, "");
  const whatsappUrl = `https://wa.me/${whatsappPhone}?text=${encodeURIComponent(quoteMessage)}`;
  const resend = env.RESEND_API_KEY ? new Resend(env.RESEND_API_KEY) : null;
  let emailSent = false;
  if (resend && env.RESEND_FROM_EMAIL) {
    const escape = escapeEmailHtml;
    const formattedMoney = (amountKobo: number) => new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN", maximumFractionDigits: 0 }).format(amountKobo / 100);
    const flowerRows = requestedFlowers.map((flower) => `<li style="padding:5px 0;color:#42524c">${escape(flower)}</li>`).join("");
    const result = await resend.emails.send({
      from: env.RESEND_FROM_EMAIL,
      to: [customRequest.customer.email],
      subject: "Your Flowers by Lara custom bouquet quote",
      html: `<!doctype html><html><body style="margin:0;background:#f6f7f3;font-family:Arial,Helvetica,sans-serif;color:#173b39"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:32px 12px;background:#f6f7f3"><tr><td align="center"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#fff;border:1px solid #e3e9e2;border-radius:16px"><tr><td style="padding:32px"><p style="margin:0 0 8px;color:#07555a;font-size:12px;font-weight:bold;letter-spacing:1.4px;text-transform:uppercase">Your custom bouquet</p><h1 style="margin:0 0 16px;font-family:Georgia,serif;font-size:28px;font-weight:normal">A quote made for you</h1><p style="color:#53635d;line-height:1.7">Hello ${escape(customRequest.customer.name)}, we’ve prepared your quote based on the flowers you requested.</p><div style="margin:22px 0;padding:18px;background:#f5f8f4;border-radius:12px"><p style="margin:0 0 8px;font-size:12px;font-weight:bold;color:#687772;text-transform:uppercase">Requested flowers</p><ul style="margin:0;padding-left:20px">${flowerRows}</ul>${customRequest.notes ? `<p style="margin:12px 0 0;color:#53635d;line-height:1.6"><strong>Your notes:</strong> ${escape(customRequest.notes)}</p>` : ""}</div><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="font-size:14px"><tr><td style="padding:8px 0;color:#53635d">Bouquet</td><td align="right" style="padding:8px 0;font-weight:bold">${formattedMoney(bouquetAmountKobo)}</td></tr>${customRequest.fulfillment === "delivery" ? `<tr><td style="padding:8px 0;color:#53635d">Delivery · ${escape(customRequest.delivery?.areaName ?? "selected area")}</td><td align="right" style="padding:8px 0;font-weight:bold">${formattedMoney(deliveryFeeKobo)}</td></tr>` : `<tr><td style="padding:8px 0;color:#53635d">Collection</td><td align="right" style="padding:8px 0">Shop pickup</td></tr>`}<tr><td style="padding:12px 0;border-top:1px solid #e3e9e2;font-size:16px;font-weight:bold">Total</td><td align="right" style="padding:12px 0;border-top:1px solid #e3e9e2;font-size:18px;font-weight:bold">${formattedMoney(totalKobo)}</td></tr></table><p style="color:#53635d;line-height:1.7"><strong>Preferred date:</strong> ${escape(customRequest.preferredDate)}<br><strong>Quote valid until:</strong> ${escape(expiresAt.toLocaleDateString("en-NG", { dateStyle: "long", timeZone: "Africa/Lagos" }))}</p><p style="margin:24px 0"><a href="${quoteUrl.toString()}" style="display:inline-block;padding:14px 20px;background:#07555a;border-radius:9px;color:#fff;text-decoration:none;font-weight:bold">Review and accept your quote</a></p><p style="color:#7a8982;font-size:12px;line-height:1.6">Flowers by Lara · Thoughtful flowers, arranged with care.</p></td></tr></table></td></tr></table></body></html>`,
      text: `Hello ${customRequest.customer.name},\n\nYour Flowers by Lara custom bouquet quote is ready.\n\nRequested flowers:\n${requestedFlowers.map((flower) => `• ${flower}`).join("\n")}${customRequest.notes ? `\n\nNotes: ${customRequest.notes}` : ""}\n\nBouquet: ${formattedMoney(bouquetAmountKobo)}${customRequest.fulfillment === "delivery" ? `\nDelivery: ${formattedMoney(deliveryFeeKobo)}` : "\nShop pickup"}\nTotal: ${formattedMoney(totalKobo)}\nPreferred date: ${customRequest.preferredDate}\nValid until: ${expiresAt.toLocaleDateString("en-NG", { dateStyle: "long", timeZone: "Africa/Lagos" })}\n\nReview and accept your quote: ${quoteUrl.toString()}`,
    });
    emailSent = !result.error;
  }
  await AdminNotification.create({
    type: "custom_quote_issued",
    entityType: "custom_request",
    entityId: customRequest._id,
    title: `Quote issued for ${customRequest.reference}`,
    message: `${customRequest.customer.name}'s quote is valid for seven days.`,
    channels: [{ channel: "dashboard", status: "sent", sentAt: new Date() }],
  });
  response.json({ data: { requestId: customRequest.id, quoteVersion: version, expiresAt, emailSent, quoteUrl: emailSent ? undefined : quoteUrl.toString(), whatsappUrl } });
}));

adminRouter.patch("/custom-requests/:id/status", asyncHandler(async (request, response) => {
  const parsed = z.object({ status: z.enum(["new", "reviewing", "closed"]) }).safeParse(request.body);
  if (!parsed.success) throw new HttpError(400, "INVALID_REQUEST_STATUS", "The request status is invalid.");
  const customRequest = await CustomBouquetRequest.findById(request.params.id);
  if (!customRequest) throw new HttpError(404, "CUSTOM_REQUEST_NOT_FOUND", "Custom request not found.");
  if (["paid", "expired"].includes(customRequest.status)) throw new HttpError(409, "REQUEST_CLOSED", "This request cannot be changed.");
  const previous = customRequest.status;
  customRequest.status = parsed.data.status;
  customRequest.statusHistory.push({ from: previous, to: parsed.data.status, actorId: request.session.adminUserId, at: new Date() });
  await customRequest.save();
  response.json({ data: customRequest });
}));

adminRouter.get("/enquiries", asyncHandler(async (_request, response) => {
  const enquiries = await Enquiry.find().sort({ createdAt: -1 }).limit(300);
  response.json({ data: enquiries });
}));
adminRouter.patch("/enquiries/:id/status", asyncHandler(async (request, response) => {
  const parsed = z.object({ status: z.enum(["new", "replied", "closed"]) }).safeParse(request.body);
  if (!parsed.success) throw new HttpError(400, "INVALID_ENQUIRY_STATUS", "The enquiry status is invalid.");
  const enquiry = await Enquiry.findByIdAndUpdate(request.params.id, { $set: { status: parsed.data.status } }, { new: true, runValidators: true });
  if (!enquiry) throw new HttpError(404, "ENQUIRY_NOT_FOUND", "Enquiry not found.");
  response.json({ data: enquiry });
}));

adminRouter.get("/reviews", asyncHandler(async (_request, response) => {
  const reviews = await Review.find().populate("productId", "name slug").sort({ submittedAt: -1 }).limit(300);
  response.json({ data: reviews });
}));
adminRouter.patch("/reviews/:id/moderation", asyncHandler(async (request, response) => {
  const parsed = z.object({ status: z.enum(["published", "declined"]) }).safeParse(request.body);
  if (!parsed.success) throw new HttpError(400, "INVALID_REVIEW_STATUS", "The review status is invalid.");
  const review = await Review.findByIdAndUpdate(request.params.id, {
    $set: { status: parsed.data.status, moderatedAt: new Date(), moderatedBy: request.session.adminUserId },
  }, { new: true, runValidators: true });
  if (!review) throw new HttpError(404, "REVIEW_NOT_FOUND", "Review not found.");
  response.json({ data: review });
}));
adminRouter.post("/reviews/testimonials", asyncHandler(async (request, response) => {
  const parsed = z.object({ authorName: z.string().trim().min(2).max(120), productNameSnapshot: z.string().trim().max(140).optional(), rating: z.number().int().min(1).max(5), text: z.string().trim().min(1).max(1000) }).safeParse(request.body);
  if (!parsed.success) throw new HttpError(400, "INVALID_TESTIMONIAL", "Check the testimonial details.");
  const review = await Review.create({ ...parsed.data, source: "admin_testimonial", status: "published", moderatedAt: new Date(), moderatedBy: request.session.adminUserId });
  response.status(201).json({ data: review });
}));

adminRouter.get("/categories", asyncHandler(async (_request, response) => {
  const categories = await Category.find().sort({ name: 1 });
  response.json({ data: categories });
}));
adminRouter.post("/categories", asyncHandler(async (request, response) => {
  const parsed = z.object({ name: z.string().trim().min(2).max(80) }).safeParse(request.body);
  if (!parsed.success) throw new HttpError(400, "INVALID_CATEGORY", "Enter a category name.");
  const category = await Category.create({ name: parsed.data.name, slug: slugify(parsed.data.name) });
  response.status(201).json({ data: { id: category.id, name: category.name, active: category.active } });
}));
adminRouter.patch("/categories/:id", asyncHandler(async (request, response) => {
  const parsed = z.object({ name: z.string().trim().min(2).max(80).optional(), active: z.boolean().optional() }).strict().safeParse(request.body);
  if (!parsed.success) throw new HttpError(400, "INVALID_CATEGORY", "The category details are invalid.");
  const update = { ...parsed.data, ...(parsed.data.name ? { slug: slugify(parsed.data.name) } : {}) };
  const category = await Category.findByIdAndUpdate(request.params.id, { $set: update }, { new: true, runValidators: true });
  if (!category) throw new HttpError(404, "CATEGORY_NOT_FOUND", "Category not found.");
  response.json({ data: { id: category.id, name: category.name, active: category.active } });
}));
adminRouter.delete("/categories/:id", asyncHandler(async (request, response) => {
  if (await Product.exists({ categoryId: request.params.id })) throw new HttpError(409, "CATEGORY_IN_USE", "Move products to another category before removing this category.");
  const category = await Category.findByIdAndDelete(request.params.id);
  if (!category) throw new HttpError(404, "CATEGORY_NOT_FOUND", "Category not found.");
  response.status(204).end();
}));

const productInputSchema = z.object({
  name: z.string().trim().min(2).max(140),
  categoryId: z.string(),
  occasions: z.array(z.enum(PRODUCT_OCCASIONS)).min(1, "Choose at least one occasion."),
  description: z.string().trim().min(1).max(4000),
  images: z.array(z.object({ secureUrl: z.string().url(), cloudinaryPublicId: z.string().optional(), alt: z.string().trim().min(1).max(250), position: z.number().int().default(0) }).strict()).max(12),
  sizes: z.array(z.object({ name: z.string().trim().min(1).max(40), price: z.number().min(0), inStock: z.boolean(), position: z.number().int().default(0) }).strict()).min(1).max(8),
  addOnIds: z.array(z.string()).max(30).default([]),
  status: z.enum(["draft", "published", "archived"]).default("draft"),
}).strict();

async function saveProduct(input: z.infer<typeof productInputSchema>, id?: string) {
  if (!await Category.exists({ _id: input.categoryId, active: true })) throw new HttpError(400, "CATEGORY_UNAVAILABLE", "Choose an active product category.");
  if (new Set(input.sizes.map((size) => size.name.toLowerCase())).size !== input.sizes.length) throw new HttpError(400, "DUPLICATE_SIZE", "Each product size must have a unique name.");
  if (input.addOnIds.length && await AddOn.countDocuments({ _id: { $in: input.addOnIds }, active: true }) !== new Set(input.addOnIds).size) throw new HttpError(400, "ADD_ON_UNAVAILABLE", "A selected add-on is unavailable.");
  if (input.status === "published" && (input.images.length === 0 || input.sizes.some((size) => !size.price))) throw new HttpError(400, "PRODUCT_NOT_READY", "A published product needs approved photos and prices.");
  const values = {
    name: input.name,
    slug: slugify(input.name),
    categoryId: input.categoryId,
    occasions: input.occasions,
    description: input.description,
    images: input.images,
    sizes: input.sizes.map((size) => ({ name: size.name, priceKobo: toKobo(size.price), inStock: size.inStock, position: size.position })),
    addOnIds: input.addOnIds,
    status: input.status,
    archivedAt: input.status === "archived" ? new Date() : undefined,
  };
  return id
    ? Product.findByIdAndUpdate(id, { $set: values }, { new: true, runValidators: true }).populate("categoryId", "name slug").populate("addOnIds", "name priceKobo active")
    : Product.create(values);
}

adminRouter.get("/products", asyncHandler(async (_request, response) => {
  const products = await Product.find().populate("categoryId", "name slug").populate("addOnIds", "name priceKobo active").sort({ updatedAt: -1 });
  response.json({ data: products });
}));
adminRouter.post("/products", asyncHandler(async (request, response) => {
  const parsed = productInputSchema.safeParse(request.body);
  if (!parsed.success) throw new HttpError(400, "INVALID_PRODUCT", "Check the product details.", parsed.error.flatten());
  const product = await saveProduct(parsed.data);
  response.status(201).json({ data: product });
}));
adminRouter.put("/products/:id", asyncHandler(async (request, response) => {
  const parsed = productInputSchema.safeParse(request.body);
  if (!parsed.success) throw new HttpError(400, "INVALID_PRODUCT", "Check the product details.", parsed.error.flatten());
  const product = await saveProduct(parsed.data, String(request.params.id));
  if (!product) throw new HttpError(404, "PRODUCT_NOT_FOUND", "Product not found.");
  response.json({ data: product });
}));
adminRouter.patch("/products/:id/availability", asyncHandler(async (request, response) => {
  const parsed = z.object({ sizeName: z.string().trim().min(1).max(40), inStock: z.boolean() }).strict().safeParse(request.body);
  if (!parsed.success) throw new HttpError(400, "INVALID_AVAILABILITY", "Choose a valid product size and availability.");
  const product = await Product.findById(request.params.id);
  if (!product) throw new HttpError(404, "PRODUCT_NOT_FOUND", "Product not found.");
  const size = product.sizes.find((item: any) => item.name === parsed.data.sizeName);
  if (!size) throw new HttpError(404, "PRODUCT_SIZE_NOT_FOUND", "The selected size was not found.");
  size.inStock = parsed.data.inStock;
  await product.save();
  response.json({ data: { id: product.id, sizeName: size.name, inStock: size.inStock } });
}));
adminRouter.delete("/products/:id", asyncHandler(async (request, response) => {
  const product = await Product.findByIdAndUpdate(request.params.id, { $set: { status: "archived", archivedAt: new Date() } }, { new: true });
  if (!product) throw new HttpError(404, "PRODUCT_NOT_FOUND", "Product not found.");
  response.status(204).end();
}));

adminRouter.get("/add-ons", asyncHandler(async (_request, response) => {
  const addOns = await AddOn.find().sort({ name: 1 });
  response.json({ data: addOns.map((item) => ({ id: item.id, name: item.name, price: toNaira(item.priceKobo), active: item.active, requiresCarDelivery: Boolean(item.requiresCarDelivery) })) });
}));
adminRouter.post("/add-ons", asyncHandler(async (request, response) => {
  const parsed = z.object({ name: z.string().trim().min(2).max(100), price: z.number().min(0), requiresCarDelivery: z.boolean().default(false) }).safeParse(request.body);
  if (!parsed.success) throw new HttpError(400, "INVALID_ADD_ON", "Check the add-on details.");
  const addOn = await AddOn.create({ name: parsed.data.name, slug: slugify(parsed.data.name), priceKobo: toKobo(parsed.data.price), requiresCarDelivery: parsed.data.requiresCarDelivery });
  response.status(201).json({ data: { id: addOn.id, name: addOn.name, price: toNaira(addOn.priceKobo), active: addOn.active, requiresCarDelivery: Boolean(addOn.requiresCarDelivery) } });
}));
adminRouter.patch("/add-ons/:id", asyncHandler(async (request, response) => {
  const parsed = z.object({ name: z.string().trim().min(2).max(100).optional(), price: z.number().min(0).optional(), active: z.boolean().optional(), requiresCarDelivery: z.boolean().optional() }).strict().safeParse(request.body);
  if (!parsed.success) throw new HttpError(400, "INVALID_ADD_ON", "Check the add-on details.");
  const update = { ...parsed.data, ...(parsed.data.name ? { slug: slugify(parsed.data.name) } : {}), ...(parsed.data.price === undefined ? {} : { priceKobo: toKobo(parsed.data.price) }) };
  delete (update as Record<string, unknown>).price;
  const addOn = await AddOn.findByIdAndUpdate(request.params.id, { $set: update }, { new: true, runValidators: true });
  if (!addOn) throw new HttpError(404, "ADD_ON_NOT_FOUND", "Add-on not found.");
  response.json({ data: { id: addOn.id, name: addOn.name, price: toNaira(addOn.priceKobo), active: addOn.active, requiresCarDelivery: Boolean(addOn.requiresCarDelivery) } });
}));

adminRouter.get("/delivery-areas", asyncHandler(async (_request, response) => {
  const areas = await DeliveryArea.find().sort({ city: 1, name: 1 });
  response.json({ data: areas.map((area) => ({ id: area.id, city: area.city, stateOrTerritory: area.stateOrTerritory, name: area.name, fee: toNaira(area.feeKobo), deliverable: area.deliverable, carDeliveryFeeMin: area.carDeliveryRangeIsOverride && area.carDeliveryFeeMinKobo != null ? toNaira(area.carDeliveryFeeMinKobo) : null, carDeliveryFeeMax: area.carDeliveryRangeIsOverride && area.carDeliveryFeeMaxKobo != null ? toNaira(area.carDeliveryFeeMaxKobo) : null, carDeliveryRangeIsOverride: Boolean(area.carDeliveryRangeIsOverride) })) });
}));
adminRouter.post("/delivery-areas/state", asyncHandler(async (request, response) => {
  const parsed = z.object({ state: z.string().trim().min(2).max(100), fee: z.number().min(0), carDeliveryFeeMin: z.number().min(0).optional(), carDeliveryFeeMax: z.number().min(0).optional(), areas: z.array(z.string().trim().min(1).max(100)).min(1).max(100) }).strict().refine((value) => (value.carDeliveryFeeMin === undefined) === (value.carDeliveryFeeMax === undefined) && (value.carDeliveryFeeMin === undefined || value.carDeliveryFeeMax! >= value.carDeliveryFeeMin), "Enter a valid estimated fee range.").safeParse(request.body);
  if (!parsed.success) throw new HttpError(400, "INVALID_DELIVERY_STATE", "Choose a state and enter a valid default delivery fee.");
  const { state, fee, areas } = parsed.data;
  if (parsed.data.carDeliveryFeeMin !== undefined && parsed.data.carDeliveryFeeMax !== undefined) {
    await DeliveryState.findOneAndUpdate({ stateOrTerritory: state }, { $set: { stateOrTerritory: state, carDeliveryFeeMinKobo: toKobo(parsed.data.carDeliveryFeeMin), carDeliveryFeeMaxKobo: toKobo(parsed.data.carDeliveryFeeMax) } }, { upsert: true, new: true, setDefaultsOnInsert: true });
  }
  const locations = [...new Map(areas.map((name) => [name.toLocaleLowerCase(), name])).values()];
  await DeliveryArea.bulkWrite(locations.map((name) => ({
    updateOne: {
      filter: { stateOrTerritory: state, normalizedName: name.toLocaleLowerCase() },
      update: { $set: { city: state, stateOrTerritory: state }, $setOnInsert: { name, normalizedName: name.toLocaleLowerCase(), feeKobo: toKobo(fee), deliverable: true, carDeliveryRangeIsOverride: false } },
      upsert: true,
    },
  })), { ordered: false });
  const savedAreas = await DeliveryArea.find({ stateOrTerritory: state }).sort({ name: 1 });
  const stateCarRange = await DeliveryState.findOne({ stateOrTerritory: state });
  response.status(201).json({ data: { state, carDeliveryFeeMin: stateCarRange?.carDeliveryFeeMinKobo == null ? null : toNaira(stateCarRange.carDeliveryFeeMinKobo), carDeliveryFeeMax: stateCarRange?.carDeliveryFeeMaxKobo == null ? null : toNaira(stateCarRange.carDeliveryFeeMaxKobo), areas: savedAreas.map((area) => ({ id: area.id, city: state, stateOrTerritory: state, name: area.name, fee: toNaira(area.feeKobo), deliverable: area.deliverable, carDeliveryFeeMin: area.carDeliveryRangeIsOverride && area.carDeliveryFeeMinKobo != null ? toNaira(area.carDeliveryFeeMinKobo) : null, carDeliveryFeeMax: area.carDeliveryRangeIsOverride && area.carDeliveryFeeMaxKobo != null ? toNaira(area.carDeliveryFeeMaxKobo) : null, carDeliveryRangeIsOverride: Boolean(area.carDeliveryRangeIsOverride) })) } });
}));
adminRouter.patch("/delivery-areas/state/:state/car-delivery-range", asyncHandler(async (request, response) => {
  const parsed = z.object({ carDeliveryFeeMin: z.number().min(0).optional(), carDeliveryFeeMax: z.number().min(0).optional(), clearCarDeliveryRange: z.boolean().optional() }).strict().refine((value) => value.clearCarDeliveryRange ? value.carDeliveryFeeMin === undefined && value.carDeliveryFeeMax === undefined : value.carDeliveryFeeMin !== undefined && value.carDeliveryFeeMax !== undefined && value.carDeliveryFeeMax >= value.carDeliveryFeeMin, "Enter a valid estimated fee range.").safeParse(request.body);
  if (!parsed.success) throw new HttpError(400, "INVALID_CAR_DELIVERY_RANGE", "Enter a valid estimated fee range.");
  const state = String(request.params.state).trim();
  const stateUpdate = parsed.data.clearCarDeliveryRange
    ? { $set: { stateOrTerritory: state }, $unset: { carDeliveryFeeMinKobo: 1, carDeliveryFeeMaxKobo: 1 } }
    : { $set: { stateOrTerritory: state, carDeliveryFeeMinKobo: toKobo(parsed.data.carDeliveryFeeMin!), carDeliveryFeeMaxKobo: toKobo(parsed.data.carDeliveryFeeMax!) } };
  const saved = await DeliveryState.findOneAndUpdate({ stateOrTerritory: state }, stateUpdate, { upsert: true, new: true, setDefaultsOnInsert: true });
  response.json({ data: { state, carDeliveryFeeMin: saved.carDeliveryFeeMinKobo == null ? null : toNaira(saved.carDeliveryFeeMinKobo), carDeliveryFeeMax: saved.carDeliveryFeeMaxKobo == null ? null : toNaira(saved.carDeliveryFeeMaxKobo) } });
}));
adminRouter.post("/delivery-areas", asyncHandler(async (request, response) => {
  const parsed = z.object({ city: z.enum(["Lagos", "Abuja"]), name: z.string().trim().min(2).max(100), fee: z.number().min(0) }).safeParse(request.body);
  if (!parsed.success) throw new HttpError(400, "INVALID_DELIVERY_AREA", "Check the delivery area details.");
  const stateOrTerritory = parsed.data.city;
  const area = await DeliveryArea.create({ ...parsed.data, stateOrTerritory, normalizedName: parsed.data.name.toLowerCase(), feeKobo: toKobo(parsed.data.fee) });
  response.status(201).json({ data: { id: area.id, city: area.stateOrTerritory, stateOrTerritory: area.stateOrTerritory, name: area.name, fee: toNaira(area.feeKobo), deliverable: area.deliverable } });
}));
adminRouter.patch("/delivery-areas/:id", asyncHandler(async (request, response) => {
  const parsed = z.object({ name: z.string().trim().min(2).max(100).optional(), fee: z.number().min(0).optional(), deliverable: z.boolean().optional(), carDeliveryFeeMin: z.number().min(0).optional(), carDeliveryFeeMax: z.number().min(0).optional(), useStateCarDeliveryRange: z.boolean().optional() }).strict().refine((value) => value.useStateCarDeliveryRange ? value.carDeliveryFeeMin === undefined && value.carDeliveryFeeMax === undefined : (value.carDeliveryFeeMin === undefined) === (value.carDeliveryFeeMax === undefined) && (value.carDeliveryFeeMin === undefined || value.carDeliveryFeeMax! >= value.carDeliveryFeeMin), "Enter a valid estimated fee range.").safeParse(request.body);
  if (!parsed.success) throw new HttpError(400, "INVALID_DELIVERY_AREA", "Check the delivery area details.");
  const update: Record<string, unknown> = { ...parsed.data, ...(parsed.data.name ? { normalizedName: parsed.data.name.toLowerCase() } : {}), ...(parsed.data.fee === undefined ? {} : { feeKobo: toKobo(parsed.data.fee) }) };
  delete (update as Record<string, unknown>).fee;
  delete update.carDeliveryFeeMin;
  delete update.carDeliveryFeeMax;
  delete update.useStateCarDeliveryRange;
  const unset: Record<string, number> = {};
  if (parsed.data.useStateCarDeliveryRange) {
    update.carDeliveryRangeIsOverride = false;
    unset.carDeliveryFeeMinKobo = 1;
    unset.carDeliveryFeeMaxKobo = 1;
  } else if (parsed.data.carDeliveryFeeMin !== undefined && parsed.data.carDeliveryFeeMax !== undefined) {
    update.carDeliveryFeeMinKobo = toKobo(parsed.data.carDeliveryFeeMin);
    update.carDeliveryFeeMaxKobo = toKobo(parsed.data.carDeliveryFeeMax);
    update.carDeliveryRangeIsOverride = true;
  }
  const area = await DeliveryArea.findByIdAndUpdate(request.params.id, { $set: update, ...(Object.keys(unset).length ? { $unset: unset } : {}) }, { new: true, runValidators: true });
  if (!area) throw new HttpError(404, "DELIVERY_AREA_NOT_FOUND", "Delivery area not found.");
  response.json({ data: { id: area.id, city: area.stateOrTerritory, stateOrTerritory: area.stateOrTerritory, name: area.name, fee: toNaira(area.feeKobo), deliverable: area.deliverable, carDeliveryFeeMin: area.carDeliveryRangeIsOverride && area.carDeliveryFeeMinKobo != null ? toNaira(area.carDeliveryFeeMinKobo) : null, carDeliveryFeeMax: area.carDeliveryRangeIsOverride && area.carDeliveryFeeMaxKobo != null ? toNaira(area.carDeliveryFeeMaxKobo) : null, carDeliveryRangeIsOverride: Boolean(area.carDeliveryRangeIsOverride) } });
}));
adminRouter.delete("/delivery-areas/:id", asyncHandler(async (request, response) => {
  const area = await DeliveryArea.findByIdAndUpdate(request.params.id, { $set: { deliverable: false } });
  if (!area) throw new HttpError(404, "DELIVERY_AREA_NOT_FOUND", "Delivery area not found.");
  response.status(204).end();
}));

adminRouter.get("/announcements", asyncHandler(async (_request, response) => {
  response.json({ data: await Announcement.find().sort({ position: 1, createdAt: -1 }) });
}));
adminRouter.post("/announcements", asyncHandler(async (request, response) => {
  const parsed = z.object({ message: z.string().trim().min(1).max(80), active: z.boolean().optional() }).safeParse(request.body);
  if (!parsed.success) throw new HttpError(400, "INVALID_ANNOUNCEMENT", "Announcement must be 1 to 80 characters.");
  const announcement = await Announcement.create(parsed.data);
  response.status(201).json({ data: { id: announcement.id, message: announcement.message, active: announcement.active } });
}));
adminRouter.patch("/announcements/:id", asyncHandler(async (request, response) => {
  const parsed = z.object({ message: z.string().trim().min(1).max(80).optional(), active: z.boolean().optional(), position: z.number().int().optional() }).strict().safeParse(request.body);
  if (!parsed.success) throw new HttpError(400, "INVALID_ANNOUNCEMENT", "Check the announcement.");
  const item = await Announcement.findByIdAndUpdate(request.params.id, { $set: parsed.data }, { new: true, runValidators: true });
  if (!item) throw new HttpError(404, "ANNOUNCEMENT_NOT_FOUND", "Announcement not found.");
  response.json({ data: { id: item.id, message: item.message, active: item.active } });
}));
adminRouter.delete("/announcements/:id", asyncHandler(async (request, response) => {
  const announcement = await Announcement.findByIdAndDelete(request.params.id);
  if (!announcement) throw new HttpError(404, "ANNOUNCEMENT_NOT_FOUND", "Announcement not found.");
  response.json({ data: { id: announcement.id, deleted: true } });
}));

adminRouter.get("/promotions", asyncHandler(async (_request, response) => {
  const items = await Promotion.find().populate("productId", "name slug").sort({ startsAt: -1 });
  response.json({ data: items.map((item) => ({ id: item.id, name: item.name, type: item.type === "percentage" ? "Percentage" : "Fixed amount", amount: item.type === "percentage" ? item.amount : toNaira(item.amount), starts: item.startsAt, ends: item.endsAt, productId: (item.productId as any)?.id, product: (item.productId as any)?.name ?? "", active: item.active })) });
}));
adminRouter.post("/promotions", asyncHandler(async (request, response) => {
  const parsed = z.object({ name: z.string().trim().min(2).max(120), type: z.enum(["Percentage", "Fixed amount"]), amount: z.number().positive(), starts: z.coerce.date(), ends: z.coerce.date(), productId: z.string() }).safeParse(request.body);
  if (!parsed.success || parsed.data.starts >= parsed.data.ends) throw new HttpError(400, "INVALID_PROMOTION", "Check the promotion dates and amount.");
  const promotion = await Promotion.create({ name: parsed.data.name, type: parsed.data.type === "Percentage" ? "percentage" : "fixed", amount: parsed.data.type === "Percentage" ? Math.min(100, Math.round(parsed.data.amount)) : toKobo(parsed.data.amount), startsAt: parsed.data.starts, endsAt: parsed.data.ends, productId: parsed.data.productId });
  response.status(201).json({ data: { id: promotion.id, name: promotion.name, type: parsed.data.type, amount: parsed.data.amount, starts: promotion.startsAt, ends: promotion.endsAt, product: "", productId: parsed.data.productId, active: promotion.active } });
}));
adminRouter.patch("/promotions/:id", asyncHandler(async (request, response) => {
  const parsed = z.object({ active: z.boolean().optional() }).strict().safeParse(request.body);
  if (!parsed.success) throw new HttpError(400, "INVALID_PROMOTION", "Check the promotion.");
  const promotion = await Promotion.findByIdAndUpdate(request.params.id, { $set: parsed.data }, { new: true });
  if (!promotion) throw new HttpError(404, "PROMOTION_NOT_FOUND", "Promotion not found.");
  response.json({ data: promotion });
}));
adminRouter.delete("/promotions/:id", asyncHandler(async (request, response) => {
  const promotion = await Promotion.findByIdAndDelete(request.params.id);
  if (!promotion) throw new HttpError(404, "PROMOTION_NOT_FOUND", "Promotion not found.");
  response.json({ data: { deleted: true, id: promotion.id } });
}));

adminRouter.get("/store-settings", asyncHandler(async (_request, response) => {
  const settings = await StoreSettings.findOne({ key: "store" });
  response.json({ data: settings ? {
    phone: settings.phone,
    email: settings.email,
    address: settings.address,
    hours: `${settings.hours.openTime}–${settings.hours.closeTime}`,
    faqs: settings.faqs.map((faq: { question: string; answer: string }) => `${faq.question} — ${faq.answer}`).join("\n"),
    policies: settings.policies,
    customStartingPrice: settings.customStartingPriceKobo == null ? null : toNaira(settings.customStartingPriceKobo),
  } : { phone: "", email: "", address: "", hours: "09:00–19:00", faqs: "", policies: "", customStartingPrice: null } });
}));
adminRouter.put("/store-settings", asyncHandler(async (request, response) => {
  const parsed = z.object({ phone: z.string().max(30).optional(), email: z.string().email().or(z.literal("")).optional(), address: z.string().max(500).optional(), hours: z.string().max(100).optional(), faqs: z.string().max(10000).optional(), policies: z.string().max(10000).optional(), customStartingPrice: z.number().positive().nullable().optional() }).strict().safeParse(request.body);
  if (!parsed.success) throw new HttpError(400, "INVALID_STORE_SETTINGS", "Check the store settings.");
  const [openTime = "09:00", closeTime = "19:00"] = (parsed.data.hours ?? "09:00–19:00").split(/[–-]/).map((part) => part.trim());
  const faqs = (parsed.data.faqs ?? "").split("\n").map((line) => {
    const [question, ...answer] = line.split(" — ");
    return { question: question?.trim(), answer: answer.join(" — ").trim() };
  }).filter((faq) => faq.question && faq.answer);
  const update = {
    phone: parsed.data.phone,
    email: parsed.data.email?.toLowerCase(),
    address: parsed.data.address,
    policies: parsed.data.policies,
    hours: { timeZone: "Africa/Lagos", openDays: [1, 2, 3, 4, 5, 6], openTime, closeTime },
    faqs,
    ...(parsed.data.customStartingPrice === undefined ? {} : { customStartingPriceKobo: parsed.data.customStartingPrice === null ? undefined : toKobo(parsed.data.customStartingPrice) }),
  };
  const settings = await StoreSettings.findOneAndUpdate({ key: "store" }, { $set: update, $setOnInsert: { key: "store" } }, { upsert: true, new: true, runValidators: true });
  response.json({ data: settings });
}));

adminRouter.get("/notifications", asyncHandler(async (request, response) => {
  const notifications = await AdminNotification.find().sort({ createdAt: -1 }).limit(100);
  response.json({ data: notifications });
}));
adminRouter.patch("/notifications/:id/read", asyncHandler(async (request, response) => {
  const notification = await AdminNotification.findByIdAndUpdate(request.params.id, { $set: { readAt: new Date() } }, { new: true });
  if (!notification) throw new HttpError(404, "NOTIFICATION_NOT_FOUND", "Notification not found.");
  response.json({ data: notification });
}));

adminRouter.get("/staff", asyncHandler(async (_request, response) => {
  const staff = await AdminUser.find().select("name email status createdAt lastLoginAt").sort({ createdAt: 1 });
  response.json({ data: staff });
}));
adminRouter.post("/staff/invitations", asyncHandler(async (request, response) => {
  const parsed = z.object({ name: z.string().trim().min(2).max(120), email: z.string().email().max(254) }).safeParse(request.body);
  if (!parsed.success) throw new HttpError(400, "INVALID_INVITATION", "Enter a name and valid email address.");
  const secret = makeSecret();
  const temporaryPasswordHash = await bcrypt.hash(randomBytes(32).toString("hex"), 12);
  const user = await AdminUser.create({ name: parsed.data.name, email: parsed.data.email.toLowerCase(), passwordHash: temporaryPasswordHash, status: "invited", inviteTokenHash: secret.hash, inviteExpiresAt: new Date(Date.now() + 48 * 60 * 60 * 1000) });
  const setupUrl = new URL("/setup-account", env.ADMIN_CLIENT_URL);
  setupUrl.searchParams.set("token", secret.value);
  const resend = env.RESEND_API_KEY ? new Resend(env.RESEND_API_KEY) : null;
  let emailSent = false;
  if (resend && env.RESEND_FROM_EMAIL) {
    const result = await resend.emails.send({ from: env.RESEND_FROM_EMAIL, to: [user.email], subject: "Set up your Flowers by Lara staff account", html: `<p>Hello ${user.name.replace(/[&<>"']/g, "")},</p><p><a href="${setupUrl.toString()}">Set up your account</a>. This link expires in 48 hours.</p>` });
    emailSent = !result.error;
  }
  response.status(201).json({ data: { id: user.id, name: user.name, email: user.email, status: "invited", emailSent, setupUrl: emailSent ? undefined : setupUrl.toString() } });
}));
adminRouter.patch("/staff/:id/status", asyncHandler(async (request, response) => {
  const parsed = z.object({ status: z.enum(["active", "disabled"]) }).safeParse(request.body);
  if (!parsed.success) throw new HttpError(400, "INVALID_STAFF_STATUS", "The staff status is invalid.");
  const user = await AdminUser.findByIdAndUpdate(request.params.id, { $set: { status: parsed.data.status } }, { new: true }).select("name email status");
  if (!user) throw new HttpError(404, "STAFF_NOT_FOUND", "Staff member not found.");
  response.json({ data: user });
}));

adminRouter.get("/media/signature", asyncHandler(async (_request, response) => {
  if (!env.CLOUDINARY_CLOUD_NAME || !env.CLOUDINARY_API_KEY || !env.CLOUDINARY_API_SECRET) throw new HttpError(503, "MEDIA_UPLOADS_UNAVAILABLE", "Image uploads are not configured yet.");
  const timestamp = Math.floor(Date.now() / 1000);
  const folder = "flowers-by-lara/products";
  const crypto = await import("cloudinary");
  const signature = crypto.v2.utils.api_sign_request({ timestamp, folder }, env.CLOUDINARY_API_SECRET);
  response.json({ data: { cloudName: env.CLOUDINARY_CLOUD_NAME, apiKey: env.CLOUDINARY_API_KEY, timestamp, folder, signature } });
}));

adminRouter.post("/categories/:id/products/reorder", asyncHandler(async (request, response) => {
  response.status(501).json({ error: { code: "NOT_IMPLEMENTED", message: "Manual product ordering will be added with the catalog editor." } });
}));
