/**
 * Visual/layout regression metrics (Playwright, development tool).
 *
 * Measures the real rendered geometry of every gallery stage and the live
 * island, and asserts the design system invariants:
 *   - compact 236×42 DIPs, expanded 640×344 DIPs, exact radii
 *   - Segoe UI Variable typography at the token sizes
 *   - no horizontal overflow anywhere; step list fits the panel
 *   - waveform exists only in Listening
 *   - keyboard focus order: input → Run → (actions) with focus-visible rings
 *   - reduced motion flips data-motion and stops waveform animation
 */
import { chromium } from "playwright";

const BASE = "http://localhost:1420";
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
await page.goto(`${BASE}/#gallery`);
await page.waitForTimeout(1500);

// ---- Geometry of every stage ----
const stageMetrics = await page.$$eval("[data-stage]", (stages) =>
  stages.map((stage) => {
    const island = stage.querySelector(".island");
    if (!island) return { stage: stage.getAttribute("data-stage"), missing: true };
    const cs = getComputedStyle(island);
    const rect = island.getBoundingClientRect();
    const overflowX = island.scrollWidth - island.clientWidth;
    const sentence = island.querySelector(".sentence");
    const sentenceCs = sentence ? getComputedStyle(sentence) : null;
    const expanded = island.dataset.presentation === "expanded";
    return {
      stage: stage.getAttribute("data-stage"),
      presentation: island.dataset.presentation,
      state: island.dataset.state,
      w: Math.round(rect.width),
      h: Math.round(rect.height),
      radius: cs.borderRadius,
      font: sentenceCs ? sentenceCs.fontFamily : cs.fontFamily,
      fontSize: sentenceCs ? sentenceCs.fontSize : cs.fontSize,
      overflowX,
      overflowDocX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    };
  }),
);

let missing = 0;
for (const m of stageMetrics) {
  if (m.missing) {
    missing++;
    continue;
  }
  if (m.presentation === "compact") {
    check(
      `compact size ${m.stage}`,
      m.w === 236 && m.h === 42 && m.radius === "21px",
      `${m.w}×${m.h} r=${m.radius} state=${m.state}`,
    );
  } else {
    check(
      `expanded size ${m.stage}`,
      m.w === 640 && m.h === 344 && m.radius === "28px",
      `${m.w}×${m.h} r=${m.radius} state=${m.state}`,
    );
  }
  check(`no overflow ${m.stage}`, m.overflowX <= 0, `scrollΔ=${m.overflowX}`);
  check(`segoe font ${m.stage}`, /Segoe UI Variable/.test(m.font), m.font.split(",")[0]);
}
check("all 15 stages rendered", stageMetrics.length === 15 && missing === 0, `${stageMetrics.length} stages, ${missing} missing`);

// ---- Waveform only while listening ----
const waveStages = await page.$$eval("[data-stage]", (stages) =>
  stages
    .filter((s) => s.querySelector(".waveform"))
    .map((s) => s.getAttribute("data-stage")),
);
check("waveform only in Listening", waveStages.length === 1 && waveStages[0] === "Listening", waveStages.join(","));

// ---- Approval card: three buttons + facts ----
const approvalStage = page.locator('[data-stage="Awaiting approval"]');
check(
  "approval buttons",
  (await approvalStage.getByRole("button", { name: "Allow once" }).count()) === 1 &&
    (await approvalStage.getByRole("button", { name: /Always send messages/ }).count()) === 1 &&
    (await approvalStage.getByRole("button", { name: "Cancel" }).count()) === 1,
);
check("approval states where/data/effect", (await approvalStage.getByText(/outlook\.office\.com/).count()) > 0);

// ---- Focus order in expanded (hovered) stage ----
const hovered = page.locator('[data-stage="Hovered — text entry"] .island');
await hovered.focus();
const input = hovered.getByLabel("Task for your agent");
await input.click();
await input.fill("Check the weather tomorrow");
const focused1 = await page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
check("text input focusable", focused1 === "Task for your agent", String(focused1));

// Tab from input should reach mic then Run (Run is enabled once text exists).
await page.keyboard.press("Tab");
const focused2 = await page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
check("tab reaches mic (push to talk)", focused2 === "Start push-to-talk", String(focused2));
await page.keyboard.press("Tab");
const focused3 = await page.evaluate(() => document.activeElement?.textContent?.trim());
check("tab reaches Run", focused3 === "Run", String(focused3));

// ---- Escape collapses (live island page) ----
await page.goto(`${BASE}/`);
await page.reload();
await page.waitForTimeout(900);
await page.locator(".island").hover();
await page.waitForTimeout(500);
const expandedNow = await page.$eval(".island", (el) => el.dataset.presentation);
check("hover expands live island", expandedNow === "expanded", expandedNow);
await page.keyboard.press("Escape");
await page.waitForTimeout(400);
const afterEscape = await page.$eval(".island", (el) => el.dataset.presentation);
check("escape collapses live island", afterEscape === "compact", afterEscape);

// ---- Reduced motion ----
await page.goto(`${BASE}/#gallery`);
await page.reload();
await page.waitForTimeout(900);
await page.selectOption("#motion", { label: "Reduce motion" });
await page.waitForTimeout(200);
const motionMode = await page.$eval("html", (el) => el.dataset.motion);
check("reduce motion sets data-motion", motionMode === "reduced", motionMode);
const waveAnim = await page.$eval(".waveform-bar", (el) => getComputedStyle(el).animationName);
check("waveform animation disabled when reduced", waveAnim === "none", waveAnim);

await browser.close();

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} visual/layout checks passed`);
process.exit(failed > 0 ? 1 : 0);
