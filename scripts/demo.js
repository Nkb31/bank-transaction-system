// Local only. Never read .env, connect to a configured database or use the hosted API.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawn, execFileSync } = require("node:child_process");
const { once } = require("node:events");
const { randomBytes } = require("node:crypto");
const mongoose = require("mongoose");
const express = require("express");
const test = process.argv.includes("--test");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "bts-demo-"));
const web = path.join(temp, "web");
const front = path.resolve("../BTS-frontend");
const password = randomBytes(16).toString("hex");
const email = "reviewer@example.test";
const host = "127.0.0.1";
const dbPort = 32000 + Math.floor(Math.random() * 8000);
const mlPort = dbPort + 10000;
const origin = "http://" + host + ":" + (test ? dbPort - 10000 : 8080);
Object.assign(process.env, {
  JWT_SECRET: randomBytes(32).toString("hex"), ENABLE_DEMO_DEPOSITS: "true",
  EMAIL_ENABLED: "false", REDIS_URL: "", FRONTEND_URL: origin,
  BTS_ML_URL: "http://" + host + ":" + mlPort, BTS_OLLAMA_MODEL: "",
  BTS_METRICS_HOST: test ? host : "", BTS_TRUST_PROXY: "0",
});
const children = [];
function child(program, args) {
  const proc = spawn(program, args, { windowsHide: true, stdio: ["ignore", "ignore", "inherit"] });
  children.push(proc);
  return proc;
}

// Synthetic timings include browser automation. Never collect visitor or form data.
async function checkJourney(browser, width, recipientId) {
  const assert = require("node:assert/strict");
  const page = await browser.newPage({ viewport: { width, height: 844 } });
  const times = {};
  let start = performance.now();
  function mark(step) {
    const now = performance.now();
    times[step] = Math.round(now - start);
    start = now;
  }
  try {
    page.setDefaultTimeout(12000);
    let apiCalls = 0;
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname.startsWith("/api/")) apiCalls++;
      return route.continue();
    });
    const click = name => page.getByRole("button", { name, exact: true }).click();
    await page.goto(origin);
    await page.getByRole("link", { name: "Try demo" }).waitFor();
    mark("landing");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const video = page.locator(".demo-player video");
    await video.evaluate(element => element.scrollIntoView({ block: "center", behavior: "instant" }));
    await page.waitForFunction(() => document.querySelector(".demo-player video").currentTime > 0.1);
    await click("Pause demo");
    await page.getByRole("button", { name: /Choose a sample amount/ }).click();
    await page.getByRole("button", { name: /Playback speed/ }).hover();
    await click("1.5×");
    assert.equal(await video.evaluate(element => element.playbackRate), 1.5);
    await page.getByRole("button", { name: /Check the confirmation/ }).click();
    assert.ok(await video.evaluate(element => element.currentTime >= 8));
    mark("videoChapters");
    await page.getByRole("link", { name: "Try demo" }).click();
    await click("Review sample transfer");
    await click("Simulate transfer");
    await page.getByText("Transfer complete", { exact: true }).waitFor();
    await click("Done");
    assert.match(await page.locator(".balance-values").innerText(), /46,000/);
    assert.equal(apiCalls, 0, "The sample dashboard must not call the banking API");
    mark("sampleTransfer");
    await page.getByRole("link", { name: "Create account" }).click();
    await page.locator("#register-name").waitFor();
    mark("signupForm");
    await page.fill("#register-name", "Journey Tester");
    await page.fill("#register-email", "journey-" + width + "@example.test");
    await page.fill("#register-password", password);
    await page.fill("#register-confirm-password", password);
    await click("Create Account");
    await page.waitForURL(origin + "/dashboard");
    await page.getByRole("heading", { name: /, Journey$/ }).waitFor();
    mark("signup");
    await page.getByText("0 of 3 complete").waitFor();
    await click("Dashboard tour");
    await page.getByRole("heading", { name: "Welcome, Journey" }).waitFor();
    await click("Next");
    await click("Back");
    await click("Skip tour");
    await click("Dashboard tour");
    await page.getByRole("link", { name: "Go to account setup" }).click();
    await page.waitForURL(origin + "/dashboard#accounts");
    mark("dashboardTour");
    await click("Create first account");
    await page.locator(".account-card").waitFor();
    await page.getByText("1 of 3 complete").waitFor();
    mark("firstAccount");
    await page.keyboard.press("Control+k");
    await page.getByRole("searchbox", { name: "Search banking tools" }).fill("budget");
    await page.keyboard.press("Enter");
    await page.waitForURL(origin + "/plans");
    const budget = page.getByLabel("Budget in INR");
    await budget.waitFor();
    assert.match(await page.title(), /Financial planning/);
    const skip = page.getByRole("link", { name: "Skip to main content" });
    await skip.focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.activeElement.id === "main-content");
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement.textContent.trim()), "Budget & goals");
    const goalAmount = page.getByLabel("Goal amount in INR");
    await goalAmount.fill("12000");
    const calculator = page.locator(".goal-calculator");
    assert.match(await calculator.innerText(), /1,000.00 per month/);
    await calculator.getByRole("slider").press("Home");
    assert.match(await calculator.innerText(), /12,000.00 per month/);
    await goalAmount.fill("");
    await budget.fill("15000");
    await click("Statements");
    await page.getByRole("heading", { name: "Account statements" }).waitFor();
    await click("Budget & goals");
    assert.equal(await budget.inputValue(), "15000");
    await click("Set budget");
    await page.getByText("Remove budget", { exact: true }).waitFor();
    await page.reload();
    assert.equal(Number(await budget.inputValue()), 15000);
    await click("Remove budget");
    await click("Keep");
    await click("Remove budget");
    await click("Remove");
    await page.getByRole("button", { name: "Set budget" }).waitFor();
    await page.goto(origin + "/banking");
    await page.getByText("This session", { exact: true }).click();
    await click("Sign out here");
    await page.getByRole("dialog", { name: "Sign out here?" }).getByRole("button", { name: "Cancel" }).click();
    await click("Ended 0");
    await page.getByText("No signed-out or expired sessions.").waitFor();
    await page.locator(".workspace-tools").getByText("Accounts", { exact: true }).click();
    await page.getByRole("button", { name: "Freeze", exact: true }).waitFor();
    await page.locator(".workspace-tools").getByText("Payments", { exact: true }).click();
    await page.getByLabel("Name", { exact: true }).fill("Test recipient");
    await page.getByLabel("Account ID", { exact: true }).fill(recipientId);
    await click("Save beneficiary");
    await click("Schedule");
    const amount = page.getByLabel("Amount in INR");
    await amount.fill("123.45");
    const startTime = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 16);
    await page.getByLabel("Start time in India").fill(startTime);
    await page.locator('select[name="frequency"]').selectOption("monthly");
    await click("Review schedule");
    await click("Edit");
    assert.equal(await amount.inputValue(), "123.45");
    await click("Review schedule");
    const review = page.getByRole("dialog");
    await review.getByLabel("Current password").fill(password);
    await click("Confirm schedule");
    await click("Cancel schedule");
    await review.getByRole("button", { name: "Cancel schedule" }).click();
    await click("History");
    await page.locator(".payment-timeline").getByText(/cancelled/i).waitFor();
    await click("Remove");
    await click("Remove beneficiary");
    await page.getByText("Save a beneficiary to schedule a payment").waitFor();
    mark("paymentSchedule");
    console.log("PASS synthetic journey (ms)", width, times);
  } finally {
    await page.close();
  }
}

