import mongoose, { type Model } from "mongoose";

const deliveryAreaSchema = new mongoose.Schema({
  city: { type: String, required: true, trim: true, maxlength: 100 },
  stateOrTerritory: { type: String, required: true, trim: true, maxlength: 100, index: true },
  name: { type: String, required: true, trim: true, maxlength: 100 },
  normalizedName: { type: String, required: true, lowercase: true, trim: true },
  feeKobo: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
  deliverable: { type: Boolean, default: true, index: true },
}, { timestamps: true });
deliveryAreaSchema.index({ city: 1, normalizedName: 1 }, { unique: true });

export const DeliveryArea = (mongoose.models.DeliveryArea ?? mongoose.model("DeliveryArea", deliveryAreaSchema)) as unknown as Model<any>;
