// Visual QA: screenshot the island UI in a real Chromium at 3 routes.
// Usage: node scripts/shots.mjs [outdir]
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";

const out = process.argv[2] || "/tmp/shots";
mkdirSync(out, { recursive: true });

const exe = "/root/.cache/ms-playwright/chromium-1200/chrome-linux/chrome";
import { existsSync } from "node:fs";
const candidates = [
  exe,
  `${process.env.HOME}/.cache/ms-playwright/chromium-1200/chrome-linux64/chrome`,
  `${process.env.HOME}/.cache/ms-playwright/chromium-1200/chrome-linux/chrome`,
  `${process.env.HOME}/.cache/ms-playwright/chromium_headless_shell-1200/chrome-linux/headless_shell`,
];
const executablePath = candidates.find(existsSync);
if (!executablePath) { console.error("no chromium found"); process.exit(1); }

const browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--force-color-profile=srgb"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
page.on("console", (m) => { if (m.type() === "error") console.log("[console.error]", m.text().slice(0, 200)); });
page.on("pageerror", (e) => console.log("[pageerror]", String(e).slice(0, 300)));

// 1) Live island (browser mock)
await page.goto(`${process.env.BASE_URL || "http://localhost:1420"}/#island`, { waitUntil: "networkidle" });
await page.waitForTimeout(900);
await page.screenshot({ path: `${out}/01-island-compact.png` });

// Hover to expand, then type a task and run it through the mock daemon.
const island = page.locator(".island");
await island.hover();
await page.waitForTimeout(500);
await page.screenshot({ path: `${out}/02-island-hovered.png` });
const input = page.locator(".input-row input");
if (await input.count()) {
  await input.fill("research my project files and summarize");
  await page.screenshot({ path: `${out}/03-island-typed.png` });
  await page.locator(".input-row button[type=submit]").click();
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${out}/04-island-running.png` });
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${out}/05-island-complete.png` });
}

// 2) Gallery — every state, 100/125/150%
await page.goto(`${process.env.BASE_URL || "http://localhost:1420"}/#gallery`, { waitUntil: "networkidle" });
await page.waitForTimeout(600);
await page.screenshot({ path: `${out}/06-gallery-top.png` });
await page.mouse.wheel(0, 1400);
await page.waitForTimeout(300);
await page.screenshot({ path: `${out}/07-gallery-mid.png` });
await page.mouse.wheel(0, 1400);
await page.waitForTimeout(300);
await page.screenshot({ path: `${out}/08-gallery-bottom.png` });

// 3) Settings
await page.goto(`${process.env.BASE_URL || "http://localhost:1420"}/#settings`, { waitUntil: "networkidle" });
await page.waitForTimeout(500);
await page.screenshot({ path: `${out}/09-settings.png` });

await browser.close();
console.log("DONE", out);
