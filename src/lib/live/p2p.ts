"use client";

/**
 * Direct (peer-to-peer) tab streaming with no media server.
 *
 * The host adds its captured webview track to one RTCPeerConnection per viewer
 * and offers it through the existing Socket.IO signaling relay. The server only
 * forwards SDP/ICE after verifying room membership and the per-widget media
 * ACL (socket-server "rtc:*" handlers), so bandwidth and encoding stay on the
 * two peers. Free by construction: no SFU, no per-viewer cloud minute.
 *
 * STUN covers typical home/office NATs. Optional TURN relays (metered) can be
 * supplied for restrictive networks without changing the free default. TURN
 * credentials are public in a desktop client, so issue short-lived ones if you
 * enable it.
 */
import { leaveDirect, onRtc, requestDirect, sendDirectSignal } from "./hub";

const DEFAULT_STUN = "stun:stun.l.google.com:19302";

function iceServers(): RTCIceServer[] {
  const list: RTCIceServer[] = String(process.env.NEXT_PUBLIC_CUBICS_STUN_URLS ?? DEFAULT_STUN)
    .split(",")
    .map((url) => url.trim())
    .filter(Boolean)
    .map((urls) => ({ urls }));
  const turn = String(process.env.NEXT_PUBLIC_CUBICS_TURN_URLS ?? "")
    .split(",")
    .map((url) => url.trim())
    .filter(Boolean);
  if (turn.length > 0) {
    list.push({
      urls: turn,
      username: process.env.NEXT_PUBLIC_CUBICS_TURN_USERNAME || undefined,
      credential: process.env.NEXT_PUBLIC_CUBICS_TURN_CREDENTIAL || undefined,
    });
  }
  return list;
}

function createPeerConnection(): RTCPeerConnection {
  return new RTCPeerConnection({ iceServers: iceServers(), bundlePolicy: "max-bundle" });
}

function tuneSender(sender: RTCRtpSender, viewers: number) {
  try {
    const params = sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) {
      params.encodings = [{ maxBitrate: 2_200_000 }];
    } else {
      params.encodings[0].maxBitrate = 2_200_000;
      params.encodings[0].maxFramerate = 30;
    }
    // Keep text legible under congestion instead of dropping resolution.
    params.degradationPreference = "maintain-resolution";
    // Above a few viewers, halve the encode resolution to protect host uplink.
    if (viewers > 3) params.encodings[0].scaleResolutionDownBy = 2;
    void sender.setParameters(params).catch(() => {});
  } catch { /* older Chromium: keep defaults */ }
}

export interface DirectHost {
  /** Attach/replace the captured webview track; null while paused. */
  setTrack(track: MediaStreamTrack | null): void;
  close(): void;
}

interface HostPeer {
  pc: RTCPeerConnection;
  stream: MediaStream;
  queued: RTCIceCandidateInit[];
}

