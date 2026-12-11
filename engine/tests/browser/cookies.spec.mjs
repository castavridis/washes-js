// The cookie tin: boots clean on its 8-channel palette, the opening cookie
// changes the sheet, a click bakes the armed recipe, and every recipe's
// bake runs to a status line without errors.
import { test, expect } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const pagePath = path.resolve(here, "../../../demos/cookies.html");

test("the cookie tin boots and bakes all four recipes", async ({ page }) => {
  test.setTimeout(120_000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });

  await page.goto("file://" + pagePath);

  // the opening cookie bakes itself; wait for its status line
  await expect(page.locator("#status")).toContainText("seed", { timeout: 20_000 });
  await page.waitForFunction(
    () => !document.querySelector("#status").textContent.includes("baking"),
    null, { timeout: 20_000 },
  );
  expect(errors, "no boot/bake errors").toEqual([]);

  const snap = () =>
    page.evaluate(() => document.querySelector("canvas").toDataURL());
  const blank = await page.evaluate(() => {
    const c = document.querySelector("canvas");
    const g = document.createElement("canvas");
    g.width = c.width; g.height = c.height;
    return g.toDataURL() === c.toDataURL();
  });
  expect(blank, "the opening cookie left paint on the sheet").toBe(false);

  // bake each remaining recipe with a click at its own spot
  const stage = page.locator("#stage");
  const box = await stage.boundingBox();
  const spots = [[0.22, 0.3], [0.78, 0.3], [0.22, 0.72]];
  const recipes = ["chocolate chip", "crinkle", "sugar tree"];
  for (let i = 0; i < recipes.length; i++) {
    const before = await snap();
    await page.locator("#recipes .pill", { hasText: recipes[i] }).click();
    await stage.click({
      position: { x: box.width * spots[i][0], y: box.height * spots[i][1] },
    });
    await page.waitForFunction(
      (n) => {
        const t = document.querySelector("#tally").textContent;
        return t.startsWith(String(n)) && !document.querySelector("#status").textContent.includes("baking");
      },
      i + 2, { timeout: 25_000 },
    );
    const after = await snap();
    expect(after !== before, recipes[i] + " changed the painting").toBe(true);
  }
  expect(errors, "no errors across the recipes").toEqual([]);

  // a bite lifts paint
  await page.locator("#bite").click();
  const before = await snap();
  await stage.click({ position: { x: box.width * 0.5, y: box.height * 0.5 } });
  await page.waitForTimeout(900);
  expect(await snap() !== before, "the bite changed the painting").toBe(true);
  expect(errors, "no errors from the bite").toEqual([]);
});
