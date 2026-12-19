const { Event } = require("./paymentEvents");
const stream = require("./paymentStream");
const coverage = require("./streamCoverage");

const minute = 60000;

async function report(now = new Date(), failure = "", page = 1) {
  const start = new Date(Math.floor(+now / minute) * minute - 59 * minute);
  const [analytics, queue, failed, recent] = await Promise.all([
    Event.aggregate([
      { $match: { posted: { $gte: start, $lte: now }, checked: { $type: "date" } } },
      { $facet: { minutes: [
      { $group: {
        _id: { $dateTrunc: { date: "$posted", unit: "minute" } },
        payments: { $sum: 1 },
        transfers: { $sum: { $cond: [{ $eq: ["$kind", "transfer"] }, 1, 0] } },
        value: { $sum: { $cond: [{ $eq: ["$kind", "transfer"] }, { $toDecimal: "$amountPaise" }, 0] } },
        flagged: { $sum: { $cond: [{ $eq: ["$signal", "flagged"] }, 1, 0] } },
        scored: { $sum: { $cond: [{ $in: ["$signal", ["normal", "flagged"]] }, 1, 0] } },
        limited: { $sum: { $cond: [{ $eq: ["$signal", "limited"] }, 1, 0] } },
        excluded: { $sum: { $cond: [{ $eq: ["$signal", "excluded"] }, 1, 0] } },
      } },
      { $set: { value: { $toString: "$value" } } },
      ], versions: [
        { $match: { signal: { $in: ["normal", "flagged"] } } },
        { $group: { _id: { $ifNull: ["$modelVersion", null] }, scored: { $sum: 1 },
          flagged: { $sum: { $cond: [{ $eq: ["$signal", "flagged"] }, 1, 0] } } } },
        { $sort: { scored: -1, _id: 1 } },
      ] } },
    ]),
    Event.aggregate([
      { $match: { status: { $in: ["pending", "published", "running", "retry", "failed"] } } },
      { $group: { _id: "$status", total: { $sum: 1 }, oldest: { $min: "$queuedAt" },
        scoring: { $sum: { $cond: [{ $eq: ["$reason", "Scoring unavailable"] }, 1, 0] } },
        mismatches: { $sum: { $cond: [{ $eq: ["$reason", "Ledger mismatch"] }, 1, 0] } } } },
    ]),
    Event.find({ status: "failed", ...(failure && { reason: failure }) })
      .sort({ updatedAt: -1, _id: -1 }).skip((page - 1) * 25).limit(25)
      .select("posted revision status reason attempts").lean(),
    Event.find({ status: "complete" }).sort({ updatedAt: -1 }).limit(10)
      .select("posted revision status kind signal amountPaise finished").lean(),
  ]);
  const [{ minutes, versions }] = analytics;
  const byMinute = new Map(minutes.map(r => [+r._id, r]));
  const series = Array.from({ length: 60 }, (_, i) => {
    const time = +start + i * minute;
    const row = byMinute.get(time);
    return { time, payments: row?.payments ?? 0, transfers: row?.transfers ?? 0,
      scored: row?.scored ?? 0, limited: row?.limited ?? 0, excluded: row?.excluded ?? 0,
      value: row?.value ?? "0", flagged: row?.flagged ?? 0 };
  });
  const counts = Object.fromEntries(queue.map(r => [r._id, r.total]));
  const waiting = queue.filter(r => r._id !== "failed");
  const oldest = Math.min(...waiting.map(r => +r.oldest));
  const stopped = queue.find(r => r._id === "failed") ?? { total: 0, scoring: 0, mismatches: 0 };
  const failures = { "Scoring unavailable": stopped.scoring, "Ledger mismatch": stopped.mismatches,
    "Processing error": stopped.total - stopped.scoring - stopped.mismatches };
  const screening = coverage(series);
  if (!screening.hour.unresolved && (versions.length > 1 || versions[0]?._id === null))
    screening.comparison = "versions";
  return { mode: stream.mode(), now, series, coverage: screening, versions, failures, page, failure, counts, failed, recent,
    outstanding: waiting.reduce((n,r) => n + r.total, 0),
    oldestSeconds: waiting.length ? Math.max(0, Math.floor((now - oldest) / 1000)) : 0,
    mismatches: queue.reduce((n,r) => n + r.mismatches, 0) };
}

module.exports = report;
