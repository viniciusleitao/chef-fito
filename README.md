# Chef Fito

A Chrome extension that turns cluttered recipe pages into a clean, readable cooking view. One click and you get just the recipe: title, servings, times, image, ingredients (with checkboxes), and method—no ads, no life stories, no endless scrolling.

Works on recipe sites in multiple languages (English, Portuguese, Spanish) and falls back to heuristics when Schema.org data isn’t available.

## What it does

Recipe sites are full of filler. Chef Fito:

- **Reads the recipe** from the page using Schema.org data when available, or by finding common patterns (ingredients list, instructions, main image).
- **Opens a full-screen overlay** with a warm cream background, tomato-red text and large type so you can read from a distance while cooking.
- **Lets you tick off ingredients**; steps you finish in cooking mode fade in the method and the next one is highlighted, and your progress is kept if you close and reopen on the same page.
- **Start cooking** walks through the method one step at a time, with the ingredients each step uses beside it to tick off. Move with the arrows or ← → keys, and start a timer from any step that names a time. **‹ recipe** or Esc takes you back to the full recipe.
- **Settings menu** (the sliders button) with:
  - **Light / dark theme**, following your system until you pick one.
  - **Text size** (A− / A+).
  - **Servings** (½×, 1×, 2×, 3×), which scales ingredient amounts, including fractions and ranges.
  - **Units**: as written, metric, or US. Converts weights, volumes, pan sizes and oven temperatures.
  - **Keep screen on** while the recipe is open.
  - **Print or save as PDF**: just the recipe, always in the light palette.

  Theme, text size, units and keep screen on are remembered between recipes.
- **Runs entirely in your browser**—no data is sent to any server, and the extension only touches a page when you click it.

Best results on sites that use standard recipe markup (Schema.org `Recipe` or `itemprop` attributes). On other sites it falls back to heuristics and may miss some content.

## Installation

Chef Fito is on its way to the Chrome Web Store; the link will go here once it's approved. Until then, install it from source:

1. Clone or download this repo:
   ```bash
   git clone https://github.com/viniciusleitao/chef-fito.git
   ```
2. Open Chrome and go to `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and select the `chef-fito` folder.
5. The Chef Fito icon appears in your toolbar.

## How to use

1. Open any recipe page in Chrome.
2. Click the **Chef Fito** icon in the toolbar, or press **Alt+Shift+C** (change it at `chrome://extensions/shortcuts`).
3. The page dims and the recipe overlay appears with title, meta (serves, prep/cook/total time), image, ingredients, and method.
4. To close: click the **×** in the top-right, press **Esc**, or click the extension icon / shortcut again.

## Project structure

```
chef-fito/
├── manifest.json       # Chrome extension manifest (Manifest V3)
├── background.js       # Toolbar click / shortcut: injects the content script
├── contentScript.js    # Recipe extraction + overlay UI and styles
├── icons/              # Chef sprite (icon.svg) and toolbar PNGs
├── tests/              # Playwright tests, recipe URLs and saved copies
└── tools/
    ├── make_icons.py   # Renders the toolbar PNGs from icons/icon.svg
    └── package.sh      # Builds the Chrome Web Store zip (npm run package), dropping the [DEV] name marker
```

## Releasing to the Chrome Web Store

1. Raise `version` in `manifest.json`. The store only accepts a version higher than the one already published.
2. Run `npm run test:offline` and make sure everything passes.
3. Run `npm run package`. It writes `dist/chef-fito-<version>.zip` with only the extension's files (no tests, tools or `node_modules`).
4. Optional check: unzip it into a temporary folder and load that folder with **Load unpacked**.
5. Upload the zip in the [Developer Dashboard](https://chrome.google.com/webstore/devconsole) and submit it for review.

## Testing

Tests use [Playwright](https://playwright.dev) with Chromium. The extension itself still has no build step.

```bash
npm install
npx playwright install chromium   # first time only
npm test                          # what CI runs: opens the recipe pages live (needs internet)
npm run test:offline              # same checks, using the saved copies in tests/pages
npm run save-pages                # save copies of pages that have none (needs internet)
```

GitHub runs `npm test` on every push and pull request. To block merging when it fails, turn on branch protection for `main` (Settings → Branches) and make the **test** check required.

- **`tests/recipe-urls.txt`**: the recipe pages Chef Fito must handle, one URL per line, grouped by country (US, UK, FR, ES, IT, DE, BR, PT, MX, AU, JP, IN). Each page must give a title, at least two ingredients and at least one step.
- **`tests/pages/`**: a saved copy of each of those pages (scripts, styles and media removed), so the same check runs offline. Copies don't update themselves: `npm run save-pages -- --all` saves every page again, `npm run save-pages -- marmiton` only the URLs containing "marmiton".
- **`tests/overlay.spec.mjs`**: opening and closing (click, Esc, ×), ticking ingredients, cooking progress in the method, progress kept on reopen, the settings menu (theme, text size, servings, units, keep screen on, print), quantity scaling and conversion, focus kept in the overlay.
- **`tests/cooking.spec.mjs`**: cooking mode: matching each step to its ingredients, stepping through, steps that keep their place, and the timer.
- **`tests/extension.spec.mjs`**: the real extension loads in Chromium, the manifest points at real files, and permissions stay minimal.
- **`tests/patterns.spec.mjs`**: small hand-written pages for each kind of recipe markup (JSON-LD, microdata, headings in EN/PT/ES/FR/IT/DE/JA).

To test another site, add its URL to `tests/recipe-urls.txt` and run `npm run save-pages` (until you do, the offline run skips that URL). Real sites change: if a URL starts failing because the page is gone or the site blocks automated visits, replace it.

## Privacy

All processing happens in the tab. The extension does not send recipe data or any other information to external servers, and it loads no remote fonts or scripts (the Inter typeface ships with the extension).

Permissions: `activeTab` + `scripting` let it run only on the tab you click it on (no access to your other browsing), and `storage` remembers your settings (theme, text size, units, keep screen on).

## License

MIT License — use and modify as you like. See [LICENSE](LICENSE) for details.
