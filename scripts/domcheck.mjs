import { chromium } from "playwright-core";
const exe = `${process.env.HOME}/.cache/ms-playwright/chromium-1200/chrome-linux64/chrome`;
const browser = await chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto("http://localhost:8080/", { waitUntil: "networkidle" });
await page.waitForTimeout(800);
const info = await page.evaluate(() => {
  const h1 = document.querySelector(".gallery-hero h1");
  const tag = document.querySelector(".gallery-hero .tagline");
  const gal = document.querySelector(".gallery");
  return {
    url: location.href,
    h1: h1?.textContent,
    h1Rect: h1 ? JSON.stringify(h1.getBoundingClientRect().toJSON()) : null,
    tagline: tag?.textContent,
    galleryScrollTop: gal?.scrollTop,
    docHeight: document.documentElement.scrollHeight,
    firstChildTop: document.querySelector(".gallery")?.firstElementChild?.getBoundingClientRect().top,
  };
});
console.log(JSON.stringify(info, null, 1));
await browser.close();
