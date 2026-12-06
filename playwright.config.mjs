import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [["list"], ["github"], ["html", { open: "never" }]] : "list",
  use: { viewport: { width: 1280, height: 900 }, trace: "off" },
  projects: [{ name: "offline", use: { browserName: "chromium" } }]
});
