const { app, BrowserWindow, session, desktopCapturer, shell, dialog, ipcMain, webContents, safeStorage } = require("electron");
const path = require("path");
const { createGuestPopupManager } = require("./guest-popups.cjs");
const { createSearchSuggestions } = require("./search-suggestions.cjs");
const http = require("http");
const fs = require("node:fs");
const { createHash } = require("node:crypto");
const { scopeDigest } = require("./personal-navigation-vault.cjs");
const { createRecoveryBundle, openRecoveryBundle } = require("./personal-navigation-recovery.cjs");
const { getOrCreateBrowserDeviceId, browserProfileDescriptor } = require("./browser-profile.cjs");
const { createBrowserSessionManager } = require("./browser-session-manager.cjs");
const { PersonalNavigationVault, protectedVaultAvailable } = require("./personal-navigation-vault.cjs");
const {
  AiConnectionStore, chatOnce, discoverModels, parseImageInput, providerCatalog,
  streamChat, testConnection,
} = require("./ai-byok.cjs");

// Device-local guest scope. It never represents a Clerk account and never
// authorizes cloud requests; only the trusted host renderer can request it.
const LOCAL_GUEST_ID = "local";
const { normalizedAppOrigin, isAppUrl, isAuthUrl } = require("./app-origin.cjs");
const { safeExternalUrl, safeGuestUrl, isAllowedGuestPartition,
  isTrustedRenderer, nativePermissionAllowedRequest, safeWindowTarget,
  checkGuestAttach, partitionForVerifiedAccount } = require("./security-policy.cjs");

app.setName("Cubics");
// All main-window and guest renderers are sandboxed; never disable this for external content.
app.enableSandbox();

// Testing helper: launching with CUBICS_PROFILE=<name> uses an isolated
// profile (its own login/session/cookies) so a second instance can run at
// the same time against the same dev server + socket server.
//   CUBICS_PROFILE=b npx electron .
if (process.env.CUBICS_PROFILE) {
  if (!/^[a-zA-Z0-9_-]{1,32}$/.test(process.env.CUBICS_PROFILE)) {
    throw new Error("CUBICS_PROFILE must be a short, safe identifier");
  }
  app.setPath(
    "userData",
    path.join(app.getPath("appData"), `Cubics-${process.env.CUBICS_PROFILE}`)
  );
}

let mainWindow = null;
let appOrigin = null;
const approvedGuestIds = new Set();
const issuedGuestPartitions = new Set();
// M06.01/ADR-0002: main-owned lifecycle records; React is still the temporary
// guest presenter until the WebContentsView migration (M07) completes.
const browserSessions = createBrowserSessionManager();
const guestSessionBindings = new Map();
let sessionCheckpointTimer = null;

function browserSessionCheckpointPath() {
  return path.join(app.getPath("userData"), "browser-sessions.json");
}
// M08.06: local, bounded, non-secret metadata only. No cookies, storage,
// personal URLs, query tokens or provider keys ever enter this checkpoint.
function saveBrowserSessionCheckpoint() {
  if (!app.isReady()) return;
  try {
    const file = browserSessionCheckpointPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ schemaVersion: 1, sessions: browserSessions.exportRecovery() }), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch { /* recovery metadata is best effort and never blocks the app */ }
}
function scheduleBrowserSessionCheckpoint() {
  if (!app.isReady() || sessionCheckpointTimer) return;
  sessionCheckpointTimer = setTimeout(() => {
    sessionCheckpointTimer = null;
    saveBrowserSessionCheckpoint();
  }, 250);
  sessionCheckpointTimer.unref?.();
}
function restoreBrowserSessionCheckpoint() {
  try {
    const file = browserSessionCheckpointPath();
    if (!fs.existsSync(file)) return;
    const raw = fs.readFileSync(file, "utf8");
    if (raw.length > 4_000_000) return;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.schemaVersion !== 1 || !Array.isArray(parsed.sessions)) return;
    browserSessions.restoreRecovery(parsed.sessions);
  } catch {
    try { fs.renameSync(browserSessionCheckpointPath(), browserSessionCheckpointPath() + ".corrupt"); } catch {}
  }
}
// In-memory address-bar history per guest tab. Never written to disk and
// scoped to the owning Cubics window.
const guestHistory = new Map();
const searchSuggestions = createSearchSuggestions();
let verifiedAccountId = null;
// Serialize identity checks so slow requests cannot revive a previous account.
let browserIdentityQueue = Promise.resolve();
let cachedDeviceMarker = null;
let personalVault = null;
const aiKeyStores = new Map();
// A cloud copy can only be removed after the owner's backup was exported,
// decrypted again from the saved file, and the local URL has not changed.
// Proof lives in RAM; restart/new navigation requires another verified backup.
const verifiedBackupProofs = new Map();
function localUrlFingerprint(value) {
  return createHash("sha256").update(value).digest("hex");
}
function recoveryProofKey(scope) {
  return scopeDigest(scope);
}
async function readSafeRecoveryFile(filePath) {
  const lstat = await fs.promises.lstat(filePath);
  if (!lstat.isFile() || lstat.isSymbolicLink() || lstat.size > 24_000)
    throw new Error("Untrusted recovery backup file");
  const file = await fs.promises.open(filePath,
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 24_000) throw new Error("Invalid recovery backup");
    return await file.readFile();
  } finally { await file.close(); }
}
function getAiKeyStore(userId) {
  if (typeof userId !== "string" || !/^[a-zA-Z0-9_-]{3,128}$/.test(userId)) {
    throw new Error("AI account is not signed in");
  }
  let store = aiKeyStores.get(userId);
  if (!store) {
    // One encrypted key store per verified account; the filename is a digest
    // so account IDs are not exposed in local file names.
    const digest = createHash("sha256").update("cubics-ai:" + userId).digest("hex").slice(0, 32);
    store = new AiConnectionStore(app.getPath("userData"), safeStorage, path.join(app.getPath("userData"), `ai-keys-${digest}.json`));
    aiKeyStores.set(userId, store);
  }
  return store;
}
async function verifyAiAccount(expectedUserId) {
  return serializeBrowserTask(() => verifyBrowserAccount(expectedUserId));
}

function devicePersonalVault() {
  if (!personalVault) personalVault = new PersonalNavigationVault(app.getPath("userData"), safeStorage);
  return personalVault;
}
async function authorizedPersonalScope(roomId, widgetId, expectedUserId) {
  if (typeof roomId !== "string" || !/^[a-zA-Z0-9_-]{3,128}$/.test(roomId) ||
      typeof widgetId !== "string" || !/^[a-zA-Z0-9_-]{3,128}$/.test(widgetId))
    throw new Error("Invalid Personal navigation scope");
  if (expectedUserId === LOCAL_GUEST_ID) {
    // Device-local canvas: encrypted URL storage stays on this machine; there
    // is no cloud record or cloud cleanup capability to authorize.
    return { scope: { roomId, widgetId, userId: LOCAL_GUEST_ID },
      legacyUrl: "about:blank", cloudCleanupEnabled: false };
  }
  const userId = await verifyBrowserAccount(expectedUserId);
  const endpoint = new URL(
    "/api/spaces/" + encodeURIComponent(roomId) + "/widgets/" +
    encodeURIComponent(widgetId) + "/personal-vault", appOrigin
  );
  const response = await session.defaultSession.fetch(endpoint.href, {
    method: "GET", credentials: "include", redirect: "error", cache: "no-store",
    headers: { Accept: "application/json" },
  });
  // Electron's Session.fetch may return Response.url="" for a direct
  // request. redirect:"error" already forbids redirects; compare an
  // advertised response URL only when the platform supplies one.
  if (!response.ok || response.redirected ||
      (response.url && new URL(response.url).origin !== new URL(appOrigin).origin))
    throw new Error("Personal tab owner authorization failed");
  const body = await response.text();
  if (body.length > 8192) throw new Error("Invalid Personal tab authorization");
  const data = JSON.parse(body);
  if (!data || typeof data.legacyUrl !== "string" || data.legacyUrl.length > 4096)
    throw new Error("Invalid Personal tab authorization");
  if (await verifyBrowserAccount(expectedUserId) !== userId)
    throw new Error("Browser account changed");
  return {
    scope: { roomId, widgetId, userId },
    legacyUrl: data.legacyUrl,
    cloudCleanupEnabled: data.cloudCleanupEnabled === true,
  };
}
function browserDeviceMarker() {
  // This marker is non-secret and intentionally outside room/backend records.
  if (!cachedDeviceMarker) cachedDeviceMarker = getOrCreateBrowserDeviceId(app.getPath("userData"));
  return cachedDeviceMarker;
}
function verifiedBrowserProfile(userId, kind, widgetId) {
  return browserProfileDescriptor(browserDeviceMarker(), userId, kind, widgetId);
}
function serializeBrowserTask(task) {
  const result = browserIdentityQueue.then(task, task);
  browserIdentityQueue = result.catch(() => {});
  return result;
}

