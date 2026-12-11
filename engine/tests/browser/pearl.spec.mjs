// The Pearl: the portrait sitting completes on file://, the reserved
// lights really stay paper (the glint is never painted), and the sheet
// is substantially painted everywhere else.
import { test, expect } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const demoPath = path.resolve(here, "../../../demos/pearl.html");

test.describe.configure({ timeout: 240000 });

test("the pearl sits, paints, and keeps its glint as paper", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error" && !/net::|Failed to load resource/.test(m.text()))
      errors.push(m.text());
  });

  await page.goto("file://" + demoPath);
  await page.waitForFunction(() => !!window.__PEARL, null, { timeout: 20000 });
  expect(errors, "no boot errors").toEqual([]);
  // the shelf model is random — pin the hand-drawn study so the
  // sampled positions below mean what they say
  await page.evaluate(() => window.__PEARL.model("study"));

  // the full watercolour sitting: every pass checks off
  await page.waitForFunction(
    () => {
      const lis = document.querySelectorAll("#passes li");
      return (
        lis.length > 0 &&
        document.querySelectorAll("#passes li.done").length === lis.length
      );
    },
    null,
    { timeout: 180000 },
  );

  const report = await page.evaluate(() => {
    const P = window.__PEARL;
    const wc = P.wc;
    const { gridWidth: W, gridHeight: H } = wc.grid.size();
    const pig = (nx, ny) => {
      const c = wc.grid.sample(nx * W, ny * H);
      return c.channels.reduce((a, b) => a + b, 0);
    };
    // hunt the ACTUAL reserve map (the pearl's glint sits in the
    // lower right quarter) and measure paint there vs the field
    let glint = null;
    const A = P.analysis();
    const AW = 120, AH = 150;
    for (let gy = (0.55 * AH) | 0; gy < 0.72 * AH && !glint; gy++)
      for (let gx = (0.6 * AW) | 0; gx < 0.8 * AW; gx++)
        if (A.light[gy * AW + gx]) { glint = [(gx + 0.5) / AW, (gy + 0.5) / AH]; break; }
    return {
      glintFound: !!glint,
      glintPig: glint ? pig(glint[0], glint[1]) : -1,
      fieldPig: pig(0.07, 0.08),
      jacketPig: pig(0.5, 0.95),
      turbanPig: pig(0.5, 0.16),
    };
  });

  expect(report.glintFound, "a reserved light exists near the pearl").toBe(true);
  expect(report.glintPig, "the glint carries (almost) no pigment").toBeLessThan(0.05);
  expect(report.fieldPig, "the dark field is painted").toBeGreaterThan(0.12);
  expect(report.jacketPig, "the jacket is painted").toBeGreaterThan(0.1);
  expect(report.turbanPig, "the turban is painted").toBeGreaterThan(0.1);
  expect(errors, "no errors during the sitting").toEqual([]);
});

test("the oil sitting builds ground, block-in, dead colour, glazes", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto("file://" + demoPath);
  await page.waitForFunction(() => !!window.__PEARL, null, { timeout: 20000 });
  await page.evaluate(() => window.__PEARL.model("study", false));
  await page.click("#toil");
  await page.waitForFunction(
    () => {
      const lis = document.querySelectorAll("#passes li");
      return (
        lis.length === 6 &&
        document.querySelectorAll("#passes li.done").length === 6
      );
    },
    null,
    { timeout: 200000 },
  );
  const report = await page.evaluate(() => {
    const wc = window.__PEARL.wc;
    const { gridWidth: W, gridHeight: H } = wc.grid.size();
    const pig = (nx, ny) => {
      const c = wc.grid.sample(nx * W, ny * H);
      return c.channels.reduce((a, b) => a + b, 0);
    };
    return { field: pig(0.07, 0.08), turban: pig(0.5, 0.16), skin: pig(0.45, 0.45) };
  });
  // oils cover everything — even where watercolour would reserve
  expect(report.field, "the field is painted").toBeGreaterThan(0.15);
  expect(report.turban, "the turban is painted").toBeGreaterThan(0.15);
  expect(report.skin, "the face is painted").toBeGreaterThan(0.08);
  expect(errors, "no errors during the oil sitting").toEqual([]);
});

