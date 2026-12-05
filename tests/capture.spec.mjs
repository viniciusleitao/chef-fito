// The capture tool's trimming keeps what extraction needs and drops the rest.
import { test, expect } from "@playwright/test";
import { installChromeStub, routeOffline, extractOffline, toggleChefsMode, readOverlay } from "./helpers.mjs";
import { trimPageInBrowser, schemaSummary } from "./sites.mjs";
import { draftExpectation } from "./tools/capture-lib.mjs";

const URL = "https://recipes.example/soup";
const LIVE_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Soup</title>
<meta property="og:image" content="https://recipes.example/soup.jpg">
<link rel="stylesheet" href="/site.css"><style>body{color:red}</style>
<script>window.tracking = true;</script><script src="https://ads.example/ad.js"></script>
<script type="application/ld+json">{"@type":"Recipe","name":"Pea Soup","recipeIngredient":["500g peas","1 onion"],
"recipeInstructions":[{"@type":"HowToStep","text":"Soften the onion."},{"@type":"HowToStep","text":"Add the peas and blend."}]}</script></head>
<body onload="track()"><!-- tracking pixel --><iframe src="https://ads.example/frame"></iframe>
<h1 style="color:blue" data-analytics="x" data-testid="title">Pea Soup</h1>
<img src="/soup.jpg" srcset="/soup-2x.jpg 2x" data-lazy-src="/soup-lazy.jpg" width="800" height="600">
<a href="javascript:void(0)">Print</a><svg><circle r="4"/></svg>
<ul class="ingredients"><li itemprop="recipeIngredient">500g peas</li></ul></body></html>`;

test("trimming removes scripts, styles and media but keeps the recipe", async ({ page, context }) => {
  await installChromeStub(context);
  await routeOffline(context, URL, LIVE_PAGE);
  await page.goto(URL);
  await toggleChefsMode(page); // the overlay must not end up in the saved copy
  const before = await readOverlay(page);
  const html = await page.evaluate(trimPageInBrowser, { sourceUrl: URL, capturedAt: "2026-01-01" });

  expect(html).toMatch(/^<!doctype html>\n<!-- Saved by tests\/tools\/capture\.mjs from https:\/\/recipes\.example\/soup on 2026-01-01/);
  for (const gone of ["window.tracking", "ads.example", "<style", "<link", "<iframe", "<svg", "onload", "srcset", "data-analytics", "javascript:", "tracking pixel", "chefs-mode-root", "style="]) {
    expect(html, gone).not.toContain(gone);
  }
  for (const kept of ["application/ld+json", "og:image", 'data-testid="title"', 'data-lazy-src="/soup-lazy.jpg"', 'itemprop="recipeIngredient"', 'class="ingredients"']) {
    expect(html, kept).toContain(kept);
  }
  expect(schemaSummary(html)).toEqual({ name: "Pea Soup", ingredients: 2, steps: 2 });

  const page2 = await context.newPage();
  const after = await extractOffline(page2, URL, html);
  expect(after).toEqual(before);
});

test("a page with nothing usable is saved as a known issue", () => {
  const draft = draftExpectation({ title: "Home", nothingFound: true, ingredients: [], steps: [], meta: {}, subRecipes: [] }, null);
  expect(draft.knownIssue).toBeTruthy();
  expect(draft.expect).toEqual({ title: "Home", minIngredients: 2, minSteps: 1 });
});

test("disagreement with the page's Recipe data is noted for review", () => {
  const overlay = { title: "Soup", nothingFound: false, ingredients: ["a", "b"], steps: ["x"], meta: { Serves: "4" }, subRecipes: [], hasImage: true };
  const draft = draftExpectation(overlay, { name: "Soup", ingredients: 3, steps: 1 });
  expect(draft.knownIssue).toBeNull();
  expect(draft.expect).toEqual({ title: "Soup", ingredients: 2, steps: 1, firstIngredient: "a", lastStep: "x", hasImage: true, servings: "4" });
  expect(draft.notes).toEqual(["Page's Recipe data lists 3 ingredients; Chef's Mode shows 2."]);
});
