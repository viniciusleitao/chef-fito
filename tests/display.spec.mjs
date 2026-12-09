// Display fixes found on real recipe pages: full ISO 8601 durations and oven
// temperatures that are already written in both scales.
import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { ROOT, installChromeStub, extractOffline } from "./helpers.mjs";

const JAMIE_URL = "https://www.jamieoliver.com/recipes/fruit/banana-bread/";
const savedPage = (name) => readFileSync(path.join(ROOT, "tests/pages", name), "utf8");

test.beforeEach(async ({ context }) => {
  await installChromeStub(context);
});

test("shows Food Network's P0Y0M0DT…S durations as hours and minutes", async ({ page }) => {
  const recipe = await extractOffline(
    page,
    "https://www.foodnetwork.com/recipes/food-network-kitchen/classic-banana-bread-3361704",
    savedPage("foodnetwork-com-recipes-food-network-kitchen-classic-banana-bread-3361704.html")
  );
  const shown = Object.values(recipe.meta).join(" | ");
  expect(shown).not.toMatch(/p0y/i);
  expect(shown).toContain("1 hr 30 min");
  expect(shown).toContain("20 hrs");
});

test("keeps one scale when an oven temperature is written in both", async ({ page }) => {
  await extractOffline(page, JAMIE_URL, savedPage("jamieoliver-com-recipes-fruit-banana-bread.html"));

  const cases = [
    ["Preheat the oven to 180ºC/350ºF/gas 4", "metric", "Preheat the oven to 180ºC/gas 4"],
    ["Preheat the oven to 180ºC/350ºF/gas 4", "us", "Preheat the oven to 350ºF/gas 4"],
    ["Bake at 350°F (180°C) for 1 hour", "metric", "Bake at 180°C for 1 hour"],
    ["Bake at 350°F (180°C) for 1 hour", "us", "Bake at 350°F for 1 hour"],
    ["Heat to 200C or 400F", "us", "Heat to 400F"],
    // Same scale twice is a fan/conventional pair: still converted.
    ["Heat oven to 180C/160C fan/gas 4", "us", "Heat oven to 350°F/325°F fan/gas 4"],
    ["Bake at 350°F for 20 min", "metric", "Bake at 175°C for 20 min"],
    ["Preheat the oven to 180ºC/350ºF/gas 4", "original", "Preheat the oven to 180ºC/350ºF/gas 4"]
  ];
  const results = await page.evaluate(
    (cases) => cases.map(([text, units]) => window.__chefFito.transformQuantities(text, { units, scale: false })),
    cases
  );
  expect(results).toEqual(cases.map((c) => c[2]));
});

test("the Jamie Oliver method step reads cleanly in metric and US", async ({ page }) => {
  const recipe = await extractOffline(page, JAMIE_URL, savedPage("jamieoliver-com-recipes-fruit-banana-bread.html"));
  const original = recipe.steps.find((s) => /350ºF/.test(s));
  expect(original, "step with the oven temperature").toBeTruthy();
  const [metric, us] = await page.evaluate(
    (text) => ["metric", "us"].map((units) => window.__chefFito.transformQuantities(text, { units, scale: false })),
    original
  );
  expect(metric).toContain("180ºC/gas 4");
  expect(us).toContain("350ºF/gas 4");
  expect(metric).not.toMatch(/°C\/\d+°C|°F/);
  expect(us).not.toMatch(/°F\/\d+°F|°C|ºC/);
});
