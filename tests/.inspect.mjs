import { readFileSync } from "node:fs";
const [cc, id] = process.argv.slice(2);
const html = readFileSync(`tests/fixtures/sites/${cc}/${id}.html`, "utf8");
for (const [, b] of html.matchAll(/<script[^>]*ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
  let j; try { j = JSON.parse(b); } catch { continue; }
  const find = (v) => { if (!v || typeof v !== "object") return null; if (Array.isArray(v)) { for (const x of v) { const f = find(x); if (f) return f; } return null; }
    if ([].concat(v["@type"]).some((t) => /Recipe$/.test(t))) return v; return find(v["@graph"]) || find(v.mainEntity); };
  const r = find(j); if (!r) continue;
  console.log("yield:", JSON.stringify(r.recipeYield));
  console.log("ingredients:", JSON.stringify(r.recipeIngredient, null, 0));
  console.log("instructions:", JSON.stringify(r.recipeInstructions).slice(0, 1500));
}
