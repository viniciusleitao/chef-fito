// How the overlay behaves: opening, closing, ticking things off, and the
// settings menu (theme, text size, servings, units, screen, print).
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

test("ticks ingredients, shows cooking progress in the method, and keeps both when reopened", async ({ page }) => {
  await openPage(page);
  await toggleChefFito(page);
  await shadow(page, ".cf-ingredient").nth(1).click();
  await expect(shadow(page, "[data-progress='ingredients']")).toHaveText("1/4");

  // The method has no counter, and clicking a step does nothing: steps are
  // finished in cooking mode.
  await expect(shadow(page, "[data-progress='steps']")).toHaveCount(0);
  await shadow(page, ".cf-steps li").first().click();
  await expect(shadow(page, ".cf-steps li").first()).not.toHaveClass(/is-done/);
  await shadow(page, ".cf-start").click();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Escape");
  await expect(shadow(page, ".cf-steps li").first()).toHaveClass(/is-done/);
  await expect(shadow(page, ".cf-steps li").nth(1)).toHaveClass(/is-current/);

  await toggleChefFito(page); // close
  await toggleChefFito(page); // reopen
  await expect(shadow(page, "[data-progress='ingredients']")).toHaveText("1/4");
  await expect(shadow(page, ".cf-steps li").first()).toHaveClass(/is-done/);
});

test("remembers text size after a reload", async ({ page }) => {
  await openPage(page);
  await toggleChefFito(page);
  await shadow(page, ".cf-menu-button").click();
  await shadow(page, "[data-action='larger']").click();
  await shadow(page, "[data-action='larger']").click();
  await expect(shadow(page, "[data-scale-value]")).toHaveText("120%");
  const scale = () => page.evaluate(() => document.querySelector("chef-fito-root").style.getPropertyValue("--cf-scale"));
  expect(await scale()).toBe("1.2");

  await page.reload();
  await toggleChefFito(page);
  await expect.poll(scale).toBe("1.2");
});

test("settings menu switches theme, remembers it, and closes on Escape", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await openPage(page);
  await toggleChefFito(page);
  const theme = () => page.evaluate(() => document.querySelector("chef-fito-root").dataset.theme);
  expect(await theme()).toBe("light");
  await expect(shadow(page, ".cf-menu")).toBeHidden();

  await shadow(page, ".cf-menu-button").click();
  await expect(shadow(page, ".cf-menu")).toBeVisible();
  await shadow(page, "[data-theme-option='dark']").click();
  expect(await theme()).toBe("dark");
  await expect(shadow(page, "[data-theme-option='dark']")).toHaveAttribute("aria-checked", "true");

  await page.keyboard.press("Escape");
  await expect(shadow(page, ".cf-menu")).toBeHidden();
  expect(await page.evaluate(() => !!document.querySelector("chef-fito-root"))).toBe(true);

  await page.reload();
  await toggleChefFito(page);
  await expect.poll(theme).toBe("dark");
});

test("scales servings and converts units from the menu", async ({ page }) => {
  await openPage(page);
  await toggleChefFito(page);
  const ingredients = () => shadow(page, ".cf-ingredient-text").allTextContents();
  await shadow(page, ".cf-menu-button").click();

  await shadow(page, "[data-factor='2']").click();
  expect(await ingredients()).toEqual(["400g flour", "4 eggs", "600ml milk", "2 tbsp sugar"]);
  await expect(shadow(page, "[data-q='serves']")).toHaveText("8 servings");
  await expect(shadow(page, ".cf-adjust")).toHaveText("×2");

  await shadow(page, "[data-units='us']").click();
  expect(await ingredients()).toEqual(["14 oz flour", "4 eggs", "2½ cups milk", "2 tbsp sugar"]);
  await expect(shadow(page, ".cf-adjust")).toHaveText("×2 · US");

  // Ticks and the servings factor survive closing and reopening.
  await shadow(page, "[data-factor='1']").click();
  await shadow(page, ".cf-ingredient").first().click();
  await toggleChefFito(page);
  await toggleChefFito(page);
  expect(await ingredients()).toEqual(["7 oz flour", "2 eggs", "1¼ cups milk", "1 tbsp sugar"]);
  await expect(shadow(page, "[data-progress='ingredients']")).toHaveText("1/4");

  // Units are a preference; servings belong to one recipe.
  await page.reload();
  await toggleChefFito(page);
  await expect.poll(ingredients).toEqual(["7 oz flour", "2 eggs", "1¼ cups milk", "1 tbsp sugar"]);
});

