// Verify VLM-reported issues with hard geometry/text measurements.
import { chromium } from "playwright-core";
import { existsSync } from "node:fs";
const exe = `${process.env.HOME}/.cache/ms-playwright/chromium-1200/chrome-linux64/chrome`;
if (!existsSync(exe)) { console.error("no chromium"); process.exit(1); }

const browser = await chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

// --- 1) Live island: run a task, then inspect running + complete states ---
await page.goto(`${process.env.BASE_URL || "http://localhost:1420"}/#island`, { waitUntil: "networkidle" });
await page.waitForTimeout(700);
await page.locator(".island").hover();
await page.waitForTimeout(450);
await page.locator(".input-row input").fill("research my project files and summarize");
await page.locator(".input-row button[type=submit]").click();
await page.waitForTimeout(900);

const running = await page.evaluate(() => {
  const isl = document.querySelector(".island");
  const ir = isl.getBoundingClientRect();
  const btns = [...document.querySelectorAll(".island .btn")].map((b) => {
    const r = b.getBoundingClientRect();
    return {
      text: (b.textContent || "").trim(),
      clipped: r.right > ir.right + 0.5,
      textOverflow: b.scrollWidth > b.clientWidth + 1,
      w: Math.round(r.width),
    };
  });
  const pc = document.querySelector(".progress-count");
  const al = document.querySelector(".activity-line");
  return {
    state: isl.dataset.state,
    progressCount: pc ? pc.textContent : null,
    activity: al ? al.textContent.trim() : null,
    buttons: btns,
  };
});
console.log("RUNNING:", JSON.stringify(running, null, 1));

await page.waitForTimeout(3000);
const complete = await page.evaluate(() => {
  const isl = document.querySelector(".island");
  const ir = isl.getBoundingClientRect();
  const btns = [...document.querySelectorAll(".island .btn")].map((b) => {
    const r = b.getBoundingClientRect();
    return {
      text: (b.textContent || "").trim(),
      clipped: r.right > ir.right + 0.5,
      textOverflow: b.scrollWidth > b.clientWidth + 1,
      right: Math.round(r.right - ir.right),
    };
  });
  const card = document.querySelector(".result-card");
  return {
    state: isl.dataset.state,
    buttons: btns,
    cardText: card ? card.innerText.slice(0, 400) : null,
  };
});
console.log("COMPLETE:", JSON.stringify(complete, null, 1));

await browser.close();