const isDev = !app.isPackaged;
if (isDev) {
  // In local development only, the legacy standalone Next server receives
  // credentials from the developer's environment. Never do this in packaged
  // distributions: M02 moves privileged APIs to the hosted backend.
  try { require("@next/env").loadEnvConfig(process.cwd()); }
  catch (error) { console.warn("[cubics] Dev environment unavailable:", error.message); }
}

function getAppOrigin() {
  if (isDev) return normalizedAppOrigin(process.env.CUBICS_SERVER_URL || "http://localhost:3000");
  // Pinned into the installer at build time: no user environment override.
  const config = require("./release-config.json");
  if (config.schemaVersion !== 1) throw new Error("Unsupported Cubics release configuration");
  return normalizedAppOrigin(config.appOrigin, { packaged: true });
}

function waitForServer(url, timeoutMs = 30000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      const req = http.get(url, () => resolve());
      req.on("error", () => {
        if (Date.now() - started > timeoutMs) {
          reject(new Error(`Timed out waiting for server at ${url}`));
        } else {
          setTimeout(tryOnce, 300);
        }
      });
    };
    tryOnce();
  });
}

function isAppOrigin(url) { return isAppUrl(url, appOrigin); }
function isAuthTarget(url) { return isAuthUrl(url); }

/** Google only shows its account chooser with prompt=select_account. Return the
 * rewritten authorize URL when the target is a Google OAuth authorize page
 * without an explicit prompt, otherwise null. The query string is appended to
 * textually — never re-serialized — so OAuth `state`, `nonce` and `redirect_uri`
 * encodings stay byte-identical (re-encoding a `+` corrupted the request). */
function googleAccountChooserUrl(candidate) {
  try {
    const url = new URL(candidate);
    if (url.protocol !== "https:" || url.hostname !== "accounts.google.com") return null;
    if (!url.pathname.startsWith("/o/oauth2/")) return null;
    if (/(?:^|[?&])prompt=/.test(url.search)) return null;
    return candidate + (candidate.includes("?") ? "&" : "?") + "prompt=select_account";
  } catch { return null; }
}

const configuredSessions = new WeakSet();
const permissions = new Map();
const PERMISSION_TTL = 5 * 60 * 1000;

// Electron Session has no public getPartition() accessor. Compare guest
// sessions against the actual Session objects for main-issued partitions.
function isIssuedGuestSession(contents) {
  return !!contents?.session && [...issuedGuestPartitions].some(
    partition => session.fromPartition(partition) === contents.session
  );
}


// Keep the main-owned session record in sync with native guest events. The
// renderer only presents the guest; it never supplies lifecycle truth.
function bindBrowserSessionGuest(guest, tabId, generation, webContentsId) {
  const binding = { tabId, generation, webContentsId };
  guestSessionBindings.set(webContentsId, binding);
  const sync = (patch = {}) => {
    const current = guestSessionBindings.get(webContentsId);
    if (!current || current.generation !== binding.generation || guest.isDestroyed()) return null;
    let canGoBack, canGoForward;
    try {
      if (guest.navigationHistory) {
        const history = guest.navigationHistory;
        // Electron's canGoBack/canGoForward flags can lag same-document
        // entries in SPA pages; derive from the entry list + active index.
        const entries = typeof history.getAllEntries === "function" ? history.getAllEntries() : null;
        const activeIndex = typeof history.getActiveIndex === "function" ? history.getActiveIndex() : -1;
        if (Array.isArray(entries) && activeIndex >= 0) {
          canGoBack = activeIndex > 0;
          canGoForward = activeIndex < entries.length - 1;
        } else {
          canGoBack = history.canGoBack();
          canGoForward = history.canGoForward();
        }
      }
    } catch {}
    const result = browserSessions.recordFromNative(tabId, {
      generation: current.generation, webContentsId,
      url: guest.getURL(), title: guest.getTitle(), loading: guest.isLoading(),
      ...(canGoBack === undefined ? {} : { canGoBack }),
      ...(canGoForward === undefined ? {} : { canGoForward }),
      ...patch,
    });
    if (result.ok) scheduleBrowserSessionCheckpoint();
    return result.ok ? result.session : null;
  };
  const syncNavigation = () => { sync(); };
  const onFocus = () => {
    const current = guestSessionBindings.get(webContentsId);
    if (!current || current.generation !== binding.generation) return;
    const active = browserSessions.markActive(tabId, current.generation);
    if (active.ok) scheduleBrowserSessionCheckpoint();
    else if (active.error === "stale-generation") guestSessionBindings.delete(webContentsId);
  };
  const onCrash = (_event, details) => {
    const current = guestSessionBindings.get(webContentsId);
    if (!current) return;
    const crashed = browserSessions.crash(tabId, {
      generation: current.generation, reason: details?.reason || "render-process-gone",
    });
    if (crashed.ok) { current.generation = crashed.session.generation; scheduleBrowserSessionCheckpoint(); }
    else if (crashed.error === "stale-generation") guestSessionBindings.delete(webContentsId);
  };
  guest.on("did-start-loading", syncNavigation);
  guest.on("did-stop-loading", syncNavigation);
  guest.on("did-navigate", syncNavigation);
  guest.on("did-navigate-in-page", syncNavigation);
  guest.on("page-title-updated", syncNavigation);
  guest.on("media-started-playing", () => { sync({ audio: true }); });
  guest.on("media-paused", () => { sync({ audio: false }); });
  guest.on("focus", onFocus);
  guest.on("render-process-gone", onCrash);
  guest.once("destroyed", () => {
    const current = guestSessionBindings.get(webContentsId);
    guestSessionBindings.delete(webContentsId);
    if (!current) return;
    const session = browserSessions.get(tabId);
    if (session && session.state !== "closed" && session.state !== "crashed") {
      browserSessions.crash(tabId, { generation: current.generation, reason: "webcontents-destroyed" });
      scheduleBrowserSessionCheckpoint();
    }
  });
  sync();
}

function closeAllBrowserSessions() {
  guestSessionBindings.clear();
  for (const session of browserSessions.list({ includeClosed: true })) {
    if (session.state === "closed") continue;
    const current = browserSessions.get(session.tabId);
    if (current) browserSessions.destroy(session.tabId, current.generation);
  }
  scheduleBrowserSessionCheckpoint();
}

// Destroy any old account's live guests before allowing a different account.
// Do not delete their Chromium partitions: saved sign-ins must survive switches.
function revokeBrowserAccount() {
  const previousUserId = verifiedAccountId;
  guestPopups.closeAll();
  for (const id of approvedGuestIds) {
    const guest = webContents.fromId(id);
    if (guest && !guest.isDestroyed()) guest.destroy();
  }
  approvedGuestIds.clear();
  issuedGuestPartitions.clear();
  closeAllBrowserSessions();
  // A backup from a previous login must not authorize cloud cleanup later.
  verifiedBackupProofs.clear();
  verifiedAccountId = null;
  permissions.clear();
  if (previousUserId && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("cubics:browser-account-revoked", { userId: previousUserId });
  }
}

// Called from a trusted top-level renderer, but the renderer is NOT trusted
// to assert a userId or choose its own persistent browser partition.
async function verifyBrowserAccount(expectedUserId) {
  if (typeof expectedUserId !== "string" || !/^[a-zA-Z0-9_-]{3,128}$/.test(expectedUserId)) {
    throw new Error("Browser account is not signed in");
  }
  let identity;
  try {
    const response = await session.defaultSession.fetch(new URL("/v1/identity", appOrigin).href, {
      method: "GET", credentials: "include", redirect: "error", cache: "no-store",
      headers: { Accept: "application/json" },
    });
    if (!response.ok) throw new Error("Authentication failed");
    if (Number(response.headers.get("content-length") || "0") > 4096) throw new Error("Invalid identity response");
    identity = await response.json();
    if (!identity || typeof identity.userId !== "string" ||
        !/^[a-zA-Z0-9_-]{3,128}$/.test(identity.userId) || identity.protocolVersion !== 1) {
      throw new Error("Invalid verified identity");
    }
  } catch {
    revokeBrowserAccount();
    throw new Error("Browser session identity could not be verified");
  }
  // An auth change invalidates old webContents and all outstanding grants.
  if (verifiedAccountId && verifiedAccountId !== identity.userId) revokeBrowserAccount();
  verifiedAccountId = identity.userId;
  if (identity.userId !== expectedUserId) {
    throw new Error("Browser account does not match the authenticated session");
  }
  return identity.userId;
}


