const mongoose = require("mongoose");
const id = mongoose.Schema.Types.ObjectId;
const model = (name, fields, indexes = []) => {
  const schema = new mongoose.Schema(fields, { timestamps: true });
  schema.index({ user: 1, createdAt: -1 });
  for (const [keys, options] of indexes) schema.index(keys, options);
  return mongoose.model(name, schema);
};
const Payee = model("payee", { user: id, account: id, name: String },
  [[{ user: 1, account: 1 }, { unique: true }]]);
const Schedule = model("paymentSchedule", {
  user: id, from: id, to: id, payee: id, amountPaise: Number, name: String, key: String,
  due: Date, day: Number, frequency: String, status: String, failure: String, lastPayment: id,
}, [[{ status: 1, due: 1 }], [{ user: 1, key: 1 }, { unique: true }]]);
const Dispute = model("dispute", {
  user: id, transaction: id, amount: Number, reason: String, status: String,
  reviewer: id, resolution: String,
}, [[{ user: 1, transaction: 1 }, { unique: true }]]);
const Audit = model("auditEvent", { user: id, actor: id, action: String, resource: id });
async function record(session, actor, action, resource, user = actor) {
  await Audit.create([{ user, actor, action, resource }], { session });
}
module.exports = { Payee, Schedule, Dispute, Audit, record };
