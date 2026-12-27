"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const root=path.resolve(__dirname,"../..");
const read=p=>fs.readFileSync(path.join(root,p),"utf8");
test("member-sharing API does not expose emails or arbitrary profile data",()=>{
  const source=read("src/app/v1/workspaces/[id]/members/route.ts");
  assert.match(source,/getRoomAccess/);
  assert.match(source,/!canView/);
  assert.match(source,/displayName/);
  assert.doesNotMatch(source,/email:\s*member/);
});
test("M13 snapshot exposes the revisioned contract and keeps viewer redaction",()=>{
  const source=read("src/app/v1/workspaces/[id]/snapshot/route.ts");
  assert.match(source,/revision:\s*room\.revision/);
  assert.match(source,/synchronization:\s*"revisioned"/);
  assert.match(source,/operations:\s*\[\]/);
  assert.match(source,/getRoomAccess/);
  assert.match(source,/redactWidgetForViewer\(widget, userId\)/);
});

test("v1 workspace widget metadata is redacted by the same server policy",()=>{
  const source=read("src/app/v1/workspaces/[id]/widgets/route.ts");
  assert.match(source,/redactWidgetForViewer\(widget, userId\)/);
  assert.match(source,/title:visible.title/);
  assert.match(source,/safeUrl = url.origin;/);
  assert.doesNotMatch(source,/url.origin \+ url.pathname/);
});

test("M05 media membership endpoint resolves DB widget type and verified creator",()=>{
  const source=read("src/app/api/internal/realtime/membership/route.ts");
  assert.match(source,/select: \{ createdBy: true, type: true \}/);
  assert.match(source,/media\.host\.live/);
  assert.match(source,/isLiveWidget/);
  // Retired collaborative actions must still resolve to a live widget or deny.
  assert.match(source,/media\.host\.shared/);
  assert.match(source,/control\.send/);
  assert.doesNotMatch(source,/isSharedWidget/);
  const socket=read("socket-server.cjs");
  assert.match(socket,/event === "tab:join" \|\| event === "rtc:request" \|\| event === "rtc:signal"/);
  assert.match(socket,/socket\.on\("rtc:signal"/);
  assert.match(socket,/socket\.on\("rtc:request"/);
  assert.doesNotMatch(socket,/tab:input/);
  assert.doesNotMatch(socket,/sanitizeSharedInput/);
});

test("M05 LiveKit viewing cannot publish and publisher grants are widget-scoped",()=>{
  const token=read("src/app/api/livekit/token/route.ts");
  assert.match(token,/publishWidgetId/);
  assert.match(token,/canPublishWidget\(role, userId, widget\)/);
  assert.match(token,/canPublish: requestedPublisher/);
  assert.match(token,/canSubscribe: !requestedPublisher/);
  assert.match(token,/const identity = requestedPublisher/);
  assert.match(token,/memberMediaTag\(secret, roomId, userId\)/);
  assert.match(token,/ttl: "5m"/);
  const sfu=read("src/lib/live/sfu.ts");
  assert.match(sfu,/publishedIdentityMatches\(p.identity, widgetId\)/);
  assert.match(sfu,/publishWidgetTrack/);
  assert.doesNotMatch(sfu,/lp\.publishTrack\(track,[\s\S]*?(?=\n  private find)/);
});

test("M05 unsafe legacy WebRTC and unauthoritative input endpoints are retired",()=>{
  const legacy=read("socket-server.cjs");
  const alternate=read("src/socket-server.ts");
  assert.doesNotMatch(legacy,/socket\.on\("sb:/);
  assert.doesNotMatch(legacy,/socket\.on\("token:/);
  assert.doesNotMatch(legacy,/socket\.on\("widget:input"/);
  assert.doesNotMatch(alternate,/cors:\s*\{\s*origin:\s*"\*"/);
  assert.doesNotMatch(alternate,/httpServer\.listen/);
  assert.match(alternate,/export \{\};/);
});

test("M05 legacy members list does not disclose email or full user record",()=>{
  const source=read("src/app/api/spaces/[id]/members/route.ts");
  assert.match(source,/include: \{ user: \{ select: \{ id: true, name: true, avatar: true \} \} \}/);
  assert.doesNotMatch(source,/email: m\.user/);
  assert.doesNotMatch(source,/m\.user\?\.email/);
  assert.match(source,/Cache-Control": "private, no-store"/);
});

test("M05 revoked room members must be disconnected from existing LiveKit media",()=>{
  const members=read("src/app/api/spaces/[id]/members/route.ts");
  assert.match(members,/await evictMediaMember\(id, target\)/);
  assert.match(members,/membership unchanged/);
  assert.match(members,/mediaRevocationPending: true/);
  const room=read("src/app/api/spaces/[id]/route.ts");
  assert.match(room,/await closeMediaRoom\(id\)/);
  const admin=read("src/lib/live/media-admin.ts");
  assert.match(admin,/RoomServiceClient/);
  assert.match(admin,/server-only/);
});

test("M05 LiveKit join webhook verifies provider signature before checking DB membership",()=>{
  const route=read("src/app/api/livekit/webhook/route.ts");
  assert.match(route,/new WebhookReceiver\(key, secret\)\.receive/);
  assert.match(route,/request\.text\(\)/);
  assert.match(route,/event\.event !== "participant_joined"/);
  assert.match(route,/memberMediaTag\(secret, roomId, room.ownerId\)/);
  assert.match(route,/canPublishWidget\(owner.role, owner.userId, widget\)/);
  assert.match(route,/await removeStaleMediaParticipant\(roomId, identity\)/);
  assert.doesNotMatch(route,/skipAuth\s*:\s*true/);
});

test("M05 Personal cloud cleanup requires owner, explicit confirmation, and URL fingerprint CAS",()=>{
  const api=read("src/app/api/spaces/[id]/widgets/[widgetId]/personal-vault/route.ts");
  assert.match(api,/export async function POST/);
  assert.match(api,/body\?\.confirmation !== "REMOVE_LEGACY_PERSONAL_URL"/);
  assert.match(api,/createHash\("sha256"\)/);
  assert.match(api,/updateMany\(/);
  assert.match(api,/createdBy: userId, type: "iframe", url: widget\.url/);
  assert.match(api,/updated\.count !== 1/);
  assert.match(api,/Cache-Control": "private, no-store"/);
});
