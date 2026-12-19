const test = require("node:test");
const assert = require("node:assert/strict");

test("HTTPS mail handles verification, codes and receipts without contacting a provider", async t => {
  Object.assign(process.env, {
    EMAIL_ENABLED: "true", RESEND_API_KEY: "mock-only", EMAIL_USER: "demo@example.test",
    FRONTEND_URL: "https://app.example.test,https://preview.example.test",
  });
  const requests = [];
  const mock = t.mock.method(global, "fetch", async (url, options) => {
    assert.equal(url, "https://api.resend.com/emails");
    assert.equal(options.headers.Authorization, "Bearer mock-only");
    assert.equal(options.redirect, "error");
    const body = JSON.parse(options.body);
    assert.deepEqual(body.to, ["user@example.test"]);
    assert.equal(body.from, "BTS <demo@example.test>");
    requests.push(body);
    return Response.json({ id: "accepted" });
  });
  const mail = require("../src/services/email.service");
  const user = "user@example.test";
  await mail.sendVerificationEmail(user, "Sam", "abc+321");
  await mail.sendLoginOtpEmail(user, "Sam", "123456");
  await mail.sendPasswordResetOtpEmail(user, "Sam", "654321");
  await mail.sendTransactionEmail(user, "Sam", 10.25, "0000000012345678");
  assert.ok(requests[0].text.includes("https://app.example.test/verify-email?token=abc%2B321"));
  assert.ok(requests[1].text.includes("123456"));
  assert.ok(requests[2].text.includes("654321"));
  assert.ok(requests[3].text.includes("10.25"));
  assert.ok(!requests[3].text.includes("0000000012345678"));
  mock.mock.mockImplementation(async () => new Response("", { status: 403 }));
  await assert.rejects(mail.sendLoginOtpEmail(user, "Sam", "123456"), /rejected/);
  mock.mock.mockImplementation(async () => Response.json({}));
  await assert.rejects(mail.sendVerificationEmail(user, "Sam", "abc"), /confirmation/);
});
