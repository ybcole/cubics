"use strict";
const { contextBridge, ipcRenderer } = require("electron");

let activeStreamRequestId = null;
function validAiUser(value) {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{3,128}$/.test(value);
}

// M04 v1: explicit methods only. Never expose ipcRenderer, channel names,
// fs, process or a generic native command dispatcher to remote web content.
const bridge = Object.freeze({
  bridgeVersion: 1,
  isElectron: true,
  platform: process.platform,
  electronVersion: process.versions.electron,
  onOpenUrl(callback) {
    if (typeof callback !== "function") throw new TypeError("Callback required");
    const listener = (_event, url) => {
      if (typeof url === "string" && url.length <= 2048 && /^https:\/\//i.test(url)) callback(url);
    };
    ipcRenderer.on("cubics:open-url", listener);
    return () => ipcRenderer.removeListener("cubics:open-url", listener);
  },
  // Presentation-only: promote one tab to the whole display (OS fullscreen).
  setFullscreen(on) {
    if (typeof on !== "boolean") return Promise.reject(new TypeError("Invalid fullscreen state"));
    return ipcRenderer.invoke("cubics:set-fullscreen", on);
  },
  onFullscreenChange(callback) {
    if (typeof callback !== "function") throw new TypeError("Callback required");
    const listener = (_event, on) => { if (typeof on === "boolean") callback(on); };
    ipcRenderer.on("cubics:fullscreen-changed", listener);
    return () => ipcRenderer.removeListener("cubics:fullscreen-changed", listener);
  },
  // A guest page received a context-menu request; the host can map it to a
  // selected tab menu without exposing native handles or page content.
  onGuestContextMenu(callback) {
    if (typeof callback !== "function") throw new TypeError("Callback required");
    const listener = (_event, detail) => {
      if (detail && Number.isSafeInteger(detail.webContentsId) && detail.webContentsId > 0 &&
          Number.isFinite(detail.x) && Number.isFinite(detail.y)) {
        callback({ webContentsId: detail.webContentsId, x: detail.x, y: detail.y });
      }
    };
    ipcRenderer.on("cubics:guest-context-menu", listener);
    return () => ipcRenderer.removeListener("cubics:guest-context-menu", listener);
  },
  // A browser guest gained focus (clicked inside a tab); the host should raise it.
  onGuestFocus(callback) {
    if (typeof callback !== "function") throw new TypeError("Callback required");
    const listener = (_event, id) => {
      if (Number.isSafeInteger(id) && id > 0) callback(id);
    };
    ipcRenderer.on("cubics:guest-focus", listener);
    return () => ipcRenderer.removeListener("cubics:guest-focus", listener);
  },
  // A renderer can request a scope, but the main process obtains the
  // authoritative account identity from the authenticated hosted API.
  notifyBrowserAuthChange(previousUserId, nextUserId) {
    if (typeof previousUserId !== "string" || previousUserId.length > 128 ||
        (nextUserId !== null && (typeof nextUserId !== "string" || nextUserId.length > 128))) {
      return Promise.reject(new TypeError("Invalid account transition"));
    }
    return ipcRenderer.invoke("cubics:notify-browser-auth-change", previousUserId, nextUserId);
  },
  onBrowserAccountRevoked(callback) {
    if (typeof callback !== "function") throw new TypeError("Callback required");
    const listener = (_event, detail) => {
      if (detail && typeof detail.userId === "string") callback(detail);
    };
    ipcRenderer.on("cubics:browser-account-revoked", listener);
    return () => ipcRenderer.removeListener("cubics:browser-account-revoked", listener);
  },
  getBrowserPartition(kind, widgetId, expectedUserId) {
    if (kind !== "personal" && kind !== "tab" && kind !== "shared") {
      return Promise.reject(new TypeError("Invalid browser partition mode"));
    }
    if (typeof expectedUserId !== "string" || expectedUserId.length > 128) {
      return Promise.reject(new TypeError("Invalid browser account"));
    }
    if ((kind === "tab" || kind === "shared") && (typeof widgetId !== "string" || widgetId.length > 80)) {
      return Promise.reject(new TypeError("Invalid browser widget"));
    }
    return ipcRenderer.invoke("cubics:get-browser-partition", kind, widgetId, expectedUserId);
  },
  personalVaultStatus(expectedUserId) {
    if (typeof expectedUserId !== "string" || expectedUserId.length > 128)
      return Promise.reject(new TypeError("Invalid account"));
    return ipcRenderer.invoke("cubics:personal-vault-status", expectedUserId);
  },
  readPersonalNavigation(roomId, widgetId, expectedUserId) {
    if (![roomId, widgetId, expectedUserId].every(v =>
        typeof v === "string" && v.length >= 3 && v.length <= 128))
      return Promise.reject(new TypeError("Invalid Personal scope"));
    return ipcRenderer.invoke("cubics:personal-vault-read", roomId, widgetId, expectedUserId);
  },
  writePersonalNavigation(roomId, widgetId, expectedUserId, url) {
    if (![roomId, widgetId, expectedUserId].every(v =>
        typeof v === "string" && v.length >= 3 && v.length <= 128) ||
        typeof url !== "string" || url.length > 4096)
      return Promise.reject(new TypeError("Invalid Personal navigation"));
    return ipcRenderer.invoke("cubics:personal-vault-write", roomId, widgetId, expectedUserId, url);
  },
  exportPersonalRecovery(roomId, widgetId, expectedUserId, passphrase) {
    if (![roomId, widgetId, expectedUserId].every(v =>
        typeof v === "string" && v.length >= 3 && v.length <= 128) ||
        typeof passphrase !== "string" || passphrase.length < 16 || passphrase.length > 512)
      return Promise.reject(new TypeError("Invalid Personal recovery request"));
    return ipcRenderer.invoke("cubics:personal-vault-export-recovery",
      roomId, widgetId, expectedUserId, passphrase);
  },
  importPersonalRecovery(roomId, widgetId, expectedUserId, passphrase) {
    if (![roomId, widgetId, expectedUserId].every(v =>
        typeof v === "string" && v.length >= 3 && v.length <= 128) ||
        typeof passphrase !== "string" || passphrase.length < 16 || passphrase.length > 512)
      return Promise.reject(new TypeError("Invalid Personal recovery request"));
    return ipcRenderer.invoke("cubics:personal-vault-import-recovery",
      roomId, widgetId, expectedUserId, passphrase);
  },
  forgetPersonalNavigation(roomId, widgetId, expectedUserId) {
    if (![roomId, widgetId, expectedUserId].every(v =>
        typeof v === "string" && v.length >= 3 && v.length <= 128))
      return Promise.reject(new TypeError("Invalid Personal scope"));
    return ipcRenderer.invoke("cubics:personal-vault-forget", roomId, widgetId, expectedUserId);
  },
  personalCloudCopyStatus(roomId, widgetId, expectedUserId) {
    if (![roomId, widgetId, expectedUserId].every(v =>
        typeof v === "string" && v.length >= 3 && v.length <= 128))
      return Promise.reject(new TypeError("Invalid Personal scope"));
    return ipcRenderer.invoke("cubics:personal-vault-cloud-status", roomId, widgetId, expectedUserId);
  },
  scrubPersonalCloudCopy(roomId, widgetId, expectedUserId) {
    if (![roomId, widgetId, expectedUserId].every(v =>
        typeof v === "string" && v.length >= 3 && v.length <= 128))
      return Promise.reject(new TypeError("Invalid Personal scope"));
    return ipcRenderer.invoke("cubics:personal-vault-scrub-cloud", roomId, widgetId, expectedUserId);
  },
  closeBrowserSession(tabId, expectedUserId) {
    if (typeof tabId !== "string" || !tabId || tabId.length > 128 ||
        typeof expectedUserId !== "string" || expectedUserId.length > 128) {
      return Promise.reject(new TypeError("Invalid browser session"));
    }
    return ipcRenderer.invoke("cubics:close-browser-session", tabId, expectedUserId);
  },
  registerBrowserSession(kind, widgetId, roomId, expectedUserId, webContentsId) {
    if (!["personal", "tab", "shared"].includes(kind) ||
        typeof widgetId !== "string" || widgetId.length > 128 ||
        typeof roomId !== "string" || roomId.length > 128 ||
        typeof expectedUserId !== "string" || expectedUserId.length > 128 ||
        (kind !== "personal" && !widgetId) ||
        !Number.isSafeInteger(webContentsId) || webContentsId <= 0) {
      return Promise.reject(new TypeError("Invalid browser session"));
    }
    return ipcRenderer.invoke("cubics:register-browser-session", kind, widgetId, roomId, expectedUserId, webContentsId);
  },
  getBrowserProfileInfo(kind, widgetId, expectedUserId) {
    if (!["personal", "tab", "shared"].includes(kind) ||
        typeof expectedUserId !== "string" || expectedUserId.length > 128 ||
        (kind !== "personal" && (typeof widgetId !== "string" || widgetId.length > 80))) {
      return Promise.reject(new TypeError("Invalid browser profile"));
    }
    return ipcRenderer.invoke("cubics:get-browser-profile-info", kind, widgetId, expectedUserId);
  },
  exportBrowserProfileInfo(kind, widgetId, expectedUserId) {
    if (!["personal", "tab", "shared"].includes(kind) ||
        typeof expectedUserId !== "string" || expectedUserId.length > 128 ||
        (kind !== "personal" && (typeof widgetId !== "string" || widgetId.length > 80))) {
      return Promise.reject(new TypeError("Invalid browser profile"));
    }
    return ipcRenderer.invoke("cubics:export-browser-profile-info", kind, widgetId, expectedUserId);
  },
  clearBrowserData(kind, widgetId, expectedUserId) {
    if (!["personal", "tab", "shared"].includes(kind) ||
        typeof expectedUserId !== "string" || expectedUserId.length > 128 ||
        (kind !== "personal" && (typeof widgetId !== "string" || widgetId.length > 80))) {
      return Promise.reject(new TypeError("Invalid browser profile"));
    }
    return ipcRenderer.invoke("cubics:clear-browser-data", kind, widgetId, expectedUserId);
  },
  onBrowserDataCleared(callback) {
    if (typeof callback !== "function") throw new TypeError("Callback required");
    const listener = (_event, detail) => {
      if (detail && ["personal", "tab", "shared"].includes(detail.kind) &&
          typeof detail.userId === "string" &&
          (detail.widgetId === null || typeof detail.widgetId === "string")) callback(detail);
    };
    ipcRenderer.on("cubics:browser-data-cleared", listener);
    return () => ipcRenderer.removeListener("cubics:browser-data-cleared", listener);
  },
  getTabMediaSourceId(webContentsId) {
    if (!Number.isSafeInteger(webContentsId) || webContentsId <= 0) {
      return Promise.reject(new TypeError("Invalid guest webContents ID"));
    }
    return ipcRenderer.invoke("cubics:tab-media-source-id", webContentsId);
  },
  suggestAddress(query) {
    if (typeof query !== "string" || query.length > 200) {
      return Promise.reject(new TypeError("Invalid suggestion query"));
    }
    return ipcRenderer.invoke("cubics:suggest", query);
  },
  ai: {
    providers(expectedUserId) {
      if (!validAiUser(expectedUserId)) return Promise.reject(new TypeError("AI account required"));
      return ipcRenderer.invoke("cubics:ai-providers", expectedUserId);
    },
    list(expectedUserId) {
      if (!validAiUser(expectedUserId)) return Promise.reject(new TypeError("AI account required"));
      return ipcRenderer.invoke("cubics:ai-list", expectedUserId);
    },
    add(payload, expectedUserId) {
      if (!payload || typeof payload !== "object" || !validAiUser(expectedUserId)) {
        return Promise.reject(new TypeError("Invalid AI provider"));
      }
      return ipcRenderer.invoke("cubics:ai-add", payload, expectedUserId);
    },
    update(id, payload, expectedUserId) {
      if (typeof id !== "string" || !payload || typeof payload !== "object" || !validAiUser(expectedUserId)) {
        return Promise.reject(new TypeError("Invalid AI provider"));
      }
      return ipcRenderer.invoke("cubics:ai-update", id, payload, expectedUserId);
    },
    remove(id, expectedUserId) {
      if (typeof id !== "string" || !id || id.length > 128 || !validAiUser(expectedUserId)) {
        return Promise.reject(new TypeError("Invalid AI provider"));
      }
      return ipcRenderer.invoke("cubics:ai-remove", id, expectedUserId);
    },
    test(id, expectedUserId) {
      if (typeof id !== "string" || !id || id.length > 128 || !validAiUser(expectedUserId)) {
        return Promise.reject(new TypeError("Invalid AI provider"));
      }
      return ipcRenderer.invoke("cubics:ai-test", id, expectedUserId);
    },
    models(id, expectedUserId) {
      if (typeof id !== "string" || !id || id.length > 128 || !validAiUser(expectedUserId)) {
        return Promise.reject(new TypeError("Invalid AI provider"));
      }
      return ipcRenderer.invoke("cubics:ai-models", id, expectedUserId);
    },
    setSelection(id, selected, expectedUserId) {
      if (typeof id !== "string" || !Array.isArray(selected) || !validAiUser(expectedUserId)) {
        return Promise.reject(new TypeError("Invalid AI selection"));
      }
      return ipcRenderer.invoke("cubics:ai-set-selection", id, selected, expectedUserId);
    },
    addManualModel(id, payload, expectedUserId) {
      if (typeof id !== "string" || !payload || typeof payload !== "object" || !validAiUser(expectedUserId)) {
        return Promise.reject(new TypeError("Invalid AI model"));
      }
      return ipcRenderer.invoke("cubics:ai-add-manual-model", id, payload, expectedUserId);
    },
    removeSelectedModel(id, modelId, expectedUserId) {
      if (typeof id !== "string" || typeof modelId !== "string" || !validAiUser(expectedUserId)) {
        return Promise.reject(new TypeError("Invalid AI model"));
      }
      return ipcRenderer.invoke("cubics:ai-remove-selected-model", id, modelId, expectedUserId);
    },
    chat(payload, expectedUserId) {
      if (!payload || typeof payload !== "object" || !validAiUser(expectedUserId)) {
        return Promise.reject(new TypeError("Invalid AI request"));
      }
      return ipcRenderer.invoke("cubics:ai-chat", { ...payload, expectedUserId });
    },
    chatStream(payload, onDelta, expectedUserId) {
      if (!payload || typeof payload !== "object" || typeof onDelta !== "function" || !validAiUser(expectedUserId)) {
        return Promise.reject(new TypeError("Invalid AI stream request"));
      }
      const requestId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      activeStreamRequestId = requestId;
      const listener = (_event, message) => {
        if (message && message.requestId === requestId && message.type === "delta" &&
            typeof message.text === "string") onDelta(message.text);
      };
      ipcRenderer.on("cubics:ai-stream", listener);
      return ipcRenderer.invoke("cubics:ai-stream", { ...payload, requestId, expectedUserId }).finally(() => {
        if (activeStreamRequestId === requestId) activeStreamRequestId = null;
        ipcRenderer.removeListener("cubics:ai-stream", listener);
      });
    },
    cancelStream() {
      if (!activeStreamRequestId) return Promise.resolve({ cancelled: false });
      return ipcRenderer.invoke("cubics:ai-cancel", activeStreamRequestId);
    },
  },
  getScreenshotSources() {
    return ipcRenderer.invoke("cubics:get-screenshots-sources");
  },
});
contextBridge.exposeInMainWorld("cubics", bridge);
