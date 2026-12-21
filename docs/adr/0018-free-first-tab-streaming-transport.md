# ADR-0018 — Free-first tab streaming: direct P2P transport with an optional SFU scale tier

- **Status:** Accepted in source 2026-12-17; native multi-client acceptance pending
- **Supersedes:** the LiveKit-only transport assumption in ADR-0004/ADR-0008 (media grants and privacy invariants are unchanged)
- **Work:** M18.09, M18.10, M18.E1, M18.E2

## Context

Tab streaming currently publishes a captured webview track to a LiveKit SFU.
LiveKit itself is Apache-2.0 and free to self-host, but the managed Cloud tier is
billed per connection-minute. A product whose only transport is a metered SFU
cannot promise unlimited free streaming, and a self-hosted SFU still costs a
server and egress.

The streamed object is a desktop tab, usually with a small audience. That makes
server-side fan-out mostly unnecessary: the host already has the pixels, and
each viewer will pay their own downlink anyway. Paying a relay to duplicate a
track that a handful of peers could receive directly is the expensive default.

Collaborative "Shared tab" control is also retired. It required remote input
injection into another user's webview, a `control.send` grant and a separate
temporary browser profile. The product is streaming: the owner drives, viewers
watch. Removing it deletes a whole remote-input attack surface.

## Decision

1. **Direct (P2P) tab streaming is the default transport.**
   - The host captures its tab as today (`src/lib/live/capture.ts`) and attaches
     that `MediaStreamTrack` to one `RTCPeerConnection` per viewer
     (`src/lib/live/p2p.ts`). Encoded media travels host → viewer; it never
     touches Cubics servers.
   - Signaling (`rtc:request`, `rtc:signal`, `rtc:leave`) rides the existing
     authenticated Socket.IO service. The event middleware verifies room
     membership plus the per-widget `media.view` ACL, and the relay pins each
     message to the registered host, a peer that actually requested that
     widget, and the sender's room. SDP/ICE payloads are typed and capped at
     64 KiB.
   - The host caps its sender at ~2.2 Mbps with `maintain-resolution` and
     halves encode resolution above three viewers, so the free default has a
     predictable uplink ceiling.
   - STUN is free and enabled by default. TURN is opt-in
     (`NEXT_PUBLIC_CUBICS_TURN_*`) for symmetric-NAT pairs and is documented as
     metered, since TURN credentials are public in a desktop client and should
     be short-lived if enabled.
2. **LiveKit remains available as an optional scale tier, never a requirement.**
   `NEXT_PUBLIC_CUBICS_TAB_TRANSPORT=sfu` keeps the existing publisher/subscriber
   path and its grants. Deploying that tier with **self-hosted LiveKit OSS** is
   the recommended zero-licence-fee option for large rooms; LiveKit Cloud is
   optional and is the only metered choice.
3. **Collaborative Shared tabs are retired.**
   - `shared-browser` and legacy `tab-share` widgets can no longer be created;
     existing rows render an inert "tab type was retired" notice.
   - `media.host.shared` and `control.send` always deny; `canPublishWidget`
     grants only a streaming widget's creator.
   - `tab:input`, the remote-input sanitizer and the viewer input overlay are
     removed. `tab:host` accepts `kind: "live"` only.
4. **Privacy invariants are unchanged and slightly stronger.**
   - Personal URLs still live only in the OS vault; personal widget rows never
     receive any media grant.
   - Spectator reads redact every widget URL, including streaming ones; the
     stream carries the pixels, not the address.
   - No SFU token or service credential is needed for the default transport.

## Consequences

- **Cost:** $0 in media infrastructure for the default path: no SFU, no
  connection-minute meter, no relay egress. The host's uplink and CPU are the
  real ceiling (`viewers × ~2 Mbps`), bounded by sender parameters and share
  pause.
- **Latency/quality:** one hop less than an SFU; quality is per-peer congestion
  controlled. A host behind symmetric NAT without TURN may fail to connect;
  the viewer then shows "Direct stream unavailable" and can retry. TURN or the
  SFU tier covers those rooms.
- **Security:** the server still authorizes who may publish and who may watch;
  it just stops carrying media. The retired Shared input path removes remote
  keystrokes/clicks entirely.
- **Operations:** no media service is required to run Cubics. Self-hosting the
  SFU tier is a drop-in LiveKit URL/key change.

## Rollback

Set `NEXT_PUBLIC_CUBICS_TAB_TRANSPORT=sfu` and rebuild the client: the existing
LiveKit path and grants are intact. Legacy Shared widgets stay inert either
way; restoring collaborative control would require a new ADR and a replaced
input-authorization design.

## Evidence and open work

- Source: `src/lib/live/p2p.ts`, `src/lib/live/transport.ts`, `hub.ts` RTC
  helpers, `socket-server.cjs` relay, `StreamedTabView.tsx` transport branch.
- Tests: `scripts/security/free-tab-streaming.test.cjs`,
  `scripts/security/realtime-isolation.test.cjs` (host-only offers, requested
  peers, same-room relay, oversized/malformed drops), grant/policy/privacy
  tests updated for retirement.
- Still required: two-machine (macOS + Windows) P2P acceptance over real NATs,
  TURN fallback qualification, and a measured viewer-count/uplink budget.