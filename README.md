# Chef's Mode

A Chrome extension that turns cluttered recipe pages into a clean, readable cooking view. One click and you get just the recipe: title, servings, times, image, ingredients (with checkboxes), and method—no ads, no life stories, no endless scrolling.

Works on recipe sites in multiple languages (English, Portuguese, Spanish) and falls back to heuristics when Schema.org data isn’t available.

## What it does

Recipe sites are full of filler. Chef's Mode:

- **Reads the recipe** from the page using Schema.org data when available, or by finding common patterns (ingredients list, instructions, main image).
- **Opens a full-screen overlay** with a warm cream background, tomato-red text and large type so you can read from a distance while cooking.
- **Lets you tick off ingredients** and **tap steps to mark them done**; finished steps fade and the next one is highlighted, and your progress is kept if you close and reopen on the same page.
- **Keeps your screen on** while the overlay is open, so it doesn't lock with flour on your hands. Turn it off with the **Keep screen on** sun button in the top bar (a solid red tile means the screen is being kept on); your choice is remembered.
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
├── icons/              # Chef sprite (icon.svg) and toolbar PNGs
└── tools/make_icons.py # Renders the toolbar PNGs from icons/icon.svg
```

## Privacy

All processing happens in the tab. The extension does not send recipe data or any other information to external servers, and it loads no remote fonts or scripts (the Inter typeface ships with the extension).

Permissions: `activeTab` + `scripting` let it run only on the tab you click it on (no access to your other browsing), and `storage` remembers your text size.

## License

MIT License — use and modify as you like. See [LICENSE](LICENSE) for details.
