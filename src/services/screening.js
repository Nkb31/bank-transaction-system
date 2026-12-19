const { features, validFeatures } = require("./features");
const Account = require("../models/account.model");
const Transaction = require("../models/transaction.model");
const Review = require("../models/review.model");
const infer = require("./infer");

function isReviewer(user) {
  return (process.env.BTS_REVIEWER_IDS || "").split(",")
    .some(id => id.trim() === String(user._id));
}

// MongoDB's transaction ID doubles as the unique review key, including on retries.
async function screen(row) {
  const sender = await Account.findById(row.fromAccount).select("user currency").lean();
  if (!sender || sender.currency !== "INR") return { status: "EXCLUDED" };
  const ids = await Account.distinct("_id", { user: sender.user, currency: "INR" });
  if (ids.some(id => id.equals(row.toAccount))) return { status: "EXCLUDED" };
  const earlier = await Transaction.find({
    fromAccount: { $in: ids }, toAccount: { $nin: ids }, status: "COMPLETED",
    $or: [{ createdAt: { $lt: row.createdAt } }, { createdAt: row.createdAt, _id: { $lt: row._id } }],
  }).sort({ createdAt: -1, _id: -1 }).limit(100).select("amount amountPaise").lean();
  const history = earlier.map(r => r.amountPaise ?? Math.round(r.amount * 100)).filter(n => n > 0);
  if (history.length < 20) return { status: "LIMITED" };
  const amount = row.amountPaise ?? Math.round(row.amount * 100);
  const result = await infer("preview", { amount, history, note: "" });
  if (typeof result?.flagged !== "boolean" || !result.version) return null;
  const assessment = {
    status: result.flagged ? "OPEN" : "NORMAL", version: result.version,
    anomalyScore: result.anomalyScore, isolated: result.isolated,
    baseLogOdds: result.baseLogOdds, medianImpact: result.medianImpact, thirdLargestImpact: result.thirdLargestImpact,
    amountPaise: amount, transferredAt: row.createdAt, ...features(history, amount),
  };
  return validFeatures(assessment) ? assessment : null;
}

let running;
async function batch() {
  const rows = await Transaction.aggregate([
    { $match: { status: "COMPLETED", transactionType: "TRANSFER" } },
    { $sort: { createdAt: -1, _id: -1 } },
    { $lookup: { from: Review.collection.name, localField: "_id", foreignField: "_id", as: "review" } },
    { $match: { "review.0": { $exists: false } } },
    { $limit: 26 },
    { $project: { fromAccount: 1, toAccount: 1, amount: 1, amountPaise: 1, createdAt: 1 } },
  ]);
  let processed = 0;
  for (const row of rows.slice(0, 25)) {
    const assessment = await screen(row);
    if (!assessment) return { processed, offline: true, more: true };
    await Review.updateOne({ _id: row._id }, { $setOnInsert: assessment }, { upsert: true });
    processed++;
  }
  return { processed, more: rows.length > 25 };
}

function scan() {
  if (!running) running = batch().finally(() => { running = undefined; });
  return running;
}

module.exports = { isReviewer, scan, screen };
