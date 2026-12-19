const mongoose = require("mongoose");
const Transaction = require("../models/transaction.model");
const User = require("../models/user.models");
const mail = require("./email.service");
const { log } = require("./log");

const schema = new mongoose.Schema({
  _id: mongoose.Schema.Types.ObjectId,
  sender: { type: mongoose.Schema.Types.ObjectId, required: true },
  available: { type: Date, default: Date.now },
  attempts: { type: Number, default: 0 },
  status: { type: String, default: "waiting", enum: ["waiting", "failed"] },
}, { timestamps: true });
schema.index({ status: 1, available: 1 });
const Job = mongoose.model("transferMail", schema);

async function enqueue(id, sender, session) {
  await Job.create([{ _id: id, sender }], { session });
}

async function processOne() {
  const job = await Job.findOneAndUpdate(
    { status: "waiting", available: { $lte: new Date() } },
    { $set: { available: new Date(Date.now() + 10 * 60000) }, $inc: { attempts: 1 } },
    { sort: { available: 1 }, returnDocument: "after" },
  );
  if (!job) return false;
  const claim = { _id: job._id, attempts: job.attempts };
  try {
    const sender = await User.findById(job.sender).select("username email").lean();
    const payment = await Transaction.findOne({ _id: job._id, status: "COMPLETED" }).lean();
    if (!sender || !payment || process.env.EMAIL_ENABLED !== "true") throw new Error("Cannot deliver");
    await mail.sendTransactionEmail(sender.email, sender.username, payment.amount, payment.toAccount);
  } catch {
    const status = job.attempts >= 5 ? "failed" : "waiting";
    await Job.updateOne(claim, { $set: { status, available: new Date(Date.now() + 30000 * 2 ** (job.attempts - 1)) } });
    log.warn({ status, attempt: job.attempts }, "transfer notification failed");
    return true;
  }
  await Job.deleteOne(claim);
  return true;
}

function start() {
  if (process.env.EMAIL_ENABLED !== "true") return;
  async function tick() {
    let worked = false;
    try { worked = await processOne(); } catch { log.error("Notification worker unavailable"); }
    setTimeout(tick, worked ? 50 : 3000).unref();
  }
  tick();
}
module.exports = { Job, enqueue, processOne, start };
