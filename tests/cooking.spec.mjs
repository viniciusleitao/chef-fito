// Cooking mode: one step at a time, with the ingredients each step uses.
import { test, expect } from "@playwright/test";
import { installChromeStub, routeOffline, toggleChefFito, isOpen } from "./helpers.mjs";

const URL = "https://recipes.example/eggs-benedict";
const PAGE = `<!doctype html><html><head><title>Eggs Benedict | Example</title>
<script type="application/ld+json">${JSON.stringify({
  "@context": "https://schema.org",
  "@type": "Recipe",
  name: "Eggs Benedict",
  recipeYield: "4",
  recipeIngredient: [
    "125 ml white wine",
    "25 ml white wine vinegar",
    "4 egg yolks",
    "250 g butter, melted",
    "8 eggs",
    "4 English muffins"
  ],
  recipeInstructions: [
    { "@type": "HowToStep", text: "Boil down the white wine and white wine vinegar for 5 minutes." },
    { "@type": "HowToStep", text: "Whisk the yolks with the reduction until thick." },
    { "@type": "HowToStep", text: "Pour in the butter, then poach the eggs and toast the muffins." }
  ]
})}</script></head>
<body><h1>Eggs Benedict</h1></body></html>`;

const shadow = (page, selector) => page.locator("chef-fito-root").locator(selector);
const cook = (page, selector) => shadow(page, `.cf-cook ${selector}`);
// Inside the step on screen (every step is in the page, stacked).
const current = (page, selector) => shadow(page, `.cf-cook-slide.is-current ${selector}`);

test.beforeEach(async ({ context }) => {
  await installChromeStub(context);
});

async function openRecipe(page) {
  await routeOffline(page.context(), URL, PAGE);
  await page.goto(URL);
  await toggleChefFito(page);
}

test("matches each step to the ingredients it names", async ({ page }) => {
  await openRecipe(page);
  const match = (step, ingredients) =>
    page.evaluate(([s, i]) => window.__chefFito.cookMatch(s, i), [step, ingredients]);
  const ingredients = ["8 eggs", "4 egg yolks", "250 g unsalted butter, melted", "2 tbsp olive oil", "1 onion, finely chopped"];

  expect((await match("Crack in the eggs one at a time.", ingredients)).ingredients).toEqual(["8 eggs"]);
  expect((await match("Whisk the yolks until pale.", ingredients)).ingredients).toEqual(["4 egg yolks"]);
  expect((await match("Melt the butter and fry the onions in the oil.", ingredients)).ingredients).toEqual([
    "250 g unsalted butter, melted",
    "2 tbsp olive oil",
    "1 onion, finely chopped"
  ]);
  expect((await match("Boil the potatoes.", ingredients)).ingredients).toEqual([]);
  expect((await match("Refogue a cebola no azeite.", ["1 cebola picada", "2 colheres de azeite"])).ingredients).toEqual([
    "1 cebola picada",
    "2 colheres de azeite"
  ]);

  expect((await match("Simmer for 10-15 minutes.", [])).minutes).toBe(10);
  expect((await match("Roast for 2 hours.", [])).minutes).toBe(120);
  expect((await match("Cozinhe por 20 minutos.", [])).minutes).toBe(20);
  expect((await match("Heat the oven to 200C.", [])).minutes).toBe(0);
});