function permissionKey(contents, permission) {
  return contents.id + ":" + permission;
}
function revokeFor(contents) {
  for (const key of permissions.keys()) {
    if (key.startsWith(contents.id + ":")) permissions.delete(key);
  }
}
async function confirmNative(message, detail) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: "question",
    buttons: ["Deny", "Allow"],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    title: "Cubics permission",
    message,
    detail: detail || "This request will only be allowed for the current app session.",
  });
  return response === 1;
}
async function openExternalWithConsent(target) {
  const url = safeExternalUrl(target, { development: isDev });
  if (!url) return false;
  if (!await confirmNative("Open link in your browser?", url.slice(0, 300))) return false;
  await shell.openExternal(url);
  return true;
}
function canUseNative(contents, requestingUrl, permission) {
  return nativePermissionAllowedRequest({
    sender: contents, requestingUrl, window: mainWindow, origin: appOrigin, permission,
  });
}

// Electron's default UA carries both the app token (e.g. Cubics/1.0.0) and
// Electron/45.0.0; Google's bot checks flag that fingerprint as "unusual
// traffic", so every session and main-process request presents a canonical
// Chrome identity (see browser-identity.cjs).
const {
  ACCEPT_LANGUAGE, canonicalChromeUserAgent, chromeClientHintsPlatform,
  chromeVersionFrom,
} = require("./browser-identity.cjs");

function setupSession(ses = session.defaultSession) {
  if (configuredSessions.has(ses)) return;
  configuredSessions.add(ses);
  const guestSession = ses !== session.defaultSession;
  // Never modify remote frame-blocking headers, CSP or cross-origin policies.
  // Chromium sites control their own framing; later native WebContentsView
  // replaces disallowed embedded frames (M07).
  const ua = canonicalChromeUserAgent(ses.getUserAgent());
  ses.setUserAgent(ua, ACCEPT_LANGUAGE);
  const { full: chromeFull, major: chromeMajor } = chromeVersionFrom(ua);
  // Electron's UA-CH still says Chromium/Electron even after the UA is cleaned.
  // Present a consistent Chrome brand set for both headers and JS client hints
  // so sign-in providers and Cloudflare Turnstile don't loop on bot checks.
  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    const headers = details.requestHeaders;
    for (const name of Object.keys(headers)) {
      const lower = name.toLowerCase();
      if (lower === "sec-ch-ua") {
        headers[name] = `"Not:A-Brand";v="8", "Google Chrome";v="${chromeMajor}", "Chromium";v="${chromeMajor}"`;
      } else if (lower === "sec-ch-ua-full-version-list") {
        headers[name] = `"Not:A-Brand";v="8.0.0.0", "Google Chrome";v="${chromeFull}", "Chromium";v="${chromeFull}"`;
      } else if (lower === "sec-ch-ua-full-version") {
        headers[name] = `"Google Chrome";v="${chromeFull}"`;
      } else if (lower.startsWith("sec-ch-ua")) {
        headers[name] = String(headers[name]).replace(/,?\s*"Electron";v="[^"]*"/g, "").replace(/^\s*,\s*/, "");
      }
    }
    callback({ requestHeaders: headers });
  });

  ses.setPermissionRequestHandler((contents, permission, callback, details = {}) => {
    const url = details.requestingUrl || contents?.getURL?.() || "";
    // Cloudflare Turnstile and similar challenge iframes call
    // requestStorageAccess(); allow that only inside isolated guest sessions
    // (never for the trusted app origin) so challenges can complete.
    if (guestSession &&
        (permission === "storage-access" || permission === "top-level-storage-access")) {
      return callback(true);
    }
    // A frame embedded in the trusted app cannot inherit the host's OS
    // microphone/camera/clipboard grant. Only the top-level app may request.
    if (details.isMainFrame === false ||
      !canUseNative(contents, url, permission)) return callback(false);
    // Require a visible, user-approved permission grant; no automatic camera,
    // microphone, screen, geolocation, clipboard read or guest permissions.
    void confirmNative("Allow " + permission + " for Cubics?", url.slice(0, 300))
      .then(allowed => {
        if (allowed) permissions.set(permissionKey(contents, permission), Date.now() + PERMISSION_TTL);
        callback(allowed);
      }).catch(() => callback(false));
  });
  ses.setPermissionCheckHandler((contents, permission, requestingOrigin, details = {}) => {
    if (guestSession &&
        (permission === "storage-access" || permission === "top-level-storage-access")) {
      return true;
    }
    if (details.isMainFrame === false ||
      !canUseNative(contents, requestingOrigin || "", permission)) return false;
    return (permissions.get(permissionKey(contents, permission)) || 0) > Date.now();
  });

  ses.setDisplayMediaRequestHandler(async (request, callback) => {
    // A malicious guest or iframe cannot request the host's screen.
    if (!mainWindow || !request.frame ||
      request.frame !== mainWindow.webContents.mainFrame ||
      !isAppOrigin(request.securityOrigin) || request.userGesture !== true) {
      callback(null);
      return;
    }
    try {
      const sources = (await desktopCapturer.getSources({ types: ["screen", "window"] })).slice(0, 12);
      if (!sources.length) return callback(null);
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: "question",
        title: "Choose what to share",
        message: "Share a screen or window with Cubics?",
        detail: "Screen content is private unless you explicitly start sharing it.",
        buttons: ["Cancel", ...sources.map(src => src.name.slice(0, 64))],
        defaultId: 0, cancelId: 0, noLink: true,
      });
      if (response < 1 || response > sources.length) return callback(null);
      callback({ video: sources[response - 1] });
    } catch {
      callback(null);
    }
  }, { useSystemPicker: false });

  ses.on("will-download", (event, item, sourceContents) => {
    // Downloads are a separate privilege, never auto-save arbitrary paths
    // provided by a guest website.
    const appDownload = !!(mainWindow && sourceContents === mainWindow.webContents &&
      isAppOrigin(sourceContents.getURL()));
    const guestDownload = !!(sourceContents && sourceContents.getType() === "webview" &&
      approvedGuestIds.has(sourceContents.id) &&
      sourceContents.hostWebContents === mainWindow?.webContents &&
      isIssuedGuestSession(sourceContents) &&
      safeGuestUrl(sourceContents.getURL(), isDev));
    if (!appDownload && !guestDownload) {
      event.preventDefault();
      return;
    }
    item.pause();
    if (!mainWindow || mainWindow.isDestroyed()) {
      item.cancel();
      return;
    }
    void dialog.showSaveDialog(mainWindow, {
      title: "Save download from Cubics?",
      defaultPath: item.getFilename().replace(/[\\/]/g, "_").slice(0, 120),
    }).then(({ canceled, filePath }) => {
      if (canceled || !filePath) item.cancel();
      else { item.setSavePath(filePath); item.resume(); }
    }).catch(() => item.cancel());
  });
}

/** Apply a native Chrome UA override through CDP on a guest webContents. This
 * updates HTTP client hints and navigator.userAgentData in every frame
 * (including cross-origin challenge iframes) without JavaScript getter
 * spoofing. */
const uaOverrideGuests = new WeakSet();
async function applyGuestUaOverride(guest) {
  try {
    const sessionUa = guest.session?.getUserAgent?.() ||
      session.defaultSession.getUserAgent();
    const userAgent = canonicalChromeUserAgent(sessionUa);
    const { full, major } = chromeVersionFrom(userAgent);
    const platform = chromeClientHintsPlatform();
    const platformVersion = typeof app.getSystemVersion === "function" ? app.getSystemVersion()
      : typeof process.getSystemVersion === "function" ? process.getSystemVersion() : "";
    const architecture = process.arch === "arm64" ? "arm" : "x86";
    const params = {
      userAgent,
      acceptLanguage: ACCEPT_LANGUAGE,
      platform,
      userAgentMetadata: {
        brands: [
          { brand: "Not:A-Brand", version: "8" },
          { brand: "Google Chrome", version: major },
          { brand: "Chromium", version: major },
        ],
        fullVersionList: [
          { brand: "Not:A-Brand", version: "8.0.0.0" },
          { brand: "Google Chrome", version: full },
          { brand: "Chromium", version: full },
        ],
        fullVersion: full,
        platform,
        platformVersion,
        architecture,
        model: "",
        mobile: false,
        bitness: "64",
        wow64: false,
      },
    };
    const sendOverride = (sessionId) =>
      guest.debugger.sendCommand("Emulation.setUserAgentOverride", params, sessionId);
    if (!guest.debugger.isAttached()) guest.debugger.attach("1.3");
    if (!uaOverrideGuests.has(guest)) {
      uaOverrideGuests.add(guest);
      // Cross-origin iframes (Cloudflare Turnstile) are separate OOPIF targets;
      // a page-level override does not reach them. Auto-attach and override each
      // child target as it appears.
      guest.debugger.on("message", (_event, method, messageParams, sessionId) => {
        if (method !== "Target.attachedToTarget") return;
        const childSession = messageParams?.sessionId;
        if (!childSession) return;
        void (async () => {
          try {
            await guest.debugger.sendCommand("Target.setAutoAttach", {
              autoAttach: true, waitForDebuggerOnStart: false, flatten: true,
            }, childSession);
          } catch { /* child already gone */ }
          try { await sendOverride(childSession); } catch { /* child already gone */ }
        })();
      });
    }
    try {
      await guest.debugger.sendCommand("Target.setAutoAttach", {
        autoAttach: true, waitForDebuggerOnStart: false, flatten: true,
      });
    } catch { /* already enabled or target not ready */ }
    await sendOverride(undefined);
  } catch { /* debugger unavailable: session UA + headers remain active */ }
}

