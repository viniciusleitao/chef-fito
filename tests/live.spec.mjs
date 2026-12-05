// Visits the real sites (LIVE=1 only; see the nightly workflow). This never
// blocks a merge: sites change, rate-limit and show cookie walls. It tells
// you which sites to look at, and which saved copies to refresh.
import { test, expect } from "@playwright/test";
import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { ROOT, installChromeStub } from "./helpers.mjs";
import { selectSites, LOCALES, openRecipePage, runChefsMode } from "./sites.mjs";

const OUT = path.join(ROOT, "test-results/live");
const sites = selectSites((process.env.SITES || "").split(/[\s,]+/).filter(Boolean));

for (const site of sites) {
  test.describe(() => {
    test.use({ locale: LOCALES[site.country] });
    test(`${site.country} ${site.name} (${site.id})`, async ({ page, context }) => {
      await installChromeStub(context);
      const row = { country: site.country, id: site.id, name: site.name };
      try {
        const { url, via } = await openRecipePage(page, site);
        Object.assign(row, { url, via });
        const o = await runChefsMode(page);
        Object.assign(row, {
          title: o?.title,
          ingredients: o?.ingredients.length ?? 0,
          steps: o?.steps.length ?? 0,
          image: !!o?.hasImage,
          ok: !!o && !o.nothingFound && o.ingredients.length >= 2 && o.steps.length >= 1
        });
      } catch (err) {
        Object.assign(row, { ok: false, error: String(err.message || err).split("\n")[0] });
      } finally {
        if (test.info().retry === test.info().project.retries || row.ok) {
          mkdirSync(OUT, { recursive: true });
          appendFileSync(path.join(OUT, "results.jsonl"), JSON.stringify(row) + "\n");
        }
      }
      expect(row.error, "page opened").toBeUndefined();
      expect(row.ok, `ingredients: ${row.ingredients}, steps: ${row.steps}`).toBe(true);
    });
  });
}
