// Toolbar button / keyboard shortcut -> inject the content script, which
// toggles Chef Fito. The script is only ever injected into the tab the
// user clicked on (activeTab), so the extension needs no host permissions.
chrome.action.onClicked.addListener(async (tab) => {
  if (!tab.id) return;
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["contentScript.js"]
    });
  } catch (err) {
    // Typically a page Chrome doesn't allow extensions on
    // (chrome://, the Web Store, the PDF viewer, etc.).
    console.warn("Chef Fito can't run on this page:", err?.message || err);
    flashBadge(tab.id);
  }
});

async function flashBadge(tabId) {
  try {
    await chrome.action.setBadgeBackgroundColor({ tabId, color: "#b3261e" });
    await chrome.action.setBadgeText({ tabId, text: "!" });
    await chrome.action.setTitle({ tabId, title: "Chef Fito can't run on this page" });
    setTimeout(() => {
      chrome.action.setBadgeText({ tabId, text: "" }).catch(() => {});
      chrome.action.setTitle({ tabId, title: "Chef Fito" }).catch(() => {});
    }, 3000);
  } catch {}
}
