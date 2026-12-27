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

test("M03.06 account export route is auth-scoped and excludes private browser/provider data", () => {
  const route = read("src/app/api/users/export/route.ts");
  assert.match(route, /await auth\(\)/);
  assert.match(route, /where: \{ id: userId \}/);
  assert.match(route, /where: \{ userId \}/);
  assert.match(route, /No browser cookies, site storage, Personal destinations, provider keys, or secrets/);
  assert.match(read("src/components/PrivacySettings.tsx"), /\/api\/users\/export/);
  const inventory = JSON.parse(read("docs/security/runtime-inventory.json"));
  assert.ok(inventory.apis.some((entry) => entry.file === "src/app/api/users/export/route.ts"));
});

test("M05.06 Privacy settings expose per-Live-tab clear/export without cross-tab data", () => {
  const privacy = read("src/components/PrivacySettings.tsx");
  assert.match(privacy, /getBrowserPartition\("tab", tabId, user\.id\)/);
  assert.match(privacy, /clearBrowserData\("tab", tabId, user\.id\)/);
  assert.match(privacy, /exportBrowserProfileInfo\("tab", tabId, user\.id\)/);
  assert.match(privacy, /filter\(\(widget: \{ type\?: string; id\?: string \}\) => widget\.type === "live-tab"/);
  assert.match(privacy, /settings-live-list/);
});

test("M03.06/M05.06 account deletion requires explicit confirmation and cleans owned/account data", () => {
  const route = read("src/app/api/users/account/route.ts");
  const privacy = read("src/components/PrivacySettings.tsx");
  assert.match(route, /await auth\(\)/);
  assert.match(route, /confirmation !== "DELETE MY ACCOUNT"/);
  assert.match(route, /prisma\.\$transaction/);
  assert.match(route, /room\.findMany\(\{ where: \{ ownerId: userId \}/);
  assert.match(route, /widget\.deleteMany\(\{ where: \{ roomId: \{ in: ownedIds \} \} \}\)/);
  assert.match(route, /widget\.updateMany\(\{ where: \{ createdBy: userId \}, data: \{ createdBy: null \} \}\)/);
  assert.match(route, /aiMessage\.deleteMany/);
  assert.match(route, /users\.deleteUser\(userId\)/);
  assert.match(privacy, /Permanently delete account/);
  assert.match(privacy, /DELETE MY ACCOUNT/);
  assert.match(privacy, /I understand this permanently deletes/);
  const inventory = JSON.parse(read("docs/security/runtime-inventory.json"));
  assert.ok(inventory.apis.some((entry) => entry.file === "src/app/api/users/account/route.ts"));
});
