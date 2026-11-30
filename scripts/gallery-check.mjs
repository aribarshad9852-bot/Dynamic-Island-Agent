// Measure gallery expanded cards: is the input row / Run button clipped?
import { chromium } from "playwright-core";
import { existsSync } from "node:fs";
const exe = `${process.env.HOME}/.cache/ms-playwright/chromium-1200/chrome-linux64/chrome`;
if (!existsSync(exe)) { console.error("no chromium"); process.exit(1); }
const browser = await chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto("http://localhost:1420/#gallery", { waitUntil: "networkidle" });
await page.waitForTimeout(700);
const out = await page.evaluate(() => {
  const res = [];
  for (const stage of document.querySelectorAll(".gallery-stage.expanded-stage")) {
    const name = stage.dataset.stage || "?";
    const isl = stage.querySelector(".island");
    if (!isl) continue;
    const ir = isl.getBoundingClientRect();
    const row = stage.querySelector(".input-row");
    const run = [...stage.querySelectorAll(".btn")].find((b) => (b.textContent || "").includes("Run"));
    const item = { name, state: isl.dataset.state };
    if (row) {
      const rr = row.getBoundingClientRect();
      item.rowClippedBottom = Math.round(rr.bottom - ir.bottom);
    }
    if (run) {
      const rb = run.getBoundingClientRect();
      item.runClippedBottom = Math.round(rb.bottom - ir.bottom);
      item.runTextOverflow = run.scrollWidth > run.clientWidth + 1;
    }
    // approval single-column: do rails render?
    if (isl.dataset.state === "awaitingApproval") {
      item.railsVisible = [...isl.querySelectorAll(".rail")].filter((r) => r.getBoundingClientRect().height > 2).length;
    }
    res.push(item);
  }
  return res;
});
console.log(JSON.stringify(out, null, 1));
await browser.close();