/** Host side: one encoded peer connection per requested viewer. */
export function hostTabDirect(widgetId: string): DirectHost {
  const peers = new Map<string, HostPeer>();
  let track: MediaStreamTrack | null = null;

  const closePeer = (peerId: string) => {
    const entry = peers.get(peerId);
    if (!entry) return;
    peers.delete(peerId);
    try { entry.pc.close(); } catch {}
  };

  const offer = async (peerId: string) => {
    const entry = peers.get(peerId);
    if (!entry) return;
    try {
      const offer = await entry.pc.createOffer();
      // Always (re)apply the local description: pause/resume renegotiates the
      // same connection instead of rebuilding it.
      await entry.pc.setLocalDescription(offer);
      const sdp = entry.pc.localDescription?.sdp ?? offer.sdp;
      if (sdp) sendDirectSignal(widgetId, peerId, { type: "offer", sdp });
    } catch {
      closePeer(peerId);
    }
  };

  const addPeer = (peerId: string) => {
    if (peers.has(peerId)) return;
    const pc = createPeerConnection();
    const entry: HostPeer = { pc, stream: new MediaStream(), queued: [] };
    peers.set(peerId, entry);
    if (track) {
      entry.stream.addTrack(track);
      tuneSender(pc.addTrack(track, entry.stream), peers.size);
    }
    pc.onicecandidate = (event) => {
      if (event.candidate) {
        sendDirectSignal(widgetId, peerId, { type: "candidate", candidate: event.candidate.toJSON() });
      }
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed" || pc.connectionState === "closed") closePeer(peerId);
    };
    if (track) void offer(peerId);
  };

  const offPeer = onRtc("peer", (message) => {
    if (message?.widgetId !== widgetId || typeof message.peerId !== "string") return;
    addPeer(message.peerId);
  });

  const offSignal = onRtc("signal", async (message) => {
    if (message?.widgetId !== widgetId || typeof message.from !== "string") return;
    const entry = peers.get(message.from);
    if (!entry) return;
    const signal = message.signal;
    if (signal?.type === "answer") {
      try {
        await entry.pc.setRemoteDescription({ type: "answer", sdp: signal.sdp });
      } catch {
        closePeer(message.from);
        return;
      }
      while (entry.queued.length > 0) {
        const candidate = entry.queued.shift();
        if (candidate) { try { await entry.pc.addIceCandidate(candidate); } catch {} }
      }
    } else if (signal?.type === "candidate") {
      if (entry.pc.remoteDescription) {
        try { await entry.pc.addIceCandidate(signal.candidate); } catch {}
      } else {
        entry.queued.push(signal.candidate);
      }
    }
  });

  const offLeft = onRtc("peer-left", (message) => {
    if (message?.widgetId === widgetId) closePeer(message.peerId);
  });

  return {
    setTrack(next) {
      if (next === track) return;
      const previous = track;
      track = next;
      for (const [peerId, entry] of peers) {
        if (previous) {
          for (const sender of entry.pc.getSenders()) {
            if (sender.track === previous) { try { entry.pc.removeTrack(sender); } catch {} }
          }
          entry.stream.removeTrack(previous);
        }
        if (next) {
          entry.stream.addTrack(next);
          tuneSender(entry.pc.addTrack(next, entry.stream), peers.size);
          void offer(peerId);
        }
      }
    },
    close() {
      offPeer();
      offSignal();
      offLeft();
      for (const entry of peers.values()) { try { entry.pc.close(); } catch {} }
      peers.clear();
      track = null;
    },
  };
}

export interface DirectViewerOptions {
  onStream(stream: MediaStream | null): void;
  onState(state: "connecting" | "live" | "failed"): void;
}

/** Viewer side: negotiates one receive-only connection to the stream host. */
export function watchTabDirect(widgetId: string, options: DirectViewerOptions): () => void {
  const pc = createPeerConnection();
  const queued: RTCIceCandidateInit[] = [];
  let hostId: string | null = null;
  let closed = false;
  let retries = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  const fail = () => {
    if (closed) return;
    options.onState("failed");
  };

  const request = () => {
    if (closed) return;
    requestDirect(widgetId);
  };

  const offSignal = onRtc("signal", async (message) => {
    if (closed || message?.widgetId !== widgetId || typeof message.from !== "string") return;
    // Only the registered host originates offers for this widget.
    if (!hostId) hostId = message.from;
    if (message.from !== hostId) return;
    const signal = message.signal;
    if (signal?.type === "offer") {
      try {
        await pc.setRemoteDescription({ type: "offer", sdp: signal.sdp });
      } catch { fail(); return; }
      while (queued.length > 0) {
        const candidate = queued.shift();
        if (candidate) { try { await pc.addIceCandidate(candidate); } catch {} }
      }
      try {
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        const sdp = pc.localDescription?.sdp ?? answer.sdp;
        if (sdp && hostId) sendDirectSignal(widgetId, hostId, { type: "answer", sdp });
      } catch { fail(); }
    } else if (signal?.type === "candidate") {
      if (pc.remoteDescription) {
        try { await pc.addIceCandidate(signal.candidate); } catch {}
      } else {
        queued.push(signal.candidate);
      }
    }
  });

  // The host may not have registered its capture yet: retry the request a few
  // times instead of failing the tab on a startup race.
  const offUnavailable = onRtc("unavailable", (message) => {
    if (message?.widgetId !== widgetId) return;
    if (retries >= 5) return fail();
    retries += 1;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = setTimeout(request, 1200);
  });

  pc.ontrack = (event) => {
    if (closed) return;
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    options.onStream(event.streams[0] ?? new MediaStream([event.track]));
    options.onState("live");
  };
  pc.onicecandidate = (event) => {
    if (!event.candidate || !hostId) return;
    sendDirectSignal(widgetId, hostId, { type: "candidate", candidate: event.candidate.toJSON() });
  };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === "failed") fail();
  };

  options.onState("connecting");
  request();

  return () => {
    closed = true;
    if (retryTimer) clearTimeout(retryTimer);
    offSignal();
    offUnavailable();
    leaveDirect(widgetId);
    try { pc.close(); } catch {}
    queued.length = 0;
  };
}