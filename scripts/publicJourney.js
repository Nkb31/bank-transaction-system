// Synthetic public journey. Use the sibling frontend's production build and no live services.
const assert = require("node:assert/strict");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const { once } = require("node:events");
const { execFileSync } = require("node:child_process");
const express = require("express");
const browsers = require(process.env.BTS_PLAYWRIGHT_CORE || "playwright-core");

async function journey(browser, origin, width) {
  const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: width < 600 });
  const errors = [];
  page.setDefaultTimeout(12000);
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin === origin && !url.pathname.startsWith("/api/")) return route.continue();
    errors.push("Unexpected network request");
    return route.abort();
  });
  try {
    await page.goto(origin);
    await page.getByRole("heading", { level: 1 }).waitFor();
    const video = page.locator(".demo-player video");
    await video.evaluate(element => {
      performance.mark("scroll");
      element.scrollIntoView({ block: "center", behavior: "instant" });
    });
    await page.waitForFunction(() => document.querySelector("video").currentTime > 0);
    const metrics = await page.evaluate(() => ({
      domReadyMs: Math.round(performance.getEntriesByType("navigation")[0]?.domContentLoadedEventEnd || 0),
      scrollToPlaybackMs: Math.round(performance.now() - performance.getEntriesByName("scroll")[0].startTime),
      source: new URL(document.querySelector("video").currentSrc).pathname,
    }));
    const speed = page.getByRole("button", { name: /Playback speed/ });
    if (width < 600) await speed.tap();
    else await speed.hover();
    await page.getByRole("button", { name: "1.5×", exact: true }).click();
    assert.equal(await video.evaluate(el => el.playbackRate), 1.5);
    await page.getByRole("button", { name: /Check the confirmation/ }).click();
    await page.getByRole("button", { name: "Replay demo" }).waitFor();
    metrics.firstContentfulPaintMs = await page.evaluate(() =>
      Math.round(performance.getEntriesByName("first-contentful-paint")[0]?.startTime) || null);
    await page.getByText("Does BTS move real money?").click();
    await page.getByText(/All balances and payments are fictional/).waitFor();
    const footer = page.getByRole("contentinfo");
    await footer.getByRole("button", { name: "Privacy & data" }).click();
    await page.getByRole("dialog", { name: "Privacy & data" }).waitFor();
    await page.keyboard.press("Escape");
    await footer.getByRole("button", { name: "Report a problem" }).click();
    await page.getByRole("link", { name: "Open GitHub issues" }).waitFor();
    await page.getByRole("button", { name: "Close", exact: true }).click();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.getByRole("link", { name: "Try a transfer" }).click();
    await page.getByRole("button", { name: "Review sample transfer" }).click();
    await page.getByRole("button", { name: "Simulate transfer" }).click();
    await page.getByText("Transfer complete", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Done" }).click();
    await page.getByRole("link", { name: "Create account" }).click();
    await page.locator("#register-name").waitFor();
    metrics.steps = await page.evaluate(() => performance.getEntriesByType("mark")
      .filter(entry => entry.name.startsWith("bts.demo.")).map(entry => entry.name.slice(9)));
    assert.deepEqual(metrics.steps, ["playing", "ended", "try", "completed", "signup"]);
    assert.deepEqual(errors, []);
    return metrics;
  } catch (error) {
    if (errors.length) console.error(errors);
    throw error;
  } finally {
    await page.close();
  }
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bts-public-"));
  let server;
  try {
    execFileSync(process.execPath, ["node_modules/vite/bin/vite.js", "build", "--configLoader", "runner", "--outDir", root], {
      cwd: path.resolve(__dirname, "../../BTS-frontend"), env: { ...process.env, VITE_API_URL: "/" }, windowsHide: true,
    });
    const app = express();
    app.use(express.static(root));
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const origin = "http://127.0.0.1:" + server.address().port;
    const engines = process.argv.slice(2);
    for (const engine of engines.length ? engines : ["chromium", "firefox", "webkit"]) {
      assert.ok(["chromium", "firefox", "webkit"].includes(engine));
      let browser;
      try {
        browser = await browsers[engine].launch({ executablePath: process.env[engine.toUpperCase() + "_BIN"] });
        for (const width of [390, 1440]) {
          console.log("PASS", engine, browser.version(), width, await journey(browser, origin, width));
        }
      } catch (error) {
        console.error("FAIL", engine, error.message);
        process.exitCode = 1;
      } finally {
        await browser?.close();
      }
    }
  } finally {
    server?.close();
    server?.closeAllConnections();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
