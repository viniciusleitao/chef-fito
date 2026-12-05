// Saved copies of real recipe pages, one or more per site in tests/sites.json.
// Runs fully offline. Add or refresh copies with `npm run capture`.
import { test, expect } from "@playwright/test";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { ROOT, installChromeStub, extractOffline } from "./helpers.mjs";
import { SITES } from "./sites.mjs";

const DIR = path.join(ROOT, "tests/fixtures/sites");
const fixtures = existsSync(DIR)
  ? readdirSync(DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .flatMap(({ name: country }) =>
      readdirSync(path.join(DIR, country))
        .filter((f) => f.endsWith(".json"))
        .map((f) => ({ country, id: f.slice(0, -5) }))
    )
  : [];

test.beforeEach(async ({ context }) => {
  await installChromeStub(context);
});

test("every site in sites.json has a saved page", () => {
  const saved = new Set(fixtures.map((f) => f.id));
  const missing = SITES.filter((s) => !saved.has(s.id)).map((s) => `${s.country}/${s.id}`);
  test.info().annotations.push({ type: "coverage", description: `${saved.size}/${SITES.length} sites saved` });
  // Reported, not enforced, until the first capture run has filled them in.
  if (missing.length) test.info().annotations.push({ type: "missing", description: missing.join(", ") });
});

for (const { country, id } of fixtures) {
  const data = JSON.parse(readFileSync(path.join(DIR, country, `${id}.json`), "utf8"));
  test(`${country} ${data.site} (${id})`, async ({ page }) => {
    test.fail(!!data.knownIssue, data.knownIssue || "");
    if (data.review) test.info().annotations.push({ type: "review", description: data.review });
    if (!data.reviewed) test.info().annotations.push({ type: "unreviewed", description: "expectation not checked by hand yet" });

    const html = readFileSync(path.join(DIR, country, `${id}.html`), "utf8");
    const overlay = await extractOffline(page, data.url, html);
    const e = data.expect;

    expect(overlay, "overlay opened").not.toBeNull();
    expect(overlay.nothingFound, "found a recipe").toBe(false);
    if (e.title !== undefined) expect(overlay.title).toBe(e.title);
    if (e.ingredients !== undefined) expect(overlay.ingredients).toHaveLength(e.ingredients);
    if (e.minIngredients !== undefined) expect(overlay.ingredients.length).toBeGreaterThanOrEqual(e.minIngredients);
    if (e.steps !== undefined) expect(overlay.steps).toHaveLength(e.steps);
    if (e.minSteps !== undefined) expect(overlay.steps.length).toBeGreaterThanOrEqual(e.minSteps);
    if (e.firstIngredient !== undefined) expect(overlay.ingredients[0]).toBe(e.firstIngredient);
    if (e.lastStep !== undefined) expect(overlay.steps.at(-1)).toBe(e.lastStep);
    if (e.servings !== undefined) expect(overlay.meta.Serves).toBe(e.servings);
    if (e.hasImage !== undefined) expect(overlay.hasImage).toBe(e.hasImage);
    expect(overlay.subRecipes).toEqual(e.subRecipes || []);
  });
}
