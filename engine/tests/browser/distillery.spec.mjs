// The Distillery (watercolor chromatography): four sims piped together.
// Boots on file:// without errors, the mud actually travels the plumbing
// (still → fractions → wells), the routing never leaks a cool channel
// into the warm vessel, and start-over empties the collection.
import { test, expect } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const demoPath = path.resolve(here, "../../../demos/distillery.html");

test.describe.configure({ timeout: 120000 });

test("the distillery boots and separates the mud", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error" && !/net::|Failed to load resource/.test(m.text()))
      errors.push(m.text());
  });

  await page.goto("file://" + demoPath);
  await page.waitForFunction(() => !!window.__DISTILLERY, null, {
    timeout: 20000,
  });
  expect(errors, "no boot errors").toEqual([]);

  // four live sims, one canvas each
  const sims = await page.evaluate(() => {
    const D = window.__DISTILLERY;
    return ["still", "warm", "cool", "wells"].map(
      (k) => !!(D[k] && typeof D[k].grid?.sample === "function"),
    );
  });
  expect(sims, "still/warm/cool/wells all expose grid.sample").toEqual([
    true, true, true, true,
  ]);

  // the chain runs end to end: pigment reaches the collection wells
  await page.waitForFunction(
    () => window.__DISTILLERY.collected.reduce((a, b) => a + b, 0) > 1,
    null,
    { timeout: 90000 },
  );
  const collected = await page.evaluate(() =>
    window.__DISTILLERY.collected.reduce((a, b) => a + b, 0),
  );
  expect(collected, "pigment collected in the wells").toBeGreaterThan(1);

  // the ledger renders twelve assays and at least one bar has width
  expect(await page.locator("#ledger .assay").count()).toBe(12);
  const widths = await page.$$eval("#ledger .bar i", (els) =>
    els.map((e) => parseFloat(e.style.width) || 0),
  );
  expect(Math.max(...widths), "some well is filling").toBeGreaterThan(0);

  // routing honesty: no cool channel (6–11) ever lands in the warm vessel
  const leak = await page.evaluate(() => {
    const { warm } = window.__DISTILLERY;
    const { gridWidth: W, gridHeight: H } = warm.grid.size();
    let cool = 0;
    for (let i = 0; i < 160; i++) {
      const c = warm.grid.sample(Math.random() * W, Math.random() * H);
      for (let k = 6; k < 12; k++) cool += c.channels[k];
    }
    return cool;
  });
  expect(leak, "warm vessel holds no cool pigment").toBeLessThan(0.01);

  // start over empties the collection
  await page.click("#reset");
  const after = await page.evaluate(() =>
    window.__DISTILLERY.collected.reduce((a, b) => a + b, 0),
  );
  expect(after, "reset zeroes the assay").toBe(0);
});
