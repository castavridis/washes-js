// The marbling lab: boots without errors, pointer strokes change the bath,
// and stirLine exists on a fresh instance.
import { test, expect } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const labPath = path.resolve(here, "../../../showcase/labs/washes-marbling.html");

test("marbling lab boots and a comb stroke changes the bath", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });

  await page.goto("file://" + labPath);
  await page.waitForTimeout(1500);
  expect(errors, "no boot errors").toEqual([]);

  // stirLine survives the merge on a fresh instance
  const hasStir = await page.evaluate(() => {
    const div = document.createElement("div");
    div.style.cssText = "width:120px;height:90px";
    document.body.appendChild(div);
    const w = window.Washes.create(div, { pointer: false });
    const ok =
      typeof w.stirLine === "function" &&
      typeof w.grid.stirLine === "function";
    w.destroy();
    div.remove();
    return ok;
  });
  expect(hasStir, "stirLine + grid.stirLine exist").toBe(true);

  // drive the lab itself: a drop, then a comb sweep, pixels must change
  const canvas = page.locator("canvas").first();
  const box = await canvas.boundingBox();
  const snap = () =>
    page.evaluate(() => document.querySelector("canvas").toDataURL());

  const before = await snap();
  // drop ink (default stylus tool draws on drag; a click drops)
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.5, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(1200);
  const after = await snap();

  expect(errors, "no errors while stroking").toEqual([]);
  expect(after !== before, "the stroke changed the painting").toBe(true);
});
