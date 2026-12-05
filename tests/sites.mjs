// Working with real recipe sites: the site list, cookie banners, finding a
// recipe link, and trimming a page down to a small saved copy.
import { readFileSync } from "node:fs";
import path from "node:path";
import { ROOT, toggleChefsMode, readOverlay } from "./helpers.mjs";

export const SITES = JSON.parse(readFileSync(path.join(ROOT, "tests/sites.json"), "utf8")).sites;

export const LOCALES = {
  us: "en-US", uk: "en-GB", au: "en-AU", in: "en-IN", fr: "fr-FR", es: "es-ES",
  mx: "es-MX", it: "it-IT", de: "de-DE", br: "pt-BR", pt: "pt-PT", jp: "ja-JP"
};

// Pick sites by id or country code; no filters means all of them.
export function selectSites(filters) {
  if (!filters.length) return SITES;
  return SITES.filter((s) => filters.includes(s.id) || filters.includes(s.country));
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

async function settle(page) {
  await page.waitForLoadState("load", { timeout: 20_000 }).catch(() => {});
  await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => {});
}

export async function visit(page, url) {
  const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
  await settle(page);
  await acceptConsent(page);
  return res;
}

// Open the site's recipe page: its pinned url, or else the first link on its
// discovery page that matches the pattern. Returns how it got there.
export async function openRecipePage(page, site) {
  const tried = [];
  if (site.url) {
    const res = await visit(page, site.url).catch((e) => ({ error: e }));
    if (res && !res.error && res.status() < 400) return { url: page.url(), via: "url" };
    tried.push(`${site.url}: ${res?.error?.message?.split("\n")[0] || `HTTP ${res?.status()}`}`);
  }
  if (site.discover) {
    await visit(page, site.discover.from);
    const re = new RegExp(site.discover.match);
    // Menu, header and footer links are categories, not recipes: skip them.
    const links = await page.$$eval("a[href]", (as) =>
      as
        .filter((a) => !a.closest("nav, header, footer, [role='navigation']"))
        .map((a) => a.href.split("#")[0].split("?")[0])
    );
    const candidates = [...new Set(links.filter((href) => re.test(href)))].slice(0, 8);
    if (!candidates.length) {
      const host = new URL(site.discover.from).hostname.replace(/^www\./, "");
      const sample = [...new Set(links.filter((l) => l.includes(host)))].slice(0, 12);
      const seen = sample.length ? sample.join(" ") : `none (page title: "${await page.title().catch(() => "")}", ${links.length} links in all)`;
      throw new Error(`No link matching ${site.discover.match} on ${site.discover.from}. Links seen: ${seen}. ${tried.join("; ")}`);
    }
    // Listing and category pages can match too: keep the first real recipe.
    for (const link of candidates) {
      const res = await visit(page, link).catch(() => null);
      if (res && res.status() < 400 && (await hasRecipeData(page))) return { url: page.url(), via: "discover" };
      tried.push(`${link}: ${res ? (res.status() >= 400 ? `HTTP ${res.status()}` : "no recipe data") : "failed to load"}`);
    }
    throw new Error(`None of the matching links had recipe data. ${tried.join("; ")}`);
  }
  throw new Error(`Could not open the recipe page. ${tried.join("; ")}`);
}

// Schema.org Recipe in JSON-LD or microdata.
export async function hasRecipeData(page) {
  return page.evaluate(() => {
    if (document.querySelector("[itemscope][itemtype*='schema.org/Recipe']")) return true;
    return Array.from(document.querySelectorAll('script[type="application/ld+json"]')).some((s) =>
      /"@type"\s*:\s*(\[[^\]]*)?"(https?:\/\/schema\.org\/)?Recipe"/.test(s.textContent || "")
    );
  });
}

export async function runChefsMode(page) {
  await toggleChefsMode(page);
  return readOverlay(page);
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
    `<!doctype html>\n<!-- Saved by tests/tools/capture.mjs from ${sourceUrl} on ${capturedAt}. ` +
    `Trimmed copy for offline tests: scripts, styles and media removed. -->\n${html}\n`
  );
}

// What the page's own Schema.org Recipe data says, as a cross-check for
// what Chef's Mode shows. Counts only; null when the page has none.
export function schemaSummary(html) {
  const blocks = [...html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)];
  const isRecipe = (t) => [].concat(t || []).some((x) => typeof x === "string" && /(^|[:/])Recipe$/i.test(x));
  const find = (v, d = 0) => {
    if (!v || typeof v !== "object" || d > 8) return null;
    if (Array.isArray(v)) { for (const x of v) { const f = find(x, d + 1); if (f) return f; } return null; }
    if (isRecipe(v["@type"])) return v;
    for (const k of ["@graph", "mainEntity", "mainEntityOfPage", "itemListElement", "item"]) {
      const f = find(v[k], d + 1); if (f) return f;
    }
    return null;
  };
  const countSteps = (v) => {
    if (!v) return 0;
    if (typeof v === "string") return v.split(/<\/p>|<br\s*\/?>|\n+/i).filter((s) => s.replace(/<[^>]+>/g, "").trim()).length;
    if (Array.isArray(v)) return v.reduce((n, x) => n + countSteps(x), 0);
    if ([].concat(v["@type"] || []).includes("HowToTip")) return 0;
    if (typeof v.text === "string") return countSteps(v.text);
    if (v.itemListElement) return countSteps(v.itemListElement);
    return countSteps(v.description || v.name || "");
  };
  for (const [, body] of blocks) {
    let json; try { json = JSON.parse(body); } catch { continue; }
    const node = find(json);
    if (!node) continue;
    const ingredients = [].concat(node.recipeIngredient || node.ingredients || []).filter(Boolean);
    return { name: node.name || null, ingredients: ingredients.length, steps: countSteps(node.recipeInstructions) };
  }
  return null;
}
