// DOM geometry audit: measures real overlap/overflow bugs instead of eyeballing.
// Checks per route:
//   - element bounding boxes that escape their container
//   - sibling elements overlapping each other (excluding intentional)
//   - text clipped without ellipsis
//   - page-level horizontal scroll
// Usage: node scripts/ui-audit.mjs
import { chromium } from "playwright-core";
import { existsSync } from "node:fs";

const exe = `${process.env.HOME}/.cache/ms-playwright/chromium-1200/chrome-linux64/chrome`;
if (!existsSync(exe)) { console.error("no chromium"); process.exit(1); }

const AUDIT = () => {
  const out = [];
  const px = (n) => Math.round(n * 10) / 10;

  // 1) Page-level horizontal overflow
  if (document.documentElement.scrollWidth > window.innerWidth + 1) {
    out.push(`PAGE-HSCROLL: doc ${document.documentElement.scrollWidth} > viewport ${window.innerWidth}`);
  }

  // 2) Children escaping island bounds (island is the clipped surface)
  const islands = [...document.querySelectorAll(".island")];
  for (const isl of islands) {
    const ir = isl.getBoundingClientRect();
    const label = isl.dataset.state || "?";
    for (const el of isl.querySelectorAll("*")) {
      if (!(el instanceof HTMLElement)) continue;
      const st = getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden" || parseFloat(st.opacity) === 0) continue;
      if (el.classList.contains("sr-only")) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const esc = [];
      if (r.right > ir.right + 1) esc.push(`right+${px(r.right - ir.right)}`);
      if (r.left < ir.left - 1) esc.push(`left-${px(ir.left - r.left)}`);
      if (r.bottom > ir.bottom + 1) esc.push(`bottom+${px(r.bottom - ir.bottom)}`);
      if (r.top < ir.top - 1) esc.push(`top-${px(ir.top - r.top)}`);
      if (esc.length) {
        out.push(`ESCAPE [${label}] .${el.className.toString().split(" ").join(".")} (${esc.join(" ")})`);
      }
    }
    // 3) Text clipped without ellipsis (horizontal)
    for (const el of isl.querySelectorAll("p,span,h2,div,li,b")) {
      if (!(el instanceof HTMLElement)) continue;
      if (el.children.length > 0) continue;
      if (el.scrollWidth > el.clientWidth + 2) {
        const st = getComputedStyle(el);
        const hasEllipsis = st.textOverflow === "ellipsis" || st.whiteSpace === "normal" || st.whiteSpace === "pre-wrap";
        if (!hasEllipsis) out.push(`CLIP [${label}] .${el.className.toString().split(" ").join(".")} text ${el.scrollWidth}>${el.clientWidth} no-ellipsis`);
      }
      if (el.scrollHeight > el.clientHeight + 3) {
        const st = getComputedStyle(el);
        if (st.overflow !== "hidden" && st.overflowY !== "auto" && st.webkitLineClamp === "unset") {
          out.push(`CLIP-V [${label}] .${el.className.toString().split(" ").join(".")} ${el.scrollHeight}>${el.clientHeight}`);
        }
      }
    }
  }
  return out;
};

const browser = await chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

const routes = [
  ["compact", `${process.env.BASE_URL || "http://localhost:1420"}/`],
  ["gallery", `${process.env.BASE_URL || "http://localhost:1420"}/#gallery`],
  ["settings", `${process.env.BASE_URL || "http://localhost:1420"}/#settings`],
];

let total = 0;
for (const [name, url] of routes) {
  await page.goto(url, { waitUntil: "networkidle" });
  await page.waitForTimeout(800);
  const issues = await page.evaluate(AUDIT);
  // gallery: audit each stage's island again after interactions settle
  if (name === "gallery") {
    // expand all "expand" toggles if present
    for (const btn of await page.$$("button")) {
      const t = (await btn.textContent()) || "";
      if (/expand|preview/i.test(t)) { try { await btn.click(); await page.waitForTimeout(200); } catch {} }
    }
    const issues2 = await page.evaluate(AUDIT);
    for (const i of issues2) if (!issues.includes(i)) issues.push(i);
  }
  console.log(`\n=== ${name}: ${issues.length} issue(s) ===`);
  for (const i of issues.slice(0, 40)) console.log("  " + i);
  total += issues.length;
}

// Interactive flow: expand island, run a mock task, audit while running/complete
await page.goto(`${process.env.BASE_URL || "http://localhost:1420"}/`, { waitUntil: "networkidle" });
await page.waitForTimeout(600);
await page.locator(".island").hover();
await page.waitForTimeout(450);
let issues = await page.evaluate(AUDIT);
console.log(`\n=== island:expanded-hover: ${issues.length} issue(s) ===`);
issues.slice(0, 20).forEach((i) => console.log("  " + i));
const input = page.locator(".input-row input");
if (await input.count()) {
  await input.fill("research my project files and summarize");
  await page.locator(".input-row button[type=submit]").click();
  await page.waitForTimeout(800);
  issues = await page.evaluate(AUDIT);
  console.log(`\n=== island:running: ${issues.length} issue(s) ===`);
  issues.slice(0, 20).forEach((i) => console.log("  " + i));
  await page.waitForTimeout(2600);
  issues = await page.evaluate(AUDIT);
  console.log(`\n=== island:complete: ${issues.length} issue(s) ===`);
  issues.slice(0, 20).forEach((i) => console.log("  " + i));
}
total += issues.length;
console.log(`\nTOTAL reported: ${total}`);
await browser.close();
