const router = require("express").Router();
const mongoose = require("mongoose");
const Account = require("../models/account.model");
const { activityFor, forecastFor } = require("../services/report");
const { summarize, month } = require("../services/analytics");
const { activity, recurring, search, budgetAdvice } = require("../services/personal");
const { statement } = require("../services/statement");
const { authMiddleware } = require("../middleware/auth.middleware");

const { isReviewer } = require("../services/screening");
const Plan = require("../models/plan.model");
const { projection } = require("../services/copilot");

router.use(authMiddleware, (req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});

router.get("/", async (req, res) => {
  const user = req.user._id;
  const { ids, rows, now } = await activityFor(user);
  const { months, method, forecast, pattern, ranges } = await forecastFor(ids, rows, now, true);
  const periods = months.map(m => m.month);
  const accounts = await Account.find({ _id: { $in: ids }, user });
  const plans = await Plan.find({ user }).lean();
  const current = months.at(-1);
  const budget = plans.find(p => p.key === current.month);
  const balances = await Account.balancesPaise(ids);
  const goals = accounts.map(a => {
    const goal = plans.find(p => p.key === a.id);
    const item = { account: a.id, balance: balances.get(a.id), name: goal?.name, target: goal?.target };
    if (goal) item.projection = projection(item, rows, periods);
    return item;
  });
  const history = months.slice(0, -1).map(({ month, incoming, outgoing, categories }) =>
    ({ month, incoming, outgoing, categories }));
  res.json({ reviewer: isReviewer(req.user), periods, method, forecast, pattern, ranges, history, spent: current.outgoing, received: current.incoming, goals,
    budget: budgetAdvice(budget?.target, current, now),
    recurring: recurring(activity(ids, rows), periods) });
});

router.put("/", async (req, res) => {
  const { key, target, name } = req.body ?? {};
  const user = req.user._id;
  const isGoal = mongoose.isObjectIdOrHexString(key);
  if (isGoal) {
    if (!await Account.exists({ _id: key, user, currency: "INR" })) return res.sendStatus(404);
    if (target !== null && (typeof name !== "string" || !name.trim() || name.length > 60)) return res.sendStatus(400);
  } else if (key !== month(new Date())) return res.sendStatus(400);
  if (target === null) await Plan.deleteOne({ user, key });
  else {
    if (!Number.isSafeInteger(target) || target <= 0) return res.sendStatus(400);
    await Plan.updateOne({ user, key }, { $set: { target, name: isGoal ? name.trim() : "Budget" } },
      { upsert: true, runValidators: true });
  }
  res.sendStatus(204);
});

router.post("/search", async (req, res) => {
  const { query, page = 1 } = req.body ?? {};
  if (typeof query !== "string" || query.length > 240 || !Number.isSafeInteger(page) || page < 1 || page > 100000)
    return res.sendStatus(400);
  const { ids, rows, now } = await activityFor(req.user._id);
  const periods = summarize(ids, [], now).months.map(m => m.month);
  const hits = search(activity(ids, rows), query, periods);
  const results = hits.slice((page-1)*20, page*20).map(item => ({ ...item, party: item.party.slice(-8) }));
  res.json({ results, total: hits.length });
});

router.get("/statement/:account/:period", async (req, res) => {
  const { account, period } = req.params;
  if (!mongoose.isObjectIdOrHexString(account) || !/^20\d\d-(0[1-9]|1[0-2])$/.test(period)
    || period > month(new Date())) return res.sendStatus(400);
  const owned = await Account.findOne({ _id: account, user: req.user._id, currency: "INR" });
  if (!owned) return res.sendStatus(404);
  await statement(res, owned._id, period);
});

module.exports = router;
