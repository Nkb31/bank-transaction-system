// Capture the real demo with local sample data. Run with the frontend dev server on 5192.
const { chromium } = require("playwright-core");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");

const origin = "http://127.0.0.1:5192";
const fps = 30;
const assets = path.resolve(__dirname, "../../BTS-frontend/src/assets");

async function record(page, dir) {
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    return url.origin === origin && !url.pathname.startsWith("/api/") ? route.continue() : route.abort();
  });
  await page.goto(origin + "/demo");
  const amount = page.getByLabel("Amount in rupees");
  await amount.waitFor();
  await page.evaluate(async () => {
    await document.fonts.ready;
    // Frame the transfer panel without a clipped header or the next section.
    document.querySelector(".workspace > header").style.visibility = "hidden";
    document.querySelector(".cash-flow").style.visibility = "hidden";
    window.scrollTo({ top: document.querySelector(".section-eyebrow").getBoundingClientRect().top - 60, behavior: "instant" });
    document.getAnimations().forEach(a => a.cancel());
  });
  await amount.fill("");
  await amount.evaluate(input => input.blur());
  const cursor = await page.evaluateHandle(() => {
    const dot = document.createElement("div");
    dot.style.cssText = "position:fixed;z-index:1000;pointer-events:none;width:22px;height:22px;border:3px solid white;border-radius:50%;background:#1769cf;box-shadow:0 0 0 7px #75baff55,0 2px 12px #0008";
    document.body.append(dot);
    return dot;
  });
  let frame = 0, x = 415, y = 410;
  function file() { return path.join(dir, String(frame++).padStart(4, "0") + ".jpg"); }
  async function capture(count = 1) {
    const bytes = await page.screenshot({ type: "jpeg", quality: 96 });
    for (let i = 0; i < count; i++) fs.writeFileSync(file(), bytes);
  }
  async function tap(button, end) {
    const box = await button.boundingBox();
    const dx = box.x + box.width * .68 - x, dy = box.y + box.height * .6 - y;
    const count = end * fps - frame;
    for (let i = 1; i <= count; i++) {
      const t = i / count;
      const ease = t * t * (3 - 2 * t);
      await cursor.evaluate((dot, [left, top, scale]) => {
        dot.style.transform = "translate(-50%, -50%) scale(" + scale + ")";
        dot.style.left = left + "px";
        dot.style.top = top + "px";
      }, [x + dx * ease, y + dy * ease, 1 - Math.max(0, t - .8) * 2]);
      await capture();
    }
    x += dx;
    y += dy;
    await button.click();
  }
  async function reveal(selector) {
    const dialog = page.locator("dialog[open]");
    await dialog.locator(selector).waitFor();
    await dialog.evaluate((element, dot) => {
      element.append(dot);
      dot.style.visibility = "hidden";
      element.getAnimations({ subtree: true }).forEach(a => a.pause());
    }, cursor);
    for (let i = 1; i <= 18; i++) {
      await dialog.evaluate((element, ms) => {
        element.getAnimations({ subtree: true }).forEach(a => { a.currentTime = ms; });
      }, i * 1000 / fps);
      await capture();
    }
    await dialog.evaluate(element => {
      element.getAnimations({ subtree: true }).forEach(a => a.finish());
      if (element.scrollHeight > element.clientHeight + 1) throw new Error("Receipt is clipped");
    });
  }
  await tap(page.locator(".amount-options button").last(), 1.5);
  await capture(24);
  await tap(page.getByText("Review sample transfer"), 3.5);
  await reveal(".review-arrow");
  await capture(57);
  await cursor.evaluate(dot => { dot.style.visibility = "visible"; });
  await tap(page.getByText("Simulate transfer"), 7.5);
  await reveal(".receipt-check");
  await capture(10 * fps - frame);
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bts-capture-"));
  try {
    const browser = await chromium.launch({ channel: "chrome" });
    try {
      const page = await browser.newPage({ viewport: { width: 944, height: 708 }, deviceScaleFactor: 1.5 });
      await record(page, dir);
    } finally { await browser.close(); }
    const encode = (...args) => execFileSync(process.env.FFMPEG_BIN || "ffmpeg", ["-loglevel", "error", ...args], { cwd: dir, windowsHide: true });
    const frames = ["-framerate", String(fps), "-i", "%04d.jpg", "-pix_fmt", "yuv420p", "-g", "30"];
    encode(...frames, "-c:v", "libx264", "-crf", "17", "-movflags", "+faststart", "transfer.mp4");
    encode(...frames, "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "24", "-row-mt", "1", "-speed", "4", "transfer.webm");
    encode("-i", "0050.jpg", "-quality", "92", "transfer.webp");
    for (const name of ["transfer.mp4", "transfer.webm", "transfer.webp"]) {
      fs.copyFileSync(path.join(dir, name), path.join(assets, name));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
