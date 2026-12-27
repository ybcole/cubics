"use strict";

// M06.01-M06.08 / ADR-0002: main-process ownership contract for browser tabs.
// This module is intentionally Electron-free so lifecycle rules are testable.
// React views are still the current legacy adapter; this manager is the
// authoritative model they migrate onto before WebContentsView (M07).

const crypto = require("node:crypto");

const STATES = Object.freeze({
  UNINITIALIZED: "uninitialized",
  WARMING: "warming",
  ACTIVE: "active",
  BACKGROUND: "background",
  SUSPENDED: "suspended",
  CRASHED: "crashed",
  CLOSED: "closed",
});

const LIVE_STATES = new Set([
  STATES.UNINITIALIZED, STATES.WARMING, STATES.ACTIVE,
  STATES.BACKGROUND, STATES.SUSPENDED, STATES.CRASHED,
]);

const ALLOWED_TRANSITIONS = Object.freeze({
  uninitialized: ["warming", "closed"],
  warming: ["active", "background", "suspended", "crashed", "closed"],
  active: ["background", "warming", "suspended", "crashed", "closed"],
  background: ["active", "warming", "suspended", "crashed", "closed"],
  suspended: ["warming", "active", "background", "crashed", "closed"],
  crashed: ["warming", "closed"],
  closed: [],
});

const ID = /^[A-Za-z0-9_-]{3,128}$/;
const MAX_URL = 2048;
const MAX_TITLE = 200;

function assertId(value, label) {
  if (typeof value !== "string" || !ID.test(value)) {
    throw new TypeError(`${label} must be a bounded opaque identifier`);
  }
  return value;
}

function assertGeneration(value) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new TypeError("Session generation must be a positive integer");
  }
  return value;
}

function cleanUrl(value) {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value !== "string" || value.length > MAX_URL) {
    throw new TypeError("Session URL must be a bounded string");
  }
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:" && parsed.protocol !== "about:") {
      throw new TypeError("Session URL must use http, https or about");
    }
    return parsed.href.slice(0, MAX_URL);
  } catch (error) {
    if (error instanceof TypeError && /must use/.test(error.message)) throw error;
    throw new TypeError("Session URL is invalid");
  }
}

function checkpointOrigin(value) {
  if (!value) return "";
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "";
    return parsed.origin.slice(0, MAX_URL);
  } catch { return ""; }
}

function cleanTitle(value) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new TypeError("Session title must be a string");
  return value.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE);
}

function cleanBounds(bounds) {
  if (!bounds || typeof bounds !== "object") throw new TypeError("Viewport bounds required");
  const out = {};
  for (const key of ["x", "y", "width", "height"]) {
    const value = bounds[key];
    if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > 1_000_000) {
      throw new TypeError("Viewport bounds must be finite numbers");
    }
    out[key] = value;
  }
  if (out.width < 0 || out.height < 0) throw new TypeError("Viewport bounds cannot be negative");
  return out;
}

function sanitizeText(value, max = 200) {
  if (value === undefined || value === null) return "";
  return String(value).replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, max);
}

