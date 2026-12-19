const test = require("node:test");
const assert = require("node:assert/strict");
const coverage = require("../src/services/streamCoverage");

function compare(first, last) {
  const rows = Array.from({ length: 60 }, () => ({
    transfers: 0, scored: 0, flagged: 0, limited: 0, excluded: 0,
  }));
  Object.assign(rows[44], { transfers: first.scored }, first);
  Object.assign(rows[45], { transfers: last.scored }, last);
  return coverage(rows);
}

test("screening denominators omit skipped transfers and distinguish missing scores", () => {
  const result = compare({ scored: 0, limited: 2, excluded: 1, transfers: 3 },
    { scored: 10, flagged: 2, transfers: 11 });
  assert.equal(result.previous.rate, null);
  assert.equal(result.hour.rate, 0.2);
  assert.equal(result.hour.unresolved, 1);
  assert.equal(result.comparison, "incomplete");
  assert.ok(Math.abs(result.hour.bounds[1] - 0.50984) < 0.0001);
});

test("flag rate comparison respects minute boundary, sample size and interval overlap", () => {
  const low = { scored: 30, flagged: 0 };
  const high = { scored: 30, flagged: 30 };
  assert.equal(compare(low, high).comparison, "higher");
  assert.equal(compare(high, low).comparison, "lower");
  assert.equal(compare(low, { scored: 30, flagged: 1 }).comparison, "overlap");
  assert.equal(compare({ scored: 29 }, high).comparison, "insufficient");
  assert.equal(compare(low, { ...high, transfers: 31 }).comparison, "incomplete");
});
