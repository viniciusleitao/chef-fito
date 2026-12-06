// Opens every page in recipe-urls.txt, runs Chef's Mode on it and checks a
// recipe comes out: a title, at least two ingredients and at least one step.
// Needs internet access; CI has it.
import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { ROOT, installChromeStub, toggleChefsMode, readOverlay } from "./helpers.mjs";

const URLS = readFileSync(path.join(ROOT, "tests/recipe-urls.txt"), "utf8")
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith("#"));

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

for (const url of URLS) {
  test(url, async ({ page, context }) => {
    await installChromeStub(context);
    const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
    expect(res?.status(), "page loads").toBeLessThan(400);
    await page.waitForLoadState("load", { timeout: 20_000 }).catch(() => {});
    await acceptConsent(page);

    await toggleChefsMode(page);
    const recipe = await readOverlay(page);
    expect(recipe, "overlay opens").not.toBeNull();
    expect(recipe.nothingFound, "finds a recipe").toBe(false);
    expect(recipe.title, "has a title").not.toBe("");
    expect(recipe.ingredients.length, "ingredients").toBeGreaterThanOrEqual(2);
    expect(recipe.steps.length, "steps").toBeGreaterThanOrEqual(1);
  });
}