test("steps through the recipe and keeps progress in the method list", async ({ page }) => {
  await openRecipe(page);
  await expect(shadow(page, ".cf-start")).toHaveText("Start cooking");
  await shadow(page, ".cf-start").click();

  // The step and only the ingredients it uses.
  await expect(current(page, ".cf-cook-label").first()).toHaveText("Step 1 of 3");
  await expect(current(page, ".cf-cook-need .cf-ingredient-text")).toHaveText(["125 ml white wine", "25 ml white wine vinegar"]);
  await expect(current(page, ".cf-cook-text")).toHaveText(/Boil down/);
  await expect(shadow(page, ".cf-card")).toBeHidden();
  await expect(shadow(page, ".cf-back")).toBeVisible();
  await expect(cook(page, "[data-key='prev']")).toBeDisabled();

  // Ticking here ticks the ingredient list too.
  await current(page, ".cf-cook-need .cf-ingredient").first().click();

  await cook(page, "[data-key='next']").click();
  await expect(current(page, ".cf-cook-need .cf-ingredient-text")).toHaveText(["4 egg yolks"]);
  await page.keyboard.press("ArrowRight");
  await expect(current(page, ".cf-cook-need .cf-ingredient-text")).toHaveText([
    "250 g butter, melted",
    "8 eggs",
    "4 English muffins"
  ]);
  await page.keyboard.press("ArrowLeft");
  await expect(cook(page, ".cf-cook-count")).toHaveText("2 / 3");

  // Esc goes back to the recipe, not out of Chef Fito.
  await page.keyboard.press("Escape");
  expect(await isOpen(page)).toBe(true);
  await expect(shadow(page, ".cf-card")).toBeVisible();
  await expect(shadow(page, ".cf-steps li.is-done")).toHaveCount(1);
  await expect(shadow(page, "[data-progress='ingredients']")).toHaveText("1/6");
  await expect(shadow(page, ".cf-steps li").first()).toHaveClass(/is-done/);
  await expect(shadow(page, ".cf-start")).toHaveText("Continue cooking: step 2");

  // Picks up at the first unfinished step, and finishes.
  await shadow(page, ".cf-start").click();
  await expect(cook(page, ".cf-cook-count")).toHaveText("2 / 3");
  await cook(page, "[data-key='next']").click();
  await expect(cook(page, "[data-key='next']")).toHaveText("Finish");
  await cook(page, "[data-key='next']").click();
  await expect(cook(page, ".cf-cook-done")).toContainText("All done");
  await cook(page, "[data-key='back']").click();
  await expect(shadow(page, ".cf-steps li.is-done")).toHaveCount(3);
  await expect(shadow(page, ".cf-finish")).toBeVisible();

  await page.keyboard.press("Escape");
  expect(await isOpen(page)).toBe(false);
});

test("shows the step with its ingredients beside it, a progress line and a bottom bar", async ({ page }) => {
  await openRecipe(page);
  await shadow(page, ".cf-start").click();
  await expect(current(page, ".cf-cook-beside .cf-cook-beside-step .cf-cook-text")).toHaveText(/Boil down/);
  await expect(current(page, ".cf-cook-beside .cf-cook-need .cf-ingredient-text")).toHaveText(["125 ml white wine", "25 ml white wine vinegar"]);
  await expect(cook(page, ".cf-cook-bar")).toBeVisible();
  const lineWidth = () => cook(page, ".cf-cook-line span").evaluate((el) => el.style.width);
  expect(await lineWidth()).toMatch(/^33\.3/);
  await page.keyboard.press("ArrowRight");
  expect(await lineWidth()).toMatch(/^66\.6/);

  // The header keeps the recipe's name and the site it's from.
  await expect(shadow(page, ".cf-cook-name")).toHaveText("Eggs Benedict");
  await expect(shadow(page, ".cf-cook-site")).toHaveText("recipes.example");

  // The back button sits on the left, apart from the close cross.
  const box = (sel) => shadow(page, sel).boundingBox();
  expect((await box(".cf-back")).x).toBeLessThan((await box(".cf-close")).x);
  await shadow(page, ".cf-back").click();
  await expect(shadow(page, ".cf-card")).toBeVisible();
  await expect(shadow(page, ".cf-back")).toBeHidden();
});

