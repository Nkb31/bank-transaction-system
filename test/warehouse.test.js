const test = require("node:test");
const assert = require("node:assert/strict");
const { transform, startOfWindow } = require("../src/services/warehouse");
const { features } = require("../src/services/features");

test("reporting reconciles rejected rows and separates legacy scores, pending work and disagreements", async () => {
  const now = new Date("2026-03-01T18:30:00Z");
  assert.equal(startOfWindow(now).toISOString(), "2026-01-31T18:30:00.000Z");
  const row = { createdAt: now, amount: 10, amountPaise: 1000 };
  const review = { ...features(Array(20).fill(500), 1000), transferredAt: now, amountPaise: 1000,
    version: "v1", status: "CLEARED", isolated: false };
  const data = [row, { ...row, review }, { ...row, review: { ...review, version: "v2",
    status: "NORMAL", featureVersion: undefined, isolated: undefined } },
    { ...row, amount: 99 }, { ...row, review: { ...review, historySize: 19 } },
    { ...row, review: { ...review, amountPaise: 1 } }];
  const result = await transform(data, now);
  assert.deepEqual(result.rejected, { amount: 1, features: 1, mismatch: 1 });
  assert.equal(result.extracted, 6);
  assert.equal(result.accepted, 3);
  assert.equal(result.daily[0].date, "2026-03-02");
  assert.equal(result.daily[0].waiting, 1);
  assert.equal(result.daily[1].cleared, 1);
  assert.equal(result.daily[1].disagreements, 1);
  assert.equal(result.daily[2].compared, 0);
  assert.deepEqual(await transform(data, now), result);
});
