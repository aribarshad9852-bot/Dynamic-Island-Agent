import { chromium } from "playwright";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
await page.goto("http://localhost:1420/#gallery");
await page.waitForTimeout(1500);
const info = await page.$$eval("[data-stage]", (stages) => {
  const out = [];
  for (const stage of stages.slice(0, 2)) {
    const island = stage.querySelector(".island");
    const compact = island?.querySelector(".compact");
    if (!compact) continue;
    const cs = getComputedStyle(compact);
    out.push({
      stage: stage.getAttribute("data-stage"),
      compactScrollW: compact.scrollWidth,
      compactClientW: compact.clientWidth,
      compactPad: cs.padding,
      kids: [...compact.children].map((c) => {
        const r = c.getBoundingClientRect();
        const k = getComputedStyle(c);
        return `${c.className}: w=${Math.round(r.width)} right=${Math.round(r.right - compact.getBoundingClientRect().left)} margin=${k.margin} pos=${k.position}`;
      }),
    });
  }
  return out;
});
console.log(JSON.stringify(info, null, 2));
await browser.close();
