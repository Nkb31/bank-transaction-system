const router = require("express").Router();
const mongoose = require("mongoose");
const { authMiddleware } = require("../middleware/auth.middleware");
const { isReviewer } = require("../services/screening");
const { run, monitoring, enqueue, queueStatus } = require("../services/monitor");
const Review = require("../models/review.model");
const infer = require("../services/infer");
const { validFeatures } = require("../services/features");

router.use(authMiddleware, (req, res, next) => {
  res.set("Cache-Control", "no-store");
  if (!isReviewer(req.user)) return res.sendStatus(403);
  next();
});

router.get("/events", require("../services/live").reviews);

router.get("/stream", async (req, res) => {
  const { failure = "", page = "1" } = req.query;
  if (!["", "Ledger mismatch", "Processing error", "Scoring unavailable"].includes(failure)
    || typeof page !== "string" || !/^[1-9]\d{0,5}$/.test(page)) return res.sendStatus(400);
  res.json(await require("../services/streamReport")(new Date(), failure, Number(page)));
});

router.post("/stream/recover", async (req, res) => {
  const items = req.body?.items;
  if (!Array.isArray(items) || !items.length || items.length > 25
    || items.some(item => !mongoose.isObjectIdOrHexString(item?.id)
      || !Number.isSafeInteger(item.revision) || item.revision < 0)
    || new Set(items.map(item => item.id.toLowerCase())).size !== items.length) return res.sendStatus(400);
  const queued = await require("../services/paymentEvents").replayBatch(items, req.user._id);
  if (!queued) return res.status(409).json({ message: "Batch changed. Refresh and retry." });
  res.status(202).json({ queued: items.length });
});

router.post("/stream/:id/replay", async (req, res) => {
  const { revision } = req.body ?? {};
  if (!mongoose.isObjectIdOrHexString(req.params.id) || !Number.isSafeInteger(revision) || revision < 0)
    return res.sendStatus(400);
  const queued = await require("../services/paymentEvents").replay(req.params.id, revision, req.user._id);
  if (!queued) return res.status(409).json({ message: "Event changed or already queued. Refresh the stream." });
  res.sendStatus(202);
});

router.post("/activity", async (req, res) => {
  const { history } = req.body ?? {};
  if (!Array.isArray(history) || history.length !== 5 || !history.some(Boolean) ||
      !history.every(n => Number.isInteger(n) && n >= 0 && n <= 100)) return res.sendStatus(400);
  const result = await infer("activity", { history });
  if (!result?.segments?.length || !Number.isFinite(result.probability))
    return res.status(503).json({ message: "Activity model unavailable. Check the local ML service." });
  res.json(result);
});

router.post("/lab", async (req, res) => {
  const { scenario, seed } = req.body ?? {};
  if (!["ordinary", "loop", "burst", "collection"].includes(scenario) ||
      !Number.isInteger(seed) || seed < 0 || seed > 99999) return res.sendStatus(400);
  const simulation = await infer("lab", { scenario, seed });
  if (!simulation?.models?.length || !simulation.events?.length)
    return res.status(503).json({ message: "Simulation unavailable. Check the local lab models and retry." });
  res.json(simulation);
});

router.get("/network", async (req, res) => {
  const days = req.query.days ?? "7";
  if (!["7", "30"].includes(days)) return res.sendStatus(400);
  res.json(await require("../services/network").network(Number(days)));
});

router.post("/queue", async (req, res) => res.status(202).json(await enqueue()));
router.get("/queue", async (req, res) => res.json(await queueStatus()));

router.post("/scan", async (req, res) => {
  const result = await run();
  if (result.busy) return res.status(409).json({ message: "A scan is running. Refresh in a moment." });
  res.json(result);
});

router.get("/", async (req, res) => {
  const page = Number(req.query.page ?? 1);
  const status = req.query.status ?? "OPEN";
  const order = req.query.order ?? "newest";
  const hours = req.query.hours ?? "0";
  if (!["newest", "oldest"].includes(order) || !["0", "24", "72"].includes(hours)
    || (status !== "OPEN" && (order !== "newest" || hours !== "0"))) return res.sendStatus(400);
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000 ||
    !["OPEN", "SUSPICIOUS", "CLEARED"].includes(status)) return res.sendStatus(400);
  const [{ rows, waiting }, groups] = await Promise.all([
    require("../services/reviewQueue")(status, page, order, Number(hours)),
    Review.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
  ]);
  const counts = Object.fromEntries(groups.map(g => [g._id, g.count]));
  const health = await infer("health");
  const state = await monitoring();
  const alerts = [];
  if (!health) alerts.push("Model service unavailable. Scoring will need a retry.");
  if (state.queue?.status === "failed") alerts.push("Background screening stopped after five failed attempts. Check the service and requeue.");
  if (state.warehouseError) alerts.push("Reporting refresh failed. The previous snapshot is shown.");
  if (state.drift?.shifted) alerts.push("Feature distribution changed. Review recent screening data.");
  res.json({ rows, waiting, counts, alerts, inference: health?.inference ?? null, assistant: health?.assistant ?? null, metrics: health?.metrics ?? null, monitoring: state });
});

router.post("/:id/decision", async (req, res) => {
  const { status, reason, revision } = req.body ?? {};
  if (!mongoose.isObjectIdOrHexString(req.params.id) ||
      !["CLEARED", "SUSPICIOUS", "OPEN"].includes(status) ||
      !Number.isSafeInteger(revision) || revision < 0 ||
      typeof reason !== "string" || !reason.trim() || reason.length > 500) {
    return res.status(400).json({ message: "Choose a decision and enter a reason." });
  }
  const previous = status === "OPEN" ? { $in: ["SUSPICIOUS", "CLEARED"] } : "OPEN";
  const updated = await Review.findOneAndUpdate({
    _id: req.params.id, revision, status: previous,
  }, {
    $set: { status }, $inc: { revision: 1 },
    $push: { history: { reviewer: req.user._id, at: new Date(), status, reason: reason.trim() } },
  }, { returnDocument: "after", runValidators: true });
  if (!updated) return res.status(409).json({ message: "Case changed. Refresh before reviewing again." });
  res.json({ status: updated.status });
});

// Only the latest disposition and the two training features leave the review queue.
router.get("/feedback", async (req, res) => {
  const cursor = Review.find({ status: { $in: ["CLEARED", "SUSPICIOUS"] } })
    .select("-_id medianRatio thirdLargestRatio version status featureVersion historySize anomalyScore isolated").lean().cursor();
  res.attachment("review-feedback.jsonl").type("application/x-ndjson");
  for await (const row of cursor) {
    if (res.destroyed) break;
    if (!validFeatures(row)) continue;
    const { medianRatio, thirdLargestRatio, version, status } = row;
    res.write(JSON.stringify({ medianRatio, thirdLargestRatio, version, status }) + "\n");
  }
  res.end();
});
module.exports = router;