app.on("session-created", (ses) => {
  if (ses !== session.defaultSession) setupSession(ses);
});

function createWindow(url) {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    title: "Cubics",
    backgroundColor: "#ffffff",
    autoHideMenuBar: true,
    fullscreenable: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      webviewTag: true,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false,
    },
  });

  // Tell the renderer when the platform itself leaves fullscreen so the
  // Maximize control can reset. (macOS simple fullscreen does not emit these.)
  const sendFullscreenState = (on) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("cubics:fullscreen-changed", on);
    }
  };
  mainWindow.on("enter-full-screen", () => sendFullscreenState(true));
  mainWindow.on("leave-full-screen", () => sendFullscreenState(false));

  // A remote widget must never choose a privileged preload, default browser
  // session, Node integration or a popup allowed by the webview tag.
  mainWindow.webContents.on("will-attach-webview", (event, preferences, params) => {
    if (!checkGuestAttach(params, isDev, issuedGuestPartitions)) {
      event.preventDefault();
      return;
    }
    // Re-assert session setup before the guest attaches so the very first
    // navigation already has the cleaned UA, Chrome client hints and preload.
    if (typeof params.partition === "string" && params.partition) {
      setupSession(session.fromPartition(params.partition));
    }
    delete preferences.preload;
    preferences.nodeIntegration = false;
    preferences.contextIsolation = true;
    preferences.sandbox = true;
    preferences.webSecurity = true;
    preferences.allowRunningInsecureContent = false;
    preferences.webviewTag = false;
    delete params.allowpopups;
    // Electron derives disablePopups before this event. Permit dispatch only
    // after validating the guest; guestPopups still decides every window.
    preferences.disablePopups = false;
  });
  mainWindow.webContents.on("did-attach-webview", (_event, guest) => {
    if (!isIssuedGuestSession(guest)) {
      guest.destroy();
      return;
    }
    approvedGuestIds.add(guest.id);
    // M10: canvas zoom must not become guest page zoom. Shared Home profiles
    // persist per-origin zoom, so a stray pinch/ctrl-wheel previously left
    // Home pages smaller than fresh streaming-tab profiles. Lock guests to
    // 100% and heal already-persisted values on every load.
    const resetGuestZoom = () => {
      try {
        if (!guest.isDestroyed() && Math.abs(guest.getZoomFactor() - 1) > 0.001) guest.setZoomFactor(1);
      } catch {}
    };
    guest.on("zoom-changed", (event) => { event.preventDefault(); resetGuestZoom(); });
    guest.on("context-menu", (_event, params) => {
      const host = guest.hostWebContents;
      if (!host || host.isDestroyed() || !params) return;
      const x = Number.isFinite(params.x) ? params.x : 0;
      const y = Number.isFinite(params.y) ? params.y : 0;
      try { host.send("cubics:guest-context-menu", { webContentsId: guest.id, x, y }); } catch {}
    });
    guest.on("did-finish-load", resetGuestZoom);
    guest.on("did-navigate", resetGuestZoom);
    guest.on("did-navigate-in-page", resetGuestZoom);
    void applyGuestUaOverride(guest);
    guest.on("did-start-navigation", () => { void applyGuestUaOverride(guest); });
    // A click inside a guest never reaches the host DOM; report the focused
    // guest so the renderer can raise that tab to the front. `input-event`
    // catches every mouse down, including when that guest was already focused
    // (where `focus` does not fire again, e.g. after raising another tab header).
    const reportGuestClick = () => {
      const host = guest.hostWebContents;
      if (host && !host.isDestroyed()) host.send("cubics:guest-focus", guest.id);
    };
    guest.on("focus", reportGuestClick);
    guest.on("input-event", (_event, inputEvent) => {
      if (inputEvent && inputEvent.type === "mouseDown") reportGuestClick();
    });
    const hostId = guest.hostWebContents?.id;
    const remember = () => {
      try {
        const url = guest.getURL();
        if (!safeGuestUrl(url, isDev) || url === "about:blank") return;
        const state = guestHistory.get(guest.id) || { hostId, entries: [] };
        state.entries = state.entries.filter(entry => entry.url !== url);
        state.entries.unshift({
          url,
          label: String(guest.getTitle() || "").slice(0, 200),
          at: Date.now(),
        });
        if (state.entries.length > 50) state.entries.length = 50;
        guestHistory.set(guest.id, state);
      } catch {}
    };
    guest.on("did-navigate", remember);
    guest.on("did-navigate-in-page", remember);
    guest.on("page-title-updated", remember);
    guest.once("destroyed", () => {
      approvedGuestIds.delete(guest.id);
      guestHistory.delete(guest.id);
    });
  });
  mainWindow.webContents.on("did-navigate", () => revokeFor(mainWindow.webContents));
  mainWindow.webContents.on("destroyed", () => revokeFor(mainWindow.webContents));

  // Clerk auth flows (OAuth popups / handshakes) must stay inside Electron so
  // the session cookie lands in the app. Popups starting at the app origin are
  // allowed as child windows; any other external link still opens in the
  // system browser.
  mainWindow.webContents.setWindowOpenHandler(({ url: target }) => {
    const decision = safeWindowTarget(target, appOrigin);
    if (decision === "app" || decision === "auth") return {
      action: "allow",
      overrideBrowserWindowOptions: {
        webPreferences: {
          sandbox: true, nodeIntegration: false, contextIsolation: true,
          webviewTag: false, webSecurity: true, allowRunningInsecureContent: false,
        },
      },
    };
    if (decision === "external") void openExternalWithConsent(target).catch(() => {});
    return { action: "deny" };
  });

  const stopUnsafeNavigation = (event, target) => {
    if (isAppOrigin(target) || isAuthTarget(target)) return;
    event.preventDefault();
    if (safeExternalUrl(target, { development: isDev })) {
      void openExternalWithConsent(target).catch(() => {});
    }
  };
  mainWindow.webContents.on("will-navigate", stopUnsafeNavigation);
  mainWindow.webContents.on("will-redirect", stopUnsafeNavigation);

  // Clerk's Google connection can complete silently against an existing Google
  // session; force Google's account chooser on the OAuth authorize URL. The
  // Clerk client cannot request this (oidcPrompt is ignored for oauth_google).
  const forceGoogleAccountChooser = (event, target) => {
    const forced = googleAccountChooserUrl(target);
    if (!forced) return;
    event.preventDefault();
    void mainWindow.loadURL(forced);
  };
  mainWindow.webContents.on("will-navigate", forceGoogleAccountChooser);
  mainWindow.webContents.on("will-redirect", forceGoogleAccountChooser);

  // Child OAuth/Clerk windows must not turn into open browsing surfaces.
  mainWindow.webContents.on("did-create-window", (childWindow) => {
    childWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    childWindow.webContents.on("will-navigate", (event, target) => {
      if (!isAuthTarget(target) && !isAppOrigin(target)) event.preventDefault();
    });
    childWindow.webContents.on("will-redirect", (event, target) => {
      if (!isAuthTarget(target) && !isAppOrigin(target)) event.preventDefault();
    });
  });

  mainWindow.loadURL(url);

  mainWindow.on("closed", () => {
    mainWindow = null;
    guestHistory.clear();
  });
}

// Native child windows preserve window.opener, POST bodies and the tab's
// session. Login windows never launch an external browser or copy cookies.
const guestPopups = createGuestPopupManager({
  BrowserWindow,
  development: isDev,
  parentWindow: () => mainWindow,
  isAllowedRoot: contents => approvedGuestIds.has(contents.id) &&
    isIssuedGuestSession(contents),
  openCanvasTab: (contents, url) => {
    const host = contents.hostWebContents;
    const safe = safeExternalUrl(url, { development: isDev });
    if (!safe || !host || !mainWindow || host !== mainWindow.webContents) return;
    void confirmNative("Open website as a new Cubics tab?", safe.slice(0, 300))
      .then(ok => {
        if (ok && !host.isDestroyed() && approvedGuestIds.has(contents.id) &&
            isIssuedGuestSession(contents)) host.send("cubics:open-url", safe);
      }).catch(() => {});
  },
});
app.on("web-contents-created", (_event, contents) => {
  if (contents.getType() !== "webview") return;
  guestPopups.install(contents);
  contents.on("destroyed", () => revokeFor(contents));
});

