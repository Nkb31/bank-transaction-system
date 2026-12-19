const router = require("express").Router();
const mongoose = require("mongoose");
const Account = require("../models/account.model");
const Transaction = require("../models/transaction.model");
const { Schedule, Payee, Dispute, Audit, record } = require("../models/banking");
const { isReviewer } = require("../services/screening");
const { requirePassword } = require("../services/identity");
const valid = mongoose.isObjectIdOrHexString;
const text = (s, max = 500) => typeof s === "string" && s.trim() && s.length <= max;

router.use(require("../middleware/auth.middleware").authMiddleware);
router.get("/", async (req, res) => {
  const user = req.user._id;
  const [payees, schedules, disputes] = await Promise.all([
    Payee.find({ user }).sort("name"),
    Schedule.find({ user }).select("-key").sort({ createdAt: -1 }),
    Dispute.find({ user }).sort({ createdAt: -1 }).select("-reviewer"),
  ]);
  res.json({ payees, schedules, disputes, reviewer: isReviewer(req.user) });
});

function action(path, handler) {
  router.post(path, async (req, res) => {
    try {
      const code = await mongoose.connection.transaction(session =>
        handler(req.user._id, req.body || {}, session, req));
      res.sendStatus(code ?? 204);
    } catch (error) {
      if (error.code === 11000) return res.status(409).json({ message: "Already recorded." });
      throw error;
    }
  });
}

router.post(["/freeze", "/schedule"], requirePassword);
action("/freeze", async (user, { account, freeze }, session) => {
  if (!valid(account) || typeof freeze !== "boolean") return 400;
  const changed = await Account.updateOne({ _id: account, user,
    ...(freeze ? { status: "Active" } : { status: "Frozen", selfFrozen: true }),
  }, { $set: { status: freeze ? "Frozen" : "Active", selfFrozen: freeze } }, { session });
  if (!changed.modifiedCount) return 409;
  await record(session, user, freeze ? "account frozen" : "account unfrozen", account);
});

action("/payee", async (user, { account, name }, session) => {
  if (!valid(account) || !text(name, 60)) return 400;
  if (!await Account.exists({ _id: account, currency: "INR", status: "Active" }).session(session)) return 404;
  const [row] = await Payee.create([{ user, account, name: name.trim() }], { session });
  await record(session, user, "beneficiary saved", row._id);
});

action("/remove", async (user, { id }, session) => {
  if (!valid(id)) return 400;
  if (await Schedule.exists({ user, payee: id, status: { $in: ["active","paused"] } }).session(session)) return 409;
  if (!(await Payee.deleteOne({ _id: id, user }, { session })).deletedCount) return 404;
  await record(session, user, "beneficiary removed", id);
});

action("/schedule", async (user, { from, payee, due, frequency, amountPaise, key }, session) => {
  const date = new Date(due);
  if (!valid(from) || !valid(payee) || !text(key, 100) || typeof due !== "string" ||
      !(date > new Date()) || !Number.isSafeInteger(amountPaise) || amountPaise <= 0 ||
      !["once","weekly","monthly"].includes(frequency)) return 400;
  const recipient = await Payee.findOneAndUpdate({ _id: payee, user }, { $inc: { __v: 1 } }, { session });
  if (!recipient || recipient.account.equals(from)) return 400;
  if (!await Account.exists({ _id: from, user, status: "Active", currency: "INR" }).session(session)) return 404;
  if (!await Account.exists({ _id: recipient.account, status: "Active" }).session(session)) return 409;
  const [row] = await Schedule.create([{ user, from, payee, to: recipient.account, name: recipient.name,
    amountPaise, key, frequency, due: date, day: new Date(+date + 19800000).getUTCDate(), status: "active" }], { session });
  await record(session, user, "schedule created", row._id);
});

action("/cancel", async (user, { id }, session) => {
  if (!valid(id)) return 400;
  const result = await Schedule.updateOne({ _id: id, user, status: { $in: ["active","paused"] } },
    { $set: { status: "cancelled" } }, { session });
  if (!result.modifiedCount) return 409;
  await record(session, user, "schedule cancelled", id);
});

action("/dispute", async (user, { transaction, reason }, session) => {
  if (!valid(transaction) || !text(reason)) return 400;
  const ids = await Account.distinct("_id", { user }).session(session);
  const tx = await Transaction.findOne({ _id: transaction, status: "COMPLETED",
    $or: [{ fromAccount: { $in: ids } }, { toAccount: { $in: ids } }] }).session(session);
  if (!tx) return 404;
  const [row] = await Dispute.create([{ user, transaction, reason, amount: tx.amount, status: "open" }], { session });
  await record(session, user, "dispute filed", row._id);
});

router.get("/operations", async (req, res) => {
  if (!isReviewer(req.user)) return res.sendStatus(403);
  const disputes = await Dispute.find({ status: "open" }).sort({ createdAt: 1 }).limit(100);
  const audit = await Audit.find().sort({ createdAt: -1 }).limit(100);
  res.json({ disputes, audit });
});

action("/resolve", async (actor, { id, resolution }, session, req) => {
  if (!isReviewer(req.user)) return 403;
  if (!valid(id) || !text(resolution)) return 400;
  const row = await Dispute.findOneAndUpdate({ _id: id, user: { $ne: actor }, status: "open" },
    { $set: { resolution, reviewer: actor, status: "closed" } }, { session });
  if (!row) return 409;
  await record(session, actor, "dispute resolved", row._id, row.user);
});
module.exports = router;
