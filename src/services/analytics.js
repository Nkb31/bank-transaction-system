// One-sided nearest-neighbour detector on log amounts. Only prior transfers are eligible.
function unusual(amount, history) {
  if (history.length < 20) return false;
  const sorted = history.slice(-100).sort((a, b) => b - a);
  return amount > sorted[0] && Math.log(amount / sorted[2]) > Math.log(3);
}

const month = date => new Date(+date + 330 * 60000).toISOString().slice(0, 7);

function summarize(ids, rows, now = new Date()) {
  const owned = new Set(ids.map(String));
  const anchor = new Date(month(now) + "-01T00:00:00Z");
  const months = Array.from({ length: 6 }, (_, i) => ({
    month: new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() + i - 5)).toISOString().slice(0, 7),
    incoming: 0, outgoing: 0, funding: 0, categories: {}, unusual: [],
  }));
  const history = [];
  for (const row of rows) {
    if (row.status !== "COMPLETED") continue;
    const from = owned.has(String(row.fromAccount));
    const to = owned.has(String(row.toAccount));
    if (from === to) continue;
    const period = month(row.createdAt);
    const bucket = months.find(b => b.month === period);
    if (!bucket) continue;
    const amount = row.amountPaise ?? Math.round(row.amount * 100);
    if (to) {
      if (["INITIAL", "DEPOSIT"].includes(row.transactionType)) bucket.funding += amount;
      else bucket.incoming += amount;
    } else {
      bucket.outgoing += amount;
      const category = row.category || "Other";
      bucket.categories[category] = (bucket.categories[category] || 0) + amount;
      if (unusual(amount, history)) bucket.unusual.push(row._id);
      history.push(amount);
    }
  }
  const complete = months.slice(1, 5);
  const forecast = complete.every(b => b.outgoing > 0)
    ? Math.round(complete.reduce((sum, b) => sum + b.outgoing, 0) / complete.length) : null;
  return { months, forecast };
}
module.exports = { summarize, unusual, month };
