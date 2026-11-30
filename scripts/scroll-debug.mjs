import { chromium } from "playwright-core";
const exe = `${process.env.HOME}/.cache/ms-playwright/chromium-1200/chrome-linux64/chrome`;
const browser = await chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.addInitScript(() => {
  window.__focusLog = [];
  document.addEventListener("focus", (e) => {
    const stack = new Error().stack?.split("\n").slice(2, 5).join(" | ");
    window.__focusLog.push({ t: performance.now().toFixed(0), tag: e.target?.tagName, cls: (e.target?.className || "").toString().slice(0, 24), stack });
  }, true);
});
await page.goto("http://localhost:8080/", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(700);
console.log(JSON.stringify(await page.evaluate(() => window.__focusLog), null, 1));
await browser.close();
