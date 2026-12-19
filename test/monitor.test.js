const { compare, interval } = require("../src/services/monitor");
const assert = require("node:assert/strict");
const test = require("node:test");

test("drift waits for complete windows and handles ties", () => {
  const same = Array(200).fill({ medianRatio: 1, thirdLargestRatio: 0.8 });
  assert.equal(compare(same.slice(1)).shifted, undefined);
  assert.equal(compare(same).shifted, false);
  const shifted = same.map((r,i) => i < 20 ? { ...r, medianRatio: 3 } : r);
  assert.deepEqual(compare(shifted), { samples: 200, required: 200, median: 0.2, third: 0, shifted: true });
});

test("schedules require an explicit bounded interval", () => {
  for (const s of ["", "n/a", "2", "86401"]) {
    process.env.BTS_SCAN_SECONDS = s;
    assert.equal(interval(), 0);
  }
  process.env.BTS_SCAN_SECONDS = "60";
  assert.equal(interval(), 60);
});
