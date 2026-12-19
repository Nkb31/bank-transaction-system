const mongoose = require("mongoose");
const schema = new mongoose.Schema({
  _id: { type: mongoose.Schema.Types.ObjectId, ref: "transaction" },
  status: { type: String, required: true, enum: ["EXCLUDED", "LIMITED", "NORMAL", "OPEN", "SUSPICIOUS", "CLEARED"] },
  version: String,
  amountPaise: Number,
  transferredAt: Date,
  historySize: Number,
  featureVersion: String,
  medianRatio: Number,
  thirdLargestRatio: Number,
  anomalyScore: { type: Number, min: 0, max: 1 },
  isolated: Boolean,
  baseLogOdds: Number,
  medianImpact: Number,
  thirdLargestImpact: Number,
  revision: { type: Number, default: 0 },
  history: [{
    reviewer: { type: mongoose.Schema.Types.ObjectId, required: true },
    at: Date, status: String, reason: String,
  }],
}, { timestamps: true });
schema.index({ status: 1, transferredAt: -1, _id: -1 });
schema.index({ version: 1, transferredAt: -1, _id: -1 });
schema.index({ createdAt: -1, _id: -1 });
module.exports = mongoose.model("review", schema);
