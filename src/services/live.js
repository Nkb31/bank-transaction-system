const Transaction = require("../models/transaction.model");
const Account = require("../models/account.model");
const { log } = require("./log");
const listeners = new Map();

function watch(Model, status, targetsFor) {
  let stopped = false;
  const stream = Model.watch([{ $match: { operationType: "insert", "fullDocument.status": status } }]);
  stream.on("change", ({ fullDocument: row }) => {
    for (const res of targetsFor(row)) {
      if (!res.write("data: refresh\n\n")) res.end();
    }
  });
  stream.on("error", () => log.warn("Live notifications interrupted"));
  stream.once("close", () => {
    for (const group of listeners.values()) for (const res of group) res.end();
    if (!stopped) setTimeout(() => watch(Model, status, targetsFor), 5000).unref();
  });
  return { close() { stopped = true; return stream.close(); } };
}

function start() {
  const transfers = watch(Transaction, "COMPLETED", row => new Set([
    ...(listeners.get(String(row.fromAccount)) || []),
    ...(listeners.get(String(row.toAccount)) || []),
  ]));
  const alerts = watch(require("../models/review.model"), "OPEN", () => listeners.get("reviews") || []);
  return { close: () => Promise.all([transfers.close(), alerts.close()]) };
}

async function subscribe(req, res) {
  const ids = (await Account.distinct("_id", { user: req.user._id })).map(String);
  connect(res, ids);
}

function connect(res, ids) {
  if (res.destroyed) return;
  res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-store", "X-Accel-Buffering": "no" });
  for (const id of ids) {
    if (!listeners.has(id)) listeners.set(id, new Set());
    listeners.get(id).add(res);
  }
  res.write(": connected\n\n");
  const ping = setInterval(() => res.write(": keep-alive\n\n"), 20000);
  // Close periodically so reconnects recheck authentication and ownership.
  const expiry = setTimeout(() => res.end(), 90000);
  res.once("close", () => {
    clearInterval(ping);
    clearTimeout(expiry);
    for (const id of ids) {
      const group = listeners.get(id);
      group.delete(res);
      if (!group.size) listeners.delete(id);
    }
  });
}
module.exports = { start, subscribe, reviews: (req, res) => connect(res, ["reviews"]) };
