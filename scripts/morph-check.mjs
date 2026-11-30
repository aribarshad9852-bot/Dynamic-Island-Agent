// Morph regression check: after expand→contract, the island must return to
// resting transform (the old keyframe stuck at scale(0.62) with fill both).
import { chromium } from "playwright-core";
import { existsSync } from "node:fs";
const exe = `${process.env.HOME}/.cache/ms-playwright/chromium-1200/chrome-linux64/chrome`;
if (!existsSync(exe)) { console.error("no chromium"); process.exit(1); }

const browser = await chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto(`${process.env.BASE_URL || "http://localhost:1420"}/#island`, { waitUntil: "networkidle" });
await page.waitForTimeout(700);

const read = () => page.evaluate(() => {
  const el = document.querySelector(".island");
  const st = getComputedStyle(el);
  return { transform: st.transform, opacity: st.opacity, state: el.dataset.state, pres: el.dataset.presentation };
});

console.log("dormant:", JSON.stringify(await read()));
// Hover → expand
await page.locator(".island").hover();
await page.waitForTimeout(500);
const expanded = await read();
console.log("expanded:", JSON.stringify(expanded));
// Move away → contract, then wait past the 170ms animation
await page.mouse.move(900, 600);
await page.waitForTimeout(150);
await page.keyboard.press("Escape"); // deterministic collapse
await page.waitForTimeout(450);
const contracted = await read();
console.log("contracted:", JSON.stringify(contracted));
const ok = contracted.transform === "none" || contracted.transform === "matrix(1, 0, 0, 1, 0, 0)" || contracted.transform === "matrix(1, 0, 0, 1, 0, -1)";
const pass = /none|matrix\(1, 0, 0, 1/.test(contracted.transform) && contracted.opacity === "1";
console.log(pass ? "MORPH-FIX: PASS" : "MORPH-FIX: FAIL");
await browser.close();
process.exit(pass ? 0 : 1);
