const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const { Event, processEvent } = require("../src/services/paymentEvents");
const stream = require("../src/services/paymentStream");
const Ledger = require("../src/models/ledger.model");
const Review = require("../src/models/review.model");
const { Job } = require("../src/services/mailQueue");
const { Audit } = require("../src/models/banking");

module.exports = async function testStream(t, url, headers, user) {
  const endpoint = url.replace("/transactions", "/reviews/stream");
  const send = (id, revision) => fetch(endpoint + "/" + id + "/replay",
    { headers, method: "POST", body: JSON.stringify({ revision }) });
  const read = async () => (await fetch(endpoint, { headers })).json();
  const recover = items => fetch(endpoint + "/recover", {
    method: "POST", headers, body: JSON.stringify({ items }),
  });
  const events = await Event.find().sort({ posted: 1 });
  assert.equal(events.length, 4, "one deposit, two transfers and one scheduled transfer");
  const redis = process.env.TEST_REDIS_URL ? require("../src/services/cache").start() : null;
  assert.equal((await fetch(endpoint)).status, 401);
  assert.equal((await fetch(endpoint, { headers })).status, 403);
  assert.equal((await send(events[0].id, 0)).status, 403);
  assert.equal((await recover([])).status, 403);
  process.env.BTS_REVIEWER_IDS = user.id;
  t.after(() => { process.env.BTS_REVIEWER_IDS = ""; });
  const realFetch = global.fetch;
  let online = false;
  t.mock.method(global, "fetch", (target, options) => {
    if (String(target).endsWith("/preview")) {
      if (!online) throw new Error("offline");
      return Response.json({ flagged: true, version: "test", anomalyScore: .99 });
    }
    return realFetch(target, options);
  });
  const ledgerCount = await Ledger.countDocuments();
  const receiptCount = await Job.countDocuments();
  const existing = await Review.findById(events[1].id).lean();
  await stream.tick(redis);
  const initial = await read();
  assert.equal(initial.mode, redis ? "Redis Streams" : "MongoDB");
  assert.equal(initial.series.length, 60);
  const sum = (report, field) => report.series.reduce((n, item) => n + Number(item[field]), 0);
  assert.equal(sum(initial, "payments"), 4);
  assert.equal(sum(initial, "transfers"), 3);
  assert.equal(sum(initial, "value"), 9100);
  assert.ok(initial.counts.retry > 0);
  assert.equal(initial.coverage.hour.unresolved, initial.counts.retry);
  assert.equal(initial.coverage.comparison, "incomplete");
  if (redis) {
    assert.ok(await redis.xlen(stream.key()) >= 4);
    assert.equal((await redis.xpending(stream.key(), "analytics-v1"))[0], 0);
  }
  const stalled = await Event.findOne({ status: "retry" });
  for (let attempt = 2; attempt <= 5; attempt++) {
    await Event.updateOne({ _id: stalled._id }, { $set: { due: new Date(0) } });
    assert.equal(await processEvent(stalled.id, 0), true);
    const state = await Event.findById(stalled.id);
    assert.equal(state.attempts, attempt);
    assert.equal(state.status, attempt === 5 ? "failed" : "retry");
    assert.equal(state.reason, "Scoring unavailable");
  }
  assert.equal(await processEvent(stalled.id, 0), false);
  assert.equal(sum(await read(), "value"), 9100);
  online = true;
  assert.equal((await send(stalled.id, 0)).status, 202);
  await Event.updateMany({ status: "retry" }, { $set: { due: new Date(0) } });
  await stream.tick({ status: "end" });
  const recovered = await read();
  assert.equal(recovered.mode, "MongoDB fallback");
  assert.equal(recovered.outstanding, 0);
  assert.equal(recovered.failed.length, 0);
  assert.equal(sum(recovered, "payments"), 4);
  assert.equal(sum(recovered, "flagged"), 3);
  assert.equal(recovered.coverage.hour.scored, 3);
  assert.equal(recovered.coverage.hour.rate, 1);
  assert.equal(recovered.versions.reduce((sum, row) => sum + row.scored, 0), 3);
  assert.equal(recovered.coverage.comparison, recovered.versions.length > 1 ? "versions" : "insufficient");
  assert.deepEqual(await Review.findById(existing._id).lean(), existing);
  assert.equal((await send(events[1].id, -1)).status, 400);
  const attempts = await Promise.all([send(events[1].id, 0), send(events[1].id, 0)]);
  assert.deepEqual(attempts.map(r => r.status).sort(), [202, 409]);
  assert.equal(await Audit.countDocuments({ resource: events[1]._id, action: "analytics replay queued" }), 1);
  assert.equal(await processEvent(events[1].id, 0), false);
  const race = await Promise.all([processEvent(events[1].id, 1), processEvent(events[1].id, 1)]);
  assert.equal(race.filter(Boolean).length, 1);
  assert.equal(sum(await read(), "value"), 9100);
  assert.deepEqual(await Review.findById(existing._id).lean(), existing);
  // An abandoned publication lease is recoverable even if the Redis key is lost.
  await Event.updateOne({ _id: events[0]._id }, { $set: { status: "published", owner: "old", due: new Date(0) } });
  if (redis) await redis.del(stream.key());
  await stream.tick(redis);
  await stream.tick(redis);
  assert.equal((await Event.findById(events[0]._id)).status, "complete");
  const invalid = await Event.create({ _id: new mongoose.Types.ObjectId(), posted: new Date() });
  await stream.tick(null);
  const quality = await read();
  assert.equal(quality.mismatches, 1);
  assert.equal(quality.failed[0]._id, invalid.id);
  assert.equal(sum(quality, "payments"), 4);
  assert.equal((await fetch(endpoint + "?page=0", { headers })).status, 400);
  assert.equal((await fetch(endpoint + "?failure=unknown", { headers })).status, 400);
  const outages = await Event.insertMany(Array.from({ length: 26 }, () => ({
    _id: new mongoose.Types.ObjectId(), posted: new Date(), status: "failed", reason: "Scoring unavailable",
  })));
  const items = outages.map(row => ({ id: row.id, revision: 0 }));
  const second = await (await fetch(endpoint + "?failure=Scoring%20unavailable&page=2", { headers })).json();
  assert.equal(second.failures["Scoring unavailable"], 26);
  assert.equal(second.failed.length, 1);
  assert.equal(second.failed[0].reason, "Scoring unavailable");
  assert.equal((await recover(items)).status, 400);
  assert.equal((await recover([items[0], items[0]])).status, 400);
  assert.equal((await recover([items[0], { id: invalid.id, revision: 0 }])).status, 409);
  assert.equal((await Event.findById(items[0].id)).status, "failed");
  assert.equal((await recover(items.slice(0, 2))).status, 202);
  assert.equal((await recover(items.slice(1, 3))).status, 409);
  assert.equal((await Event.findById(items[2].id)).status, "failed");
  assert.equal(await Audit.countDocuments({ action: "analytics replay queued",
    resource: { $in: items.map(item => item.id) } }), 2);
  await Event.updateOne({ _id: events[1]._id }, { $set: { modelVersion: "alternate" } });
  assert.equal((await read()).coverage.comparison, "versions");
  assert.equal(await Ledger.countDocuments(), ledgerCount);
  assert.equal(await Job.countDocuments(), receiptCount);
};