ipcMain.handle("cubics:notify-browser-auth-change", (event, previousUserId, nextUserId) => {
  if (!isTrustedRenderer(event, mainWindow, appOrigin)) throw new Error("Forbidden native caller");
  if (typeof previousUserId !== "string" || !/^[a-zA-Z0-9_-]{3,128}$/.test(previousUserId) ||
      (nextUserId !== null && (typeof nextUserId !== "string" ||
       !/^[a-zA-Z0-9_-]{3,128}$/.test(nextUserId)))) {
    throw new Error("Invalid account transition");
  }
  // Idempotent and fail-safe: a stale notification for account A must never
  // revoke a freshly verified account B.
  if (verifiedAccountId !== previousUserId || nextUserId === previousUserId) {
    return { revoked: false };
  }
  revokeBrowserAccount();
  return { revoked: true };
});

ipcMain.handle("cubics:get-browser-partition", (event, kind, widgetId, expectedUserId) => {
  if (!isTrustedRenderer(event, mainWindow, appOrigin)) throw new Error("Forbidden native caller");
  const issue = async () => {
    const verifiedId = expectedUserId === LOCAL_GUEST_ID
      ? LOCAL_GUEST_ID : await verifyBrowserAccount(expectedUserId);
    const partition = partitionForVerifiedAccount(verifiedId, kind, widgetId);
    issuedGuestPartitions.add(partition);
    // Configure UA, client hints, permissions and the guest preload BEFORE the
    // webview can issue its first request (session-created alone can race it).
    setupSession(session.fromPartition(partition));
    return partition;
  };
  return serializeBrowserTask(issue);
});

ipcMain.handle("cubics:close-browser-session", (event, tabId, expectedUserId) => {
  if (!isTrustedRenderer(event, mainWindow, appOrigin)) throw new Error("Forbidden native caller");
  return serializeBrowserTask(async () => {
    if (typeof tabId !== "string" || tabId.length > 128 ||
        typeof expectedUserId !== "string" || expectedUserId.length > 128) {
      throw new Error("Invalid browser session close request");
    }
    const userId = expectedUserId === LOCAL_GUEST_ID
      ? LOCAL_GUEST_ID : await verifyBrowserAccount(expectedUserId);
    const session = browserSessions.get(tabId);
    if (!session) return { closed: false };
    if (session.ownerId !== userId) throw new Error("Browser session belongs to another account");
    const destroyed = browserSessions.destroy(tabId, session.generation);
    scheduleBrowserSessionCheckpoint();
    for (const [id, binding] of [...guestSessionBindings]) {
      if (binding.tabId !== tabId) continue;
      guestSessionBindings.delete(id);
      const guest = webContents.fromId(id);
      if (guest && !guest.isDestroyed()) guest.destroy();
    }
    return { closed: destroyed.ok };
  });
});

ipcMain.handle("cubics:register-browser-session", (event, kind, widgetId, roomId, expectedUserId, webContentsId) => {
  if (!isTrustedRenderer(event, mainWindow, appOrigin)) throw new Error("Forbidden native caller");
  return serializeBrowserTask(async () => {
    if (!["personal", "tab", "shared"].includes(kind) ||
        typeof widgetId !== "string" || widgetId.length > 128 ||
        typeof roomId !== "string" || roomId.length > 128 ||
        typeof expectedUserId !== "string" || expectedUserId.length > 128 ||
        !Number.isSafeInteger(webContentsId) || webContentsId <= 0) {
      throw new Error("Invalid browser session registration");
    }
    const userId = expectedUserId === LOCAL_GUEST_ID
      ? LOCAL_GUEST_ID : await verifyBrowserAccount(expectedUserId);
    const partition = partitionForVerifiedAccount(userId, kind, kind === "personal" ? null : widgetId);
    if (!issuedGuestPartitions.has(partition)) throw new Error("Browser session partition not issued");
    const guest = webContents.fromId(webContentsId);
    if (!guest || guest.isDestroyed() || guest.getType() !== "webview" ||
        !approvedGuestIds.has(guest.id) || !isIssuedGuestSession(guest) ||
        guest.session !== session.fromPartition(partition) ||
        guest.hostWebContents !== event.sender) {
      throw new Error("Browser session guest does not belong to this renderer");
    }
    // Keep only safe, bounded metadata in main; native handles never cross IPC.
    const profile = verifiedBrowserProfile(userId, kind, widgetId);
    let existing = browserSessions.get(widgetId);
    if (existing && existing.ownerId !== userId) throw new Error("Browser session belongs to another account");
    if (existing && existing.roomId !== roomId) throw new Error("Browser session belongs to another workspace");
    if (existing && existing.webContentsId && existing.webContentsId !== webContentsId) {
      const previousGuestId = existing.webContentsId;
      const detached = browserSessions.detach(widgetId, {
        generation: existing.generation, webContentsId: previousGuestId,
      });
      if (detached.ok) {
        existing = detached.session;
        guestSessionBindings.delete(previousGuestId);
      }
    }
    let session = existing;
    if (!session || session.state === "closed") {
      const created = browserSessions.create({
        tabId: widgetId, roomId, ownerId: userId, profileId: profile.profileId,
        kind, url: guest.getURL(),
      });
      if (!created.ok) throw new Error("Could not create browser session: " + created.error);
      session = created.session;
    }
    let attached = browserSessions.attach(widgetId, { generation: session.generation, webContentsId });
    if (!attached.ok && attached.error === "already-attached") {
      const fresh = browserSessions.get(widgetId);
      attached = { ok: true, session: fresh };
    }
    if (!attached.ok) throw new Error("Could not attach browser session: " + attached.error);
    const active = browserSessions.markActive(widgetId, attached.session.generation);
    const final = active.ok ? active.session : attached.session;
    if (guestSessionBindings.get(webContentsId)?.generation !== final.generation) {
      bindBrowserSessionGuest(guest, widgetId, final.generation, webContentsId);
    }
    return { tabId: widgetId, generation: final.generation, state: final.state, url: final.url };
  });
});

ipcMain.handle("cubics:personal-vault-status", (event, expectedUserId) => {
  if (!isTrustedRenderer(event, mainWindow, appOrigin)) throw new Error("Forbidden native caller");
  return serializeBrowserTask(async () => {
    if (expectedUserId !== LOCAL_GUEST_ID) await verifyBrowserAccount(expectedUserId);
    return { available: await protectedVaultAvailable(safeStorage) };
  });
});

ipcMain.handle("cubics:personal-vault-read", (event, roomId, widgetId, expectedUserId) => {
  if (!isTrustedRenderer(event, mainWindow, appOrigin)) throw new Error("Forbidden native caller");
  return serializeBrowserTask(async () => {
    const { scope, legacyUrl } = await authorizedPersonalScope(roomId, widgetId, expectedUserId);
    const vault = devicePersonalVault();
    let url = await vault.read(scope);
    let imported = false;
    if (!url && legacyUrl !== "about:blank") {
      const safe = safeExternalUrl(legacyUrl, { development: isDev });
      if (!safe) throw new Error("Legacy Personal URL cannot be imported securely");
      await vault.write(scope, safe);
      url = await vault.read(scope);
      imported = true;
    }
    // This is an import/checkpoint, never an implicit cloud deletion.
    return { url: url || "about:blank", imported };
  });
});

ipcMain.handle("cubics:personal-vault-write", (event, roomId, widgetId, expectedUserId, url) => {
  if (!isTrustedRenderer(event, mainWindow, appOrigin)) throw new Error("Forbidden native caller");
  return serializeBrowserTask(async () => {
    const safe = safeExternalUrl(url, { development: isDev });
    if (!safe) throw new Error("Invalid Personal navigation URL");
    const { scope } = await authorizedPersonalScope(roomId, widgetId, expectedUserId);
    await devicePersonalVault().write(scope, safe);
    verifiedBackupProofs.delete(recoveryProofKey(scope));
    return { saved: true };
  });
});

