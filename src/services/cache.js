const Redis = require("ioredis");
const { createHash } = require("node:crypto");
const { log } = require("./log");
let client;

function start() {
  if (!process.env.REDIS_URL || client) return client;
  client = new Redis(process.env.REDIS_URL, {
    // Cache-only clients do not need Redis INFO privileges. Failed commands fall back to MongoDB.
    enableReadyCheck: false, enableOfflineQueue: false, maxRetriesPerRequest: 0, connectTimeout: 1000, commandTimeout: 300,
    retryStrategy: attempt => Math.min(30000, attempt * 1000),
  });
  client.on("error", () => log.warn("Redis unavailable"));
  return client;
}

function keyFor(user, accounts, period) {
  const versions = accounts.map(a => [String(a._id), a.postingVersion ?? 0]).sort();
  return "bts:summary:v1:" + createHash("sha256").update(JSON.stringify([user, period, versions])).digest("hex");
}

async function cached(key, load, redis = client) {
  if (redis?.status !== "ready") return load();
  try {
    const hit = await redis.get(key);
    if (hit) return JSON.parse(hit);
  } catch { return load(); }
  const result = await load();
  try { await redis.set(key, JSON.stringify(result), "EX", 45); }
  catch { log.warn("Summary cache write failed"); }
  return result;
}

module.exports = { start, cached, keyFor };
