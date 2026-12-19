const router = require("express").Router();
const { authMiddleware } = require("../middleware/auth.middleware");
const Account = require("../models/account.model");
const Transaction = require("../models/transaction.model");
const { reportFor } = require("../services/report");

router.use(authMiddleware);

const infer = require("../services/infer");

router.post("/preview", async (req, res) => {
  const { note = "", amount } = req.body ?? {};
  const paise = typeof amount === "number" ? Math.round(amount * 100) : null;
  if (typeof note !== "string" || note.length > 120 ||
    (amount != null && (!Number.isSafeInteger(paise) || paise <= 0 || paise / 100 !== amount))) {
    return res.status(400).json({ message: "Check the note and amount." });
  }
  const ids = await Account.distinct("_id", { user: req.user._id, currency: "INR" });
  const rows = await Transaction.find({
    fromAccount: { $in: ids }, toAccount: { $nin: ids }, status: "COMPLETED",
  }).sort({ createdAt: -1, _id: -1 }).limit(100).select("amount amountPaise").lean();
  const history = rows.map(r => r.amountPaise ?? Math.round(r.amount * 100)).filter(n => n > 0);
  const result = await infer("preview", { note, amount: paise, history });
  if (!result) return res.status(503).json({ message: "Transfer check offline. You can still send manually." });
  res.json({ category: result.category, flagged: result.flagged, anomalyScore: result.anomalyScore });
});

const copilot = require("../services/copilot");
const { activityFor } = require("../services/report");
const { summarize } = require("../services/analytics");
const { budgetAdvice } = require("../services/personal");
const Plan = require("../models/plan.model");

const User = require("../models/user.models");
const { route, topic, canSuggest } = require("../services/conversation");
const { rank } = require("../services/semantic");

router.get("/memory", async (req, res) => {
  const profile = await User.findById(req.user._id).select("+rememberTopic +assistantTopic");
  res.set("Cache-Control", "private, no-store").json({
    enabled: !!profile.rememberTopic, topic: profile.rememberTopic ? profile.assistantTopic : null,
  });
});

router.put("/memory", async (req, res) => {
  const enabled = req.body?.enabled;
  if (typeof enabled !== "boolean") return res.sendStatus(400);
  await User.updateOne({ _id: req.user._id }, {
    $set: { rememberTopic: enabled }, ...(!enabled && { $unset: { assistantTopic: 1 } }),
  });
  res.sendStatus(204);
});

async function findSimilar(user, query) {
  const ids = await Account.distinct("_id", { user, currency: "INR" });
  const now = new Date();
  const start = new Date(summarize(ids, [], now).months[0].month + "-01T00:00:00+05:30");
  const rows = await Transaction.find({
    fromAccount: { $in: ids }, toAccount: { $nin: ids }, status: "COMPLETED", transactionType: "TRANSFER",
    createdAt: { $gte: start, $lte: now },
  }).select("category description amount amountPaise createdAt +conceptsV1").sort({ createdAt: -1, _id: -1 }).limit(1000).lean();
  const matches = rank(query, rows);
  return { matches, answer: matches.length ? "Closest outgoing payments" : "No related outgoing payments found.",
    source: "Up to five matches by note and category from the latest 1,000 external transfers in six IST months. Related words can match." };
}

router.post("/ask", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const question = req.body?.question;
  if (typeof question !== "string" || !question.trim() || question.length > 240)
    return res.status(400).json({ message: "Ask a question in up to 240 characters." });
  const user = req.user._id;
  const profile = await User.findById(user).select("+rememberTopic +assistantTopic");
  const previous = typeof req.body.context === "string" && req.body.context.length <= 60
    ? req.body.context : profile.rememberTopic ? profile.assistantTopic : null;
  let request = route(question, previous);
  if (!request && canSuggest(question)) {
    const suggestion = await infer("ask", { question, select_tool: true });
    if (suggestion?.intent === "tool" && ["goals", "budget", "trend"].includes(suggestion.name))
      request = suggestion.name === "trend" ? { type: "trend" } : suggestion.name;
  }
  if (!request) return res.json(copilot.unsupported);
  const tool = request.type || request;
  const context = topic(request);
  async function respond(payload) {
    if (context && profile.rememberTopic)
      await User.updateOne({ _id: user, rememberTopic: true }, { $set: { assistantTopic: context } });
    return res.json({ ...payload, tool, context });
  }
  if (tool === "similar") return respond(await findSimilar(user, request.query));
  if (request === "help") {
    const result = await infer("ask", { question });
    if (!result) return res.status(503).json({ message: "Help is offline. Monthly totals are still available." });
    if (result.intent !== "help" || typeof result.source !== "string" ||
        typeof result.answer !== "string" || !result.answer ||
        (result.source !== result.answer && !result.source.split(/(?<=\.) /).includes(result.answer))) return res.json(copilot.unsupported);
    return respond({ answer: result.answer, source: result.source, method: result.method });
  }
  if (request !== "goals" && request !== "budget")
    return respond(copilot.answer(request, await reportFor(user)));
  const { ids, rows, now } = await activityFor(user);
  const { months } = summarize(ids, rows, now);
  if (request === "budget") {
    const current = months.at(-1);
    const plan = await Plan.findOne({ user, key: current.month }).lean();
    return respond(copilot.budgetTip({ months, budget: budgetAdvice(plan?.target, current, now) }));
  }
  const plans = await Plan.find({ user, key: { $in: ids.map(String) } }).lean();
  const balances = await Account.balancesPaise(ids);
  const periods = months.map(m => m.month);
  const goals = plans.map(p => {
    const balance = balances.get(p.key);
    const projection = copilot.projection({ account: p.key, balance, target: p.target }, rows, periods);
    return { name: p.name, balance, target: p.target, projection };
  });
  return respond({ goals, answer: goals.length ? "Your savings goals" : "Add a savings goal in Plans to see your progress.",
    source: "Current balances and median monthly net transfers over three completed IST months. Includes transfers between your accounts and excludes funding from the pace. Estimates assume this pace continues." });
});

module.exports = router;
