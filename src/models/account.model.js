const mongoose = require("mongoose");
const ledgerModel = require("../models/ledger.model");
const accountSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.ObjectId,
      ref: "user",
      required: [true, "Account must be associated with user"],
      index: true,
    },
    status: {
      type: String,
      enum: {
        values: ["Active", "Frozen", "Closed"],
        message: "Status can be either active,frozen or closed",
      },
      default: "Active",
    },
    selfFrozen: { type: Boolean, default: false },
    postingVersion: { type: Number, select: false },
    currency: {
      type: String,
      default: "INR",
      required: [true, "Currency  is required"],
    },
  },
  {
    timestamps: true,
  },
);
accountSchema.index({ user: 1, status: 1 });
accountSchema.statics.balancesPaise = async function (ids, session) {
  const paise = { $ifNull: ["$amountPaise", { $round: [{ $multiply: [{ $toDecimal: "$amount" }, 100] }] }] };
  const rows = await ledgerModel.aggregate([
    { $match: { account: { $in: ids } } },
    { $group: { _id: "$account", total: { $sum: {
      $cond: [{ $eq: ["$type", "CREDIT"] }, paise, { $multiply: [-1, paise] }]
    } } } }
  ]).session(session ?? null);
  const balances = new Map(ids.map(id => [String(id), 0]));
  for (const row of rows) {
    const balance = Number(row.total);
    if (!Number.isSafeInteger(balance)) throw new Error("Invalid ledger balance");
    balances.set(String(row._id), balance);
  }
  return balances;
};
accountSchema.methods.balancePaise = async function (session) {
  const balances = await this.constructor.balancesPaise([this._id], session);
  return balances.get(String(this._id));
};
accountSchema.methods.getBalance = async function () {
  return (await this.balancePaise()) / 100;
};
module.exports = mongoose.model("account", accountSchema);
