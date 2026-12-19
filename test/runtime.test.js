const test = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const { cached, keyFor, start } = require("../src/services/cache");
process.env.EMAIL_ENABLED = "false";
const app = require("../src/app");

test("summary keys change with owner, posting version and month", async () => {
  const accounts = [{ _id: "one", postingVersion: 3 }, { _id: "two" }];
  const key = keyFor("test", accounts, "2026-12");
  assert.equal(key, keyFor("test", accounts.reverse(), "2026-12"));
  assert.notEqual(key, keyFor("other", accounts, "2026-12"));
  assert.notEqual(key, keyFor("test", accounts, "2027-01"));
  accounts[1].postingVersion++;
  assert.notEqual(key, keyFor("test", accounts, "2026-12"));
  const offline = { status: "ready", get: async () => { throw new Error("offline"); } };
  assert.equal(await cached(key, () => 42, offline), 42);
  assert.equal(await cached(key, () => 42, { status: "end" }), 42);
});

test("live Redis caches and expires summaries", { skip: !process.env.TEST_REDIS_URL, timeout: 6000 }, async t => {
  process.env.REDIS_URL = process.env.TEST_REDIS_URL;
  const client = start();
  t.after(() => client.disconnect());
  await once(client, "ready");
  const key = keyFor(randomUUID(), [], "2026-12");
  assert.deepEqual(await cached(key, () => ({ amount: 123 })), { amount: 123 });
  assert.deepEqual(await cached(key, () => assert.fail("missed cache")), { amount: 123 });
  const ttl = await client.ttl(key);
  assert.ok(ttl > 0 && ttl <= 45);
  await client.del(key);
});

test("OTP throttling, request IDs and sanitized parser failures", async t => {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const base = "http://127.0.0.1:" + server.address().port;
  for (let i = 0; i < 9; i++) {
    const response = await fetch(base + "/api/auth/login/verify-otp", { method: "POST" });
    assert.equal(response.status, i < 8 ? 400 : 429);
    if (i === 8) assert.ok(response.headers.get("retry-after"));
  }
  const invalid = await fetch(base + "/api/transactions", {
    method: "POST", body: "{secret-note", headers: { "Content-Type": "application/json" },
  });
  assert.ok(invalid.headers.get("x-request-id"));
  assert.equal(invalid.status, 400);
  assert.doesNotMatch(await invalid.text(), /secret-note/);
});
