const test = require("node:test");
const assert = require("node:assert/strict");
const { summarize, unusual } = require("../src/services/analytics");

test("IST rollover, full history and internal transfers", () => {
  const row = { fromAccount: "a", toAccount: "b", status: "COMPLETED",
    amount: 0.29, createdAt: new Date("2026-12-31T18:30:00Z") };
  const rows = [
    { ...row, createdAt: new Date("2026-12-31T18:29:59Z") },
    ...Array(60).fill(row), { ...row, toAccount: "c" },
    { ...row, status: "FAILED" }, { ...row, fromAccount: "b", toAccount: "a" }
  ];
  const { months, forecast } = summarize(["a", "c"], rows, new Date("2027-01-02"));
  assert.equal(months[4].outgoing, 29);
  assert.equal(months[5].outgoing, 1740);
  assert.equal(months[5].incoming, 29);
  assert.equal(forecast, null);
});

test("large transfers need prior history", () => {
  assert.equal(unusual(10000, Array(19).fill(100)), false);
  assert.equal(unusual(10000, Array(20).fill(100)), true);
  assert.equal(unusual(100, Array(20).fill(100)), false);
});

test("forecast excludes the partial current month", () => {
  const rows = [1,2,3,4,5].map(i => ({
    createdAt: new Date(Date.UTC(2026, i, 10)), fromAccount: "a", toAccount: "b",
    status: "COMPLETED", amountPaise: i * 100,
  }));
  assert.equal(summarize(["a"], rows, new Date("2026-06-15")).forecast, 250);
});
