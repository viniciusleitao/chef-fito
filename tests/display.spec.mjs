// Display fixes found on real recipe pages: full ISO 8601 durations, oven
// temperatures already written in both scales, weights in parentheses and
// pan sizes.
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

// Doubles a recipe's ingredients and shows them in metric, as the overlay
// does with servings at 2× and units at metric.
async function doubledMetric(page, url, file) {
  const recipe = await extractOffline(page, url, savedPage(file));
  const items = recipe.ingredients.flatMap((group) => group.items ?? group);
  return page.evaluate(
    (items) => items.map((text) => window.__chefFito.transformQuantities(text, { factor: 2, units: "metric" })),
    items
  );
}

test("weights in parentheses scale with the amount and aren't repeated", async ({ page }) => {
  const brie = await doubledMetric(
    page,
    "https://www.seriouseats.com/baked-brie-dip-recipe-12263398",
    "seriouseats-com-baked-brie-dip-recipe-12263398.html"
  );
  expect(brie).toContain("908 g brie cheese, chilled (see notes)");
  expect(brie).toContain("8 tablespoons unsalted butter (114 g)");

  const blondies = await doubledMetric(
    page,
    "https://www.simplyrecipes.com/sticky-toffee-blondies-recipe-12247000",
    "simplyrecipes-com-sticky-toffee-blondies-recipe-12247000.html"
  );
  expect(blondies).toContain("3 sticks (340 g) unsalted butter");
  expect(blondies).toContain("960 ml (454 g) chopped pitted dates");
  expect(blondies).toContain("720 ml (360 g) all-purpose flour");
  expect(blondies).toContain("3 teaspoons pumpkin pie spice (see note)");

  const cases = [
    // A package or can size stays the same when the servings change.
    ["1 package (8 ounces) cream cheese", 2, "metric", "2 package (225 g) cream cheese"],
    ["1 (14 oz) can tomatoes", 2, "original", "2 (14 oz) can tomatoes"],
    ["2 cups (8 ounces, 227 g) dates", 2, "original", "4 cups (16 ounces, 454 g) dates"],
    ["2 cups (8 ounces, 227 g) dates", 1, "us", "2 cups (8 ounces) dates"],
    ["16 ounces (454 g) brie", 1, "us", "16 ounces brie"],
    ["bananas, mashed (about 1 1/2 cups)", 2, "metric", "bananas, mashed (about 720 ml)"]
  ];
  const results = await page.evaluate(
    (cases) => cases.map(([text, factor, units]) => window.__chefFito.transformQuantities(text, { factor, units })),
    cases
  );
  expect(results).toEqual(cases.map((c) => c[3]));
});

test("converts every side of a pan size", async ({ page }) => {
  const banana = await extractOffline(
    page,
    "https://www.foodnetwork.com/recipes/food-network-kitchen/classic-banana-bread-3361704",
    savedPage("foodnetwork-com-recipes-food-network-kitchen-classic-banana-bread-3361704.html")
  );
  const crackle = await extractOffline(
    page,
    "https://www.tasteofhome.com/recipes/christmas-crackle-salad/",
    savedPage("tasteofhome-com-recipes-christmas-crackle-salad.html")
  );
  const loafStep = banana.steps.find((s) => /9-by-5-inch/.test(s));
  const sheetStep = crackle.steps.find((s) => /15x10x1-inch/.test(s));
  expect(loafStep, "step with the loaf pan").toBeTruthy();
  expect(sheetStep, "step with the baking sheet").toBeTruthy();

  const metric = (text) => page.evaluate((text) => window.__chefFito.transformQuantities(text, { units: "metric", scale: false }), text);
  expect(await metric(loafStep)).toContain("one 23-by-12.5-cm loaf pan");
  expect(await metric(sheetStep)).toContain("a 38x25.5x2.5-cm rimmed baking sheet");

  const cases = [
    ["an 8x8-inch pan", "metric", "a 20.5x20.5-cm pan"],
    // A count of pans, not a 2-by-9 pan.
    ["2 x 9-inch round cake pans", "metric", "2 x 23-cm round cake pans"],
    ["4x8-inch loaf pan", "metric", "10x20.5-cm loaf pan"],
    ["a 9 x 13 inch dish", "metric", "a 23 x 33 cm dish"],
    ["a 23 x 33 cm dish", "us", "a 9 x 13 in dish"],
    ["a 9-by-5-inch loaf pan", "original", "a 9-by-5-inch loaf pan"]
  ];
  const results = await page.evaluate(
    (cases) => cases.map(([text, units]) => window.__chefFito.transformQuantities(text, { units, scale: false })),
    cases
  );
  expect(results).toEqual(cases.map((c) => c[2]));
});

test("fixes a or an before a number that changed", async ({ page }) => {
  await extractOffline(page, JAMIE_URL, savedPage("jamieoliver-com-recipes-fruit-banana-bread.html"));
  const cases = [
    ["In an 8-inch skillet", 1, "metric", "In a 20.5-cm skillet"],
    ["An 8-inch skillet", 1, "metric", "A 20.5-cm skillet"],
    ["a 20 cm tin", 1, "us", "an 8 in tin"],
    ["Use a 28 cm pan", 1, "us", "Use an 11 in pan"],
    ["an 8 oz block", 2, "original", "a 16 oz block"],
    ["a 4 oz block", 2, "original", "an 8 oz block"],
    // Numbers that didn't change keep their article.
    ["an 11-inch tart pan and 2 cups flour", 2, "original", "an 11-inch tart pan and 4 cups flour"]
  ];
  const results = await page.evaluate(
    (cases) => cases.map(([text, factor, units]) => window.__chefFito.transformQuantities(text, { factor, units })),
    cases
  );
  expect(results).toEqual(cases.map((c) => c[3]));
});
