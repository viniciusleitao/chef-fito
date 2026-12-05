// Shared helpers: run Chef's Mode on a page and read what the overlay shows.
//
// The content script is evaluated in the page the same way background.js
// injects it, with a small stand-in for the chrome.* APIs it uses
// (storage.local and runtime.getURL). The overlay's shadow root is open, so
// tests read exactly what a person would see.
import { readFileSync } from "node:fs";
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