async function browserTest(account) {
  const browser = await require("playwright-core").chromium.launch({ channel: "chrome", headless: true });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(12000);
    await page.route("**/*", route => new URL(route.request().url()).origin === origin
      ? route.continue() : route.abort());
    await page.goto(origin + "/login");
    await page.fill("#login-email", email);
    await page.fill("#login-password", password);
    await page.press("#login-password", "Enter");
    await page.waitForURL(origin + "/dashboard");
    await page.getByPlaceholder("0.00", { exact: true }).first().fill("123.45");
    const posted = page.waitForResponse(r => r.url().endsWith("/transactions/deposit") && r.request().method() === "POST");
    await page.getByRole("button", { name: "Add funds", exact: true }).click();
    const assert = require("node:assert/strict");
    assert.equal((await posted).status(), 201);
    assert.equal(await account.getBalance(), 123.45);
    await page.goto(origin + "/reviews");
    await page.getByRole("button", { name: "Live payments", exact: true }).click();
    await page.getByText(/123.45 .*Funding/).first().waitFor();
    await page.getByRole("button", { name: /Replay event ending/ }).first().click();
    await page.getByText(/Replay queued/).waitFor();
    await page.getByText(/123.45 .*Funding/).first().waitFor();
    assert.equal(await account.getBalance(), 123.45);
    assert.equal(await require("../src/models/ledger.model").countDocuments(), 2);
    const metrics = await (await fetch("http://127.0.0.1:9464/metrics")).text();
    assert.match(metrics, /bts_duration_seconds_count.*api.reviews/);
    assert.match(metrics, /bts_duration_seconds_count.*ml.health/);
    assert.ok(!metrics.includes(email) && !metrics.includes(account.id));
    const snapshot = require("./snapshot");
    const file = path.join(temp, "restore.gz");
    const db = mongoose.connection.db;
    const digest = await snapshot.backup(db, file);
    await assert.rejects(snapshot.drill(db.client, file, "bad"), /checksum/);
    const restored = await snapshot.drill(db.client, file, digest);
    assert.equal(restored.verified, 1);
    for (const width of [390, 1440]) await checkJourney(browser, width, account.id);
    console.log("PASS login, deposit, ledger, stream, reviewer replay, metrics and restore");
  } finally { await browser.close(); }
}

