import { chromium } from "playwright-core";
const exe = `${process.env.HOME}/.cache/ms-playwright/chromium-1200/chrome-linux64/chrome`;
const browser = await chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto("http://localhost:8080/#gallery", { waitUntil: "networkidle" });
await page.waitForTimeout(700);
const out = await page.evaluate(() => {
  const res = [];
  for (const stage of document.querySelectorAll(".gallery-stage")) {
    const isl = stage.querySelector(".island");
    if (!isl) continue;
    const sr = stage.getBoundingClientRect();
    const ir = isl.getBoundingClientRect();
    if (ir.right > sr.right + 1 || ir.bottom > sr.bottom + 1 || ir.left < sr.left - 1) {
      res.push({
        stage: stage.dataset.stage,
        islandW: Math.round(ir.width),
        stageW: Math.round(sr.width),
        clippedRight: Math.round(ir.right - sr.right),
        clippedBottom: Math.round(ir.bottom - sr.bottom),
      });
    }
  }
  return res;
});
console.log(JSON.stringify(out, null, 1));
await browser.close();
