const assert = require("node:assert/strict");
const User = require("../src/models/user.models");
const { authenticator, codeHash } = require("../src/services/identity");
const { Schedule } = require("../src/models/banking");
const { execute, nextDue } = require("../src/services/schedules");

module.exports = async function bankingTests(t, base, headers, a, b) {
  const call = (path, body, token, method) => fetch(base + path, {
    headers: token ? { ...headers, Authorization: "Bearer " + token } : headers,
    method: method || (body ? "POST" : "GET"), body: body && JSON.stringify(body),
  });
  const bank = (path, data, token) => call("/banking" + path, data, token);
  const login = (email, password) => call("/auth/login", { email, password });
  const password = "testing";
  const email = "operations@example.com";
  const other = await User.create({ email, username: "Operations", password, emailVerified: true });
  const first = (await (await login(email, password)).json()).token;
  assert.ok(first);

  await t.test("beneficiaries, payment races, freeze and dispute audit", async () => {
    assert.equal((await bank("/payee", { name: "Sam", account: b.id })).status, 204);
    const payee = (await (await bank("")).json()).payees[0]._id;
    assert.equal((await bank("/remove", { id: payee }, first)).status, 404);
    const due = new Date(Date.now() + 60000);
    const instruction = { password, from: a.id, payee, key: "schedule-A", due,
      frequency: "monthly", amountPaise: 100 };
    assert.equal((await bank("/schedule", instruction, first)).status, 400);
    assert.equal((await bank("/schedule", instruction)).status, 204);
    assert.equal((await bank("/schedule", instruction)).status, 409);
    const row = await Schedule.findOne({ key: instruction.key });
    const before = await a.getBalance();
    await Promise.all([execute(row.id, due), execute(row.id, due)]);
    assert.equal(await a.getBalance(), before - 1);
    const next = await Schedule.findById(row.id);
    assert.ok(next.due > due);
    assert.equal(nextDue({ due: new Date("2026-01-31T03:30Z"), day: 31, frequency: "monthly" },
      new Date("2026-01-31T03:30Z")).toISOString(), "2026-02-28T03:30:00.000Z");
    const freeze = { account: a.id, freeze: true, password };
    assert.equal((await bank("/freeze", freeze, first)).status, 409);
    assert.equal((await bank("/freeze", freeze)).status, 204);
    await execute(row.id, next.due);
    assert.equal((await Schedule.findById(row.id)).status, "paused");
    assert.equal(await a.getBalance(), before - 1);
    assert.equal((await bank("/freeze", { ...freeze, freeze: false })).status, 204);
    assert.equal((await bank("/cancel", { id: row.id })).status, 204);
    assert.equal((await bank("/remove", { id: payee })).status, 204);
    const issue = { transaction: next.lastPayment, reason: "Check amount" };
    assert.equal((await bank("/dispute", issue, first)).status, 404);
    assert.equal((await bank("/dispute", issue)).status, 204);
    assert.equal((await bank("/dispute", issue)).status, 409);
    assert.equal((await bank("/operations")).status, 403);
    process.env.BTS_REVIEWER_IDS = other.id;
    const cases = await (await bank("/operations", null, first)).json();
    const resolution = { id: cases.disputes[0]._id, resolution: "Checked ledger" };
    assert.equal((await bank("/resolve", resolution)).status, 403);
    assert.equal((await bank("/resolve", resolution, first)).status, 204);
    assert.equal((await bank("/resolve", resolution, first)).status, 409);
    assert.equal((await (await bank("/operations", null, first)).json()).audit[0].action, "dispute resolved");
    assert.equal(await a.getBalance(), before - 1);
    process.env.BTS_REVIEWER_IDS = "";
  });

  await t.test("session revocation, reset code consumption and authenticator recovery", async () => {
    const security = token => call("/security", null, token);
    const second = (await (await login(email, password)).json()).token;
    const sessions = await (await security(second)).json();
    assert.equal(sessions.userId, other.id);
    assert.equal(sessions.sessions.length, 2);
    const old = sessions.sessions.find(s => s._id !== sessions.current);
    assert.equal((await call("/security/" + old._id, null, second, "DELETE")).status, 204);
    assert.equal((await security(first)).status, 401);
    const reset = otp => call("/auth/password-reset/confirm", { email, otp, password: "updated-password" });
    const setCode = expires => User.updateOne({ _id: other._id },
      { resetOtpHash: codeHash("123456"), resetOtpExpiresAt: new Date(expires) });
    await setCode(Date.now() - 100);
    assert.equal((await reset("123456")).status, 400);
    await setCode(Date.now() + 60000);
    assert.equal((await reset()).status, 400);
    assert.equal((await reset("654321")).status, 400);
    assert.equal((await reset("123456")).status, 200);
    assert.equal((await reset("123456")).status, 400);
    assert.equal((await security(second)).status, 401);
    const updated = "updated-password";
    const third = (await (await login(email, updated)).json()).token;
    const setup = await (await call("/security/setup", { password: updated }, third)).json();
    assert.match(setup.qr, /^data:image/);
    const generator = authenticator(setup.secret, email);
    const otp = generator.generate();
    const activated = await call("/security/factor", { enable: true, password: updated, otp }, third);
    const { codes } = await activated.json();
    assert.equal(codes.length, 8);
    assert.equal((await security(third)).status, 401);
    const challenge = await (await login(email, updated)).json();
    assert.ok(challenge.challenge && !challenge.token);
    const verify = code => call("/auth/login/verify-otp", { challenge: challenge.challenge, otp: code });
    assert.equal((await verify(otp)).status, 401);
    const authorized = await verify(codes[0]);
    assert.equal(authorized.status, 200);
    assert.equal((await verify(codes[1])).status, 401);
    const next = await (await login(email, updated)).json();
    const confirm = otp => call("/auth/login/verify-otp", { challenge: next.challenge, otp });
    assert.equal((await confirm(codes[0])).status, 401);
    const fresh = generator.generate({ timestamp: Date.now() + 30000 });
    assert.equal((await confirm(fresh)).status, 200);
    assert.equal((await security((await authorized.json()).token)).status, 200);
  });
};
