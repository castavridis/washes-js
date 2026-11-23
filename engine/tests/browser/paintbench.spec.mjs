// paintbench.spec.mjs — real-browser smoke for demos/paintbench.html: the
// skeuomorphic bench (glass dip -> water load, cake swirl -> pigment load,
// finite reservoir -> strokes fade out). The page-side reservoir model is
// covered headlessly too; this spec checks the real pointer + canvas path.
//
// NOT runnable in this repo's offline dev container (no browsers) — it rides
// the same advisory CI job as engine-smoke.spec.mjs.

import { test, expect } from '@playwright/test';
import path from 'node:path';
import url from 'node:url';

const here = path.dirname(url.fileURLToPath(import.meta.url));
const PAGE = url.pathToFileURL(path.join(here, '..', '..', '..', 'demos', 'paintbench.html')).href;

// Bench object centers, derived the same way the page's layoutBench() does.
async function benchGeometry(page) {
  return page.evaluate(() => {
    const br = document.getElementById('bench').getBoundingClientRect();
    const pr = document.getElementById('paper').getBoundingClientRect();
    const s = Math.min(1, Math.max(0.55, br.width / 640));
    return {
      paper: { x: pr.left + pr.width / 2, y: pr.top + pr.height / 2, r: pr },
      glass: { x: br.left + (18 + 36) * s, deepY: br.top + 12 + 126 * 0.85, shallowY: br.top + 60 },
      rose: { x: br.left + 152 * s, y: br.top + 75 },
      benchDead: { x: br.left + br.width / 2, y: br.top + 145 },
    };
  });
}

test('paintbench: dip, swirl, paint until it fades, glaze dry()', async ({ page }) => {
  await page.goto(PAGE);
  const status = page.locator('#status');
  await expect(status).toContainText("create({ layering: 'glaze' }");

  const g = await benchGeometry(page);

  // deep dip loads water; leaving the glass echoes the summary
  await page.mouse.move(g.glass.x, g.glass.deepY);
  await page.mouse.down();
  await page.waitForTimeout(1200);
  await page.mouse.move(g.benchDead.x, g.benchDead.y);
  await expect(status).toContainText('waterLoad(');

  // swirl the rose cake
  await page.mouse.move(g.rose.x, g.rose.y);
  for (let i = 0; i < 30; i++) {
    await page.mouse.move(g.rose.x + Math.cos(i * 0.8) * 14, g.rose.y + Math.sin(i * 0.8) * 10);
  }
  await expect(status).toContainText("loading 'rose'");

  // paint: entry echoes a stroke; long sweeps run the reservoir down
  await page.mouse.move(g.paper.x, g.paper.y);
  await expect(status).toContainText('stroke(');
  const pr = g.paper.r;
  let ranDry = false;
  for (let sweep = 0; sweep < 16 && !ranDry; sweep++) {
    const y = pr.top + 40 + sweep * 20;
    for (let step = 0; step <= 12; step++) {
      const x = sweep % 2
        ? pr.right - 30 - step * (pr.width - 60) / 12
        : pr.left + 30 + step * (pr.width - 60) / 12;
      await page.mouse.move(x, y);
    }
    const txt = await status.textContent();
    if (/strokes fading|brush is dry/.test(txt)) ranDry = true;
  }
  expect(ranDry).toBe(true);
  await page.mouse.up();

  // pigment actually reached the sheet
  const painted = await page.evaluate(() => {
    const canvas = document.querySelector('#paper canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return -1; // WebGL render path: skip the pixel count
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const paper = [img[0], img[1], img[2]];
    let n = 0;
    for (let i = 0; i < img.length; i += 4) {
      if (Math.abs(img[i] - paper[0]) + Math.abs(img[i + 1] - paper[1]) +
          Math.abs(img[i + 2] - paper[2]) > 24) n++;
    }
    return n;
  });
  if (painted >= 0) expect(painted).toBeGreaterThan(500);

  // hairdryer = the glaze fix step
  await page.click('#dryNow');
  await expect(status).toHaveText('dry()');

  // hang the sheet with runs on, stroke, then lie flat again
  await page.click('#gravDown');
  await expect(status).toContainText("gravityDirection('down')");
  await page.click('#runsToggle');
  await expect(status).toContainText('runs(true)');
  await page.mouse.move(g.paper.x - 60, g.paper.y);
  await page.mouse.down();
  await page.mouse.move(g.paper.x + 60, g.paper.y);
  await page.mouse.up();
  await page.waitForTimeout(400);
  await page.click('#gravFlat');
  await expect(status).toContainText('gravityStrength(0)');

  // rinse tints the glass; the panel's fresh-water pill resets it
  await page.mouse.move(g.glass.x, g.glass.deepY);
  await page.mouse.down();
  await page.waitForTimeout(900);
  await page.mouse.up();
  await expect(page.locator('#murkReadout')).toContainText('glass pigment');
  await page.click('#fresh');
  await expect(status).toContainText('fresh water');
  await expect(page.locator('#murkReadout')).toContainText('clean water');
});
