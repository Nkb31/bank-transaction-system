const { search, recurring, budgetAdvice } = require("../src/services/personal");
const test = require("node:test");
const assert = require("node:assert/strict");

const periods = ["2026-01","2026-02","2026-03","2026-04"];
const items = periods.slice(0,3).map(p => ({ party: "recipient", direction: "Sent", amount: 150050,
  category: "Rent", note: "flat", date: new Date(p + "-28T11:00Z") }));

test("recurring payment requires distinct months, matching payee and similar day", () => {
  assert.equal(recurring(items, periods).length, 1);
  assert.equal(recurring([...items, items[0]], periods).length, 0);
  for (const change of [{ party: "other" }, { amount: 1 }, { date: new Date("2026-03-01") }, { direction: "Internal" }])
    assert.equal(recurring([...items.slice(0,2), { ...items[2], ...change }], periods).length, 0);
});

test("search combines calendar, direction, category and amount", () => {
  assert.equal(search(items, "Show me rent payments above ₹1,500 last month", periods).length, 1);
  assert.equal(search(items, "received", periods).length, 0);
  assert.equal(search(items, "flat under 1500.50", periods).length, 0);
  assert.equal(search(items, "sent exactly 1500.50", periods).length, 3);
});

test("budget pace includes today in India and stops at zero", () => {
  const now = new Date("2026-01-30T19:00Z");
  assert.equal(budgetAdvice(500, { outgoing: 400, categories: {} }, now).daily, 100);
  assert.equal(budgetAdvice(500, { outgoing: 600, categories: {} }, now).daily, 0);
});

test("spending service sees five completed monthly totals only", async t => {
  const { forecastFor } = require("../src/services/report");
  const now = new Date("2026-06-13");
  const rows = [1,2,3,4,5,1000].map((n,i) => ({
    createdAt: new Date(Date.UTC(2026,i,2)), status: "COMPLETED", fromAccount: "a",
    toAccount: "b", amountPaise: n * 100, description: "private note",
  }));
  if (process.env.TEST_ML === "true") {
    const live = await forecastFor(["a"], rows, now);
    assert.ok(live.pattern);
    assert.ok(live.forecast > 0);
  }
  t.mock.method(global, "fetch", async (_, options) => {
    assert.deepEqual(JSON.parse(options.body), { amounts: [100,200,300,400,500] });
    return Response.json({ estimate: 550, pattern: "Rising", method: "Neural network" });
  });
  assert.equal((await forecastFor(["a"], rows, now)).forecast, 550);
  global.fetch.mock.mockImplementation(() => { throw new Error("offline"); });
  assert.equal((await forecastFor(["a"], rows, now)).forecast, 350);
  assert.equal((await forecastFor(["a"], rows.slice(2), now)).forecast, null);
});

test("Plans ranges use completed external months, preserve negative flows and reject invalid bounds", async t => {
  const { forecastFor } = require("../src/services/report");
  const now = new Date("2026-06-13");
  const rows = Array.from({ length: 6 }, (_, i) => {
    const row = { createdAt: new Date(Date.UTC(2026,i,2)), status: "COMPLETED",
      fromAccount: "a", toAccount: "b", amountPaise: i === 5 ? 99999 : 500 };
    return [row, { ...row, fromAccount: "b", toAccount: "a", amountPaise: 200 },
      { ...row, fromAccount: "b", toAccount: "a", transactionType: "DEPOSIT" }];
  }).flat();
  const bounds = estimate => ({ estimate, low: estimate-50, high: estimate+50, coverage: .88 });
  const ranges = { outgoing: bounds(500), incoming: bounds(200), net: bounds(-300) };
  let payload;
  t.mock.method(global, "fetch", async (_, options) => {
    payload = JSON.parse(options.body);
    return Response.json({ estimate: 500, ranges });
  });
  const result = await forecastFor(["a"], rows, now, true);
  assert.deepEqual(payload, { amounts: Array(5).fill(500), incoming: Array(5).fill(200) });
  assert.deepEqual(result.ranges, ranges);
  ranges.net.low = 100;
  assert.equal((await forecastFor(["a"], rows, now, true)).ranges.net, undefined);
  ranges.outgoing.high = 100;
  assert.equal((await forecastFor(["a"], rows, now, true)).ranges, undefined);
});
