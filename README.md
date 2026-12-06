# Chef's Mode

A Chrome extension that turns cluttered recipe pages into a clean, readable cooking view. One click and you get just the recipe: title, servings, times, image, ingredients (with checkboxes), and method—no ads, no life stories, no endless scrolling.

Works on recipe sites in multiple languages (English, Portuguese, Spanish) and falls back to heuristics when Schema.org data isn’t available.

## What it does

Recipe sites are full of filler. Chef's Mode:

- **Reads the recipe** from the page using Schema.org data when available, or by finding common patterns (ingredients list, instructions, main image).
- **Opens a full-screen overlay** with a warm cream background, tomato-red text and large type so you can read from a distance while cooking.
- **Lets you tick off ingredients** and **tap steps to mark them done**; the next step is highlighted, and your progress is kept if you close and reopen on the same page.
- **Keeps your screen on** while the overlay is open, so it doesn't lock with flour on your hands. Turn it off with the **Keep screen on** switch in the top bar; your choice is remembered.
- **Adjustable text size** (A− / A+), remembered between recipes.
- **Runs entirely in your browser**—no data is sent to any server, and the extension only touches a page when you click it.

Best results on sites that use standard recipe markup (Schema.org `Recipe` or `itemprop` attributes). On other sites it falls back to heuristics and may miss some content.

## Installation

1. Clone or download this repo:
   ```bash
   git clone https://github.com/viniciusleitao/chefs-mode.git
   ```
2. Open Chrome and go to `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and select the `chefs-mode` folder.
5. The Chef's Mode icon appears in your toolbar.

## How to use

1. Open any recipe page in Chrome.
2. Click the **Chef's Mode** icon in the toolbar, or press **Alt+Shift+C** (change it at `chrome://extensions/shortcuts`).
3. The page dims and the recipe overlay appears with title, meta (serves, prep/cook/total time), image, ingredients, and method.
4. To close: click the **×** in the top-right, press **Esc**, or click the extension icon / shortcut again.

## Project structure

```
chefs-mode/
├── manifest.json       # Chrome extension manifest (Manifest V3)
├── background.js       # Toolbar click / shortcut: injects the content script
├── contentScript.js    # Recipe extraction + overlay UI and styles
├── icons/              # Toolbar icons
├── tests/              # Playwright tests, recipe URLs and saved copies
└── tools/make_icons.py # Regenerates the icons (no dependencies)
```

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

- **`tests/recipe-urls.txt`**: the recipe pages Chef's Mode must handle, one URL per line, grouped by country (US, UK, FR, ES, IT, DE, BR, PT, MX, AU, JP, IN). Each page must give a title, at least two ingredients and at least one step.
- **`tests/pages/`**: a saved copy of each of those pages (scripts, styles and media removed), so the same check runs offline. Copies don't update themselves: `npm run save-pages -- --all` saves every page again, `npm run save-pages -- marmiton` only the URLs containing "marmiton".
- **`tests/overlay.spec.mjs`**: opening and closing (click, Esc, ×), ticking ingredients and steps, progress kept on reopen, text size remembered, focus kept in the overlay.
- **`tests/extension.spec.mjs`**: the real extension loads in Chromium, the manifest points at real files, and permissions stay minimal.
- **`tests/patterns.spec.mjs`**: small hand-written pages for each kind of recipe markup (JSON-LD, microdata, headings in EN/PT/ES/FR/IT/DE/JA).

To test another site, add its URL to `tests/recipe-urls.txt` and run `npm run save-pages`. Real sites change: if a URL starts failing because the page is gone or the site blocks automated visits, replace it.

## Privacy

All processing happens in the tab. The extension does not send recipe data or any other information to external servers, and it loads no remote fonts or scripts (the Inter typeface ships with the extension).

Permissions: `activeTab` + `scripting` let it run only on the tab you click it on (no access to your other browsing), and `storage` remembers your text size.

## License

MIT License — use and modify as you like. See [LICENSE](LICENSE) for details.
