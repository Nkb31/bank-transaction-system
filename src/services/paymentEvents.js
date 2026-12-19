const mongoose = require("mongoose");
const { randomUUID } = require("node:crypto");
const Transaction = require("../models/transaction.model");
const Ledger = require("../models/ledger.model");
const Review = require("../models/review.model");
const { screen } = require("./screening");
const { record } = require("../models/banking");

const schema = new mongoose.Schema({
  _id: mongoose.Schema.Types.ObjectId,
  posted: { type: Date, required: true },
  status: { type: String, enum: ["pending", "published", "running", "retry", "failed", "complete"], default: "pending" },
  due: { type: Date, default: Date.now },
  queuedAt: { type: Date, default: Date.now },
  attempts: { type: Number, default: 0 },
  revision: { type: Number, default: 0 },
  owner: String, reason: String, checked: Date, finished: Date,
  kind: String, amountPaise: Number, signal: String, modelVersion: String,
}, { timestamps: true });
schema.index({ status: 1, due: 1 });
schema.index({ posted: -1 });
schema.index({ status: 1, updatedAt: -1 });
const Event = mongoose.model("paymentEvent", schema);

async function enqueue(transaction, session) {
  await Event.create([{ _id: transaction._id, posted: transaction.createdAt }], { session });
}

function balanced(row, entries) {
  if (!row || row.status !== "COMPLETED" || !["INITIAL", "DEPOSIT", "TRANSFER"].includes(row.transactionType)
    || !Number.isSafeInteger(row.amountPaise) || row.amountPaise <= 0 || row.amount !== row.amountPaise / 100
    || String(row.fromAccount) === String(row.toAccount) || entries.length !== 2) return false;
  return [["DEBIT", row.fromAccount], ["CREDIT", row.toAccount]].every(([type, account]) =>
    entries.some(e => e.type === type && String(e.account) === String(account) &&
      String(e.transaction) === String(row._id) && e.amountPaise === row.amountPaise && e.amount === row.amount));
}

const ready = now => ({ status: { $in: ["pending", "published", "running", "retry"] }, due: { $lte: now } });

async function processEvent(id, revision, ticket) {
  const now = new Date();
  const owner = randomUUID();
  const eligible = ticket ? { status: "published", owner: ticket } : ready(now);
  const event = await Event.findOneAndUpdate({ _id: id, revision, ...eligible },
    { $set: { status: "running", owner, due: new Date(+now + 60000) }, $inc: { attempts: 1 } },
    { returnDocument: "after" });
  if (!event) return false;
  const claim = { _id: id, revision, owner };
  const finish = fields => Event.updateOne(claim, {
    $set: fields, $unset: { owner: 1, ...(fields.due ? {} : { due: 1 }) },
  });
  let result = {};
  try {
    const [row, entries] = await Promise.all([
      Transaction.findById(id).select("fromAccount toAccount createdAt amount amountPaise status transactionType").lean(),
      Ledger.find({ transaction: id }).select("account transaction type amount amountPaise").limit(3).lean(),
    ]);
    if (!balanced(row, entries) || +row.createdAt !== +event.posted) {
      await finish({ status: "failed", reason: "Ledger mismatch", checked: null, signal: null });
      return true;
    }
    const transfer = row.transactionType === "TRANSFER";
    result = { checked: new Date(), kind: transfer ? "transfer" : "funding", amountPaise: row.amountPaise };
    if (transfer) {
      let review = await Review.findById(id).select("status version").lean();
      if (!review) {
        const assessment = await screen(row);
        if (!assessment) throw new Error("offline");
        // A manual scan might have inserted or resolved the case while inference ran.
        review = await Review.findOneAndUpdate({ _id: id }, { $setOnInsert: assessment },
          { upsert: true, returnDocument: "after" }).select("status version").lean();
      }
      result.signal = ["OPEN", "CLEARED", "SUSPICIOUS"].includes(review.status) ? "flagged" : review.status.toLowerCase();
      result.modelVersion = review.version ?? null;
    } else result.signal = "funding";
    await finish({ ...result, status: "complete", finished: new Date(), reason: null });
  } catch (error) {
    const retry = event.attempts < 5;
    await finish({ ...result, status: retry ? "retry" : "failed",
      reason: error.message === "offline" ? "Scoring unavailable" : "Processing error",
      ...(retry && { due: new Date(Date.now() + 5000 * 2 ** (event.attempts - 1)) }) });
  }
  return true;
}

async function replayBatch(items, actor, scoringOnly = true) {
  const conflict = new Error("Event changed");
  try {
    return await mongoose.connection.transaction(async session => {
      const filter = scoringOnly ? { status: "failed", reason: "Scoring unavailable" }
        : { status: { $in: ["failed", "complete"] } };
      const result = await Event.updateMany({
        ...filter, $or: items.map(({ id, revision }) => ({ _id: id, revision })),
      }, { $set: { status: "pending", due: new Date(), queuedAt: new Date(), attempts: 0, reason: null },
        $inc: { revision: 1 } }, { session });
      if (result.modifiedCount !== items.length) throw conflict;
      for (const { id } of items) await record(session, actor, "analytics replay queued", id);
      return true;
    });
  } catch (error) {
    if (error === conflict) return false;
    throw error;
  }
}

const replay = (id, revision, actor) => replayBatch([{ id, revision }], actor, false);
module.exports = { Event, enqueue, ready, balanced, processEvent, replay, replayBatch };