async function seed(user, account) {
  const { settle } = require("../src/controller/transaction.controller");
  const post = (type, body) => mongoose.connection.transaction(session => settle(type, body, user._id, session));
  await post("DEPOSIT", { accountId: account.id, amount: 50000, idempotencyKey: "demo-funds" });
  const categories = ["Shopping", "Food", "Transport", "Bills"];
  for (let i = 0; i < 25; i++) {
    const recipient = await require("../src/models/account.model").create({ user: new mongoose.Types.ObjectId() });
    await post("TRANSFER", { fromAccount: account.id, toAccount: recipient.id,
      amount: i === 24 ? 8500 : 100 + i, category: categories[i % categories.length],
      description: "Synthetic example " + (i + 1), idempotencyKey: "demo-" + i });
  }
  const stream = require("../src/services/paymentStream");
  while (await stream.tick(null)) { /* drain the initial snapshot */ }
}

let server, metrics, live, stopPayments;
async function run() {
  const cached = path.join(os.homedir(), ".cache", "mongodb-binaries", "mongod-x64-win32-7.0.24.exe");
  const mongo = process.env.MONGOD_BIN || (process.platform === "win32" && fs.existsSync(cached) ? cached : null);
  if (!mongo || !fs.existsSync(mongo)) throw new Error("Set MONGOD_BIN to the MongoDB executable");
  execFileSync(process.execPath, ["node_modules/vite/bin/vite.js", "build", "--outDir", web], {
    cwd: front, env: { ...process.env, VITE_API_URL: "/" }, windowsHide: true,
  });
  const db = child(mongo, ["--dbpath", temp, "--bind_ip", host, "--port", String(dbPort), "--replSet", "demo"]);
  const python = process.env.BTS_PYTHON || (process.platform === "win32" ? ".venv/Scripts/python.exe" : ".venv/bin/python");
  const ml = child(python, ["-m", "uvicorn", "api:app", "--app-dir", "ml", "--host", host, "--port", String(mlPort)]);
  const uri = "mongodb://" + host + ":" + dbPort + "/bts_demo";
  const client = new mongoose.mongo.MongoClient(uri + "?directConnection=true", { serverSelectionTimeoutMS: 10000 });
  try {
    const admin = client.db("admin");
    if (Number((await admin.command({ serverStatus: 1 })).pid) !== db.pid) throw new Error("Unexpected database");
    await admin.command({ replSetInitiate: { _id: "demo", members: [{ _id: 0, host: host + ":" + dbPort }] } });
  } finally { await client.close(); }
  await mongoose.connect(uri + "?replicaSet=demo");
  const app = require("../src/app");
  const user = await require("../src/models/user.models").create({ email, password, username: "Demo Reviewer" });
  process.env.BTS_REVIEWER_IDS = user.id;
  const account = await require("../src/models/account.model").create({ user: user._id });
  for (let i = 0; i < 90; i++) {
    if (ml.exitCode != null) throw new Error("ML process exited");
    try {
      const response = await fetch(process.env.BTS_ML_URL + "/health", { signal: AbortSignal.timeout(1500) });
      if (response.ok) break;
    } catch {}
    if (i === 89) throw new Error("ML startup timed out");
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  metrics = require("../src/services/telemetry").start();
  if (!test) await seed(user, account);
  live = require("../src/services/live").start();
  stopPayments = require("../src/services/paymentStream").start();
  const root = express();
  root.use("/api", (req, res, next) => { req.url = req.originalUrl; app(req, res, next); });
  root.use(express.static(web));
  root.get(/.*/, (_, res) => res.sendFile(path.join(web, "index.html")));
  server = root.listen(Number(new URL(origin).port), host);
  await once(server, "listening");
  if (test) {
    await browserTest(account);
    if (process.env.OTEL_EXPORTER_OTLP_ENDPOINT) await new Promise(resolve => setTimeout(resolve, 800));
    return;
  }
  console.log("Demo", origin + "/login", email, password, "\nCtrl+C ends the demo and removes its temporary data.");
  await Promise.race([once(process, "SIGINT"), once(process, "SIGTERM"), once(db, "exit"), once(ml, "exit"),
    new Promise(resolve => setTimeout(resolve, 3600000).unref())]);
}

run().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  server?.close();
  server?.closeAllConnections();
  metrics?.close();
  await stopPayments?.();
  await live?.close();
  await require("../src/services/telemetry").flush();
  await mongoose.disconnect();
  for (const proc of children) {
    if (proc.exitCode !== null || proc.signalCode !== null) continue;
    const done = once(proc, "exit");
    proc.kill();
    await done;
  }
  fs.rmSync(temp, { recursive: true, maxRetries: 5, retryDelay: 200 });
  process.exit(process.exitCode ?? 0);
});
