import { defineConfig } from "@playwright/test";

// "offline" is the merge gate: saved pages only, no network.
// "live" visits the real sites and only runs when LIVE=1 (nightly workflow).
const projects = [
  {
    name: "offline",
    testMatch: /tests\/(?!live\.).*\.spec\.mjs$/,
    use: { browserName: "chromium" }
  }
];
if (process.env.LIVE) {
  projects.push({
    name: "live",
    testMatch: /tests\/live\.spec\.mjs$/,
    timeout: 90_000,
    retries: 1,
    use: {
      browserName: "chromium",
      bypassCSP: true,
      locale: "en-US",
      userAgent:
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36"
    }
  });
}

export default defineConfig({
  testDir: "tests",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [["list"], ["github"], ["html", { open: "never" }]] : "list",
  use: { viewport: { width: 1280, height: 900 }, trace: "off" },
  projects
});
