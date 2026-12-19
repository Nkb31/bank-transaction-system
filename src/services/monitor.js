const mongoose = require("mongoose");
const { randomUUID } = require("node:crypto");
const Review = require("../models/review.model");
const { scan } = require("./screening");
const { validFeatures } = require("./features");

const State = mongoose.model("screeningState", new mongoose.Schema({
  _id: String, owner: String, until: Date, lastRun: Date, processed: Number,
  queue: { type: new mongoose.Schema({
    active: Boolean, status: String, queuedAt: Date, due: Date, processed: Number, failures: Number,
  }, { _id: false }) },
  warehouse: mongoose.Schema.Types.Mixed, warehouseError: Boolean,
  outcome: String, more: Boolean, drift: mongoose.Schema.Types.Mixed,
}));
const key = "screening";
const windowSize = 100;

// Maximum separation of two empirical cumulative distributions, including tied values.
function distance(previous, latest) {
  const sorted = [...previous, ...latest].sort((a,b) => a-b);
  let largest = 0;
  const cdf = (values, x) => values.filter(v => v <= x).length / values.length;
  for (const x of sorted) largest = Math.max(largest, Math.abs(cdf(previous,x) - cdf(latest,x)));
  return Number(largest.toFixed(4));
}

function compare(rows) {
  const result = { samples: rows.length, required: 2 * windowSize };
  if (rows.length < result.required) return result;
  const scores = ["medianRatio", "thirdLargestRatio"].map(field => {
    const values = rows.map(r => r[field]);
    return distance(values.slice(windowSize), values.slice(0, windowSize));
  });
  return { ...result, median: scores[0], third: scores[1], shifted: Math.max(...scores) >= 0.2 };
}

async function drift() {
  const last = await Review.findOne({ version: { $exists: true } }).sort({ createdAt: -1, _id: -1 }).lean();
  if (!last) return compare([]);
  const rows = await Review.find({ version: last.version })
    .sort({ transferredAt: -1, _id: -1 }).limit(windowSize * 2)
    .select("medianRatio thirdLargestRatio historySize featureVersion version anomalyScore isolated").lean();
  return { version: last.version, ...compare(rows.filter(validFeatures)) };
}

function interval() {
  const seconds = Number(process.env.BTS_SCAN_SECONDS);
  return Number.isInteger(seconds) && seconds >= 30 && seconds <= 86400 ? seconds : 0;
}

async function enqueue() {
  const now = new Date();
  try {
    const row = await State.findOneAndUpdate({ _id: key, "queue.active": { $ne: true } }, {
      $setOnInsert: { until: new Date(0), lastRun: new Date(0) },
      $set: { queue: { active: true, status: "queued", queuedAt: now, due: now, processed: 0, failures: 0 } },
    }, { upsert: true, returnDocument: "after" });
    return row.queue;
  } catch (error) {
    if (error.code !== 11000) throw error;
    return queueStatus();
  }
}

async function queueStatus() {
  return (await State.findById(key).select("queue").lean())?.queue ?? null;
}

function advance(queue, result, now = Date.now()) {
  const failed = result.outcome !== "complete";
  const failures = failed ? queue.failures + 1 : 0;
  const active = failures < 5 && (failed || result.more);
  return {
    queuedAt: queue.queuedAt, processed: queue.processed + result.processed, failures, active,
    status: failed ? (active ? "retrying" : "failed") : active ? "queued" : "completed",
    due: active ? new Date(now + (failed ? 10000 * 2 ** (failures - 1) : 1000)) : null,
  };
}

async function work() {
  try { await run(false, true); }
  catch (error) { require("./log").log.error({ type: error.name }, "Background screening failed"); }
  const delay = await queueStatus().then(q => q?.active ? 2000 : 10000, () => 10000);
  setTimeout(work, delay).unref();
}

async function run(scheduled = false, background = false) {
  const now = new Date();
  const owner = randomUUID();
  const filter = { _id: key, until: { $lte: now } };
  if (background) {
    filter["queue.active"] = true;
    filter["queue.due"] = { $lte: now };
  } else filter["queue.active"] = { $ne: true };
  if (scheduled) filter.lastRun = { $lte: new Date(+now - interval() * 1000) };
  // The unique singleton prevents two API replicas starting the same scheduled batch.
  if (!background) try {
    await State.updateOne({ _id: key }, { $setOnInsert: { until: new Date(0), lastRun: new Date(0) } }, { upsert: true });
  } catch (error) {
    if (error.code !== 11000) throw error;
  }
  const lease = await State.findOneAndUpdate(filter, { $set: {
    owner, until: new Date(+now + 180000), ...(background && { "queue.status": "running" }),
  } }, { returnDocument: "before" });
  if (!lease) return { busy: true };
  let update = { outcome: "failed", processed: 0, more: true };
  try {
    const result = await scan();
    update = { ...result, outcome: result.offline ? "offline" : "complete", drift: await drift() };
    // Avoid rebuilding the entire reporting window for every intermediate batch.
    if (background && result.more && !result.offline) return result;
    try {
      update.warehouse = await require("./warehouse").build();
      update.warehouseError = false;
    } catch (error) {
      // Preserve the last complete snapshot even if reporting fails.
      update.warehouseError = true;
      require("./log").log.error({ type: error.name }, "Warehouse refresh failed");
    }
    return result;
  } finally {
    if (background) update.queue = advance(lease.queue, update);
    await State.updateOne({ _id: key, owner }, { $set: { ...update, until: new Date(0), lastRun: new Date() } });
  }
}

function schedule() {
  work();
  const seconds = interval();
  if (!seconds) return;
  async function tick() {
    try { await run(true); }
    catch (error) { require("./log").log.error({ type: error.name }, "Scheduled scan failed"); }
    setTimeout(tick, seconds * 1000).unref();
  }
  tick();
}

async function monitoring() {
  const latest = await State.findById(key).select("-owner -_id").lean();
  return { seconds: interval(), ...latest };
}
module.exports = { compare, interval, run, schedule, monitoring, advance, enqueue, queueStatus };
