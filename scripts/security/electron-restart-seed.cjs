"use strict";
// First process for the M05/M06 native restart drill: seed the exact profile
// storage and cookies the restart fixture expects, then exit normally.
const http = require("node:http");
const path = require("node:path");
const { app, BrowserWindow, session } = require("electron");
const { serveProfileFixture, openProfileProbe, writeProfileStorage, closeProfileProbes } = require("./electron-profile-storage.cjs");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, timeoutMs = 18000) {
  const began = Date.now();
  while (Date.now() - began < timeoutMs) {
    const value = check();
    if (value) return value;
    await sleep(80);
  }
  throw new Error("M05 restart seed timeout");
}
async function run() {
  if (!process.env.CUBICS_TEST_PROFILE) throw new Error("Missing shared test device profile");
  const server = http.createServer((req, res) => {
    if (serveProfileFixture(req, res)) return;
    if (req.url === "/api/spaces/room_test/widgets/widget_test/personal-vault") {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "private, no-store" });
      res.end(JSON.stringify({ legacyUrl: "https://private.example/legacy?token=test-secret" }));
      return;
    }
    if (req.url === "/v1/identity") {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ userId: "user_test", protocolVersion: 1 }));
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end("<!DOCTYPE html><title>Restart seed fixture</title>");
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(Number(process.env.CUBICS_TEST_PORT) || 0, "127.0.0.1", resolve);
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  process.env.CUBICS_SERVER_URL = origin;
  process.env.CUBICS_PROFILE = process.env.CUBICS_TEST_PROFILE;
  require(path.resolve(__dirname, "../../electron/main.js"));
  await app.whenReady();
  const win = await until(() => BrowserWindow.getAllWindows().find((w) =>
    !w.isDestroyed() && w.webContents.getURL().startsWith(origin)));
  await until(() => win.webContents.getURL().startsWith(origin) && !win.webContents.isLoadingMainFrame());
  const personal = await win.webContents.executeJavaScript('window.cubics.getBrowserPartition("personal",null,"user_test")');
  const live = await win.webContents.executeJavaScript('window.cubics.getBrowserPartition("tab","widget_test","user_test")');
  const shared = await win.webContents.executeJavaScript('window.cubics.getBrowserPartition("shared","widget_test","user_test")');
  const personalInfo = await win.webContents.executeJavaScript('window.cubics.getBrowserProfileInfo("personal",null,"user_test")');
  // Optional OS-keychain vault seed for restart when the host supports it.
  const vaultAvailable = await win.webContents.executeJavaScript('window.cubics.personalVaultStatus("user_test")');
  if (vaultAvailable.available) {
    await win.webContents.executeJavaScript('window.cubics.readPersonalNavigation("room_test","widget_test","user_test")');
    await win.webContents.executeJavaScript(
      'window.cubics.writePersonalNavigation("room_test","widget_test","user_test","https://private.example/local?private=only")');
  }
  const personalSession = session.fromPartition(personal);
  const liveSession = session.fromPartition(live);
  const sharedSession = session.fromPartition(shared);
  const expiry = Math.floor(Date.now() / 1000) + 7200;
  await personalSession.cookies.set({ url: origin, name: "m05_personal", value: "owner-only", expirationDate: expiry });
  await liveSession.cookies.set({ url: origin, name: "m05_live", value: "live-only", expirationDate: expiry });
  await personalSession.cookies.set({ url: origin, name: "m05_profile_id", value: personalInfo.profileId, expirationDate: expiry });
  await sharedSession.cookies.set({ url: origin, name: "m05_ephemeral", value: "should-not-survive", expirationDate: expiry });
  const personalProbe = await openProfileProbe(personal, origin);
  const liveProbe = await openProfileProbe(live, origin);
  try {
    await writeProfileStorage(personalProbe, "personal_secret");
    await writeProfileStorage(liveProbe, "live_secret");
  } finally {
    await closeProfileProbes(personalProbe, liveProbe);
  }
  await Promise.all([personalSession.cookies.flushStore(), liveSession.cookies.flushStore()]);
  personalSession.flushStorageData();
  liveSession.flushStorageData();
  console.log("M05_RESTART_SEED_PASS: seeded profile, cookies, IndexedDB, CacheStorage and service worker");
  server.close();
  process.exit(0);
}
run().catch((error) => {
  console.error("M05_RESTART_SEED_FAIL:", error?.stack || String(error));
  process.exit(1);
});
