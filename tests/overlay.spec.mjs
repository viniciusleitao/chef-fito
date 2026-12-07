// How the overlay behaves: opening, closing, ticking things off, text size.
import { test, expect } from "@playwright/test";
import { installChromeStub, routeOffline, toggleChefFito, isOpen, readOverlay } from "./helpers.mjs";

const URL = "https://recipes.example/pancakes";
const PAGE = `<!doctype html><html><head><title>Pancakes | Example</title>
<script type="application/ld+json">${JSON.stringify({
  "@context": "https://schema.org",
  "@type": "Recipe",
  name: "Fluffy Pancakes",
  image: "https://recipes.example/pancakes.jpg",
  recipeYield: ["4", "4 servings"],
  prepTime: "PT10M",
  cookTime: "PT20M",
  totalTime: "PT30M",
  recipeIngredient: ["200g flour", "2 eggs", "300ml milk", "1 tbsp sugar"],
  recipeInstructions: [
    { "@type": "HowToStep", text: "Whisk the flour, eggs, milk and sugar." },
    { "@type": "HowToStep", text: "Heat a lightly oiled pan." },
    { "@type": "HowToStep", text: "Cook each pancake until golden on both sides." }
  ]
})}</script></head>
<body><button id="before">Page button</button><h1>Fluffy Pancakes</h1><p>A long story.</p></body></html>`;

const NOT_A_RECIPE = `<!doctype html><html><head><title>About us</title></head>
<body><h1>About us</h1><p>We are a small team.</p></body></html>`;

const shadow = (page, selector) => page.locator("chef-fito-root").locator(selector);

test.beforeEach(async ({ context }) => {
  await installChromeStub(context);
});

async function openPage(page, html = PAGE) {
  await routeOffline(page.context(), URL, html);
  await page.goto(URL);
}

test("opens with the recipe and closes on a second click", async ({ page }) => {
  await openPage(page);
  await toggleChefFito(page);
  const overlay = await readOverlay(page);
  expect(overlay).toMatchObject({
    title: "Fluffy Pancakes",
    source: "is cooking a recipe from recipes.example",
    meta: { Serves: "4 servings", Prep: "10 min", Cook: "20 min", Total: "30 min" },
    ingredients: ["200g flour", "2 eggs", "300ml milk", "1 tbsp sugar"],
    hasImage: true,
    nothingFound: false
  });
  expect(overlay.steps).toHaveLength(3);
  expect(await page.evaluate(() => document.documentElement.style.overflow)).toBe("hidden");

  await toggleChefFito(page);
  expect(await isOpen(page)).toBe(false);
  expect(await page.evaluate(() => document.documentElement.style.overflow)).toBe("");
});

test("Esc and the close button close it", async ({ page }) => {
  await openPage(page);
  await toggleChefFito(page);
  // Focus goes to the overlay itself, not a button (no stray focus ring).
  await expect(shadow(page, ".cf-shell")).toBeFocused();
  await page.keyboard.press("Escape");
  expect(await isOpen(page)).toBe(false);

  await toggleChefFito(page);
  await shadow(page, ".cf-close").click();
  expect(await isOpen(page)).toBe(false);
});

test("the header chef plays animations, and stays still with reduced motion", async ({ page }) => {
  const chefPixels = () => shadow(page, ".cf-brand .cf-sprite").evaluate((svg) => svg.innerHTML);
  await openPage(page);
  await toggleChefFito(page);
  const seen = new Set([await chefPixels()]);
  for (let i = 0; i < 4; i++) {
    await page.waitForTimeout(400);
    seen.add(await chefPixels());
  }
  expect(seen.size).toBeGreaterThan(1);
  await toggleChefFito(page);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await toggleChefFito(page);
  const still = await chefPixels();
  await page.waitForTimeout(800);
  expect(await chefPixels()).toBe(still);
});

test("ticks ingredients and steps, and keeps them when reopened", async ({ page }) => {
  await openPage(page);
  await toggleChefFito(page);
  await shadow(page, ".cf-ingredient").nth(1).click();
  await expect(shadow(page, "[data-progress='ingredients']")).toHaveText("1/4");

  await shadow(page, ".cf-steps li").first().click();
  await expect(shadow(page, "[data-progress='steps']")).toHaveText("1/3");
  await expect(shadow(page, ".cf-steps li").nth(1)).toHaveClass(/is-current/);

  await toggleChefFito(page); // close
  await toggleChefFito(page); // reopen
  await expect(shadow(page, "[data-progress='ingredients']")).toHaveText("1/4");
  await expect(shadow(page, ".cf-steps li").first()).toHaveClass(/is-done/);
});

test("remembers text size after a reload", async ({ page }) => {
  await openPage(page);
  await toggleChefFito(page);
  await shadow(page, "[data-action='larger']").click();
  await shadow(page, "[data-action='larger']").click();
  const scale = () => page.evaluate(() => document.querySelector("chef-fito-root").style.getPropertyValue("--cf-scale"));
  expect(await scale()).toBe("1.2");

  await page.reload();
  await toggleChefFito(page);
  await expect.poll(scale).toBe("1.2");
});

test("keeps keyboard focus inside the overlay", async ({ page }) => {
  await openPage(page);
  await toggleChefFito(page);
  for (let i = 0; i < 30; i++) await page.keyboard.press("Tab");
  expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("CHEF-FITO-ROOT");
});

test("says so when the page has no recipe", async ({ page }) => {
  await openPage(page, NOT_A_RECIPE);
  await toggleChefFito(page);
  const overlay = await readOverlay(page);
  expect(overlay.nothingFound).toBe(true);
  expect(overlay.title).toBe("About us");
});
