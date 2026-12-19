const { month } = require("./analytics");

function activity(ids, rows) {
  const own = new Set(ids.map(String));
  return rows.map(row => {
    const from = own.has(String(row.fromAccount));
    const to = own.has(String(row.toAccount));
    const funding = ["DEPOSIT", "INITIAL"].includes(row.transactionType);
    return {
      id: row._id, date: row.createdAt, amount: row.amountPaise ?? Math.round(row.amount * 100),
      direction: from && to ? "Internal" : from ? "Sent" : funding ? "Funding" : "Received",
      category: row.category || "Other", note: row.description || "",
      party: String(from ? row.toAccount : row.fromAccount),
    };
  });
}

function recurring(items, periods) {
  const groups = new Map();
  for (const item of items) {
    if (item.direction !== "Sent") continue;
    const key = item.party + ":" + item.amount;
    if (!groups.has(key)) groups.set(key, new Map());
    const byMonth = groups.get(key);
    const keyMonth = month(item.date);
    byMonth.set(keyMonth, byMonth.has(keyMonth) ? null : item);
  }
  const result = [];
  for (const group of groups.values()) {
    const end = group.has(periods.at(-1)) ? periods.length : periods.length - 1;
    const three = periods.slice(end - 3, end).map(m => group.get(m));
    if (three.length !== 3 || !three.every(Boolean)) continue;
    const days = three.map(item => new Date(+item.date + 19800000).getUTCDate());
    if (Math.max(...days) - Math.min(...days) > 4) continue;
    const last = three[2];
    result.push({ category: last.category, amount: last.amount, recipient: last.party.slice(-8), last: last.date });
  }
  return result;
}

function search(items, query, periods) {
  let text = query.toLowerCase().replace(/,/g, "").replace(/[?!]+$/, "");
  const date = /\b(last|previous) month\b/.test(text) ? periods.at(-2)
    : /\bthis month\b/.test(text) ? periods.at(-1) : null;
  const direction = /\b(sent|spent|paid|outgoing|expenses)\b/.test(text) ? "Sent"
    : /\b(incoming|received)\b/.test(text) ? "Received"
    : /\b(funding|deposits?)\b/.test(text) ? "Funding"
    : /\binternal\b/.test(text) ? "Internal" : null;
  const ranges = [];
  text = text.replace(/\bbetween\s*(?:rs\.?|inr|₹)?\s*(\d+(?:\.\d{1,2})?)\s+and\s*(?:rs\.?|inr|₹)?\s*(\d+(?:\.\d{1,2})?)\b/g,
    (_, lower, upper) => {
      const min = Math.round(Number(lower) * 100);
      const max = Math.round(Number(upper) * 100);
      ranges.push(v => v >= min && v <= max);
      return " ";
    });
  text = text.replace(/\b(over|above|more than|under|below|less than|exactly)\s*(?:rs\.?|inr|₹)?\s*(\d+(?:\.\d{1,2})?)\b/g,
    (_, op, n) => {
      const amount = Math.round(Number(n) * 100);
      ranges.push(v => op === "exactly" ? v === amount : /over|above|more/.test(op) ? v > amount : v < amount);
      return " ";
    });
  const terms = text.replace(/\b((last|previous|this) month|show|search|list|find|can|you|please|my|all|me|i|for|in|on|to|from|the|and|payments?|transactions?|transfers?|sent|spent|paid|outgoing|expenses|incoming|received|funding|deposits?|internal)\b/g, " ")
    .split(/\s+/).filter(Boolean);
  return items.filter(item => (!date || month(item.date) === date)
    && (!direction || item.direction === direction)
    && ranges.every(check => check(item.amount))
    && terms.every(word => [item.category, item.note, item.party.slice(-8), String(item.id), month(item.date)]
      .some(field => field.toLowerCase().includes(word)))).reverse();
}

function budgetAdvice(limit, current, now) {
  if (!limit) return null;
  const remaining = limit - current.outgoing;
  const day = new Date(+now + 19800000);
  const days = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth()+1, 0)).getUTCDate() - day.getUTCDate() + 1;
  const largest = Object.entries(current.categories).sort((a,b) => b[1]-a[1])[0];
  return { limit, remaining, daily: Math.floor(Math.max(0, remaining) / days), days, largest };
}

module.exports = { activity, recurring, search, budgetAdvice };
