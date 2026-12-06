// Shared helpers: run Chef's Mode on a page and read what the overlay shows.
//
// The content script is evaluated in the page the same way background.js
// injects it, with a small stand-in for the chrome.* APIs it uses
// (storage.local and runtime.getURL). The overlay's shadow root is open, so
// tests read exactly what a person would see.
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const CONTENT_SCRIPT = readFileSync(path.join(ROOT, "contentScript.js"), "utf8");

// 1x1 transparent PNG, served for every image so the hero image stays visible
// without fetching anything.
const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64"
);

// chrome.storage.local backed by localStorage, so preferences survive a
// reload like they do in the real extension.
const CHROME_STUB = `(() => {
  if (window.chrome && window.chrome.storage) return;
  const KEY = "__chefsModeTestStorage";
  const read = () => { try { return JSON.parse(localStorage.getItem(KEY) || "{}"); } catch { return {}; } };
  const write = (data) => { try { localStorage.setItem(KEY, JSON.stringify(data)); } catch {} };
  window.chrome = Object.assign(window.chrome || {}, {
    runtime: { lastError: undefined, getURL: (p) => "https://chefs-mode.invalid/" + p },
    storage: { local: {
      get(keys, cb) { const all = read(); const out = {}; [].concat(keys).forEach((k) => { if (k in all) out[k] = all[k]; }); setTimeout(() => cb(out), 0); },
      set(items, cb) { write(Object.assign(read(), items)); if (cb) setTimeout(cb, 0); }
    } }
  });
})();`;

export async function installChromeStub(context) {
  await context.addInitScript(CHROME_STUB);
}

// Serve `html` as the page at `url` and block every other request, so a
// saved page renders with no network at all. Images get a 1x1 pixel.
export async function routeOffline(context, url, html) {
  await context.route("**/*", (route) => {
    const req = route.request();
    if (req.isNavigationRequest() && req.frame().parentFrame() === null) {
      return route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html });
    }
    if (req.resourceType() === "image") {
      return route.fulfill({ status: 200, contentType: "image/png", body: PIXEL });
    }
    return route.abort();
  });
}

// Same as clicking the toolbar button: injects the script, which toggles.
// page.evaluate goes through the DevTools protocol, so page CSP can't block it.
export async function toggleChefsMode(page) {
  await page.evaluate(CONTENT_SCRIPT);
}

export async function isOpen(page) {
  return page.evaluate(() => !!document.querySelector("chefs-mode-root"));
}

// Everything the overlay shows, as plain data.
export async function readOverlay(page) {
  return page.evaluate(() => {
    const root = document.querySelector("chefs-mode-root");
    if (!root || !root.shadowRoot) return null;
    const s = root.shadowRoot;
    const text = (el) => (el ? el.textContent.replace(/\s+/g, " ").trim() : "");
    const meta = {};
    s.querySelectorAll(".cm-meta-item").forEach((item) => {
      meta[text(item.querySelector("dt"))] = text(item.querySelector("dd"));
    });
    return {
      title: text(s.querySelector(".cm-title")),
      source: text(s.querySelector(".cm-source")),
      meta,
      ingredients: Array.from(s.querySelectorAll(".cm-ingredient-text")).map(text),
      ingredientGroups: Array.from(s.querySelectorAll(".cm-ingredients h3")).map(text),
      steps: Array.from(s.querySelectorAll(".cm-steps li[data-index]")).map(text),
      stepGroups: Array.from(s.querySelectorAll(".cm-steps h3")).map(text),
      subRecipes: Array.from(s.querySelectorAll(".cm-subrecipe-title")).map(text),
      hasImage: !!s.querySelector(".cm-hero img"),
      nothingFound: !!s.querySelector(".cm-nothing")
    };
  });
}

// Load a saved page offline, open Chef's Mode and return the overlay data.
export async function extractOffline(page, url, html) {
  await routeOffline(page.context(), url, html);
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await toggleChefsMode(page);
  return readOverlay(page);
}

/* ------------------------------------------------------------------ */
/* Real recipe pages: tests/recipe-urls.txt and their saved copies    */
/* ------------------------------------------------------------------ */

export const RECIPE_URLS = readFileSync(path.join(ROOT, "tests/recipe-urls.txt"), "utf8")
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith("#"));

// tests/pages/<host and path>.html, e.g. allrecipes-com-recipe-23600-worlds-best-lasagna.html
export function savedPagePath(url) {
  const u = new URL(url);
  const slug = (u.hostname.replace(/^www\./, "") + u.pathname)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 100)
    .replace(/-+$/, "");
  return path.join(ROOT, "tests/pages", `${slug}.html`);
}

