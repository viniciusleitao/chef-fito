// How the overlay behaves: opening, closing, ticking things off, text size.
import { test, expect } from "@playwright/test";
import { installChromeStub, routeOffline, toggleChefsMode, isOpen, readOverlay } from "./helpers.mjs";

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

const shadow = (page, selector) => page.locator("chefs-mode-root").locator(selector);

test.beforeEach(async ({ context }) => {
  await installChromeStub(context);
});

async function openPage(page, html = PAGE) {
  await routeOffline(page.context(), URL, html);
  await page.goto(URL);
}

test("opens with the recipe and closes on a second click", async ({ page }) => {
  await openPage(page);
  await toggleChefsMode(page);
  const overlay = await readOverlay(page);
  expect(overlay).toMatchObject({
    title: "Fluffy Pancakes",
    source: "cooking from recipes.example",
    meta: { Serves: "4 servings", Prep: "10 min", Cook: "20 min", Total: "30 min" },
    ingredients: ["200g flour", "2 eggs", "300ml milk", "1 tbsp sugar"],
    hasImage: true,
    nothingFound: false
  });
  expect(overlay.steps).toHaveLength(3);
  expect(await page.evaluate(() => document.documentElement.style.overflow)).toBe("hidden");

  await toggleChefsMode(page);
  expect(await isOpen(page)).toBe(false);
  expect(await page.evaluate(() => document.documentElement.style.overflow)).toBe("");
});

test("Esc and the close button close it", async ({ page }) => {
  await openPage(page);
  await toggleChefsMode(page);
  // Focus goes to the overlay itself, not a button (no stray focus ring).
  await expect(shadow(page, ".cm-shell")).toBeFocused();
  await page.keyboard.press("Escape");
  expect(await isOpen(page)).toBe(false);

  await toggleChefsMode(page);
  await shadow(page, ".cm-close").click();
  expect(await isOpen(page)).toBe(false);
});

test("ticks ingredients and steps, and keeps them when reopened", async ({ page }) => {
  await openPage(page);
  await toggleChefsMode(page);
  await shadow(page, ".cm-ingredient").nth(1).click();
  await expect(shadow(page, "[data-progress='ingredients']")).toHaveText("1/4");

  await shadow(page, ".cm-steps li").first().click();
  await expect(shadow(page, "[data-progress='steps']")).toHaveText("1/3");
  await expect(shadow(page, ".cm-steps li").nth(1)).toHaveClass(/is-current/);

  await toggleChefsMode(page); // close
  await toggleChefsMode(page); // reopen
  await expect(shadow(page, "[data-progress='ingredients']")).toHaveText("1/4");
  await expect(shadow(page, ".cm-steps li").first()).toHaveClass(/is-done/);
});

test("remembers text size after a reload", async ({ page }) => {
  await openPage(page);
  await toggleChefsMode(page);
  await shadow(page, "[data-action='larger']").click();
  await shadow(page, "[data-action='larger']").click();
  const scale = () => page.evaluate(() => document.querySelector("chefs-mode-root").style.getPropertyValue("--cm-scale"));
  expect(await scale()).toBe("1.2");

  await page.reload();
  await toggleChefsMode(page);
  await expect.poll(scale).toBe("1.2");
});

test("keeps keyboard focus inside the overlay", async ({ page }) => {
  await openPage(page);
  await toggleChefsMode(page);
  for (let i = 0; i < 30; i++) await page.keyboard.press("Tab");
  expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("CHEFS-MODE-ROOT");
});

test("says so when the page has no recipe", async ({ page }) => {
  await openPage(page, NOT_A_RECIPE);
  await toggleChefsMode(page);
  const overlay = await readOverlay(page);
  expect(overlay.nothingFound).toBe(true);
  expect(overlay.title).toBe("About us");
});