test("the trichrome sitting prints from exactly three pigments", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto("file://" + demoPath);
  await page.waitForFunction(() => !!window.__PEARL, null, { timeout: 20000 });
  await page.evaluate(() => window.__PEARL.model("study", false));
  await page.click("#ttri");
  await page.waitForFunction(
    () => {
      const lis = document.querySelectorAll("#passes li");
      return (
        lis.length === 6 &&
        document.querySelectorAll("#passes li.done").length === 6
      );
    },
    null,
    { timeout: 200000 },
  );
  const report = await page.evaluate(() => {
    const wc = window.__PEARL.wc;
    const { gridWidth: W, gridHeight: H } = wc.grid.size();
    // the three chosen plates (indices into the palette)
    const tri = [0, 1, 2].map((k) => +document.getElementById("tri" + k).value);
    let inTri = 0, outTri = 0;
    for (let i = 0; i < 160; i++) {
      const c = wc.grid.sample(Math.random() * W, Math.random() * H);
      c.channels.forEach((v, k) => {
        if (tri.includes(k)) inTri += v;
        else outTri += v;
      });
    }
    return { inTri, outTri };
  });
  expect(report.inTri, "the three plates carry the image").toBeGreaterThan(3);
  expect(report.outTri, "no other pigment ever touches the sheet").toBeLessThan(0.01);
  expect(errors, "no errors during the printing").toEqual([]);
});

test("the process print lives on exactly four pigment channels", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto("file://" + demoPath);
  await page.waitForFunction(() => !!window.__PEARL, null, { timeout: 20000 });
  await page.evaluate(() => window.__PEARL.model("study", false));
  await page.click("#tpro");
  await page.waitForFunction(
    () => {
      const lis = document.querySelectorAll("#passes li");
      return (
        lis.length === 5 &&
        document.querySelectorAll("#passes li.done").length === 5
      );
    },
    null,
    { timeout: 200000 },
  );
  const report = await page.evaluate(() => {
    const wc = window.__PEARL.wc;
    const { gridWidth: W, gridHeight: H } = wc.grid.size();
    const plates = [0, 1, 2, 3].map(
      (k) => +document.getElementById("tri" + k).value,
    );
    let inP = 0, outP = 0;
    for (let i = 0; i < 160; i++) {
      const c = wc.grid.sample(Math.random() * W, Math.random() * H);
      c.channels.forEach((v, k) => {
        if (plates.includes(k)) inP += v;
        else outP += v;
      });
    }
    return { inP, outP };
  });
  expect(report.inP, "the four plates carry the print").toBeGreaterThan(3);
  expect(report.outP, "no fifth pigment ever prints").toBeLessThan(0.01);
  expect(errors, "no errors during the printing").toEqual([]);
});

test("the vermeer card sits with the original hand-tuned passages", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto("file://" + demoPath);
  await page.waitForFunction(() => !!window.__PEARL, null, { timeout: 20000 });
  await page.evaluate(() => window.__PEARL.model("study", false));
  await page.click("#pcard");
  await page.waitForFunction(
    () => {
      const lis = document.querySelectorAll("#passes li");
      return (
        lis.length === 8 &&
        document.querySelectorAll("#passes li.done").length === 8
      );
    },
    null,
    { timeout: 200000 },
  );
  const report = await page.evaluate(() => {
    const wc = window.__PEARL.wc;
    const { gridWidth: W, gridHeight: H } = wc.grid.size();
    const labels = [...document.querySelectorAll("#passes li")].map((l) => l.textContent);
    const c = wc.grid.sample(0.5 * W, 0.16 * H).channels;
    const ultramarine = 2; // the card's turban recipe leads with it
    const maxCh = c.indexOf(Math.max(...c));
    return { labels: labels.join("|"), turbanUltra: c[ultramarine], maxCh };
  });
  expect(report.labels, "the six named passages sit").toContain("the turban");
  expect(report.labels).toContain("the collar");
  expect(report.turbanUltra, "the turban carries ultramarine").toBeGreaterThan(0.05);
  expect(report.maxCh, "ultramarine leads the turban").toBe(2);
  expect(errors, "no errors during the card sitting").toEqual([]);
});

test("the stamp presses the model in rose, yellow and blue only", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto("file://" + demoPath);
  await page.waitForFunction(() => !!window.__PEARL, null, { timeout: 20000 });
  await page.evaluate(() => window.__PEARL.model("study", false));
  await page.click("#tstamp");
  await page.waitForFunction(
    () => {
      const lis = document.querySelectorAll("#passes li");
      return (
        lis.length === 4 &&
        document.querySelectorAll("#passes li.done").length === 4
      );
    },
    null,
    { timeout: 200000 },
  );
  const report = await page.evaluate(() => {
    const wc = window.__PEARL.wc;
    const { gridWidth: W, gridHeight: H } = wc.grid.size();
    let pad = 0, rest = 0;
    for (let i = 0; i < 160; i++) {
      const c = wc.grid.sample(Math.random() * W, Math.random() * H);
      c.channels.forEach((v, k) => {
        if (k < 3) pad += v;
        else rest += v;
      });
    }
    return { pad, rest };
  });
  expect(report.pad, "the pad's three pigments carry the print").toBeGreaterThan(1);
  expect(report.rest, "nothing but the pad touches the sheet").toBeLessThan(0.01);
  expect(errors, "no errors during the pressing").toEqual([]);
});