test("reads and rewrites quantities", async ({ page }) => {
  await openPage(page);
  await toggleChefFito(page);
  const cases = [
    ["225g butter", 2, "original", "450g butter"],
    ["1 lemon, zested", 0.5, "original", "½ lemon, zested"],
    ["1 1/2 cups flour", 2, "original", "3 cups flour"],
    ["½ tsp salt", 3, "original", "1½ tsp salt"],
    ["1,5 kg de farinha", 2, "original", "3 kg de farinha"],
    ["2-3 cloves garlic", 2, "original", "4-6 cloves garlic"],
    ["大さじ2 醤油", 2, "original", "大さじ4 醤油"],
    ["Oil for frying", 2, "original", "Oil for frying"],
    ["E120 colouring", 2, "original", "E120 colouring"],
    // A can's size and a "2 x 400g" pack size are not per-serving amounts.
    ["1 (14 oz) can tomatoes", 2, "original", "2 (14 oz) can tomatoes"],
    ["2 x 400g tins", 2, "original", "4 x 400g tins"],
    ["225g butter", 1, "us", "8 oz butter"],
    ["1 kg tomatoes", 1, "us", "2¼ lb tomatoes"],
    ["10 ml oil", 1, "us", "2 tsp oil"],
    ["1 cup milk", 1, "metric", "240 ml milk"],
    ["8 oz cream cheese", 1, "metric", "225 g cream cheese"],
    ["1 xícara de leite", 1, "metric", "240 ml de leite"],
    ["2 tbsp sugar", 1, "metric", "2 tbsp sugar"],
    ["1 9-inch pie crust", 2, "metric", "2 23-cm pie crust"],
    ["Bake at 350°F for 20 min", 1, "metric", "Bake at 175°C for 20 min"],
    ["Heat oven to 180C/160C fan/gas 4", 1, "us", "Heat oven to 350°F/325°F fan/gas 4"]
  ];
  const results = await page.evaluate(
    (cases) => cases.map(([text, factor, units]) => window.__chefFito.transformQuantities(text, { factor, units })),
    cases
  );
  expect(results).toEqual(cases.map((c) => c[3]));
});

test("keep screen on and print are in the menu", async ({ page }) => {
  await openPage(page);
  await page.evaluate(() => {
    window.__printed = 0;
    window.print = () => window.__printed++;
  });
  await toggleChefFito(page);
  await shadow(page, ".cf-menu-button").click();

  await shadow(page, "[data-awake='on']").click();
  await expect(shadow(page, "[data-awake='on']")).toHaveAttribute("aria-checked", "true");

  await shadow(page, "[data-action='print']").click();
  expect(await page.evaluate(() => window.__printed)).toBe(1);
  await expect(shadow(page, ".cf-menu")).toBeHidden();

  // When printing, only the overlay shows, without its toolbar buttons.
  await page.emulateMedia({ media: "print" });
  await expect(page.locator("body")).toBeHidden();
  await expect(shadow(page, ".cf-tools")).toBeHidden();
  await expect(shadow(page, ".cf-title")).toBeVisible();

  await page.reload();
  await page.emulateMedia({ media: "screen" });
  await toggleChefFito(page);
  await expect
    .poll(() => shadow(page, "[data-awake='on']").getAttribute("aria-checked"))
    .toBe("true");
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