ipcMain.handle("cubics:personal-vault-export-recovery", (event, roomId, widgetId, expectedUserId, passphrase) => {
  if (!isTrustedRenderer(event, mainWindow, appOrigin)) throw new Error("Forbidden native caller");
  return serializeBrowserTask(async () => {
    if (!mainWindow || mainWindow.isDestroyed()) throw new Error("Window unavailable");
    const { scope } = await authorizedPersonalScope(roomId, widgetId, expectedUserId);
    const url = await devicePersonalVault().read(scope);
    if (!url || url === "about:blank") throw new Error("No saved destination to back up");
    // Derive the slow scrypt key exclusively inside Electron main. No cloud
    // request ever receives the recovery passphrase or recovery file.
    const bundle = await createRecoveryBundle(scope, url, passphrase);
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: "Save encrypted Personal destination backup",
      defaultPath: "cubics-personal-" + scopeDigest(scope).slice(0, 12) + ".cubics-recovery",
      filters: [{ name: "Encrypted Cubics recovery", extensions: ["cubics-recovery"] }],
    });
    if (canceled || !filePath) return { exported: false };
    const check = await authorizedPersonalScope(roomId, widgetId, expectedUserId);
    if (check.scope.userId !== scope.userId ||
        await devicePersonalVault().read(scope) !== url)
      throw new Error("Personal destination changed during backup");
    await fs.promises.writeFile(filePath, bundle, { flag: "wx", mode: 0o600 });
    const stored = await readSafeRecoveryFile(filePath);
    if (await openRecoveryBundle(scope, stored, passphrase) !== url)
      throw new Error("Encrypted recovery backup verification failed");
    verifiedBackupProofs.set(recoveryProofKey(scope), localUrlFingerprint(url));
    return { exported: true };
  });
});

ipcMain.handle("cubics:personal-vault-import-recovery", (event, roomId, widgetId, expectedUserId, passphrase) => {
  if (!isTrustedRenderer(event, mainWindow, appOrigin)) throw new Error("Forbidden native caller");
  return serializeBrowserTask(async () => {
    if (!mainWindow || mainWindow.isDestroyed()) throw new Error("Window unavailable");
    const { scope } = await authorizedPersonalScope(roomId, widgetId, expectedUserId);
    const selected = await dialog.showOpenDialog(mainWindow, {
      title: "Restore encrypted Personal destination",
      properties: ["openFile"],
      filters: [{ name: "Encrypted Cubics recovery", extensions: ["cubics-recovery"] }],
    });
    if (selected.canceled || selected.filePaths.length !== 1) return { restored: false };
    const backup = await readSafeRecoveryFile(selected.filePaths[0]);
    const url = await openRecoveryBundle(scope, backup, passphrase);
    if (!await confirmNative("Restore Personal destination?",
      "This replaces this tab's saved destination on this device only. Website cookies and cloud records are unchanged.")) {
      return { restored: false };
    }
    const check = await authorizedPersonalScope(roomId, widgetId, expectedUserId);
    if (check.scope.userId !== scope.userId) throw new Error("Personal account changed");
    await devicePersonalVault().write(scope, url);
    verifiedBackupProofs.delete(recoveryProofKey(scope));
    return { restored: true };
  });
});

ipcMain.handle("cubics:personal-vault-forget", (event, roomId, widgetId, expectedUserId) => {
  if (!isTrustedRenderer(event, mainWindow, appOrigin)) throw new Error("Forbidden native caller");
  return serializeBrowserTask(async () => {
    const { scope } = await authorizedPersonalScope(roomId, widgetId, expectedUserId);
    if (!await confirmNative("Forget saved Personal destination?",
      "Replace this tab's encrypted local destination with a blank record? " +
      "Cookies and the historical cloud copy (if any) are not deleted. " +
      "Export an encrypted recovery backup first if you may need this URL.")) {
      return { forgotten: false };
    }
    const verified = await authorizedPersonalScope(roomId, widgetId, expectedUserId);
    if (verified.scope.userId !== scope.userId) throw new Error("Personal account changed");
    // Encrypted blank tombstone prevents automatic reimport from old cloud
    // records when this tab is opened later. Not forensic SSD erasure.
    await devicePersonalVault().write(scope, "about:blank");
    verifiedBackupProofs.delete(recoveryProofKey(scope));
    return { forgotten: true };
  });
});

ipcMain.handle("cubics:personal-vault-cloud-status", (event, roomId, widgetId, expectedUserId) => {
  if (!isTrustedRenderer(event, mainWindow, appOrigin)) throw new Error("Forbidden native caller");
  return serializeBrowserTask(async () => {
    const { scope, legacyUrl, cloudCleanupEnabled } =
      await authorizedPersonalScope(roomId, widgetId, expectedUserId);
    const local = await devicePersonalVault().read(scope);
    const localVerified = !!local && local !== "about:blank";
    return {
      cloudCleanupEnabled,
      cloudCopyPresent: legacyUrl !== "about:blank" && legacyUrl !== "",
      localVerified,
      backupVerifiedThisSession: localVerified &&
        verifiedBackupProofs.get(recoveryProofKey(scope)) === localUrlFingerprint(local),
    };
  });
});

ipcMain.handle("cubics:personal-vault-scrub-cloud", (event, roomId, widgetId, expectedUserId) => {
  if (!isTrustedRenderer(event, mainWindow, appOrigin)) throw new Error("Forbidden native caller");
  return serializeBrowserTask(async () => {
    const { scope, legacyUrl, cloudCleanupEnabled } =
      await authorizedPersonalScope(roomId, widgetId, expectedUserId);
    if (!cloudCleanupEnabled) throw new Error("Cloud cleanup requires approved server feature flag");
    if (legacyUrl === "about:blank") return { scrubbed: false, alreadyClean: true };
    const vault = devicePersonalVault();
    const local = await vault.read(scope);
    if (!local || local === "about:blank" ||
        verifiedBackupProofs.get(recoveryProofKey(scope)) !== localUrlFingerprint(local)) {
      throw new Error("Export and verify an encrypted recovery backup before cloud cleanup");
    }
    if (!await confirmNative("Remove this Personal URL from the cloud?",
      "The original destination will be replaced with a Private tab placeholder in PostgreSQL. " +
      "Other devices cannot restore it from Cubics cloud. Keep your encrypted recovery backup and passphrase. " +
      "Database backups may retain the historical URL until they expire.")) {
      return { scrubbed: false, alreadyClean: false };
    }
    const fresh = await authorizedPersonalScope(roomId, widgetId, expectedUserId);
    if (fresh.scope.userId !== scope.userId || !fresh.cloudCleanupEnabled ||
        await vault.read(scope) !== local ||
        verifiedBackupProofs.get(recoveryProofKey(scope)) !== localUrlFingerprint(local)) {
      throw new Error("Personal recovery conditions changed before cloud cleanup");
    }
    // Hash only the historical cloud URL; the local current URL may be newer.
    const urlFingerprint = localUrlFingerprint(fresh.legacyUrl);
    const endpoint = new URL("/api/spaces/" + encodeURIComponent(roomId) +
      "/widgets/" + encodeURIComponent(widgetId) + "/personal-vault", appOrigin);
    const response = await session.defaultSession.fetch(endpoint.href, {
      method: "POST", credentials: "include", redirect: "error", cache: "no-store",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ confirmation: "REMOVE_LEGACY_PERSONAL_URL", urlFingerprint }),
    });
    if (!response.ok || response.redirected ||
        (response.url && new URL(response.url).origin !== new URL(appOrigin).origin)) {
      throw new Error("Cloud cleanup failed or URL changed; original record may still exist");
    }
    const result = await response.json();
    if (result?.scrubbed !== true) throw new Error("Cloud cleanup not confirmed");
    verifiedBackupProofs.delete(recoveryProofKey(scope));
    return { scrubbed: true, alreadyClean: false };
  });
});

ipcMain.handle("cubics:get-browser-profile-info", (event, kind, widgetId, expectedUserId) => {
  if (!isTrustedRenderer(event, mainWindow, appOrigin)) throw new Error("Forbidden native caller");
  return serializeBrowserTask(async () => {
    const userId = expectedUserId === LOCAL_GUEST_ID
      ? LOCAL_GUEST_ID : await verifyBrowserAccount(expectedUserId);
    const partition = partitionForVerifiedAccount(userId, kind, widgetId);
    if (!issuedGuestPartitions.has(partition)) throw new Error("Browser profile not authorized");
    return verifiedBrowserProfile(userId, kind, widgetId);
  });
});

