const mongoose = require("mongoose");
const transactionSchema = new mongoose.Schema(
  {
    fromAccount: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "account",
      required: [true, "Transaction must be associated with a from account"],
      index: true,
    },
    toAccount: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "account",
      required: [true, "Transaction must be associated with a to account"],
      index: true,
    },
    status: {
      type: String,
      enum: {
        values: ["PENDING", "COMPLETED", "FAILED", "REVERSED"],
        message: "Status can be either PENDING, COMPLETED, FAILED or REVERSED",
      },
      default: "PENDING",
    },
    amountPaise: { type: Number, min: 1, validate: Number.isSafeInteger },
    transactionType: { type: String, enum: ["TRANSFER", "DEPOSIT", "INITIAL"] },
    category: { type: String, maxlength: 32 },
    conceptsV1: { type: [String], select: false, default: undefined },
    description: { type: String, maxlength: 120 },
    amount: {
      type: Number,
      required: [true, "Amount is required for creating a transaction"],
      min: [0, "Transaction amount cannot be negative"],
    },
    idempotencyKey: {
      type: String,
      required: [
        true,
        "Idempotency Key is required for creating a transaction",
      ],
      index: true,
      unique: true,
    },
  },
  {
    timestamps: true,
  },
);

transactionSchema.pre("validate", function () {
  if (this.transactionType === "TRANSFER" && (this.isNew || this.isModified("description") || this.isModified("category")))
    this.conceptsV1 = require("../services/semantic").vector([this.category, this.description].join(" "));
});

transactionSchema.index({ fromAccount: 1, createdAt: -1 });
transactionSchema.index({ toAccount: 1, createdAt: -1 });
transactionSchema.index({ transactionType: 1, status: 1, createdAt: -1, _id: -1 });
const transactionModel = mongoose.model("transaction", transactionSchema);

module.exports = transactionModel;
