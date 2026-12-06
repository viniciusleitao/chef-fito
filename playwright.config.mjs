import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [["list"], ["github"], ["html", { open: "never" }]] : "list",
  use: { browserName: "chromium", viewport: { width: 1280, height: 900 }, trace: "off" },
  projects: [
    // Small hand-written pages: no network needed.
    { name: "offline", testIgnore: /recipe-urls\.spec/ },
    // The real recipe pages in tests/recipe-urls.txt. Sites are sometimes
    // slow, so each page gets a longer timeout and one retry.
    {
      name: "recipe-urls",
      testMatch: /recipe-urls\.spec/,
      timeout: 90_000,
      retries: 1,
      use: {
        bypassCSP: true,
        userAgent:
          "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36"
      }
    }
  ]
});
