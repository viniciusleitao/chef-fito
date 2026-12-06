import { defineConfig } from "@playwright/test";
import { BROWSER_UA } from "./tests/helpers.mjs";

const recipePages = /recipe-urls\.spec/;

export default defineConfig({
  testDir: "tests",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [["list"], ["github"], ["html", { open: "never" }]] : "list",
  use: { browserName: "chromium", viewport: { width: 1280, height: 900 }, trace: "off" },
  projects: [
    // Small hand-written pages: no network needed.
    { name: "offline", testIgnore: recipePages },
    // The pages in tests/recipe-urls.txt, live. Sites are sometimes slow,
    // so each page gets a longer timeout and one retry.
    { name: "recipe-urls", testMatch: recipePages, timeout: 90_000, retries: 1, use: { bypassCSP: true, userAgent: BROWSER_UA } },
    // The same pages from the saved copies in tests/pages, offline.
    { name: "saved-pages", testMatch: recipePages }
  ]
});
