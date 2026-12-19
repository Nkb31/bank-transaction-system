const { isReviewer } = require("../services/screening");
const Transaction = require("../models/transaction.model");
const Ledger = require("../models/ledger.model");
const Account = require("../models/account.model");
const User = require("../models/user.models");
const mailQueue = require("../services/mailQueue");
const mongoose = require("mongoose");
const crypto = require("node:crypto");

function check(condition, message, status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status });
}

async function fundingAccount(session) {
  let user = await User.findOne({ systemUser: true }).session(session);
  if (!user) {
    [user] = await User.create([{
      email: "system@bank.local", username: "Bank Funding",
      password: crypto.randomBytes(32).toString("hex"), systemUser: true,
    }], { session });
  }
  const existing = await Account.findOne({ user: user._id }).session(session);
  if (existing) return existing;
  const [account] = await Account.create([{ user: user._id }], { session });
  return account;
}

const demoEnabled = () => process.env.ENABLE_DEMO_DEPOSITS === "true";

async function settle(type, body, userId, session) {
  const transfer = type === "TRANSFER";
  const deposit = type === "DEPOSIT";
  check(!deposit || demoEnabled(), "Demo deposits are disabled", 403);
  const { amount, idempotencyKey } = body;
  const target = deposit ? body.accountId : body.toAccount;
  const validId = mongoose.isObjectIdOrHexString;
  check(validId(target) && (!transfer || validId(body.fromAccount)), "Invalid account");
  const amountPaise = Math.round(amount * 100);
  check(typeof amount === "number" && Number.isSafeInteger(amountPaise) &&
    amountPaise > 0 && amountPaise / 100 === amount, "Enter a positive amount with at most two decimals");
  check(typeof idempotencyKey === "string" && idempotencyKey.trim() && idempotencyKey.length <= 128,
    "Invalid request key");
  const category = transfer ? body.category ?? "Other" : "Funding";
  const description = body.description ?? "";
  check(["Food", "Shopping", "Transport", "Bills", "Rent", "Other", ...(transfer ? [] : ["Funding"])].includes(category)
    && typeof description === "string" && description.length <= 120, "Invalid category or description");

  let source;
  if (deposit) source = await fundingAccount(session);
  else source = await Account.findOne({
    user: userId, ...(transfer && { _id: body.fromAccount }),
  }).session(session);
  const destination = await Account.findOne({
    _id: target, ...(deposit && { user: userId }),
  }).session(session);
  check(source && destination && !source._id.equals(destination._id), "Choose two distinct valid accounts");
  const previous = await Transaction.findOne({ idempotencyKey }).session(session);
  if (previous) {
    check(previous.fromAccount.equals(source._id) && previous.toAccount.equals(destination._id)
      && previous.amount === amount && previous.transactionType === type
      && previous.category === category && previous.description === description
      && previous.status === "COMPLETED", "Request key already used", 409);
    return { transaction: previous, replay: true };
  }
  check(source.currency === "INR" && destination.currency === "INR", "Only INR is supported");
  // A common write forces overlapping snapshots to conflict and retry with a fresh balance.
  const locked = await Account.updateMany({
    _id: { $in: [source._id, destination._id] }, status: "Active",
  }, { $inc: { postingVersion: 1 } }, { session });
  check(locked.matchedCount === 2, "Both accounts must be active");
  const balances = await Account.balancesPaise([source._id, destination._id], session);
  const balance = balances.get(source.id);
  check(!transfer || balance >= amountPaise, "Insufficient balance");
  check(Number.isSafeInteger(balance - amountPaise) &&
    Number.isSafeInteger(balances.get(destination.id) + amountPaise), "Balance out of range");
  const [transaction] = await Transaction.create([{
    fromAccount: source._id, toAccount: destination._id, amount, amountPaise,
    category, description, transactionType: type, idempotencyKey, status: "COMPLETED",
  }], { session });
  const entry = { transaction: transaction._id, amount, amountPaise };
  await Ledger.insertMany([
    { ...entry, account: source._id, type: "DEBIT" },
    { ...entry, account: destination._id, type: "CREDIT" },
  ], { session });
  await require("../services/paymentEvents").enqueue(transaction, session);
  if (transfer && process.env.EMAIL_ENABLED === "true") {
    await mailQueue.enqueue(transaction._id, userId, session);
  }
  return { transaction, replay: false };
}

function post(type) {
  return async (req, res) => {
    try {
      const result = await mongoose.connection.transaction(session => settle(type, req.body ?? {}, req.user._id, session));
      const transaction = result.transaction.toObject();
      delete transaction.idempotencyKey;
      delete transaction.conceptsV1;
      return res.status(result.replay ? 200 : 201).json({ transaction, message: "Transaction completed" });
    } catch (error) {
      if (error.code === 11000) return res.status(409).json({ message: "Conflict. Retry with the same key." });
      if ([400, 403, 409].includes(error.status)) return res.status(error.status).json({ message: error.message });
      req.log.error({ type: error.name, code: error.code }, "Posting failed");
      return res.status(500).json({ message: "Could not confirm transaction" });
    }
  };
}

async function getUserTransactions(req, res) {
  const ids = await Account.distinct("_id", { user: req.user._id });
  const transactions = await Transaction.find({
    $or: [{ fromAccount: { $in: ids } }, { toAccount: { $in: ids } }],
  }).select("-idempotencyKey").sort({ createdAt: -1 }).limit(50).lean();
  const payees = await require("../models/banking").Payee.find({ user: req.user._id }).select("name account").sort("name").lean();
  res.json({ transactions, payees, reviewer: isReviewer(req.user), demoEnabled: demoEnabled() });
}

module.exports = {
  settle,
  createTransaction: post("TRANSFER"),
  createInitialFundsTransaction: post("INITIAL"),
  addFundsToAccount: post("DEPOSIT"),
  getUserTransactions,
};
