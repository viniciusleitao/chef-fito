// Every page in recipe-urls.txt must give a recipe in Chef's Mode: a title,
// at least two ingredients and at least one step.
//
// Project "recipe-urls" opens the live pages (needs internet; CI runs it).
// Project "saved-pages" uses the copies in tests/pages instead, offline.
import { test, expect } from "@playwright/test";
import { RECIPE_URLS, installChromeStub, openLive, readSavedPage, extractOffline, toggleChefsMode, readOverlay } from "./helpers.mjs";

for (const url of RECIPE_URLS) {
  test(url, async ({ page, context }) => {
    await installChromeStub(context);
    let recipe;
    if (test.info().project.name === "saved-pages") {
      const html = readSavedPage(url);
      test.skip(html === null, "no saved copy yet: run `npm run save-pages` with internet");
      recipe = await extractOffline(page, url, html);
    } else {
      const res = await openLive(page, url);
      expect(res?.status(), "page loads").toBeLessThan(400);
      await toggleChefsMode(page);
      recipe = await readOverlay(page);
    }
    expect(recipe, "overlay opens").not.toBeNull();
    expect(recipe.nothingFound, "finds a recipe").toBe(false);
    expect(recipe.title, "has a title").not.toBe("");
    expect(recipe.ingredients.length, "ingredients").toBeGreaterThanOrEqual(2);
    expect(recipe.steps.length, "steps").toBeGreaterThanOrEqual(1);
  });
}
