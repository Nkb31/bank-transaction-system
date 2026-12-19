const Review = require("../models/review.model");

const hour = 3600000;
const size = 15;

async function reviewQueue(status, page, order, hours, now = new Date()) {
  const sort = order === "oldest" ? { openedAt: 1, _id: 1 } : { transferredAt: -1, _id: -1 };
  const skip = (page - 1) * size;
  if (status !== "OPEN") {
    const rows = await Review.find({ status }).sort(sort).skip(skip).limit(size).lean();
    return { rows };
  }

  // Use the current review cycle. Transfer time may predate screening by weeks.
  const cutoff = n => new Date(+now - n * hour);
  const [result] = await Review.aggregate([
    { $match: { status } },
    { $set: { openedAt: { $ifNull: [{ $arrayElemAt: ["$history.at", -1] }, "$createdAt"] } } },
    { $facet: {
      rows: [
        ...(hours ? [{ $match: { openedAt: { $lte: cutoff(hours) } } }] : []),
        { $sort: sort }, { $skip: skip }, { $limit: size },
      ],
      totals: [{ $group: { _id: null, all: { $sum: 1 },
        day: { $sum: { $cond: [{ $lte: ["$openedAt", cutoff(24)] }, 1, 0] } },
        threeDays: { $sum: { $cond: [{ $lte: ["$openedAt", cutoff(72)] }, 1, 0] } },
      } }],
    } },
  ]);
  const { all = 0, day = 0, threeDays = 0 } = result.totals[0] ?? {};
  return { rows: result.rows, waiting: { asOf: now, counts: { 0: all, 24: day, 72: threeDays } } };
}

module.exports = reviewQueue;
