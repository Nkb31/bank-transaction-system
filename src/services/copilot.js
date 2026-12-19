const { month } = require("./analytics");
const money = n => (n / 100).toLocaleString("en-IN", { style: "currency", currency: "INR" });
const categories = ["Food", "Shopping", "Transport", "Bills", "Rent", "Other"];
const category = text => categories.find(c => c.toLowerCase() === text);
const ranked = m => Object.entries(m.categories).sort((a, b) => b[1] - a[1]);
const unsupported = { answer: "I couldn’t match that request. Try a monthly total, a category, a spending trend, budget tips or savings goals. I can only read your own activity." };

// Only matched questions can select financial calculations. Never use model prose as ledger data.
function intent(question) {
  const q = question.toLowerCase().trim().replace(/[?.!]+$/, "").replace(/\s+/g, " ")
    .replace(/^(?:please |can you |could you |what is |what's )?(?:show me |show |give me )?(?:my )?/, "");
  if (/^(?:how (?:does|is|do|can)|what (?:does|is)|why |explain |can (?:i|you) )/i.test(question.trim())
      && /\b(bts|memory|similar payments|related payments|forecast calculated|assistant|funding|add funds|cash flow|category suggestion|flagged|demo deposits?|internal transfers?)\b/.test(q)
      && !/^(?:net )?cash flow(?: (?:this|last) month)?$/.test(q)) return "help";
  if (/^(?:savings? goals?(?: progress)?|goal progress|when (?:will|can) i reach my savings? goals?)$/.test(q)) return "goals";
  if (/^(?:budget(?: tips?| advice)?|spending tips?|how (?:can|do) i save (?:money|more)|how much can i spend today)$/.test(q)) return "budget";
  if (/^(?:forecast|spending forecast|estimated outflow|predict (?:my )?spending)(?: this month)?$/.test(q)) return "forecast";
  const period = q.match(/\b(last|previous|this) month$/)?.[1];
  const text = q.replace(/(?: (?:for|in))? (?:last|previous|this) month$/, "");
  const last = period === "previous" || period === "last";
  if (/^(?:monthly (?:summary|recap)|summary|recap|summarize (?:my )?spending)$/.test(text))
    return { type: "summary", last: !period || last };
  if (/^(?:(?:top|spending) )?(?:categories|category breakdown)$|^where did (?:my )?money go$/.test(text))
    return { type: "categories", last };
  if (/^(?:net(?: flow| cash flow)?|cash flow)$/.test(text)) return { type: "net", last };
  if (/^(?:incoming(?: transfers?)?|income|what did i receive|how much did i (?:receive|get))$/.test(text)) return { type: "incoming", last };
  const trend = text.match(/^(?:(\w+) )?(?:spending trend|trend|spending over time|compare spending)$/);
  if (trend && !period && (!trend[1] || trend[1] === "spending" || category(trend[1])))
    return { type: "trend", category: category(trend[1]) };
  const spend = text.match(/^(?:outgoing(?: transfers?)?|expenses|spending|how much (?:did i spend|have i spent|did i pay))(?: (?:on|for) (\w+))?$/);
  if (spend && (!spend[1] || category(spend[1]))) return { type: "outgoing", last, category: category(spend[1]) };
  if (category(text.replace(/ spending$/, ""))) return { type: "outgoing", last, category: category(text.replace(/ spending$/, "")) };
  return null;
}

function recap(m) {
  const top = ranked(m)[0];
  return money(m.incoming) + " received, " + money(m.outgoing) + " spent. Net flow was " +
    money(m.incoming - m.outgoing) + "." + (top ? " Largest category · " + top[0] + " at " + money(top[1]) + "." : "");
}

function answer(request, report) {
  const { months, forecast, method } = report;
  const m = months.at(request.last ? -2 : -1);
  const source = m.month + (request.last ? "" : " to date") + " · Completed INR transfers in IST, excluding funding and internal transfers";
  const amount = row => request.category ? row.categories[request.category] || 0 : row.outgoing;
  const chart = months.map(row => ({ label: row.month, value: amount(row) }));
  const title = request.category || "Outgoing transfers";
  if (request === "forecast") return { source, answer: forecast == null ?
    "I need four complete months with outgoing activity to estimate this month’s outflow." :
    "Estimated outflow this month is " + money(forecast) + " (" + method + ")." };
  if (request.type === "trend") {
    const change = amount(months.at(-2)) - amount(months.at(-3));
    return { title, chart, source: "Six IST months · Last bar is month to date. Funding and internal transfers excluded.",
      answer: title + " · " + (change === 0 ? "No change" : money(Math.abs(change)) + (change > 0 ? " more" : " less")) +
        " in " + months.at(-2).month + " compared with " + months.at(-3).month + "." };
  }
  if (["categories", "summary"].includes(request.type)) return { source, title: "Outgoing by category",
    answer: request.type === "summary" ? recap(m) : m.outgoing ? "Total spending was " + money(m.outgoing) + "." : "No outgoing transfers.",
    chart: ranked(m).map(([label, value]) => ({ label, value })) };
  if (request.type === "incoming") return { source, answer: "Incoming transfers total " + money(m.incoming) + "." };
  if (request.type === "net") return { source, answer: "Net flow is " + money(m.incoming - m.outgoing) + "." };
  return { source, answer: title + " · " + money(amount(m)) + ".", followUp: (request.category || "Spending") + " trend" };
}

function budgetTip(plans) {
  const b = plans.budget;
  const current = plans.months.at(-1);
  const top = ranked(current)[0];
  const lines = [];
  if (!b) lines.push("Set a monthly budget in Plans to get a daily spending limit.");
  else if (b.remaining < 0) lines.push("You’re " + money(-b.remaining) + " over your monthly budget.");
  else lines.push(money(b.remaining) + " remains. That’s " + money(b.daily) + " per day for " + b.days + " days including today.");
  if (top) lines.push("Review " + top[0] + " first. It accounts for " + money(top[1]) + " of " + money(current.outgoing) + " spent this month.");
  return { answer: lines.join(" "), source: current.month + " · Your budget and completed external spending in IST" };
}

function projection(goal, rows, periods) {
  const gap = Math.max(0, goal.target - goal.balance);
  if (!gap) return "Target reached.";
  const net = new Map(periods.slice(-4, -1).map(p => [p, null]));
  for (const row of rows) {
    const p = month(row.createdAt);
    if (!net.has(p) || row.status !== "COMPLETED" || ["DEPOSIT", "INITIAL"].includes(row.transactionType)) continue;
    const sign = Number(String(row.toAccount) === goal.account) - Number(String(row.fromAccount) === goal.account);
    if (sign) net.set(p, (net.get(p) ?? 0) + sign * (row.amountPaise ?? Math.round(row.amount * 100)));
  }
  if (net.size !== 3 || [...net.values()].includes(null)) return "Need transfers in each of the last three complete months.";
  const pace = [...net.values()].sort((a,b) => a-b)[1];
  if (pace <= 0) return "No positive median monthly growth to project.";
  const duration = Math.ceil(gap / pace);
  return money(gap) + " left. About " + duration + (duration === 1 ? " month" : " months") + " at " + money(pace) + " per month.";
}

module.exports = { intent, unsupported, answer, recap, budgetTip, projection };
