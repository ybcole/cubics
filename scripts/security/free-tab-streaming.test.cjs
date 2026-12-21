"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const read = p => fs.readFileSync(path.resolve(__dirname, "../../", p), "utf8");

test("ADR-0018 selects direct P2P as the free default with an optional SFU tier", () => {
  const adr = read("docs/adr/0018-free-first-tab-streaming-transport.md");
  assert.match(adr, /Status.*Accepted/);
  assert.match(adr, /peer-to-peer|P2P/i);
  assert.match(adr, /no media server|no connection-minute|media infrastructure/i);
  assert.match(adr, /LiveKit/);
  assert.match(adr, /rollback|Rollback/i);
});

test("P2P is the default transport and needs no LiveKit session", () => {
  const transport = read("src/lib/live/transport.ts");
  assert.match(transport, /export const TAB_TRANSPORT: TabTransport =/);
  assert.match(transport, /NEXT_PUBLIC_CUBICS_TAB_TRANSPORT === "sfu" \? "sfu" : "p2p"/);
  const p2p = read("src/lib/live/p2p.ts");
  // Free path: no SFU client, no token fetch, no LiveKit type.
  assert.doesNotMatch(p2p, /livekit|acquireSession|publishWidgetTrack|\/api\/livekit/);
  // Signaling goes through the shared, server-authorized socket.
  assert.match(p2p, /import \{ leaveDirect, onRtc, requestDirect, sendDirectSignal \} from "\.\/hub"/);
  assert.match(p2p, /export function hostTabDirect\(widgetId: string\): DirectHost/);
  assert.match(p2p, /export function watchTabDirect\(widgetId: string, options: DirectViewerOptions\)/);
  // The host keeps its own uplink bounded instead of relying on a metered tier.
  assert.match(p2p, /params\.encodings\[0\]\.maxBitrate = 2_200_000/);
  assert.match(p2p, /params\.degradationPreference = "maintain-resolution"/);
  // Free by default; TURN is opt-in for restrictive NATs.
  assert.match(p2p, /stun:stun\.l\.google\.com:19302/);
  assert.match(p2p, /NEXT_PUBLIC_CUBICS_TURN_URLS/);
});

test("the signaling relay is pinned to the host, requested peers and one room", () => {
  const socket = read("socket-server.cjs");
  assert.match(socket, /socket\.on\("rtc:request"/);
  assert.match(socket, /socket\.on\("rtc:signal"/);
  assert.match(socket, /socket\.on\("rtc:leave"/);
  assert.match(socket, /rtcPeerSet\(widgetId\)\.add\(socket\.id\)/);
  // Host -> requested peer only; peer -> host only; both must be in the room.
  assert.match(socket, /if \(socket\.id === host\.hostId\) \{/);
  assert.match(socket, /if \(!peers\.has\(target\)\) return;/);
  assert.match(socket, /else if \(!peers\.has\(socket\.id\) \|\| target !== host\.hostId\)/);
  assert.match(socket, /if \(!destination \|\| !isInJoinedRoom\(destination, roomId\)\) return;/);
  // Media payloads are bounded and typed.
  assert.match(socket, /encoded\.length > 65536/);
  assert.match(socket, /\["offer", "answer", "candidate"\]\.includes\(signal\.type\)/);
  // Direct peer messages ride the same per-event membership/ACL middleware.
  assert.match(socket, /event === "rtc:signal"\)/);
  assert.match(socket, /event === "rtc:request" \|\| event === "rtc:signal"/);
  // Media itself never transits the server.
  assert.doesNotMatch(socket, /rtc:.*track|emit\("rtc:media"/);
});

test("the streamed tab uses the transport branch on both host and viewer", () => {
  const view = read("src/components/StreamedTabView.tsx");
  assert.match(view, /import \{ hostTabDirect, watchTabDirect, type DirectHost \} from "@\/lib\/live\/p2p"/);
  assert.match(view, /import \{ TAB_TRANSPORT \} from "@\/lib\/live\/transport"/);
  assert.match(view, /directHostRef\.current\?\.setTrack\(cap\.track\)/);
  assert.match(view, /const published = await publishWidgetTrack\(/);
  assert.match(view, /watchTabDirect\(widget\.id, \{/);
  assert.match(view, /if \(!streaming \|\| TAB_TRANSPORT !== "sfu"\) return;/);
  assert.match(view, /if \(!streaming \|\| TAB_TRANSPORT !== "p2p"\) return;/);
});

test("collaborative Shared tabs are retired everywhere", () => {
  const types = read("src/types/index.ts");
  assert.match(types, /iframe" \| "tab-share" \| "shared-browser" \| "live-tab"/);
  // Creation is limited to Personal and streaming tabs.
  const route = read("src/app/api/spaces/[id]/widgets/route.ts");
  assert.match(route, /const kinds = new Set\(\["iframe", "live-tab"\]\)/);
  assert.doesNotMatch(route, /"shared-browser", "live-tab"\]/);
  // The picker offers no Shared option and the legacy card is gone.
  const canvas = read("src/components/SpaceCanvasPage.tsx");
  assert.doesNotMatch(canvas, /label: "Shared tab"|onShared|TabShareCard/);
  assert.equal(fs.existsSync(path.resolve(__dirname, "../../src/components/TabShareWidget.tsx")), false);
  assert.match(canvas, /This tab type was retired/);
  // No grants and no remote input survive.
  const grants = read("src/lib/security/livekit-grants.cjs");
  assert.doesNotMatch(grants, /shared-browser/);
  const policy = read("src/lib/security/room-policy.cjs");
  assert.doesNotMatch(policy, /case "media\.host\.shared"/);
  assert.doesNotMatch(policy, /case "control\.send"/);
  const socket = read("socket-server.cjs");
  assert.doesNotMatch(socket, /sanitizeSharedInput|tab:input/);
  const hub = read("src/lib/live/hub.ts");
  assert.doesNotMatch(hub, /sendTabInput|onTabInput/);
  // Legacy rows still redact to the private shape (fail closed).
  const privacy = read("src/lib/security/widget-privacy.cjs");
  assert.match(privacy, /function isPersonalWidget\(widget\) \{\s*return !!widget && widget\.type !== "live-tab";/);
});

test("the environment documents the transport switch without leaking secrets", () => {
  const env = read(".env.example");
  assert.match(env, /NEXT_PUBLIC_CUBICS_TAB_TRANSPORT=p2p/);
  assert.match(env, /NEXT_PUBLIC_CUBICS_STUN_URLS="?stun:/);
  assert.match(env, /#\s*NEXT_PUBLIC_CUBICS_TURN_URLS=/);
  // TURN credentials are public in a desktop client; they must be opt-in.
  assert.match(env, /short-lived|public|opt-in|metered/i);
});