test("keeps the step in place when steps differ in length, and slides between them", async ({ page }) => {
  await openRecipe(page);
  await shadow(page, ".cf-start").click();
  const top = () => current(page, ".cf-cook-label").first().evaluate((el) => Math.round(el.getBoundingClientRect().top));
  await expect(shadow(page, ".cf-cook-slide")).toHaveCount(3);
  const first = await top();
  // Step 2 is shorter than step 3; neither moves the label.
  await cook(page, "[data-key='next']").click();
  await page.waitForTimeout(400);
  expect(await top()).toBe(first);
  await cook(page, "[data-key='next']").click();
  await page.waitForTimeout(400);
  expect(await top()).toBe(first);

  // Steps already done wait on the left, steps to come on the right, and
  // hidden steps can't be reached with Tab.
  await expect(shadow(page, ".cf-cook-slide").nth(0)).toHaveClass(/is-before/);
  await expect(shadow(page, ".cf-cook-slide").nth(1)).toHaveClass(/is-before/);
  await page.keyboard.press("ArrowLeft");
  await expect(shadow(page, ".cf-cook-slide").nth(2)).toHaveClass(/is-after/);
  expect(await shadow(page, ".cf-cook-slide").nth(2).evaluate((el) => el.inert)).toBe(true);
});

test("runs a timer from a step that names a time, with pause, restart and stop", async ({ page }) => {
  await page.clock.install();
  await openRecipe(page);
  await shadow(page, ".cf-start").click();
  const part = (action) => current(page, `[data-timer-action='${action}']`);
  const clock = current(page, ".cf-timer-clock");
  await expect(part("start")).toHaveText("Start 5 min timer");
  await expect(clock).toBeHidden();

  await part("start").click();
  await expect(part("start")).toBeHidden();
  await expect(clock).toHaveText("5:00");
  await expect(part("pause")).toBeFocused();
  await expect(shadow(page, ".cf-timer-pill")).toBeVisible();
  await page.clock.runFor(61_000);
  await expect(clock).toHaveText("3:59");

  // Pause holds the time; resume carries on from there.
  await part("pause").click();
  await expect(part("pause")).toHaveText("Resume");
  await expect(clock).toHaveText("3:59 · paused");
  await expect(shadow(page, ".cf-timer-pill")).toHaveText("3:59 paused");
  await page.clock.runFor(30_000);
  await expect(clock).toHaveText("3:59 · paused");
  await part("pause").click();
  await page.clock.runFor(10_000);
  await expect(clock).toHaveText("3:49");

  // Restart goes back to the full time.
  await part("restart").click();
  await expect(clock).toHaveText("5:00");

  // It keeps running on other steps, in the toolbar, and takes you back.
  await cook(page, "[data-key='next']").click();
  await expect(current(page, ".cf-timer")).toHaveCount(0);
  await page.clock.runFor(60_000);
  await expect(shadow(page, ".cf-timer-pill")).toHaveText("4:00");
  await shadow(page, ".cf-timer-pill").click();
  await expect(cook(page, ".cf-cook-count")).toHaveText("1 / 3");

  // At zero: time's up, with restart and dismiss (no pause).
  await page.clock.runFor(240_000);
  await expect(clock).toHaveText("Time's up");
  await expect(part("pause")).toBeHidden();
  await expect(part("stop")).toHaveText("Dismiss");
  await part("stop").click();
  await expect(shadow(page, ".cf-timer-pill")).toBeHidden();
  await expect(part("start")).toBeVisible();
  await expect(part("start")).toBeFocused();
});

test("the timer keeps its width as it counts down", async ({ page }) => {
  const recipe = PAGE.replace("for 5 minutes", "for 10 minutes");
  await page.clock.install();
  await routeOffline(page.context(), URL, recipe);
  await page.goto(URL);
  await toggleChefFito(page);
  await shadow(page, ".cf-start").click();
  await current(page, "[data-timer-action='start']").click();
  const clock = current(page, ".cf-timer-clock");
  await expect(clock).toHaveText("10:00");
  const width = async () => (await clock.boundingBox()).width;
  const start = await width();
  await page.clock.runFor(1_000);
  await expect(clock).toHaveText("09:59");
  expect(await width()).toBe(start);
  await page.clock.runFor(540_000);
  await expect(clock).toHaveText("00:59");
  expect(await width()).toBe(start);
  await expect(shadow(page, ".cf-timer-pill")).toHaveText("00:59");
});