function createBrowserSessionManager(options = {}) {
  const now = typeof options.now === "function" ? options.now : Date.now;
  const authorize = typeof options.authorize === "function" ? options.authorize : () => true;
  const generateId = typeof options.generateId === "function" ? options.generateId : () => crypto.randomUUID();
  if (typeof now !== "function" || typeof authorize !== "function" || typeof generateId !== "function") {
    throw new TypeError("Invalid manager options");
  }

  /** @type {Map<string, any>} */
  const sessions = new Map();

  function clone(record) {
    if (!record) return null;
    return Object.freeze({
      ...record,
      bounds: record.bounds ? { ...record.bounds } : null,
      metadata: record.metadata ? { ...record.metadata } : null,
    });
  }

  function requireAuthorized(action, record) {
    if (authorize(action, record ? clone(record) : null) !== true) {
      return { ok: false, error: "unauthorized" };
    }
    return { ok: true };
  }

  function fail(error) {
    return { ok: false, error };
  }

  function get(tabId) {
    assertId(tabId, "tabId");
    return clone(sessions.get(tabId));
  }

  function list(filter = {}) {
    const out = [];
    for (const record of sessions.values()) {
      if (filter.roomId !== undefined && record.roomId !== filter.roomId) continue;
      if (filter.ownerId !== undefined && record.ownerId !== filter.ownerId) continue;
      if (filter.includeClosed !== true && record.state === STATES.CLOSED) continue;
      out.push(clone(record));
    }
    return out.sort((a, b) => a.createdAt - b.createdAt || a.tabId.localeCompare(b.tabId));
  }

  function canTransition(from, to) {
    return Array.isArray(ALLOWED_TRANSITIONS[from]) && ALLOWED_TRANSITIONS[from].includes(to);
  }

  function transition(record, to, patch = {}) {
    if (!canTransition(record.state, to)) {
      return fail(`invalid-transition:${record.state}->${to}`);
    }
    const at = now();
    record.state = to;
    record.updatedAt = at;
    record.lastTransitionAt = at;
    Object.assign(record, patch);
    return { ok: true, session: clone(record) };
  }

  function create(input = {}) {
    const tabId = assertId(input.tabId, "tabId");
    const roomId = assertId(input.roomId, "roomId");
    const ownerId = assertId(input.ownerId, "ownerId");
    const profileId = assertId(input.profileId, "profileId");
    const kind = input.kind ?? "personal";
    if (!["personal", "tab", "shared"].includes(kind)) return fail("invalid-kind");
    const existing = sessions.get(tabId);
    if (existing && existing.state !== STATES.CLOSED) return fail("already-exists");
    const auth = requireAuthorized("create", existing || null);
    if (!auth.ok) return auth;
    const at = now();
    const generation = existing ? existing.generation + 1 : 1;
    const session = {
      tabId,
      roomId,
      ownerId,
      profileId,
      kind,
      generation,
      state: STATES.UNINITIALIZED,
      webContentsId: null,
      url: cleanUrl(input.url),
      title: cleanTitle(input.title),
      loading: false,
      canGoBack: false,
      canGoForward: false,
      audio: false,
      crashedReason: "",
      bounds: input.bounds ? cleanBounds(input.bounds) : null,
      metadata: null,
      createdAt: at,
      updatedAt: at,
      lastTransitionAt: at,
      closedAt: null,
    };
    sessions.set(tabId, session);
    return { ok: true, session: clone(session) };
  }

  function requireSession(tabId, action, generation) {
    const session = sessions.get(tabId);
    if (!session) return { ok: false, error: "not-found" };
    if (generation !== undefined && session.generation !== generation) {
      return { ok: false, error: "stale-generation" };
    }
    const auth = requireAuthorized(action, session);
    if (!auth.ok) return auth;
    return { ok: true, session };
  }

  function attach(tabId, input = {}) {
    const generation = assertGeneration(input.generation);
    const webContentsId = input.webContentsId;
    if (!Number.isSafeInteger(webContentsId) || webContentsId <= 0) return fail("invalid-webcontents");
    const found = requireSession(tabId, "attach", generation);
    if (!found.ok) return found;
    const { session } = found;
    if (session.state === STATES.CLOSED) return fail("closed");
    if (session.webContentsId !== null && session.webContentsId !== webContentsId) {
      return fail("already-attached");
    }
    if (session.state === STATES.WARMING && session.webContentsId === webContentsId) {
      return { ok: true, session: clone(session) };
    }
    if (session.state === STATES.CRASHED) {
      // A new native surface uses the fresh generation issued by crash().
      const at = now();
      session.state = STATES.WARMING;
      session.webContentsId = webContentsId;
      session.crashedReason = "";
      session.updatedAt = at;
      session.lastTransitionAt = at;
      return { ok: true, session: clone(session) };
    }
    if (!canTransition(session.state, STATES.WARMING)) return fail(`invalid-transition:${session.state}->warming`);
    return transition(session, STATES.WARMING, { webContentsId });
  }

  function recordFromNative(tabId, input = {}) {
    const found = requireSession(tabId, "record", input.generation);
    if (!found.ok) return found;
    const { session } = found;
    if (session.state === STATES.CLOSED) return fail("closed");
    if (session.webContentsId === null || session.webContentsId !== input.webContentsId) {
      return fail("stale-webcontents");
    }
    const at = now();
    if (input.url !== undefined) session.url = cleanUrl(input.url);
    if (input.title !== undefined) session.title = cleanTitle(input.title);
    if (input.loading !== undefined) session.loading = input.loading === true;
    if (input.canGoBack !== undefined) session.canGoBack = input.canGoBack === true;
    if (input.canGoForward !== undefined) session.canGoForward = input.canGoForward === true;
    if (input.audio !== undefined) session.audio = input.audio === true;
    if (input.bounds !== undefined) session.bounds = cleanBounds(input.bounds);
    session.updatedAt = at;
    return { ok: true, session: clone(session) };
  }

  function markActive(tabId, generation) {
    const found = requireSession(tabId, "activate", generation);
    if (!found.ok) return found;
    const { session } = found;
    if (!session.webContentsId) return fail("not-attached");
    return transition(session, STATES.ACTIVE);
  }

  function markBackground(tabId, generation) {
    const found = requireSession(tabId, "background", generation);
    if (!found.ok) return found;
    return transition(found.session, STATES.BACKGROUND);
  }

  function suspend(tabId, generation) {
    const found = requireSession(tabId, "suspend", generation);
    if (!found.ok) return found;
    return transition(found.session, STATES.SUSPENDED);
  }

  function resume(tabId, generation) {
    const found = requireSession(tabId, "resume", generation);
    if (!found.ok) return found;
    const { session } = found;
    if (session.state !== STATES.SUSPENDED) return fail(`invalid-transition:${session.state}->resume`);
    const next = session.webContentsId ? STATES.WARMING : STATES.BACKGROUND;
    return transition(session, next);
  }

  function detach(tabId, input = {}) {
    const found = requireSession(tabId, "detach", input.generation);
    if (!found.ok) return found;
    const { session } = found;
    if (input.webContentsId !== undefined && input.webContentsId !== session.webContentsId) {
      return fail("stale-webcontents");
    }
    if (session.state === STATES.CLOSED) return fail("closed");
    const at = now();
    session.webContentsId = null;
    session.loading = false;
    if (session.state === STATES.ACTIVE || session.state === STATES.WARMING) {
      // View detach is presentation-only; the session stays alive in background.
      session.state = STATES.BACKGROUND;
    }
    session.updatedAt = at;
    return { ok: true, session: clone(session) };
  }

  function resize(tabId, input = {}) {
    const found = requireSession(tabId, "resize", input.generation);
    if (!found.ok) return found;
    if (found.session.state === STATES.CLOSED) return fail("closed");
    found.session.bounds = cleanBounds(input.bounds);
    found.session.updatedAt = now();
    return { ok: true, session: clone(found.session) };
  }

  function crash(tabId, input = {}) {
    const found = requireSession(tabId, "crash", input.generation);
    if (!found.ok) return found;
    const { session } = found;
    if (!canTransition(session.state, STATES.CRASHED)) {
      return fail(`invalid-transition:${session.state}->crashed`);
    }
    const at = now();
    session.generation += 1;
    session.state = STATES.CRASHED;
    session.webContentsId = null;
    session.loading = false;
    session.crashedReason = sanitizeText(input.reason, 120) || "renderer-crashed";
    session.updatedAt = at;
    session.lastTransitionAt = at;
    return { ok: true, session: clone(session) };
  }

  function destroy(tabId, generation) {
    const found = requireSession(tabId, "destroy", generation);
    if (!found.ok) return found;
    const { session } = found;
    if (session.state === STATES.CLOSED) return { ok: true, session: clone(session) };
    const at = now();
    session.generation += 1;
    session.state = STATES.CLOSED;
    session.webContentsId = null;
    session.loading = false;
    session.closedAt = at;
    session.updatedAt = at;
    session.lastTransitionAt = at;
    return { ok: true, session: clone(session) };
  }

  function removeClosed(tabId) {
    assertId(tabId, "tabId");
    const session = sessions.get(tabId);
    if (!session || session.state !== STATES.CLOSED) return false;
    const auth = requireAuthorized("purge", session);
    if (!auth.ok) return false;
    sessions.delete(tabId);
    return true;
  }

  /** M08.06 bounded, non-secret recovery checkpoint. Personal URLs are never
   * written; other URLs are reduced to their origin so query/fragment tokens
   * cannot leak into the local file. Native surfaces are not restorable across
   * process restarts, so restored records surface as honestly crashed. */
  function exportRecovery(maxSessions = 500) {
    if (!Number.isSafeInteger(maxSessions) || maxSessions < 1 || maxSessions > 5000) {
      throw new TypeError("maxSessions must be a bounded positive integer");
    }
    return list({ includeClosed: false })
      .slice(0, maxSessions)
      .map((session) => ({
        schemaVersion: 1,
        tabId: session.tabId,
        roomId: session.roomId,
        ownerId: session.ownerId,
        profileId: session.profileId,
        kind: session.kind,
        generation: session.generation,
        url: session.kind === "personal" ? "" : checkpointOrigin(session.url),
        title: cleanTitle(session.title),
        bounds: session.bounds ? { ...session.bounds } : null,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
      }));
  }

  function restoreRecovery(entries) {
    if (!Array.isArray(entries) || entries.length > 5000) {
      throw new TypeError("Recovery checkpoint must be a bounded array");
    }
    let restored = 0;
    const at = now();
    for (const item of entries) {
      try {
        if (!item || item.schemaVersion !== 1) continue;
        const tabId = assertId(item.tabId, "tabId");
        const roomId = assertId(item.roomId, "roomId");
        const ownerId = assertId(item.ownerId, "ownerId");
        const profileId = assertId(item.profileId, "profileId");
        if (!["personal", "tab", "shared"].includes(item.kind)) continue;
        const existing = sessions.get(tabId);
        if (existing && existing.state !== STATES.CLOSED) continue;
        const previousGeneration = Number.isSafeInteger(item.generation) && item.generation >= 1 ? item.generation : 1;
        const session = {
          tabId, roomId, ownerId, profileId, kind: item.kind,
          generation: previousGeneration + 1,
          state: STATES.CRASHED,
          webContentsId: null,
          url: item.kind === "personal" ? "" : cleanUrl(item.url || ""),
          title: cleanTitle(item.title || ""),
          loading: false,
          canGoBack: false,
          canGoForward: false,
          audio: false,
          crashedReason: "app-restart",
          bounds: item.bounds ? cleanBounds(item.bounds) : null,
          metadata: null,
          createdAt: Number.isFinite(item.createdAt) ? item.createdAt : at,
          updatedAt: at,
          lastTransitionAt: at,
          closedAt: null,
        };
        sessions.set(tabId, session);
        restored += 1;
      } catch { /* Skip a malformed checkpoint entry, never fail startup. */ }
    }
    return { restored };
  }

  function stats() {
    const byState = {};
    for (const state of Object.values(STATES)) byState[state] = 0;
    for (const session of sessions.values()) byState[session.state] += 1;
    return { total: sessions.size, byState };
  }

  return Object.freeze({
    STATES,
    ALLOWED_TRANSITIONS,
    canTransition,
    create,
    get,
    list,
    attach,
    recordFromNative,
    markActive,
    markBackground,
    suspend,
    resume,
    detach,
    resize,
    crash,
    destroy,
    removeClosed,
    exportRecovery,
    restoreRecovery,
    stats,
  });
}

module.exports = { createBrowserSessionManager, STATES, ALLOWED_TRANSITIONS };
