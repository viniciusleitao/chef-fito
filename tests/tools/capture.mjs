#!/usr/bin/env node
// Save trimmed copies of real recipe pages for the offline tests.
//
//   npm run capture                 every site that has no saved copy yet
//   npm run capture -- fr de        only these countries (or site ids)
//   npm run capture -- --force mob  save again even if a copy exists
//
// For each site it opens the live page in Chromium, clicks away the cookie
// banner, saves a trimmed copy to tests/fixtures/sites/<country>/<id>.html,
// runs Chef's Mode on that copy with the network off, and writes what it saw
// to <id>.json as the draft expectation. Read each draft before committing:
// set "reviewed": true once the expectation matches the real recipe, or fill
// in "knownIssue" when Chef's Mode gets it wrong.
import { chromium } from "@playwright/test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ROOT, installChromeStub, extractOffline } from "../helpers.mjs";
import { draftExpectation } from "./capture-lib.mjs";
import { selectSites, LOCALES, openRecipePage, runChefsMode, trimPageInBrowser, schemaSummary } from "../sites.mjs";

const args = process.argv.slice(2);
const force = args.includes("--force");
const sites = selectSites(args.filter((a) => !a.startsWith("--")));
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

async function captureSite(browser, site) {
  const dir = path.join(ROOT, "tests/fixtures/sites", site.country);
  const htmlPath = path.join(dir, `${site.id}.html`);
  const jsonPath = path.join(dir, `${site.id}.json`);
  if (!force && existsSync(htmlPath)) return { site, status: "skipped (already saved)" };

  const context = await browser.newContext({ locale: LOCALES[site.country], userAgent: UA, bypassCSP: true });
  await installChromeStub(context);
  const page = await context.newPage();
  let url, liveOverlay, html;
  try {
    ({ url } = await openRecipePage(page, site));
    liveOverlay = await runChefsMode(page);
    await page.evaluate(() => window.__chefsMode?.close());
    const capturedAt = new Date().toISOString().slice(0, 10);
    html = await page.evaluate(trimPageInBrowser, { sourceUrl: url, capturedAt });
  } finally {
    await context.close();
  }

  // Run on the saved copy, offline, exactly as the tests will.
  const offline = await browser.newContext();
  await installChromeStub(offline);
  const overlay = await extractOffline(await offline.newPage(), url, html);
  await offline.close();

  const schema = schemaSummary(html);
  const draft = draftExpectation(overlay, schema);
  if (liveOverlay && overlay && liveOverlay.ingredients.length !== overlay.ingredients.length) {
    (draft.notes ||= []).push(
      `Live page gave ${liveOverlay.ingredients.length} ingredients but the saved copy gives ${overlay.ingredients.length}; the trimming may have dropped something.`
    );
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(htmlPath, html);
  writeFileSync(
    jsonPath,
    JSON.stringify(
      {
        site: site.name,
        country: site.country,
        url,
        capturedAt: new Date().toISOString().slice(0, 10),
        reviewed: false,
        knownIssue: draft.knownIssue,
        expect: draft.expect,
        schema,
        notes: draft.notes?.length ? draft.notes : undefined
      },
      null,
      2
    ) + "\n"
  );
  const kb = Math.round(Buffer.byteLength(html) / 1024);
  return { site, status: draft.knownIssue ? `saved (${kb} KB), KNOWN ISSUE: ${draft.knownIssue}` : `saved (${kb} KB)` };
}

const browser = await chromium.launch();
let failed = 0;
for (const site of sites) {
  try {
    const { status } = await captureSite(browser, site);
    console.log(`${site.country} ${site.id}: ${status}`);
  } catch (err) {
    failed++;
    console.log(`${site.country} ${site.id}: FAILED ${String(err.message || err).split("\n")[0]}`);
  }
}
await browser.close();
console.log(`\n${sites.length - failed}/${sites.length} done. Review the new .json files before committing.`);
process.exitCode = failed ? 1 : 0;