ipcMain.handle("cubics:export-browser-profile-info", (event, kind, widgetId, expectedUserId) => {
  if (!isTrustedRenderer(event, mainWindow, appOrigin)) throw new Error("Forbidden native caller");
  return serializeBrowserTask(async () => {
    const userId = expectedUserId === LOCAL_GUEST_ID
      ? LOCAL_GUEST_ID : await verifyBrowserAccount(expectedUserId);
    const partition = partitionForVerifiedAccount(userId, kind, widgetId);
    if (!issuedGuestPartitions.has(partition)) throw new Error("Browser profile not authorized");
    const record = verifiedBrowserProfile(userId, kind, widgetId);
    if (!mainWindow || mainWindow.isDestroyed()) throw new Error("Window unavailable");
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: "Export profile information (no browsing data)",
      defaultPath: "cubics-browser-profile-" + record.profileId.slice(4, 16) + ".json",
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (canceled || !filePath) return { exported: false };
    // The dialog can outlive an auth session. Check again before writing.
    if ((expectedUserId !== LOCAL_GUEST_ID && await verifyBrowserAccount(expectedUserId) !== userId) ||
        !issuedGuestPartitions.has(partition)) throw new Error("Browser profile changed during export");
    // No cookie, cache, site history, full partition, login or user identifier
    // is serialized. Avoid overwriting an existing user file without consent.
    const data = { ...record, exportedAt: new Date().toISOString(),
      note: "Profile information only. No browser data or credentials are included." };
    await fs.promises.writeFile(filePath, JSON.stringify(data, null, 2) + "\n", {
      encoding: "utf8", flag: "wx", mode: 0o600,
    });
    return { exported: true };
  });
});

ipcMain.handle("cubics:clear-browser-data", (event, kind, widgetId, expectedUserId) => {
  if (!isTrustedRenderer(event, mainWindow, appOrigin)) throw new Error("Forbidden native caller");
  const clear = async () => {
    // Never clear a renderer-selected session: verify the authenticated Clerk
    // account, derive its partition in main, and require a previously issued
    // local capability.
    const userId = expectedUserId === LOCAL_GUEST_ID
      ? LOCAL_GUEST_ID : await verifyBrowserAccount(expectedUserId);
    const partition = partitionForVerifiedAccount(userId, kind, widgetId);
    if (!issuedGuestPartitions.has(partition)) throw new Error("Browser profile not authorized");
    const detail = kind === "personal" ? "All Personal tabs for this Cubics account on this device" :
      kind === "shared" ? "Only this temporary Shared browser profile" :
      "Only this Live browser profile";
    if (!await confirmNative("Clear local browsing data?", detail +
      " will lose website logins, cookies and local browser storage. This cannot be undone.")) {
      return { cleared: false };
    }
    // Confirm again after user interaction; an account may have changed
    // while the native confirmation dialog was on screen.
    if ((expectedUserId !== LOCAL_GUEST_ID && await verifyBrowserAccount(expectedUserId) !== userId) ||
        !issuedGuestPartitions.has(partition)) {
      throw new Error("Browser account changed before data clear");
    }
    const target = session.fromPartition(partition);
    for (const id of [...approvedGuestIds]) {
      const guest = webContents.fromId(id);
      if (guest && !guest.isDestroyed() && guest.session === target) {
        approvedGuestIds.delete(id);
        guest.destroy();
      }
    }
    // Electron 45 clearData includes cookies, cache, IndexedDB, localStorage,
    // service workers and other Chromium browsing data; it cannot affect
    // defaultSession or any other account's partition.
    await target.clearData();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("cubics:browser-data-cleared", {
        userId, kind, widgetId: kind === "personal" ? null : widgetId,
      });
    }
    return { cleared: true };
  };
  return serializeBrowserTask(clear);
});

// BYOK model providers (ADR-0024). Credentials live only in the main process,
// encrypted with safeStorage and scoped to the verified signed-in account.
// The renderer receives connections, models and completions, never keys/headers.
ipcMain.handle("cubics:ai-providers", async (event, expectedUserId) => {
  if (!isTrustedRenderer(event, mainWindow, appOrigin)) throw new Error("Forbidden native caller");
  const userId = await verifyAiAccount(expectedUserId);
  return { available: getAiKeyStore(userId).available(), providers: providerCatalog() };
});

ipcMain.handle("cubics:ai-list", async (event, expectedUserId) => {
  if (!isTrustedRenderer(event, mainWindow, appOrigin)) throw new Error("Forbidden native caller");
  const userId = await verifyAiAccount(expectedUserId);
  const store = getAiKeyStore(userId);
  return { available: store.available(), connections: store.list() };
});

function draftCredentials(draft) {
  return { apiKey: draft.apiKey || "", headers: draft.headers || {} };
}

async function validateDraft(draft) {
  const connection = {
    ...draft,
    baseUrl: draft.baseUrl,
    wireApi: draft.wireApi,
    authMode: draft.authMode,
    discoveredModels: draft.discoveredModels || [],
    selectedModels: draft.selectedModels || [],
  };
  return testConnection(connection, draftCredentials(draft));
}

ipcMain.handle("cubics:ai-add", async (event, payload, expectedUserId) => {
  if (!isTrustedRenderer(event, mainWindow, appOrigin)) throw new Error("Forbidden native caller");
  const userId = await verifyAiAccount(expectedUserId);
  const store = getAiKeyStore(userId);
  const draft = await store.build(payload, { requireKey: true });
  const status = await validateDraft(draft);
  if (status.status === "auth_failed") throw new Error(status.detail || "The provider rejected this API key");
  if (status.status === "unreachable") throw new Error(status.detail || "The provider is unreachable");
  const { connection } = await store.add(payload);
  let updated = connection;
  if (status.status === "connected" && status.models.length > 0) {
    updated = store.setDiscovered(connection.id, status.models) || connection;
  } else if (payload?.type === "azure-openai" && payload?.azureDeployment) {
    updated = store.setDiscovered(connection.id, [payload.azureDeployment]) || connection;
  }
  // Discovered models are never activated automatically.
  return { connection: updated, status: status.status, models: status.models };
});

ipcMain.handle("cubics:ai-update", async (event, id, payload, expectedUserId) => {
  if (!isTrustedRenderer(event, mainWindow, appOrigin)) throw new Error("Forbidden native caller");
  const userId = await verifyAiAccount(expectedUserId);
  const store = getAiKeyStore(userId);
  if (typeof id !== "string") throw new Error("Invalid provider");
  const existing = store.get(id);
  if (!existing) throw new Error("Provider not found");
  const draft = await store.build({
    ...payload, id, createdAt: existing.createdAt, apiKey: "",
  }, { requireKey: false });
  const existingCredentials = store.credentials(id);
  const credentials = {
    apiKey: typeof payload?.apiKey === "string" && payload.apiKey.trim()
      ? payload.apiKey.trim() : (existingCredentials?.apiKey || ""),
    headers: payload?.headers !== undefined ? draft.headers : (existingCredentials?.headers || {}),
  };
  const status = await testConnection(draft, credentials);
  if (status.status === "auth_failed") throw new Error(status.detail || "The provider rejected this API key");
  if (status.status === "unreachable") throw new Error(status.detail || "The provider is unreachable");
  const { connection } = await store.update(id, payload);
  let updated = connection;
  if (status.status === "connected" && status.models.length > 0) {
    updated = store.setDiscovered(connection.id, status.models) || connection;
  }
  return { connection: updated, status: status.status, models: status.models };
});

ipcMain.handle("cubics:ai-remove", async (event, id, expectedUserId) => {
  if (!isTrustedRenderer(event, mainWindow, appOrigin)) throw new Error("Forbidden native caller");
  const userId = await verifyAiAccount(expectedUserId);
  return { removed: getAiKeyStore(userId).remove(id) };
});

ipcMain.handle("cubics:ai-test", async (event, id, expectedUserId) => {
  if (!isTrustedRenderer(event, mainWindow, appOrigin)) throw new Error("Forbidden native caller");
  const userId = await verifyAiAccount(expectedUserId);
  const store = getAiKeyStore(userId);
  const credentials = store.credentials(id);
  if (!credentials) throw new Error("Provider not found");
  const status = await testConnection(credentials.connection, credentials);
  if (status.status === "connected" && status.models.length > 0) {
    const updated = store.setDiscovered(id, status.models);
    return { ...status, connection: updated };
  }
  return status;
});

ipcMain.handle("cubics:ai-set-selection", async (event, id, selected, expectedUserId) => {
  if (!isTrustedRenderer(event, mainWindow, appOrigin)) throw new Error("Forbidden native caller");
  const userId = await verifyAiAccount(expectedUserId);
  if (typeof id !== "string" || !Array.isArray(selected)) throw new Error("Invalid model selection");
  return getAiKeyStore(userId).setSelection(id, selected);
});

ipcMain.handle("cubics:ai-add-manual-model", async (event, id, payload, expectedUserId) => {
  if (!isTrustedRenderer(event, mainWindow, appOrigin)) throw new Error("Forbidden native caller");
  const userId = await verifyAiAccount(expectedUserId);
  if (typeof id !== "string" || !payload || typeof payload !== "object") {
    throw new Error("Invalid model");
  }
  return getAiKeyStore(userId).addManual(id, payload.modelId, payload.name);
});

