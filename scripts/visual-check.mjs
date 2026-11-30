/**
 * Visual check: screenshot the island gallery (all states at 100/125/150%),
 * the settings window, and the live island (compact + hover-expanded).
 * Development verification only — not part of the app.
 */
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";

const OUT = "/home/z/my-project/scripts/shots";
mkdirSync(OUT, { recursive: true });
const BASE = "http://localhost:1420";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });

// 1–3. Gallery at each scale (static layout so fullPage captures everything).
await page.goto(`${BASE}/#gallery`);
await page.waitForTimeout(1200);
await page.addStyleTag({ content: ".gallery{position:static!important;overflow:visible!important}" });
for (const scale of ["100%", "125%", "150%"]) {
  await page.selectOption("#scale", { label: scale });
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${OUT}/gallery-${scale.replace("%", "")}.png`, fullPage: true });
}

// 4. Settings window.
await page.goto(`${BASE}/#settings`);
await page.reload();
await page.waitForTimeout(900);
await page.screenshot({ path: `${OUT}/settings.png`, fullPage: true });

// 5. Island window, compact pill (fresh document load).
await page.goto(`${BASE}/`);
await page.reload();
await page.waitForTimeout(1000);
await page.screenshot({ path: `${OUT}/island-compact.png` });

// 6. Island expanded via hover (100 ms intent).
await page.locator(".island").first().hover();
await page.waitForTimeout(700);
await page.screenshot({ path: `${OUT}/island-expanded.png` });

// 7. Reduced motion gallery.
await page.goto(`${BASE}/#gallery`);
await page.reload();
await page.waitForTimeout(900);
await page.selectOption("#motion", { label: "Reduce motion" });
await page.waitForTimeout(300);
await page.screenshot({ path: `${OUT}/gallery-reduced-motion.png`, fullPage: true });

await browser.close();
console.log("screenshots written to", OUT);
