#!/usr/bin/env node
// Turns test-results/live/results.jsonl into a Markdown table (one row per site).
import { readFileSync, existsSync } from "node:fs";
const file = "test-results/live/results.jsonl";
if (!existsSync(file)) { console.log("No live results were recorded."); process.exit(0); }
const rows = new Map();
for (const line of readFileSync(file, "utf8").split("\n").filter(Boolean)) {
  const r = JSON.parse(line);
  rows.set(r.id, r);
}
const list = [...rows.values()].sort((a, b) => a.country.localeCompare(b.country) || a.id.localeCompare(b.id));
const ok = list.filter((r) => r.ok).length;
const esc = (s) => String(s ?? "").replace(/^page\.goto: /, "").replace(/\|/g, "\\|").slice(0, 140);
console.log(`### Chef's Mode on live recipe sites: ${ok}/${list.length} OK\n`);
console.log("| | Country | Site | Ingredients | Steps | Image | Page / problem |");
console.log("|---|---|---|---|---|---|---|");
for (const r of list) {
  const detail = r.error ? esc(r.error) : `[${esc(r.title) || "page"}](${r.url})${r.via === "discover" ? " (found via homepage)" : ""}`;
  console.log(`| ${r.ok ? "✅" : "❌"} | ${r.country.toUpperCase()} | ${esc(r.name)} | ${r.ingredients ?? ""} | ${r.steps ?? ""} | ${r.image ? "yes" : r.error ? "" : "no"} | ${detail} |`);
}