export function readSavedPage(url) {
  const file = savedPagePath(url);
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}

export const BROWSER_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

// Open a live page and click away its cookie banner.
export async function openLive(page, url) {
  const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
  await page.waitForLoadState("load", { timeout: 20_000 }).catch(() => {});
  await acceptConsent(page);
  return res;
}

// Common consent platforms, then any button whose text is an "accept" in one
// of the site languages. Banners often sit in an iframe, so try every frame.
const CONSENT_SELECTORS = [
  "#onetrust-accept-btn-handler",
  "#didomi-notice-agree-button",
  ".fc-cta-consent",
  "#axeptio_btn_acceptAll",
  "#CybotCookiebotDialogBodyLevelButtonLLaccept, #CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll",
  "button.sp_choice_type_11",
  "[data-testid='uc-accept-all-button']",
  "#cmpbntyestxt, .cmpboxbtnyes",
  "button[aria-label*='accept' i]"
];
const ACCEPT_TEXT =
  /^\s*(accept( all)?( cookies)?|agree|i agree|allow all|ok(ay)?|got it|tout accepter|accepter( et fermer)?|j'accepte|aceptar( todo| todas)?|acepto|accetta( tutto)?|accetto|alle akzeptieren|akzeptieren|zustimmen|einverstanden|aceitar( todos| tudo)?|concordo|同意する|同意|すべて許可)\s*$/i;

export async function acceptConsent(page) {
  for (let round = 0; round < 2; round++) {
    for (const frame of page.frames()) {
      try {
        for (const sel of CONSENT_SELECTORS) {
          const el = frame.locator(sel).first();
          if (await el.isVisible({ timeout: 200 }).catch(() => false)) {
            await el.click({ timeout: 2000 }).catch(() => {});
            await page.waitForTimeout(500);
          }
        }
        const buttons = frame.locator("button, [role='button'], a.button");
        const count = Math.min(await buttons.count().catch(() => 0), 60);
        for (let i = 0; i < count; i++) {
          const b = buttons.nth(i);
          const text = (await b.innerText({ timeout: 200 }).catch(() => "")) || "";
          if (ACCEPT_TEXT.test(text) && (await b.isVisible().catch(() => false))) {
            await b.click({ timeout: 2000 }).catch(() => {});
            await page.waitForTimeout(500);
            break;
          }
        }
      } catch {}
    }
  }
}


// Runs in the page. Returns a small, inert copy of it: no scripts (except
// JSON-LD), no styles, no frames or media, no inline handlers. Classes, ids,
// itemprop and image URLs stay, because extraction relies on them.
export function trimPageInBrowser({ sourceUrl, capturedAt }) {
  const doc = document.documentElement.cloneNode(true);
  const drop = "script:not([type='application/ld+json']), style, link, noscript, iframe, frame, svg, video, audio, canvas, template, object, embed, source, chefs-mode-root";
  doc.querySelectorAll(drop).forEach((el) => el.remove());
  const head = doc.querySelector("head");
  if (head) {
    for (const el of Array.from(head.children)) {
      const keep =
        el.matches("title, script[type='application/ld+json']") ||
        el.matches("meta[charset], meta[property^='og:'], meta[name='description']");
      if (!keep) el.remove();
    }
  }
  const KEEP_DATA = new Set(["data-src", "data-lazy-src", "data-testid"]);
  for (const el of [doc, ...doc.querySelectorAll("*")]) {
    for (const attr of Array.from(el.attributes)) {
      const n = attr.name;
      if (n === "style" || n.startsWith("on") || n === "srcset" || n === "sizes" || n === "nonce" || n === "integrity") {
        el.removeAttribute(n);
      } else if (n.startsWith("data-") && !KEEP_DATA.has(n)) {
        el.removeAttribute(n);
      } else if ((n === "href" || n === "action") && /^\s*javascript:/i.test(attr.value)) {
        el.removeAttribute(n);
      }
    }
  }
  const walker = document.createTreeWalker(doc, NodeFilter.SHOW_COMMENT);
  const comments = [];
  while (walker.nextNode()) comments.push(walker.currentNode);
  comments.forEach((c) => c.remove());
  for (const s of doc.querySelectorAll("script[type='application/ld+json']")) {
    try { s.textContent = JSON.stringify(JSON.parse(s.textContent)); } catch {}
  }
  const html = doc.outerHTML.replace(/>\s+</g, "> <").replace(/[ \t]{2,}/g, " ");
  return (
    `<!doctype html>\n<!-- Saved by tests/save-pages.mjs from ${sourceUrl} on ${capturedAt}. ` +
    `Scripts, styles and media removed. -->\n${html}\n`
  );
}
