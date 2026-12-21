const { createServer } = require("http");
const { Server } = require("socket.io");
const { isInJoinedRoom, sameJoinedRoom } = require("./src/lib/security/realtime-room-policy.cjs");
const { allowedSocketOrigins, createProductionVerifier } = require("./src/lib/security/realtime-identity.cjs");
const { checkRoomMembership, checkRoomAction } = require("./src/lib/security/realtime-membership.cjs");

// Short-lived per-operation authorization memo. Drag/resize, cursor samples
// and SDP/ICE bursts must not query PostgreSQL for every packet; membership
// revocation still lands through the periodic recheck.
const OPERATION_CACHE_MS = 5000;
const operationCache = new Map();
function cachedOperation(key, now) {
  const hit = operationCache.get(key);
  if (!hit) return undefined;
  if (hit.until <= now) {
    operationCache.delete(key);
    return undefined;
  }
  return hit.allowed;
}

function createRealtimeServer({
  verifyIdentity = createProductionVerifier(),
  authorizeRoom = checkRoomMembership,
  authorizeOperation = checkRoomAction,
  membershipRecheckMs = 10_000,
  allowedOrigins = allowedSocketOrigins(),
  server = createServer(),
} = {}) {
const httpServer = server;
const trustedOrigins = new Set(allowedOrigins);
const io = new Server(httpServer, {
  maxHttpBufferSize: 512 * 1024,
  cors: { origin: allowedOrigins, methods: ["GET", "POST"] },
  // WebSocket does not enforce CORS. Deny unknown Origin headers at transport handshake.
  allowRequest: (request, callback) => callback(null, trustedOrigins.has(request.headers.origin)),
});

io.use(async (socket, next) => {
  try {
    const identity = await verifyIdentity(socket.handshake.auth?.token);
    if (!identity?.userId || !identity?.sessionId || !identity?.expiresAt) throw new Error("Missing session");
    socket.data.userId = identity.userId;
    socket.data.sessionId = identity.sessionId;
    socket.data.authExpiresAt = identity.expiresAt;
    next();
  } catch {
    next(new Error("Unauthorized"));
  }
});

/** @typedef { { x: number, y: number, userId: string, userName: string, color: string, roomId: string } } CursorData */

/** @type {Map<string, CursorData>} */
const cursors = new Map();

/** @type {Map<string, Map<string, { id: string, userId: string | null, userName: string, imageUrl: string | null }>>} */
const roomPresence = new Map();

/** In-memory chat history per room (last CHAT_LIMIT messages). */
/** @type {Map<string, Array<object>>} */
const roomChat = new Map();
const CHAT_LIMIT = 200;

function pushChat(roomId, message) {
  if (!roomChat.has(roomId)) roomChat.set(roomId, []);
  const history = roomChat.get(roomId);
  history.push(message);
  if (history.length > CHAT_LIMIT) history.splice(0, history.length - CHAT_LIMIT);
  return message;
}

function systemMessage(content) {
  return {
    id: `sys-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    type: "system",
    content,
    createdAt: new Date().toISOString(),
  };
}

function presenceList(roomId) {
  const members = roomPresence.get(roomId);
  if (!members) return [];
  const byUser = new Map();
  for (const member of members.values()) {
    byUser.set(member.userId || `socket:${member.id}`, member);
  }
  return Array.from(byUser.values());
}

function broadcastPresence(roomId) {
  const members = presenceList(roomId);
  io.to(roomId).emit("presence:update", { roomId, members });
}

/** Streaming tabs: widgetId -> { hostId, hostName, kind, roomId, ownerId } */
/** @type {Map<string, { hostId: string, hostName: string, kind: "live", roomId: string, ownerId: string | null }>} */
const tabHosts = new Map();

/** widgetId -> Set<socketId> of viewers that negotiated a direct connection. */
const rtcPeers = new Map();
function rtcPeerSet(widgetId) {
  let peers = rtcPeers.get(widgetId);
  if (!peers) { peers = new Set(); rtcPeers.set(widgetId, peers); }
  return peers;
}
function clearRtcPeers(widgetId) {
  rtcPeers.delete(widgetId);
}

function tabHostState(widgetId, host) {
  return {
    widgetId,
    hostId: host ? host.hostId : null,
    hostName: host ? host.hostName : "",
    kind: host ? host.kind : null,
  };
}

/** widgetId -> Set<socketId> of sockets currently watching that tab. */
/** @type {Map<string, Set<string>>} */
const tabViewers = new Map();

function tabViewerCount(widgetId) {
  const viewers = tabViewers.get(widgetId);
  if (!viewers) return 0;
  const hostId = tabHosts.get(widgetId)?.hostId;
  let count = 0;
  for (const id of viewers) {
    const viewerSocket = io.sockets.sockets.get(id);
    if (id !== hostId && viewerSocket?.data.roomId === tabHosts.get(widgetId)?.roomId) count += 1;
  }
  return count;
}

function notifyTabViewers(widgetId) {
  const host = tabHosts.get(widgetId);
  if (!host) return;
  const hostSocket = io.sockets.sockets.get(host.hostId);
  if (hostSocket) {
    hostSocket.emit("tab:viewers", { widgetId, count: tabViewerCount(widgetId) });
  }
}

function removeTabViewer(socketId) {
  for (const [widgetId, viewers] of tabViewers.entries()) {
    if (!viewers.delete(socketId)) continue;
    if (viewers.size === 0) tabViewers.delete(widgetId);
    notifyTabViewers(widgetId);
  }
}

function releaseTabHosts(socketId) {
  for (const [widgetId, host] of tabHosts.entries()) {
    if (host.hostId !== socketId) continue;
    tabHosts.delete(widgetId);
    tabViewers.delete(widgetId); // old viewer consents do not survive host exit
    io.to(host.roomId).emit("tab:host-state", tabHostState(widgetId, null));
  }
}

io.on("connection", (socket) => {
  // Authorization must expire for passive viewers too, not just on the next
  // incoming event. Once revoked, disconnect to withdraw all subscriptions,
  // media host refs, and queued control tokens.
  const revocationTimer = setInterval(async () => {
    if (socket.disconnected) return;
    if (Date.now() / 1000 >= socket.data.authExpiresAt) {
      socket.emit("auth:expired");
      socket.disconnect(true);
      return;
    }
    const roomId = socket.data.roomId;
    if (!roomId || socket.data.recheckPending) return;
    socket.data.recheckPending = true;
    try {
      if (!(await authorizeRoom(socket.data.userId, roomId)) && socket.data.roomId === roomId) {
        socket.emit("room:denied", { roomId, reason: "Membership revoked" });
        socket.disconnect(true);
      }
    } catch (error) {
      // A transient pool/authority timeout is not a revocation: keep the
      // connection and its tab hosts, and let the next recheck decide.
      // JWT expiry still bounds how long a stale session can linger.
      if (error?.retryable === true) return;
      // Fail closed on authoritative errors: no passive room events.
      if (socket.connected) {
        socket.emit("room:denied", { roomId, reason: "Membership authority unavailable" });
        socket.disconnect(true);
      }
    } finally {
      socket.data.recheckPending = false;
    }
  }, membershipRecheckMs);
  revocationTimer.unref?.();

  // Deny all room packets until authorized join. Re-evaluate membership on
  // sensitive operations; cache briefly for high-rate cursor/drag samples.
  socket.use(async ([event, payload], next) => {
    if (event === "auth:refresh") return next();
    if (Date.now() / 1000 >= socket.data.authExpiresAt) {
      socket.emit("auth:expired");
      return next(new Error("Expired session"));
    }
    if (event === "room:join") return next();
    const roomId = socket.data.roomId;
    if (!roomId) return next(new Error("No authorized room"));
    const now = Date.now();
    const cached = (event === "cursor:move" || event === "widget:update" ||
      event === "rtc:signal") &&
      socket.data.memberCheckedAt && now - socket.data.memberCheckedAt < 10_000;
    const policies = {
      "room:update": "room.rename",
      "widget:add": "widget.create",
      "widget:update": "widget.modify",
      "widget:delete": "widget.delete",
      "tab:host": "media.host",
    };
    // Treat the client's mode as a requested operation, NOT authority:
    // the internal PostgreSQL ACL validates actual mode and owner.
    const action = event === "tab:host"
      ? payload?.kind === "live" ? "media.host.live" : "media.host.invalid"
      : event === "tab:join" || event === "rtc:request" || event === "rtc:signal" ||
        event === "rtc:leave" ? "media.view"
      : policies[event];
    const widgetId = event === "widget:delete" ? payload :
      event === "widget:add" || event === "widget:update" ? payload?.id : payload?.widgetId;
    if (action && action !== "room.rename" &&
        (typeof widgetId !== "string" || !widgetId || widgetId.length > 128)) {
      return next(new Error("Invalid authorized widget"));
    }
    try {
      // An action check already verifies room membership in the same authority
      // round trip, so never pay for two lookups (4 queries) per event.
      if (!cached && action === undefined &&
          !(await authorizeRoom(socket.data.userId, roomId))) {
        socket.emit("room:denied", { roomId, reason: "Access revoked" });
        removeTabViewer(socket.id);
        releaseTabHosts(socket.id);
        leaveRoom(socket);
        socket.data.roomId = null;
        socket.data.memberCheckedAt = 0;
        return next(new Error("Forbidden"));
      }
      if (action === "widget.modify" || action === "media.view") {
        const key = `${socket.data.userId}:${roomId}:${action}:${widgetId}`;
        let allowed = cachedOperation(key, now);
        if (allowed === undefined) {
          allowed = await authorizeOperation(socket.data.userId, roomId, action, widgetId);
          operationCache.set(key, { allowed, until: now + OPERATION_CACHE_MS });
          if (operationCache.size > 1000) {
            for (const [k, v] of operationCache) if (v.until <= now) operationCache.delete(k);
          }
        }
        if (!allowed) return next(new Error("Forbidden room or widget action"));
      } else if (action && !(await authorizeOperation(socket.data.userId, roomId, action, widgetId))) {
        return next(new Error("Forbidden room or widget action"));
      }
      socket.data.memberCheckedAt = Date.now();
      next();
    } catch (error) {
      next(new Error(error?.retryable ? "Authority temporarily unavailable" : "Cannot verify workspace authorization"));
    }
  });

  socket.on("auth:refresh", async ({ token } = {}, acknowledge) => {
    try {
      const identity = await verifyIdentity(token);
      if (identity.userId !== socket.data.userId || identity.sessionId !== socket.data.sessionId) {
        throw new Error("Session mismatch");
      }
      socket.data.authExpiresAt = identity.expiresAt;
      if (typeof acknowledge === "function") acknowledge({ ok: true });
    } catch {
      if (typeof acknowledge === "function") acknowledge({ ok: false });
      socket.emit("auth:expired");
    }
  });

  console.log("Cursor server: authenticated connection", socket.id);

  socket.on("presence:request", () => {
    const roomId = socket.data.roomId;
    if (!roomId) return;
    socket.emit("presence:snapshot", { [roomId]: presenceList(roomId) });
  });

  socket.on("room:join", async ({ roomId, userName, imageUrl, roomName, silent } = {}) => {
    if (typeof roomId !== "string" || !roomId || roomId.length > 128) return;
    // Source user identity only from verified Clerk JWT, never room:join data.
    try {
      if (!(await authorizeRoom(socket.data.userId, roomId))) {
        socket.emit("room:denied", { roomId, reason: "Private room or missing membership" });
        return;
      }
    } catch (error) {
      // Safe diagnostics: never log JWTs, service tokens, room IDs or API bodies.
      const known = new Set(["MEMBERSHIP_CONFIG", "SERVICE_AUTH_FAILED",
        "AUTHORITY_HTTP_ERROR", "AUTHORITY_UNAVAILABLE", "INVALID_AUTHORITY_RESPONSE"]);
      const code = known.has(error?.code) ? error.code : "AUTHORITY_UNAVAILABLE";
      console.warn("[Cubics] Realtime membership verification failed", {
        code, ...(Number.isInteger(error?.status) ? { status: error.status } : {}),
      });
      socket.emit("room:denied", { roomId, reason: "Unable to verify membership",
        code: "MEMBERSHIP_UNAVAILABLE", retryable: error?.retryable !== false,
        failureCode: code,
        ...(Number.isInteger(error?.status) && error.status >= 100 && error.status <= 599
          ? { httpStatus: error.status } : {}),
      });
      return;
    }
    if (socket.disconnected) return;
    const rejoining = socket.data.roomId === roomId;
    if (socket.data.roomId && !rejoining) {
      removeTabViewer(socket.id);
      releaseTabHosts(socket.id);
      leaveRoom(socket);
    }
    socket.data.roomId = roomId;
    socket.data.userName = typeof userName === "string" ? userName.slice(0, 64) : "Guest";
    socket.data.imageUrl = typeof imageUrl === "string" && imageUrl.length < 2048 ? imageUrl : null;
    socket.data.roomName = typeof roomName === "string" ? roomName.slice(0, 80) : null;
    socket.data.memberCheckedAt = Date.now();
    socket.data.silent = !!silent;
    socket.join(roomId);

    // current live/shared tab hosts, so tabs can render their state without joining each one
    const hostStates = [];
    for (const [widgetId, host] of tabHosts.entries()) {
      if (host.roomId === roomId) hostStates.push(tabHostState(widgetId, host));
    }
    socket.emit("tab:host-states", hostStates);
    socket.emit("room:joined", { roomId });

    if (socket.data.silent) return;

    if (!roomPresence.has(roomId)) roomPresence.set(roomId, new Map());
    roomPresence.get(roomId).set(socket.id, {
      id: socket.id,
      userId: socket.data.userId,
      userName: socket.data.userName,
      imageUrl: socket.data.imageUrl,
    });
    broadcastPresence(roomId);

    const roomCursors = Array.from(cursors.entries())
      .filter(([, c]) => c.roomId === roomId && c.userId !== socket.id)
      .map(([id, c]) => ({ id, ...c }));
    socket.emit("cursors:init", roomCursors);

    // Send existing chat history, then announce the join to everyone.
    socket.emit("chat:history", roomChat.get(roomId) || []);
    if (!rejoining) {
      const where = socket.data.roomName ? ` ${socket.data.roomName}` : " the room";
      const msg = systemMessage(`${socket.data.userName} joined${where}`);
      pushChat(roomId, msg);
      io.to(roomId).emit("chat:message", msg);
    }
  });

  function leaveRoom(sock) {
    const roomId = sock.data.roomId;
    if (!roomId) return;
    sock.leave(roomId);
    if (sock.data.silent) return;
    const members = roomPresence.get(roomId);
    if (members) {
      members.delete(sock.id);
      if (members.size === 0) roomPresence.delete(roomId);
      broadcastPresence(roomId);
    }
    if (sock.data.voice) sock.to(roomId).emit("voice:left", sock.id);
    if (sock.data.userName) {
      const where = sock.data.roomName ? ` ${sock.data.roomName}` : " the room";
      const msg = systemMessage(`${sock.data.userName} left${where}`);
      pushChat(roomId, msg);
      sock.to(roomId).emit("chat:message", msg);
    }
  }

  socket.on("cursor:move", (data) => {
    const roomId = socket.data.roomId;
    if (!roomId || !data || typeof data !== "object" ||
        !Number.isFinite(data.x) || !Number.isFinite(data.y) ||
        Math.abs(data.x) > 10_000_000 || Math.abs(data.y) > 10_000_000) return;
    const now = Date.now();
    if (socket.data.lastCursorAt && now - socket.data.lastCursorAt < 16) return;
    socket.data.lastCursorAt = now;
    // Never re-broadcast an arbitrary client-supplied id, userId, userName
    // or roomId. Derive identity from the verified socket session.
    const cursor = {
      x: data.x, y: data.y, roomId, userId: socket.data.userId,
      userName: socket.data.userName || "Member",
      color: typeof data.color === "string" && /^#[a-fA-F0-9]{6}$/.test(data.color)
        ? data.color : "#64748b",
    };
    cursors.set(socket.id, cursor);
    socket.to(roomId).volatile.emit("cursor:move", { id: socket.id, ...cursor });
  });

  // === Widget sync (add / move / resize / url change / delete) ===
  socket.on("widget:add", (widget) => {
    const roomId = socket.data.roomId;
    if (!roomId || !widget || typeof widget.id !== "string") return;
    // Peer events contain IDs only. The receiving client re-fetches from the
    // authenticated, per-viewer redacting API. Never forward private URLs,
    // titles, tokens or renderer-selected data to other room members.
    socket.to(roomId).emit("widget:add", { id: widget.id });
  });

  socket.on("widget:update", (patch) => {
    const roomId = socket.data.roomId;
    if (!roomId || !patch || typeof patch.id !== "string") return;
    // Only bounded canvas geometry is safe for peer broadcast; URL/title
    // mutations are announced as an opaque resync hint.
    const event = { id: patch.id };
    for (const key of ["x", "y", "w", "h"]) {
      if (typeof patch[key] === "number" && Number.isFinite(patch[key]) &&
          Math.abs(patch[key]) <= 10_000_000) event[key] = patch[key];
    }
    if (Object.prototype.hasOwnProperty.call(patch, "url") ||
        Object.prototype.hasOwnProperty.call(patch, "title")) {
      event.metadataChanged = true;
    }
    socket.to(roomId).emit("widget:update", event);
  });

  socket.on("widget:delete", (id) => {
    console.log("DELETE RECEIVED", id, socket.data.roomId);
    const roomId = socket.data.roomId;
    if (!roomId || typeof id !== "string") return;
    io.to(roomId).emit("widget:delete", id);
    tabViewers.delete(id);
    if (tabHosts.has(id)) {
      const host = tabHosts.get(id);
      tabHosts.delete(id);
      if (host) io.to(host.roomId).emit("tab:host-state", tabHostState(id, null));
    }
  });
  socket.on("room:update", ({ roomId, avatar, name }) => {
    if (!isInJoinedRoom(socket, roomId)) return;
    io.to(roomId).emit("rooms:changed", { roomId, avatar, name });
  });

  // The obsolete widget:input and token:request/release relays are retired,
  // as is remote control of a Shared tab. Tab streaming is view-only.

  socket.on("disconnect", () => {
    clearInterval(revocationTimer);
    const roomId = socket.data.roomId;
    cursors.delete(socket.id);
    for (const [widgetId, peers] of rtcPeers.entries()) {
      if (!peers.delete(socket.id)) continue;
      if (peers.size === 0) rtcPeers.delete(widgetId);
      const host = tabHosts.get(widgetId);
      const target = host && io.sockets.sockets.get(host.hostId);
      if (target) target.emit("rtc:peer-left", { widgetId, peerId: socket.id });
    }
    removeTabViewer(socket.id);
    releaseTabHosts(socket.id);
    leaveRoom(socket);
  });

  // Direct tab streaming relays SDP/ICE between the stream host and its
  // viewers. The event middleware verifies room membership and the per-widget
  // media.view ACL first; these handlers additionally pin the exchange to the
  // registered host, a peer that actually requested the widget, and the same
  // room. Media itself is peer-to-peer, so no server ever carries tab pixels.

  // === Tab streaming ===
  socket.on("tab:join", ({ widgetId } = {}) => {
    if (!socket.data.roomId || !widgetId || typeof widgetId !== "string" ||
        widgetId.length > 128) return;
    const host = tabHosts.get(widgetId);
    if (host && !isInJoinedRoom(socket, host.roomId)) return;
    let viewers = tabViewers.get(widgetId);
    if (!viewers) {
      viewers = new Set();
      tabViewers.set(widgetId, viewers);
    }
    viewers.add(socket.id);
    notifyTabViewers(widgetId);
    socket.emit("tab:host-state", tabHostState(widgetId, host || null));
  });

  socket.on("tab:leave", ({ widgetId }) => {
    if (!widgetId || typeof widgetId !== "string") return;
    const viewers = tabViewers.get(widgetId);
    if (!viewers) return;
    viewers.delete(socket.id);
    if (viewers.size === 0) tabViewers.delete(widgetId);
    notifyTabViewers(widgetId);
  });

  socket.on("tab:host", ({ widgetId, kind, hostName } = {}) => {
    const roomId = socket.data.roomId;
    if (!roomId || !widgetId || typeof widgetId !== "string" ||
        widgetId.length > 128 || kind !== "live") return;
    // The middleware has validated actual DB mode/creator, not ownerId
    // provided by a peer.

    const existing = tabHosts.get(widgetId);
    if (existing && existing.hostId !== socket.id) {
      socket.emit("tab:host-state", tabHostState(widgetId, existing));
      return;
    }

    const previousHost = tabHosts.get(widgetId);
    if (previousHost && previousHost.hostId !== socket.id) {
      const oldViewers = tabViewers.get(widgetId);
      oldViewers?.delete(previousHost.hostId);
      if (oldViewers && oldViewers.size === 0) tabViewers.delete(widgetId);
    }

    const host = {
      hostId: socket.id,
      hostName: hostName || socket.data.userName || "Guest",
      kind: "live",
      roomId,
      ownerId: socket.data.userId || null,
    };
    tabHosts.set(widgetId, host);
    io.to(roomId).emit("tab:host-state", tabHostState(widgetId, host));
    notifyTabViewers(widgetId);
  });

  socket.on("tab:unhost", ({ widgetId } = {}) => {
    if (!widgetId || typeof widgetId !== "string") return;
    const host = tabHosts.get(widgetId);
    if (!host || host.hostId !== socket.id) return;
    tabHosts.delete(widgetId);
    const viewers = tabViewers.get(widgetId);
    // Explicit stop withdraws ALL previous watcher state.
    if (viewers) tabViewers.delete(widgetId);
    clearRtcPeers(widgetId);
    io.to(host.roomId).emit("tab:host-state", tabHostState(widgetId, null));
  });

  // A viewer asks the current host for a direct (serverless-media) connection.
  socket.on("rtc:request", ({ widgetId } = {}) => {
    const roomId = socket.data.roomId;
    if (!roomId || typeof widgetId !== "string") return;
    const host = tabHosts.get(widgetId);
    if (!host || host.roomId !== roomId || host.hostId === socket.id) {
      socket.emit("rtc:unavailable", { widgetId });
      return;
    }
    const target = io.sockets.sockets.get(host.hostId);
    if (!target || !isInJoinedRoom(target, roomId)) {
      socket.emit("rtc:unavailable", { widgetId });
      return;
    }
    rtcPeerSet(widgetId).add(socket.id);
    target.emit("rtc:peer", { widgetId, peerId: socket.id });
  });

  // Relay one SDP/ICE message: host -> requested peer, or peer -> host only.
  socket.on("rtc:signal", ({ widgetId, target, signal } = {}) => {
    const roomId = socket.data.roomId;
    if (!roomId || typeof widgetId !== "string" || widgetId.length > 128 ||
        typeof target !== "string" || !target || target.length > 128) return;
    if (!signal || typeof signal !== "object" || Array.isArray(signal)) return;
    if (!["offer", "answer", "candidate"].includes(signal.type)) return;
    let encoded;
    try { encoded = JSON.stringify(signal); } catch { return; }
    if (typeof encoded !== "string" || encoded.length > 65536) return;
    const host = tabHosts.get(widgetId);
    if (!host || host.roomId !== roomId) return;
    const peers = rtcPeers.get(widgetId);
    if (!peers) return;
    const destination = io.sockets.sockets.get(target);
    if (!destination || !isInJoinedRoom(destination, roomId)) return;
    if (socket.id === host.hostId) {
      // Only peers that actually requested this widget may receive an offer.
      if (!peers.has(target)) return;
    } else if (!peers.has(socket.id) || target !== host.hostId) {
      return;
    }
    destination.emit("rtc:signal", { widgetId, from: socket.id, signal });
  });

  socket.on("rtc:leave", ({ widgetId } = {}) => {
    if (typeof widgetId !== "string") return;
    const peers = rtcPeers.get(widgetId);
    if (!peers || !peers.delete(socket.id)) return;
    if (peers.size === 0) rtcPeers.delete(widgetId);
    const host = tabHosts.get(widgetId);
    const target = host && io.sockets.sockets.get(host.hostId);
    if (target) target.emit("rtc:peer-left", { widgetId, peerId: socket.id });
  });


  // === Chat ===
  socket.on("chat:send", (payload) => {
    const roomId = socket.data.roomId;
    if (!roomId || !payload || typeof payload.content !== "string") return;
    const content = payload.content.trim().slice(0, 2000);
    if (!content) return;
    const msg = {
      id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      type: "user",
      userId: socket.data.userId,
      userName: socket.data.userName || "Guest",
      imageUrl: socket.data.imageUrl || null,
      content,
      createdAt: new Date().toISOString(),
    };
    pushChat(roomId, msg);
    io.to(roomId).emit("chat:message", msg);
  });

  // === Voice chat signaling ===
  socket.on("voice:join", (payload) => {
    const roomId = socket.data.roomId;
    if (!roomId) return;
    socket.data.voice = true;
    socket.data.voiceName =
      (payload && typeof payload.userName === "string" && payload.userName.trim()) || "Guest";

    const peers = [];
    for (const [, s] of io.sockets.sockets) {
      if (s.id !== socket.id && s.data.roomId === roomId && s.data.voice) {
        peers.push({ id: s.id, userName: s.data.voiceName });
      }
    }
    socket.emit("voice:peers", peers);
    socket.to(roomId).emit("voice:joined", { id: socket.id, userName: socket.data.voiceName });
  });

  socket.on("voice:leave", () => {
    const roomId = socket.data.roomId;
    socket.data.voice = false;
    if (roomId) socket.to(roomId).emit("voice:left", socket.id);
  });

  socket.on("voice:signal", (msg) => {
    if (!msg || typeof msg.to !== "string" || !msg.data) return;
    const target = io.sockets.sockets.get(msg.to);
    if (sameJoinedRoom(socket, target)) target.emit("voice:signal", { from: socket.id, data: msg.data });
  });
});

  return { io, httpServer };
}

if (require.main === module) {
  // The standalone process must read Next's .env.local before authenticating
  // Clerk JWTs and querying membership; keep those secrets out of renderer JS.
  require("@next/env").loadEnvConfig(process.cwd(), process.env.NODE_ENV !== "production");
  const { httpServer } = createRealtimeServer();
  const port = parseInt(process.env.SOCKET_PORT || "3001", 10);
  httpServer.listen(port, () => {
    console.log(`Cursor socket server listening on port ${port}`);
  });
}

module.exports = { createRealtimeServer };
