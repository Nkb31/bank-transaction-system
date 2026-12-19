const Account = require("../models/account.model");
const Transaction = require("../models/transaction.model");
const { summarize, month } = require("../services/analytics");

const { cached, keyFor } = require("./cache");

async function activityFor(user, accounts, now = new Date()) {
  const ids = accounts?.map(a => a._id) ?? await Account.distinct("_id", { user, currency: "INR" });
  const start = new Date(month(now) + "-01T00:00:00Z");
  start.setUTCMonth(start.getUTCMonth() - 5);
  start.setUTCMinutes(-330);
  const rows = await Transaction.find({
    status: "COMPLETED", createdAt: { $gte: start, $lte: now },
    $or: [{ fromAccount: { $in: ids } }, { toAccount: { $in: ids } }],
  }).select("fromAccount toAccount amount amountPaise createdAt category description transactionType status")
    .sort({ createdAt: 1, _id: 1 }).lean();
  if (rows.some(row => !row.transactionType)) {
    const User = require("../models/user.models");
    const system = await User.distinct("_id", { systemUser: true });
    const funding = new Set((await Account.distinct("_id", { user: { $in: system } })).map(String));
    for (const row of rows) {
      if (!row.transactionType && funding.has(String(row.fromAccount))) row.transactionType = "DEPOSIT";
    }
  }
  return { ids, rows, now };
}

function validRange(range, expected, signed = false) {
  return range && [range.low, range.estimate, range.high].every(Number.isSafeInteger) &&
    (signed || range.low >= 0) && range.low <= range.estimate && range.estimate <= range.high &&
    range.estimate === expected && Number.isFinite(range.coverage) && range.coverage >= 0 && range.coverage <= 1;
}

async function forecastFor(ids, rows, now, includeIncome = false) {
  const report = summarize(ids, rows, now);
  const amounts = report.months.slice(0, 5).map(m => m.outgoing);
  if (amounts.every(n => n > 0 && Number.isSafeInteger(n))) {
    const incoming = report.months.slice(0, 5).map(m => m.incoming);
    const paired = includeIncome && incoming.every(n => n > 0 && Number.isSafeInteger(n));
    const prediction = await require("./infer")("spending", paired ? { amounts, incoming } : { amounts });
    if (Number.isSafeInteger(prediction?.estimate) && prediction.estimate > 0) {
      report.pattern = prediction.pattern;
      report.forecast = prediction.estimate;
      report.method = prediction.method;
      const ranges = prediction.ranges;
      if (validRange(ranges?.outgoing, prediction.estimate)) {
        report.ranges = { outgoing: ranges.outgoing };
        const mean = Math.round(incoming.reduce((sum, value) => sum + value, 0) / 5);
        if (paired && validRange(ranges.incoming, mean) && validRange(ranges.net, mean - prediction.estimate, true)) {
          report.ranges.incoming = ranges.incoming;
          report.ranges.net = ranges.net;
        }
      }
    }
  }
  if (report.forecast !== null) report.method ??= "Four-month average";
  return report;
}

async function reportFor(user) {
  const accounts = await Account.find({ user, currency: "INR" }).select("_id postingVersion").lean();
  const now = new Date();
  return cached(keyFor(user, accounts, month(now)), async () => {
    const { ids, rows } = await activityFor(user, accounts, now);
    return forecastFor(ids, rows, now);
  });
}
module.exports = { reportFor, activityFor, forecastFor };
