"use client";

/**
 * Streaming transport selection.
 *
 *  - "p2p" (default): the host sends its captured tab directly to each viewer
 *    over WebRTC. No media server, no per-minute billing; the only cost is the
 *    host's own uplink. Signaling rides the existing authorized Socket.IO
 *    service, so pixels never touch a server.
 *  - "sfu": LiveKit. Kept for large rooms or self-hosted deployments where one
 *    uplink should fan out (see ADR-0018); never required for free streaming.
 */
export type TabTransport = "p2p" | "sfu";

export const TAB_TRANSPORT: TabTransport =
  process.env.NEXT_PUBLIC_CUBICS_TAB_TRANSPORT === "sfu" ? "sfu" : "p2p";