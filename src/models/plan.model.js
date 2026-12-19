const mongoose = require("mongoose");
const schema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, required: true },
  key: { type: String, required: true },
  target: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
  name: { type: String, maxlength: 60 },
});
schema.index({ user: 1, key: 1 }, { unique: true });
const Plan = mongoose.model("plan", schema);

module.exports = Plan;