ipcMain.handle("cubics:ai-remove-selected-model", async (event, id, modelId, expectedUserId) => {
  if (!isTrustedRenderer(event, mainWindow, appOrigin)) throw new Error("Forbidden native caller");
  const userId = await verifyAiAccount(expectedUserId);
  if (typeof id !== "string" || typeof modelId !== "string") throw new Error("Invalid model");
  return getAiKeyStore(userId).removeSelected(id, modelId);
});

ipcMain.handle("cubics:ai-models", async (event, id, expectedUserId) => {
  if (!isTrustedRenderer(event, mainWindow, appOrigin)) throw new Error("Forbidden native caller");
  const userId = await verifyAiAccount(expectedUserId);
  const store = getAiKeyStore(userId);
  const credentials = store.credentials(id);
  if (!credentials) throw new Error("Provider not found");
  const models = await discoverModels(credentials.connection, credentials);
  const connection = store.setDiscovered(id, models);
  return { models, connection };
});

function chatTarget(payload) {
  const connectionId = typeof payload?.connectionId === "string"
    ? payload.connectionId : typeof payload?.id === "string" ? payload.id : "";
  const model = typeof payload?.model === "string" ? payload.model : "";
  return { connectionId, model };
}

ipcMain.handle("cubics:ai-chat", async (event, payload) => {
  if (!isTrustedRenderer(event, mainWindow, appOrigin)) throw new Error("Forbidden native caller");
  let userId;
  try { userId = await verifyAiAccount(payload?.expectedUserId); } catch {
    return { ok: false, error: "Sign in to use AI with this account" };
  }
  const store = getAiKeyStore(userId);
  const { connectionId, model } = chatTarget(payload);
  const credentials = store.credentials(connectionId);
  if (!credentials) return { ok: false, error: "Provider not found" };
  try {
    const image = parseImageInput(payload?.image);
    const content = await chatOnce(credentials.connection, credentials, model, payload?.messages, { image });
    return { ok: true, content };
  } catch (error) {
    const message = typeof error?.message === "string" ? error.message.slice(0, 200) : "AI request failed";
    return { ok: false, error: message };
  }
});

const activeAiStreams = new Map();

ipcMain.handle("cubics:ai-stream", async (event, payload) => {
  if (!isTrustedRenderer(event, mainWindow, appOrigin)) throw new Error("Forbidden native caller");
  let userId;
  try { userId = await verifyAiAccount(payload?.expectedUserId); } catch {
    return { ok: false, error: "Sign in to use AI with this account" };
  }
  const store = getAiKeyStore(userId);
  const { connectionId, model } = chatTarget(payload);
  const credentials = store.credentials(connectionId);
  if (!credentials) return { ok: false, error: "Provider not found" };
  const requestId = typeof payload?.requestId === "string" ? payload.requestId.slice(0, 80) : "";
  const controller = new AbortController();
  if (requestId) activeAiStreams.set(requestId, controller);
  const onDestroyed = () => controller.abort();
  event.sender.once("destroyed", onDestroyed);
  try {
    const image = parseImageInput(payload?.image);
    const content = await streamChat(credentials.connection, credentials, model, payload?.messages, {
      image,
      signal: controller.signal,
      onDelta: (text) => {
        if (!requestId || event.sender.isDestroyed()) return;
        try { event.sender.send("cubics:ai-stream", { requestId, type: "delta", text }); }
        catch { /* window closed mid-stream */ }
      },
    });
    return { ok: true, content };
  } catch (error) {
    const message = typeof error?.message === "string" ? error.message.slice(0, 200) : "AI request failed";
    return { ok: false, error: message };
  } finally {
    if (requestId && activeAiStreams.get(requestId) === controller) activeAiStreams.delete(requestId);
    try { event.sender.removeListener("destroyed", onDestroyed); } catch { /* ignore */ }
  }
});

ipcMain.handle("cubics:ai-cancel", (event, requestId) => {
  if (!isTrustedRenderer(event, mainWindow, appOrigin)) throw new Error("Forbidden native caller");
  if (typeof requestId !== "string" || !requestId) return { cancelled: false };
  const controller = activeAiStreams.get(requestId);
  if (!controller) return { cancelled: false };
  controller.abort();
  return { cancelled: true };
});

ipcMain.handle("cubics:set-fullscreen", (event, on) => {
  if (!isTrustedRenderer(event, mainWindow, appOrigin)) throw new Error("Forbidden native caller");
  if (typeof on !== "boolean") throw new Error("Invalid fullscreen state");
  if (!mainWindow || mainWindow.isDestroyed()) return { fullscreen: false };
  // Presentation only: one tab gets the whole display. No data, cookies, guests
  // or account state are touched, and guest webviews cannot reach this channel.
  // Use the standard native fullscreen transition only: on notched Macs it keeps
  // the window content inside the safe area (so the tab header is never hidden
  // behind the camera/menu bar), and never runs alongside an HTML-fullscreen
  // fallback, which crashed the window when both transitions raced.
  try {
    mainWindow.setFullScreen(on);
  } catch (error) {
    console.warn("[cubics] fullscreen transition failed:", error?.message || error);
    return { fullscreen: false };
  }
  return { fullscreen: on };
});

ipcMain.handle("cubics:suggest", async (event, query) => {
  if (!isTrustedRenderer(event, mainWindow, appOrigin)) throw new Error("Forbidden native caller");
  const hostId = event.sender.id;
  const openTabs = [];
  for (const contents of webContents.getAllWebContents()) {
    if (contents.getType() !== "webview" || !approvedGuestIds.has(contents.id)) continue;
    if (contents.hostWebContents?.id !== hostId) continue;
    try {
      const url = contents.getURL();
      if (!safeGuestUrl(url, isDev) || url === "about:blank") continue;
      openTabs.push({ url, label: String(contents.getTitle() || "").slice(0, 200) });
      if (openTabs.length >= 20) break;
    } catch {}
  }
  const history = [];
  for (const state of guestHistory.values()) {
    if (state.hostId !== hostId) continue;
    history.push(...state.entries);
  }
  history.sort((a, b) => b.at - a.at);
  if (history.length > 120) history.length = 120;
  return { items: await searchSuggestions.suggest({ query, openTabs, history }) };
});

ipcMain.handle("cubics:get-screenshots-sources", async (event) => {
  if (!isTrustedRenderer(event, mainWindow, appOrigin)) throw new Error("Forbidden native caller");
  if (!await confirmNative("Show screen/window thumbnails to Cubics?")) {
    throw new Error("Screen source permission denied");
  }
  const sources = (await desktopCapturer.getSources({
    types: ["screen", "window"],
    thumbnailSize: { width: 240, height: 135 },
    fetchWindowIcons: false,
  })).slice(0, 20);
  return sources.map(source => ({
    id: source.id,
    name: source.name.slice(0, 120),
    thumbnail: source.thumbnail.toDataURL(),
  }));
});

ipcMain.handle("cubics:tab-media-source-id", async (event, webContentsId) => {
  if (!isTrustedRenderer(event, mainWindow, appOrigin)) throw new Error("Forbidden native caller");
  if (typeof webContentsId !== "number" || !Number.isSafeInteger(webContentsId) || webContentsId <= 0) {
    throw new Error("Invalid guest webContents ID");
  }
  const guest = webContents.fromId(webContentsId);
  if (!guest || !approvedGuestIds.has(webContentsId) ||
      guest.getType() !== "webview" ||
      guest.hostWebContents !== event.sender ||
      !isIssuedGuestSession(guest) ||
      !safeGuestUrl(guest.getURL(), isDev)) {
    throw new Error("Guest is not owned by this Cubics window");
  }
  if (!await confirmNative("Allow Cubics to capture this browser tab?")) {
    throw new Error("Tab capture permission denied");
  }
  return guest.getMediaSourceId(event.sender);
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    try {
      appOrigin = getAppOrigin();
      setupSession();
      restoreBrowserSessionCheckpoint();
      // Development uses a local Next server. Distribution uses a remote
      // HTTPS site and never starts a privileged local server.
      if (isDev) {
        await waitForServer(appOrigin);
        // Warm the server redirect and canvas route while the window boots.
        // Next dev compiles routes on first request, so this overlaps that work
        // with window creation instead of adding it to the visible load.
        void session.defaultSession.fetch(appOrigin + "/", {
          credentials: "include", cache: "no-store",
        }).catch(() => {});
      }
      createWindow(appOrigin);
    } catch (error) {
      console.error("[cubics] Secure startup failed:", error.message);
      app.quit();
      return;
    }

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0 && appOrigin) createWindow(appOrigin);
    });
  });

  app.on("before-quit", () => {
    if (sessionCheckpointTimer) clearTimeout(sessionCheckpointTimer);
    sessionCheckpointTimer = null;
    saveBrowserSessionCheckpoint();
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

}
