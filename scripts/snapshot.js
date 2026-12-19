// Bounded, data-only snapshot for the single-database demo.
const { MongoClient, BSON } = require("mongoose").mongo;
const { randomUUID, createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const { gzipSync, gunzipSync } = require("node:zlib");
const { balanced } = require("../src/services/paymentEvents");
const limit = 32 * 1024 * 1024;
const checksum = bytes => createHash("sha256").update(bytes).digest("hex");

async function backup(db, filename) {
  const collections = await db.listCollections({ type: "collection" }).toArray();
  const session = db.client.startSession({ snapshot: true });
  const entries = [];
  let size = 0;
  try {
    for (const { name } of collections) {
      if (name.startsWith("system.")) continue;
      const rows = [];
      for await (const row of db.collection(name).find({}, { session, raw: true })) {
        size += row.length;
        if (size > limit) throw new Error("Use native MongoDB backup tools for larger data");
        rows.push(row);
      }
      entries.push({ name, rows });
    }
  } finally { await session.endSession(); }
  const bytes = gzipSync(BSON.serialize({ format: 1, entries }));
  await fs.writeFile(filename, bytes, { flag: "wx", mode: 0o600 });
  return checksum(bytes);
}

async function drill(client, filename, expected) {
  const bytes = await fs.readFile(filename);
  if (checksum(bytes) !== expected) throw new Error("Archive checksum mismatch");
  const data = BSON.deserialize(gunzipSync(bytes, { maxOutputLength: limit * 2 }), { promoteBuffers: true });
  if (data.format !== 1) throw new Error("Unknown archive");
  const db = client.db("bts_drill_" + randomUUID().replaceAll("-", ""));
  let count = 0;
  for (const { name, rows } of data.entries) {
    const collection = await db.createCollection(name);
    for (let i = 0; i < rows.length; i += 100) {
      await collection.insertMany(rows.slice(i, i + 100).map(row => BSON.deserialize(row)));
    }
    if (await collection.countDocuments() !== rows.length) throw new Error("Count mismatch");
    count += rows.length;
  }
  let verified = 0;
  for await (const payment of db.collection("transactions").find({ status: "COMPLETED" })) {
    const entries = await db.collection("ledgers").find({ transaction: payment._id }).limit(3).toArray();
    if (!balanced(payment, entries)) throw new Error("Restored ledger mismatch");
    verified++;
  }
  if (await db.collection("ledgers").countDocuments() !== verified * 2) throw new Error("Unexpected ledger entries");
  return { database: db.databaseName, count, verified };
}

module.exports = { backup, drill };
if (require.main === module) {
  const [mode, filename, hash] = process.argv.slice(2);
  if (!["backup", "drill"].includes(mode) || !filename || !process.env.BTS_SNAPSHOT_URI)
    throw new Error("Set BTS_SNAPSHOT_URI and specify backup FILE or drill FILE SHA256");
  const client = new MongoClient(process.env.BTS_SNAPSHOT_URI);
  const task = mode === "backup" ? backup(client.db(), filename) : drill(client, filename, hash);
  task.then(console.log).catch(error => { console.error(error.name, "Snapshot operation failed"); process.exitCode = 1; })
    .finally(() => client.close());
}
