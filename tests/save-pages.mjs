#!/usr/bin/env node
// Save a copy of each page in recipe-urls.txt to tests/pages, for
// `npm run test:offline`. Needs internet.
//
//   npm run save-pages               only pages with no saved copy yet
//   npm run save-pages -- --all      save every page again
//   npm run save-pages -- marmiton   only URLs containing "marmiton"
import { chromium } from "@playwright/test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { RECIPE_URLS, BROWSER_UA, savedPagePath, openLive, trimPageInBrowser } from "./helpers.mjs";

const args = process.argv.slice(2);
const all = args.includes("--all");
const filters = args.filter((a) => !a.startsWith("--"));
const urls = RECIPE_URLS.filter((u) => !filters.length || filters.some((f) => u.includes(f)));

const browser = await chromium.launch();
let failed = 0;
for (const url of urls) {
  const file = savedPagePath(url);
  if (!all && !filters.length && existsSync(file)) continue;
  const context = await browser.newContext({ userAgent: BROWSER_UA, bypassCSP: true });
  try {
    const page = await context.newPage();
    const res = await openLive(page, url);
    if (!res || res.status() >= 400) throw new Error(`HTTP ${res?.status()}`);
    const html = await page.evaluate(trimPageInBrowser, { sourceUrl: url, capturedAt: new Date().toISOString().slice(0, 10) });
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, html);
    console.log(`saved  ${url}`);
  } catch (err) {
    failed++;
    console.log(`FAILED ${url}: ${String(err.message || err).split("\n")[0]}`);
  } finally {
    await context.close();
  }
}
await browser.close();
process.exitCode = failed ? 1 : 0;
