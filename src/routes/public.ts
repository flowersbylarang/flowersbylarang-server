import { Router } from "express";
import { Product, Category, AddOn, DeliveryArea, DeliveryState, Announcement, Review, Promotion, StoreSettings } from "../models/index.js";
import { asyncHandler } from "../middleware/asyncHandler.js";

export const publicRouter = Router();

const naira = (kobo: number) => Math.round(kobo / 100);

function productDto(product: any) {
  const category = product.categoryId;
  const addOns = Array.isArray(product.addOnIds) ? product.addOnIds.filter((item: any) => item?.active !== false).map((item: any) => ({
    id: item.id,
    name: item.name,
    price: naira(item.priceKobo),
    requiresCarDelivery: Boolean(item.requiresCarDelivery),
  })) : [];
  return {
    id: product.id,
    slug: product.slug,
    name: product.name,
    category: category?.name ?? "",
    categoryId: category?.id ?? category,
    occasions: product.occasions ?? [],
    description: product.description,
    images: product.images.map((image: any) => ({ src: image.secureUrl, alt: image.alt })),
    image: product.images[0]?.secureUrl ?? "",
    imageAlt: product.images[0]?.alt ?? product.name,
    status: product.status,
    sizes: product.sizes.map((size: any) => ({ id: size.id, size: size.name, price: naira(size.priceKobo), inStock: size.inStock })),
    addOns,
  };
}

publicRouter.get("/products", asyncHandler(async (_request, response) => {
  const products = await Product.find({ status: "published" })
    .populate("categoryId", "name slug")
    .populate("addOnIds", "name priceKobo active requiresCarDelivery")
    .sort({ updatedAt: -1 });
  response.json({ data: products.map(productDto) });
}));

publicRouter.get("/products/:slug", asyncHandler(async (request, response) => {
  const product = await Product.findOne({ slug: request.params.slug, status: "published" })
    .populate("categoryId", "name slug")
    .populate("addOnIds", "name priceKobo active requiresCarDelivery");
  if (!product) {
    response.status(404).json({ error: { code: "PRODUCT_NOT_FOUND", message: "This bouquet is not available." } });
    return;
  }
  response.json({ data: productDto(product) });
}));

publicRouter.get("/categories", asyncHandler(async (_request, response) => {
  const categories = await Category.find({ active: true }).sort({ name: 1 }).select("name slug");
  response.json({ data: categories });
}));

publicRouter.get("/delivery-areas", asyncHandler(async (_request, response) => {
  const areas = await DeliveryArea.find({ deliverable: true }).sort({ city: 1, name: 1 }).select("city stateOrTerritory name feeKobo carDeliveryFeeMinKobo carDeliveryFeeMaxKobo carDeliveryRangeIsOverride");
  const stateNames = [...new Set(areas.map((area: any) => area.stateOrTerritory || area.city))];
  const states = await DeliveryState.find({ stateOrTerritory: { $in: stateNames } });
  const stateRanges = new Map(states.map((state: any) => [state.stateOrTerritory, state]));
  response.json({ data: areas.map((area) => ({
    id: area.id,
    city: area.stateOrTerritory,
    stateOrTerritory: area.stateOrTerritory,
    name: area.name,
    fee: naira(area.feeKobo),
    carDeliveryFeeMin: area.carDeliveryRangeIsOverride && area.carDeliveryFeeMinKobo != null
      ? naira(area.carDeliveryFeeMinKobo)
      : stateRanges.get(area.stateOrTerritory || area.city)?.carDeliveryFeeMinKobo == null
        ? null
        : naira(stateRanges.get(area.stateOrTerritory || area.city).carDeliveryFeeMinKobo),
    carDeliveryFeeMax: area.carDeliveryRangeIsOverride && area.carDeliveryFeeMaxKobo != null
      ? naira(area.carDeliveryFeeMaxKobo)
      : stateRanges.get(area.stateOrTerritory || area.city)?.carDeliveryFeeMaxKobo == null
        ? null
        : naira(stateRanges.get(area.stateOrTerritory || area.city).carDeliveryFeeMaxKobo),
  })) });
}));

publicRouter.get("/announcements", asyncHandler(async (_request, response) => {
  const announcements = await Announcement.find({ active: true }).sort({ position: 1, createdAt: -1 }).select("message position");
  response.json({ data: announcements });
}));

publicRouter.get("/reviews", asyncHandler(async (_request, response) => {
  const reviews = await Review.find({ status: "published" }).sort({ submittedAt: -1 }).limit(100)
    .populate("productId", "name slug")
    .select("authorName productId productNameSnapshot rating text submittedAt");
  response.json({ data: reviews });
}));

publicRouter.get("/promotions", asyncHandler(async (_request, response) => {
  const now = new Date();
  const promotions = await Promotion.find({ active: true, startsAt: { $lte: now }, endsAt: { $gte: now } })
    .populate("productId", "name slug")
    .select("name type amount productId startsAt endsAt");
  response.json({ data: promotions });
}));

publicRouter.get("/store-settings", asyncHandler(async (_request, response) => {
  const settings = await StoreSettings.findOne({ key: "store" }).select("phone email address instagram hours customStartingPriceKobo faqs policies");
  if (!settings) {
    response.json({ data: null });
    return;
  }
  response.json({ data: {
    phone: settings.phone,
    email: settings.email,
    address: settings.address,
    instagram: settings.instagram,
    hours: settings.hours,
    customStartingPrice: settings.customStartingPriceKobo == null ? null : naira(settings.customStartingPriceKobo),
    faqs: settings.faqs,
    policies: settings.policies,
  } });
}));
