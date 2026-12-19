const Transaction = require("../models/transaction.model");
const Review = require("../models/review.model");
const { validFeatures, featureVersion } = require("./features");

const day = 86400000;
const offset = 330 * 60000;
const localDay = time => new Date(+time + offset).toISOString().slice(0, 10);

// Limit the reporting window to today and the previous 29 IST calendar days.
function startOfWindow(now) {
  return new Date(Math.floor((+now + offset) / day) * day - offset - 29 * day);
}

async function transform(rows, now) {
  const buckets = new Map();
  let extracted = 0;
  const rejected = { amount: 0, features: 0, mismatch: 0 };
  for await (const row of rows) {
    extracted++;
    const amount = row.amountPaise ?? Math.round(row.amount * 100);
    const review = row.review;
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount / 100 !== row.amount) {
      rejected.amount++;
      continue;
    }
    const status = review?.status ?? "WAITING";
    const scored = ["NORMAL", "OPEN", "CLEARED", "SUSPICIOUS"].includes(status);
    if (review && (!scored && !["LIMITED", "EXCLUDED"].includes(status) ||
        scored && (review.amountPaise !== amount || +review.transferredAt !== +row.createdAt))) {
      rejected.mismatch++;
      continue;
    }
    if (scored && !validFeatures(review)) {
      rejected.features++;
      continue;
    }
    const date = localDay(row.createdAt);
    const version = scored ? review.version : null;
    const key = JSON.stringify([date, version]);
    if (!buckets.has(key)) buckets.set(key, {
      date, version, count: 0, amount: 0, scored: 0, flagged: 0, open: 0, cleared: 0,
      suspicious: 0, waiting: 0, limited: 0, excluded: 0, compared: 0, disagreements: 0,
    });
    const bucket = buckets.get(key);
    bucket.count++;
    bucket.amount += amount;
    if (!Number.isSafeInteger(bucket.amount)) throw new Error("Unsafe aggregate amount");
    if (status !== "NORMAL") bucket[status.toLowerCase()]++;
    if (!scored) continue;
    bucket.scored++;
    const flagged = status !== "NORMAL";
    if (flagged) bucket.flagged++;
    if (typeof review.isolated === "boolean") {
      bucket.compared++;
      if (review.isolated !== flagged) bucket.disagreements++;
    }
  }
  const daily = [...buckets.values()].sort((a, b) => a.date.localeCompare(b.date));
  const accepted = daily.reduce((n, bucket) => n + bucket.count, 0);
  if (accepted + Object.values(rejected).reduce((a,b) => a+b, 0) !== extracted)
    throw new Error("Reporting count mismatch");
  return { asOf: now, start: localDay(startOfWindow(now)), end: localDay(now),
    extracted, accepted, rejected, featureVersion, daily };
}

async function build(now = new Date()) {
  const rows = Transaction.aggregate([
    { $match: { transactionType: "TRANSFER", status: "COMPLETED",
      createdAt: { $gte: startOfWindow(now), $lte: now } } },
    { $project: { createdAt: 1, amount: 1, amountPaise: 1 } },
    { $lookup: { from: Review.collection.name, localField: "_id", foreignField: "_id",
      pipeline: [{ $project: { _id: 0, status: 1, amountPaise: 1, transferredAt: 1, version: 1,
        historySize: 1, medianRatio: 1, thirdLargestRatio: 1, isolated: 1, anomalyScore: 1, featureVersion: 1 } }],
      as: "reviews" } },
    { $set: { review: { $first: "$reviews" } } },
    { $unset: ["reviews", "_id"] },
  ]).option({ maxTimeMS: 30000 }).cursor({ batchSize: 500 });
  return transform(rows, now);
}

module.exports = { build, transform, startOfWindow };
