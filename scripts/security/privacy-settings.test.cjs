"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const read = (p) => fs.readFileSync(path.resolve(__dirname, "../../", p), "utf8");

test("M05.06/M12.02 Privacy settings expose native browser-data clear/export and AI history deletion", () => {
  const settings = read("src/components/SettingsModal.tsx");
  const privacy = read("src/components/PrivacySettings.tsx");
  assert.match(settings, /id: "privacy", label: "Privacy"/);
  assert.match(settings, /<PrivacySettings \/>/);
  assert.match(settings, /section === "privacy"/);
  // Existing narrow native controls: issue partition for local personal scope, then clear/export.
  assert.match(privacy, /getBrowserPartition\("personal", null, "local"\)/);
  assert.match(privacy, /clearBrowserData\("personal", null, "local"\)/);
  assert.match(privacy, /exportBrowserProfileInfo\("personal", null, "local"\)/);
  assert.match(privacy, /method: "DELETE"/);
  assert.match(privacy, /\/api\/ai\/threads/);
  // Explicit two-step confirmation for account-wide AI history deletion.
  assert.match(privacy, /Confirm delete all/);
  assert.match(privacy, /This permanently deletes every AI chat/);
  // No browser data is read or shown in the renderer.
  assert.doesNotMatch(privacy, /document\.cookie|localStorage|sessionStorage/);
});
