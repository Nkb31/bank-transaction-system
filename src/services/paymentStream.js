const { randomUUID, createHash } = require("node:crypto");
const { Event, ready, processEvent } = require("./paymentEvents");
const { log } = require("./log");
const group = "analytics-v1";
const size = 12;
let mode = "starting";
let initialized;
const key = () => "bts:payments:v1:" + createHash("sha256").update(Event.db.name).digest("hex").slice(0, 16);

async function prepare(redis) {
  if (initialized === redis) return;
  try { await redis.xgroup("CREATE", key(), group, "0", "MKSTREAM"); }
  catch (error) { if (!error.message.includes("BUSYGROUP")) throw error; }
  initialized = redis;
}

// A MongoDB publication lease allows redispatch after a crash, Redis flush or trim.
async function publish(redis, row) {
  const ticket = randomUUID();
  const lock = await Event.updateOne({ _id: row._id, revision: row.revision, ...ready(new Date()) },
    { $set: { status: "published", owner: ticket, due: new Date(Date.now() + 30000) } });
  if (!lock.modifiedCount) return;
  await redis.xadd(key(), "MAXLEN", "~", 10000, "*", "id", String(row._id),
    "revision", String(row.revision), "ticket", ticket);
}

async function deliver(redis, [message, fields]) {
  // Ignore trimmed messages and malformed pointers. The database owns all payment data.
  if (fields && fields.length === 6) {
    const [a, id, b, rev, c, ticket] = fields;
    if (a === "id" && b === "revision" && c === "ticket" && /^[a-f0-9]{24}$/.test(id)
      && Number.isSafeInteger(Number(rev)) && ticket) await processEvent(id, Number(rev), ticket);
  }
  await redis.xack(key(), group, message);
}

async function consume(redis, cursor) {
  // Shared logical consumer recovers pending deliveries. Mongo claims fence replicas.
  const streams = await redis.xreadgroup("GROUP", group, "worker", "COUNT", size, "STREAMS", key(), cursor);
  const messages = streams?.[0]?.[1] || [];
  await Promise.all(messages.map(message => deliver(redis, message)));
  return messages.length;
}

async function tick(redis) {
  const rows = await Event.find(ready(new Date())).sort({ due: 1 }).limit(size).select("revision").lean();
  if (redis?.status === "ready") {
    try {
      await prepare(redis);
      const pending = await consume(redis, "0");
      await Promise.all(rows.map(row => publish(redis, row)));
      const received = await consume(redis, ">");
      if (mode !== "Redis Streams") log.info("Redis Streams consumer connected");
      mode = "Redis Streams";
      return pending + received;
    } catch (error) {
      initialized = undefined;
      if (mode !== "MongoDB fallback") log.warn({ type: error.name }, "Stream unavailable, using MongoDB");
    }
  }
  mode = redis ? "MongoDB fallback" : "MongoDB";
  await Promise.all(rows.map(row => processEvent(row._id, row.revision)));
  return rows.length;
}

function start(redis) {
  let stopped = false;
  let timer;
  async function poll() {
    let delay = 1500;
    try {
      const count = await tick(redis);
      if (count >= size) delay = 100;
    } catch (error) {
      mode = "interrupted";
      log.error({ type: error.name }, "Payment event worker interrupted");
      delay = 5000;
    }
    if (!stopped) timer = setTimeout(() => { pending = poll(); }, delay).unref();
  }
  let pending = poll();
  return async function stop() {
    stopped = true;
    clearTimeout(timer);
    await pending;
  };
}

module.exports = { start, tick, key, mode: () => mode };
