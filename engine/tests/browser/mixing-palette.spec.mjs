// The 2D mixing palette lab: boots two 12-channel sims without errors, a rim
// dab switches pigment mode, strokes change the dish, the eyedropper turns a
// sampled cell's channel mixture into the brush, and the blend paints the
// sheet with one stroke per active channel.
import { test, expect } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const labPath = path.resolve(here, "../../../demos/mixing-palette.html");

test("mixing palette: dabs switch mode, eyedropper lifts a blend, blend paints", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });

  await page.goto("file://" + labPath);
  await page.waitForFunction(() => window.__mixlab && window.__mixlab.wc, null, { timeout: 20000 });
  await page.waitForTimeout(1200); // the dressed pools settle
  expect(errors, "no boot errors").toEqual([]);

  // both sims carry the full library as channels — however big it is today
  const libN = await page.evaluate(() => window.__mixlab.lib.length);
  expect(libN, "a real library").toBeGreaterThanOrEqual(12);
  const ch = await page.evaluate(() => ({
    sheet: window.__mixlab.wc.channels(),
    dish: window.__mixlab.dish.channels(),
    dabs: document.querySelectorAll("#rim .dab").length,
  }));
  expect(ch, "one channel and one rim dab per library pigment")
    .toEqual({ sheet: libN, dish: libN, dabs: libN });

  // 1) clicking a rim dab switches pigment mode
  await page.locator("#rim .dab").nth(2).click();
  const m1 = await page.evaluate(() => window.__mixlab.mode());
  expect(m1, "dab 2 → single-pigment mode").toEqual({ kind: "pigment", i: 2 });
  await expect(page.locator("#status")).toContainText("pigment 2");

  // 2) a drag in the dish lays that pigment down (pixels change)
  const dish = page.locator("#dish canvas");
  const db = await dish.boundingBox();
  const dishShot = () =>
    page.evaluate(() => document.querySelector("#dish canvas").toDataURL());
  const before = await dishShot();
  await page.mouse.move(db.x + db.width * 0.14, db.y + db.height * 0.22);
  await page.mouse.down();
  for (let k = 1; k <= 6; k++) {
    await page.mouse.move(db.x + db.width * (0.14 + k * 0.02), db.y + db.height * (0.22 + (k % 2) * 0.06), { steps: 4 });
    await page.waitForTimeout(40);
  }
  await page.mouse.up();
  await page.waitForTimeout(600);
  expect(await dishShot(), "dish pixels changed under the stroke").not.toEqual(before);

  // 3) the eyedropper: pick the violet middle — rose AND ultramarine together.
  // Use the rim's own eyedropper (clicking the side panel's pill can scroll
  // the narrow layout and stale the dish's bounding box).
  await page.locator("#rim .rimtools .pill", { hasText: "eyedropper" }).click();
  expect(await page.evaluate(() => window.__mixlab.tool()), "dropper armed").toBe("dropper");
  const db2 = await dish.boundingBox(); // re-measure: layout may have scrolled
  // the armed dropper shows a ring that rides the pointer
  await page.mouse.move(db2.x + db2.width * 0.5, db2.y + db2.height * 0.5);
  await expect(page.locator("#dish .dropRing"), "ring follows the armed dropper").toBeVisible();
  await page.mouse.click(db2.x + db2.width * 0.5, db2.y + db2.height * 0.5);
  // the picked cell keeps a circle, parked at (50%, 50%) in the blend's color
  await expect(page.locator("#dish .dropMark"), "circle marks the sampled cell").toBeVisible();
  const markPos = await page.evaluate(() => {
    const m = document.querySelector("#dish .dropMark");
    return { left: m.style.left, top: m.style.top, miss: m.classList.contains("miss") };
  });
  expect(markPos.left, "mark x at the click").toBe("50%");
  expect(markPos.top, "mark y at the click").toBe("50%");
  expect(markPos.miss, "a hit, not a dashed miss").toBe(false);
  const m2 = await page.evaluate(() => {
    const lab = window.__mixlab;
    const m = lab.mode();
    if (m.kind !== "mix") return { kind: m.kind };
    const rose = lab.lib.findIndex((p) => p.slug === "quinacridone-rose");
    const ultra = lab.lib.findIndex((p) => p.slug === "french-ultramarine");
    return { kind: m.kind, rose: m.w[rose], ultra: m.w[ultra], tool: lab.tool() };
  });
  expect(m2.kind, "sampled cell became a mix").toBe("mix");
  expect(m2.rose, "the blend holds rose").toBeGreaterThan(0.1);
  expect(m2.ultra, "the blend holds ultramarine").toBeGreaterThan(0.1);
  expect(m2.tool, "one-shot: back to the brush after the pick").toBe("brush");

  // 4) the blend paints the sheet: one stroke per channel, pixels change
  const stage = page.locator("#stage canvas");
  const sb = await stage.boundingBox();
  const stageShot = () =>
    page.evaluate(() => document.querySelector("#stage canvas").toDataURL());
  const sheetBefore = await stageShot();
  await page.mouse.move(sb.x + sb.width * 0.3, sb.y + sb.height * 0.4);
  await page.mouse.down();
  await page.mouse.move(sb.x + sb.width * 0.6, sb.y + sb.height * 0.5, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  expect(await stageShot(), "the blend landed on the sheet").not.toEqual(sheetBefore);
  await expect(page.locator("#status"), "multi-channel stroke echoed").toContainText("×");
  // the sheet really holds BOTH pigments where the blend landed
  const landed = await page.evaluate(() => {
    const lab = window.__mixlab;
    const rose = lab.lib.findIndex((p) => p.slug === "quinacridone-rose");
    const ultra = lab.lib.findIndex((p) => p.slug === "french-ultramarine");
    const s = lab.wc.sample(0.45, 0.45);
    return { rose: s.channels[rose], ultra: s.channels[ultra] };
  });
  expect(landed.rose, "rose channel on the sheet").toBeGreaterThan(0.001);
  expect(landed.ultra, "ultramarine channel on the sheet").toBeGreaterThan(0.001);

  // 4.5) pre-mixed deposit: the blend becomes ONE new channel and paints
  // as a single uniform pigment — no per-base separation
  await page.locator("#depPremix").click();
  const pm = await page.evaluate(() => ({
    on: window.__mixlab.premixOn(),
    channels: window.__mixlab.wc.channels(),
    dishChannels: window.__mixlab.dish.channels(),
    idx: window.__mixlab.mode().premixIdx,
  }));
  expect(pm.on, "premix mode on").toBe(true);
  expect(pm.channels, "palette grew by one premix channel").toBe(libN + 1);
  expect(pm.dishChannels, "dish palette stays in step").toBe(libN + 1);
  expect(pm.idx, "the carried blend premixed as the new channel").toBe(libN);
  await stage.scrollIntoViewIfNeeded(); // the pill click scrolled the column layout
  const sb2 = await stage.boundingBox();
  await page.mouse.move(sb2.x + sb2.width * 0.3, sb2.y + sb2.height * 0.72);
  await page.mouse.down();
  await page.mouse.move(sb2.x + sb2.width * 0.6, sb2.y + sb2.height * 0.72, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  const uniform = await page.evaluate((n) => {
    const lab = window.__mixlab;
    const rose = lab.lib.findIndex((p) => p.slug === "quinacridone-rose");
    const s = lab.wc.sample(0.45, 0.72);
    return { premix: s.channels[n], rose: s.channels[rose] };
  }, libN);
  expect(uniform.premix, "the premix channel carries the stroke").toBeGreaterThan(0.001);
  expect(uniform.rose, "no per-base deposit in premix mode").toBeLessThan(0.0005);
  await expect(page.locator("#status"), "single-channel echo").toContainText("premixed blend");
  await page.locator("#depSplit").click(); // back to optical mixing for the rinse step

  // 4.6) the brush cursor: a carried-color ring rides the pointer on both
  // surfaces whenever the dropper is NOT armed
  await stage.scrollIntoViewIfNeeded();
  const sb3 = await stage.boundingBox();
  await page.mouse.move(sb3.x + sb3.width * 0.5, sb3.y + sb3.height * 0.3);
  await expect(page.locator("#stage .toolRing"), "brush cursor on the sheet").toBeVisible();
  await expect(page.locator("#stage .dropRing"), "dropper ring stays hidden").toBeHidden();

  // 4.7) tilt the desk: gravity reaches BOTH sims through one control
  await page.evaluate(() => {
    const g = document.getElementById("gStr");
    g.value = "0.1";
    g.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const grav = await page.evaluate(() => ({
    sheet: window.__mixlab.wc.gravityStrength(),
    dish: window.__mixlab.dish.gravityStrength(),
    vec: window.__mixlab.wc.gravityVector(),
  }));
  expect(grav.sheet, "sheet tilted").toBeCloseTo(0.1, 5);
  expect(grav.dish, "dish tilted the same").toBeCloseTo(0.1, 5);
  expect(grav.vec.y, "90° points downhill at the page bottom").toBeGreaterThan(0.9);
  await expect(page.locator("#status"), "gravity echo").toContainText("gravityStrength(0.100)");

  // 5) rinsing the dish empties every channel
  await page.locator("#rinse").click();
  await page.waitForTimeout(300);
  const tot = await page.evaluate(() => {
    const s = window.__mixlab.dish.sample(0.5, 0.5);
    let t = 0;
    for (const v of s.channels) t += v;
    return t;
  });
  expect(tot, "dish.clearPaint() rinsed the porcelain").toBeLessThan(0.01);

  expect(errors, "no errors across the run").toEqual([]);
});
