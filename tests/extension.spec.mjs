// The real extension loads in Chromium: manifest is valid, every file it
// names exists, and the service worker starts without errors.
import { test, expect, chromium } from "@playwright/test";
import { readFileSync, existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ROOT } from "./helpers.mjs";

const manifest = JSON.parse(readFileSync(path.join(ROOT, "manifest.json"), "utf8"));

test("manifest only points at files that exist", () => {
  expect(manifest.manifest_version).toBe(3);
  const files = [
    manifest.background.service_worker,
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon),
    "contentScript.js",
    "fonts/inter-latin-400-normal.woff2",
    "fonts/inter-latin-500-normal.woff2"
  ];
  for (const file of files) expect(existsSync(path.join(ROOT, file)), file).toBe(true);
});

test("asks for no more permissions than it needs", () => {
  expect(manifest.permissions.sort()).toEqual(["activeTab", "scripting", "storage"]);
  expect(manifest.host_permissions).toBeUndefined();
  expect(manifest.content_scripts).toBeUndefined();
});

test("the extension loads and its service worker starts", async () => {
  const context = await chromium.launchPersistentContext(mkdtempSync(path.join(tmpdir(), "chef-fito-")), {
    channel: "chromium",
    args: [`--disable-extensions-except=${ROOT}`, `--load-extension=${ROOT}`]
  });
  try {
    const errors = [];
    let [worker] = context.serviceWorkers();
    if (!worker) worker = await context.waitForEvent("serviceworker", { timeout: 15_000 });
    worker.on("console", (msg) => msg.type() === "error" && errors.push(msg.text()));
    expect(worker.url()).toMatch(/^chrome-extension:\/\/[a-p]{32}\/background\.js$/);
    const name = await worker.evaluate(() => chrome.runtime.getManifest().name);
    expect(name).toBe("Chef Fito [DEV]");
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
