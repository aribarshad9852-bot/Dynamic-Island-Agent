import { chromium } from "playwright";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
await page.goto("http://localhost:1420/");
await page.reload();
await page.waitForTimeout(900);
// Light canvas so the pill is measurable against it.
await page.addStyleTag({ content: "html{color-scheme:light!important;background:#fff!important}body{background:#fff!important}" });
await page.waitForTimeout(300);
await page.screenshot({ path: "/home/z/my-project/scripts/shots/pill-on-white.png" });
// Expanded
await page.locator(".island").hover();
await page.waitForTimeout(700);
await page.screenshot({ path: "/home/z/my-project/scripts/shots/expanded-on-white.png" });
await browser.close();
console.log("done");
