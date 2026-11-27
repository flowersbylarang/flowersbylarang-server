import { Router } from "express";
import { DateTime } from "luxon";
import { z } from "zod";
import { CustomBouquetRequest, DeliveryArea, Enquiry, Review, StoreSettings } from "../models/index.js";
import { asyncHandler } from "../middleware/asyncHandler.js";
import { HttpError } from "../middleware/errorHandler.js";
import { makeReference } from "../lib/reference.js";
import { notifyAdmins } from "../services/notifications.js";

export const intakeRouter = Router();

const email = z.string().trim().email().max(254).transform((value) => value.toLowerCase());
const phone = z.string().trim().regex(/^\+?[0-9]{7,15}$/);
const calendarDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => DateTime.fromISO(value, { zone: "Africa/Lagos" }).isValid, "Enter a valid date.");
const contact = z.object({ name: z.string().trim().min(2).max(120), email, phone });

function isNotPast(date: string) {
  return date >= DateTime.now().setZone("Africa/Lagos").toISODate()!;
}

const customSchema = z.object({
  customer: contact,
  requestedFlowers: z.array(z.string().trim().min(1).max(100)).min(1).max(20),
  notes: z.string().trim().max(1000).optional().default(""),
  fulfillment: z.enum(["delivery", "pickup"]),
  deliveryAreaId: z.string().optional(),
  address: z.string().trim().max(500).optional(),
  preferredDate: calendarDate,
}).strict();

intakeRouter.post("/custom-requests", asyncHandler(async (request, response) => {
  const parsed = customSchema.safeParse(request.body);
  if (!parsed.success) throw new HttpError(400, "INVALID_CUSTOM_REQUEST", "Check the request details and try again.", parsed.error.flatten());
  if (!isNotPast(parsed.data.preferredDate)) throw new HttpError(400, "DATE_IN_PAST", "Choose today or a future date.");

  const settings = await StoreSettings.findOne({ key: "store" });
  if (settings?.customStartingPriceKobo == null) throw new HttpError(503, "CUSTOM_REQUESTS_UNAVAILABLE", "Custom bouquet requests are not available yet.");

  let delivery: Record<string, unknown> | undefined;
  if (parsed.data.fulfillment === "delivery") {
    if (!parsed.data.deliveryAreaId || !parsed.data.address) throw new HttpError(400, "DELIVERY_DETAILS_REQUIRED", "Choose a delivery area and enter an address.");
    const area = await DeliveryArea.findOne({ _id: parsed.data.deliveryAreaId, deliverable: true });
    if (!area) throw new HttpError(400, "AREA_UNAVAILABLE", "Delivery is not available in the selected area.");
    delivery = { city: area.stateOrTerritory, areaId: area._id, areaName: area.name, address: parsed.data.address };
  }

  const requestedFlowers = [...new Map(parsed.data.requestedFlowers.map((item) => [item.toLowerCase(), item])).values()];
  const customRequest = await CustomBouquetRequest.create({
    reference: makeReference("CB"),
    customer: parsed.data.customer,
    requestedFlowers,
    notes: parsed.data.notes,
    fulfillment: parsed.data.fulfillment,
    delivery,
    preferredDate: parsed.data.preferredDate,
    startingPriceKoboAtSubmission: settings.customStartingPriceKobo,
  });
  await notifyAdmins({
    type: "custom_request_created",
    entityType: "custom_request",
    entityId: customRequest.id,
    title: `New custom bouquet request ${customRequest.reference}`,
    message: `${customRequest.customer.name} requested a custom bouquet for ${customRequest.preferredDate}.`,
  });
  response.status(201).json({ data: { reference: customRequest.reference, createdAt: customRequest.createdAt } });
}));

const enquirySchema = z.object({
  name: z.string().trim().min(2).max(120),
  email,
  phone: phone.optional(),
  topic: z.enum(["existing_order", "custom_bouquet", "delivery_or_pickup", "other"]),
  message: z.string().trim().min(1).max(2000),
}).strict();

intakeRouter.post("/enquiries", asyncHandler(async (request, response) => {
  const parsed = enquirySchema.safeParse(request.body);
  if (!parsed.success) throw new HttpError(400, "INVALID_ENQUIRY", "Check the enquiry details and try again.", parsed.error.flatten());
  const enquiry = await Enquiry.create({ ...parsed.data, reference: makeReference("EN") });
  await notifyAdmins({
    type: "enquiry_created",
    entityType: "enquiry",
    entityId: enquiry.id,
    title: `New customer enquiry ${enquiry.reference}`,
    message: `${enquiry.name} sent a message about ${enquiry.topic.replaceAll("_", " ")}.`,
  });
  response.status(201).json({ data: { reference: enquiry.reference, createdAt: enquiry.createdAt } });
}));

const reviewSchema = z.object({
  authorName: z.string().trim().min(2).max(120),
  rating: z.number().int().min(1).max(5),
  text: z.string().trim().min(1).max(1000),
}).strict();

intakeRouter.post("/reviews", asyncHandler(async (request, response) => {
  const parsed = reviewSchema.safeParse(request.body);
  if (!parsed.success) throw new HttpError(400, "INVALID_REVIEW", "Check the review details and try again.", parsed.error.flatten());
  const review = await Review.create({ ...parsed.data, source: "customer_submission", status: "pending" });
  await notifyAdmins({
    type: "review_submitted",
    entityType: "review",
    entityId: review.id,
    title: "A customer review needs approval",
    message: `${review.authorName} submitted a ${review.rating}-star review.`,
  });
  response.status(201).json({ data: { message: "Thank you. Your review is waiting for approval." } });
}));
