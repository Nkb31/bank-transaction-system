const mongoose = require("mongoose");
const { Schedule, record } = require("../models/banking");
const { settle } = require("../controller/transaction.controller");
const { log } = require("./log");

const offset = 330 * 60000;
function nextDue(schedule, now) {
  const date = new Date(+schedule.due + offset);
  do {
    if (schedule.frequency === "weekly") date.setUTCDate(date.getUTCDate() + 7);
    else {
      date.setUTCDate(1);
      date.setUTCMonth(date.getUTCMonth() + 1);
      const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth()+1, 0)).getUTCDate();
      date.setUTCDate(Math.min(schedule.day, lastDay));
    }
  } while (+date - offset <= +now);
  return new Date(+date - offset);
}

async function execute(id, now = new Date()) {
  let occurrence;
  try {
    await mongoose.connection.transaction(async session => {
      const row = await Schedule.findOneAndUpdate({ _id: id, status: "active", due: { $lte: now } },
        { $set: { status: "processing" } }, { session, returnDocument: "after" });
      if (!row) return;
      occurrence = row.due;
      const result = await settle("TRANSFER", {
        fromAccount: row.from, toAccount: row.to, amount: row.amountPaise / 100,
        idempotencyKey: "scheduled:" + id + ":" + row.due.toISOString(),
      }, row.user, session);
      row.lastPayment = result.transaction._id;
      row.status = row.frequency === "once" ? "completed" : "active";
      if (row.status === "active") row.due = nextDue(row, now);
      await row.save({ session });
      await record(session, null, "scheduled payment posted", row.lastPayment, row.user);
    });
  } catch (error) {
    if (![400,409].includes(error.status) || !occurrence) throw error;
    await mongoose.connection.transaction(async session => {
      const row = await Schedule.findOneAndUpdate({ _id: id, status: "active", due: occurrence },
        { $set: { status: "paused", failure: error.message } }, { session });
      if (row) await record(session, null, "schedule paused", id, row.user);
    });
  }
}

async function tick() {
  try {
    const rows = await Schedule.find({ status: "active", due: { $lte: new Date() } })
      .sort({ due: 1 }).limit(25).select("_id").lean();
    for (const row of rows) {
      try { await execute(row._id); } catch (e) { log.error({ type: e.name }, "Scheduled transfer failed"); }
    }
  } catch { log.error("Schedule worker unavailable"); }
  setTimeout(tick, 30000).unref();
}
module.exports = { start: tick, execute, nextDue };
