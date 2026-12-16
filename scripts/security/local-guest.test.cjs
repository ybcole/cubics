const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "../..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");

test("local-first landing: Home always renders device-local and never touches the cloud", () => {
  const page = read("src/app/page.tsx");
  const local = read("src/components/LocalHome.tsx");
  // Home is device-local for everyone (signed in or out): no auth gate, no
  // redirect, no server DB lookup that would delay the first paint.
  assert.match(page, /<LocalHome \/>/);
  assert.doesNotMatch(page, /redirect\("\/sign-in"\)/);
  assert.doesNotMatch(page, /prisma/);
  assert.doesNotMatch(page, /@clerk/);
  assert.match(local, /SpaceCanvasPage/);
  assert.match(local, /localMode/);
  assert.match(local, /LOCAL_HOME_ID/);
});

test("local canvas stores spaces/widgets on this device and skips cloud realtime and cloud widget writes", () => {
  const store = read("src/lib/local/space-store.ts");
  const page = read("src/components/SpaceCanvasPage.tsx");
  assert.match(store, /localStorage/);
  assert.match(store, /cubics:local:spaces:v1/);
  assert.match(store, /cubics:local:widgets:v1/);
  assert.doesNotMatch(store, /fetch\(/);
  assert.match(page, /if \(localMode\) \{/);
  assert.match(page, /createLocalWidget/);
  assert.match(page, /patchLocalWidgets/);
  assert.match(page, /deleteLocalWidget/);
  assert.match(page, /if \(localMode \|\| !roomId \|\| !clerkUserId\) return;/);
  assert.match(page, /Sign in to use Live or Shared tabs/);
  // Personal destinations remain in the OS vault; local widgets store a placeholder.
  assert.match(page, /url: personal \? "about:blank" : url/);
});

test("local spaces menu/settings expose sign-in only when signed out", () => {
  const header = read("src/components/AppHeader.tsx");
  const settings = read("src/components/SettingsModal.tsx");
  // Signed out, the spaces menu uses device-local spaces and gates Join behind sign-in.
  assert.match(header, /listLocalSpaces/);
  assert.match(header, /Sign in to join shared spaces/);
  assert.match(header, /localMode=\{!signedIn\}/);
  assert.match(settings, /user \? \(\s*<AccountSettings open=\{open\} onClose=\{onClose\} \/>/s);
  assert.match(settings, /Sign in or create an account/);
  assert.match(settings, /href="\/sign-in"/);
  assert.match(settings, /href="\/sign-up"/);
});

test("local Personal partitions and vault are trusted-renderer-only and never cloud-authorized", () => {
  const main = read("electron/main.js");
  assert.match(main, /LOCAL_GUEST_ID = "local"/);
  assert.match(main, /expectedUserId === LOCAL_GUEST_ID/);
  assert.match(main, /isTrustedRenderer\(event, mainWindow, appOrigin\)/);
  assert.match(main, /device-local canvas: encrypted URL storage stays on this machine/i);
  assert.match(main, /cloudCleanupEnabled: false/);
  assert.match(main, /expectedUserId === LOCAL_GUEST_ID\s*\?\s*LOCAL_GUEST_ID\s*:\s*await verifyBrowserAccount/);
});
