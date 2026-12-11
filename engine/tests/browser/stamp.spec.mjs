// Rubber stamp: the die drinks real pigment from the pad sim, prints it
// onto the paper sim where the pattern says, depletes into a ghost on the
// second impression, and the felt shows the bite the rubber took.
import { test, expect } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const demoPath = path.resolve(here, "../../../demos/stamp.html");

test.describe.configure({ timeout: 120000 });

test("ink the die on the pad, print, ghost, and bruise the felt", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error" && !/net::|Failed to load resource/.test(m.text()))
      errors.push(m.text());
  });

  await page.goto("file://" + demoPath);
  await page.waitForFunction(() => !!window.__STAMP, null, { timeout: 20000 });
  expect(errors, "no boot errors").toEqual([]);

  const report = await page.evaluate(async () => {
    const S = window.__STAMP;
    // region mean: die cells land on a ~1.6-cell pitch, so single cells
    // alias (1–4 overlapping dabs depending on alignment) — average it out
    const sum = (wc, nx, ny, R = 6) => {
      const { gridWidth: W, gridHeight: H } = wc.grid.size();
      const cx = nx * W, cy = ny * H;
      let t = 0, n = 0;
      for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
        if (dx * dx + dy * dy > R * R) continue;
        t += wc.grid.sample(cx + dx, cy + dy).channels.reduce((a, b) => a + b, 0);
        n++;
      }
      return t / n;
    };

    // the sun die has a solid disc at its center — unambiguous geometry
    S.setDie("sun");
    const cellCount = S.cellCount();
    const loadBefore = S.loadTotal();

    // drink from the middle stripe of the pad (hansa yellow band)
    const padBefore = sum(S.pad, 0.5, 0.5);
    S.pressPad(0.5, 0.5, 5);
    const loadAfterInk = S.loadTotal();
    const padAfter = sum(S.pad, 0.5, 0.5);

    // first impression at the sheet's center
    const centerBefore = sum(S.paper, 0.5, 0.5);
    const cornerBefore = sum(S.paper, 0.06, 0.06);
    const dabs1 = S.pressPaper(0.5, 0.5);
    const centerAfter1 = sum(S.paper, 0.5, 0.5);
    const loadAfterPrint = S.loadTotal();

    // ghost: print again elsewhere without re-inking — fainter
    const ghostBefore = sum(S.paper, 0.25, 0.7);
    S.pressPaper(0.25, 0.7);
    const ghostAfter = sum(S.paper, 0.25, 0.7);

    const cornerAfter = sum(S.paper, 0.06, 0.06);
    return {
      cellCount, loadBefore, loadAfterInk, padBefore, padAfter,
      dabs1,
      first: centerAfter1 - centerBefore,
      ghost: ghostAfter - ghostBefore,
      corner: cornerAfter - cornerBefore,
      loadAfterPrint,
    };
  });

  // the die is a real pattern, born dry
  expect(report.cellCount).toBeGreaterThan(100);
  expect(report.loadBefore).toBe(0);

  // pressing into the pad loads the rubber and bites the felt
  expect(report.loadAfterInk).toBeGreaterThan(1);
  expect(report.padAfter).toBeLessThan(report.padBefore);

  // the impression lands where the pattern is, not where it isn't
  expect(report.dabs1).toBeGreaterThan(50);
  expect(report.first).toBeGreaterThan(0.05);
  expect(Math.abs(report.corner)).toBeLessThan(report.first * 0.2);

  // printing spends the load; the ghost is fainter than the first strike
  expect(report.loadAfterPrint).toBeLessThan(report.loadAfterInk);
  expect(report.ghost).toBeGreaterThan(0);
  expect(report.ghost).toBeLessThan(report.first);

  expect(errors, "no runtime errors").toEqual([]);
});
