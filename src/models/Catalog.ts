import mongoose, { type Model } from "mongoose";

export const PRODUCT_OCCASIONS = ["Birthday", "Love", "I’m sorry", "Congratulations", "Thank you", "Just because"] as const;

const categorySchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 80 },
  slug: { type: String, required: true, lowercase: true, trim: true },
  active: { type: Boolean, default: true },
}, { timestamps: true });
categorySchema.index({ name: 1 }, { unique: true, collation: { locale: "en", strength: 2 } });
categorySchema.index({ slug: 1 }, { unique: true });

const addOnSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 100 },
  slug: { type: String, required: true, lowercase: true, trim: true, unique: true },
  priceKobo: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
  requiresCarDelivery: { type: Boolean, default: false },
  active: { type: Boolean, default: true, index: true },
  archivedAt: { type: Date },
}, { timestamps: true });

const productSizeSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 40 },
  priceKobo: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
  inStock: { type: Boolean, default: true },
  position: { type: Number, default: 0 },
}, { _id: true });

const productImageSchema = new mongoose.Schema({
  cloudinaryPublicId: { type: String, trim: true },
  secureUrl: { type: String, required: true, trim: true },
  alt: { type: String, required: true, trim: true, maxlength: 250 },
  position: { type: Number, default: 0 },
}, { _id: true });

const productSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 140 },
  slug: { type: String, required: true, lowercase: true, trim: true, unique: true },
  categoryId: { type: mongoose.Schema.Types.ObjectId, ref: "Category", required: true, index: true },
  occasions: { type: [{ type: String, enum: PRODUCT_OCCASIONS }], required: true, validate: { validator: (values: string[]) => Array.isArray(values) && values.length > 0, message: "Choose at least one occasion." } },
  description: { type: String, required: true, trim: true, maxlength: 4000 },
  images: { type: [productImageSchema], default: [] },
  sizes: { type: [productSizeSchema], default: [] },
  addOnIds: [{ type: mongoose.Schema.Types.ObjectId, ref: "AddOn" }],
  status: { type: String, enum: ["draft", "published", "archived"], default: "draft", index: true },
  archivedAt: { type: Date },
}, { timestamps: true });
productSchema.index({ slug: 1 }, { unique: true });
productSchema.index({ status: 1, categoryId: 1, updatedAt: -1 });

export const Category = (mongoose.models.Category ?? mongoose.model("Category", categorySchema)) as unknown as Model<any>;
export const AddOn = (mongoose.models.AddOn ?? mongoose.model("AddOn", addOnSchema)) as unknown as Model<any>;
export const Product = (mongoose.models.Product ?? mongoose.model("Product", productSchema)) as unknown as Model<any>;
