#!/usr/bin/env node
// Rebuild the draft expectation of saved pages from the saved copy, offline.
// Use it after a change to Chef's Mode alters what a page shows:
//
//   npm run redraft -- br/panelinha es/hogarmania
//
// The page is marked unreviewed again; check the new values before committing.
import { chromium } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ROOT, installChromeStub, extractOffline } from "../helpers.mjs";
import { schemaSummary } from "../sites.mjs";
import { draftExpectation } from "./capture-lib.mjs";

const targets = process.argv.slice(2);
if (!targets.length) {
  console.error("Usage: npm run redraft -- <country>/<id> ...");
  process.exit(2);
}
const browser = await chromium.launch();
for (const target of targets) {
  const base = path.join(ROOT, "tests/fixtures/sites", target);
  const data = JSON.parse(readFileSync(`${base}.json`, "utf8"));
  const html = readFileSync(`${base}.html`, "utf8");
  const context = await browser.newContext();
  await installChromeStub(context);
  const overlay = await extractOffline(await context.newPage(), data.url, html);
  await context.close();
  const schema = schemaSummary(html);
  const draft = draftExpectation(overlay, schema);
  Object.assign(data, { reviewed: false, knownIssue: draft.knownIssue, expect: draft.expect, schema, notes: draft.notes?.length ? draft.notes : undefined });
  writeFileSync(`${base}.json`, JSON.stringify(data, null, 2) + "\n");
  console.log(`${target}: ${draft.knownIssue ? "KNOWN ISSUE: " + draft.knownIssue : `${draft.expect.ingredients} ingredients, ${draft.expect.steps} steps`}${draft.notes?.length ? "\n  " + draft.notes.join("\n  ") : ""}`);
}
await browser.close();
