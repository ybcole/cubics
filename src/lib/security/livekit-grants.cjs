"use strict";

// Server-owned publish rights. Only an existing streaming widget may be
// published, and only by its creator: a personal browser or an arbitrary room
// member never acquires a publisher identity. Collaborative shared tabs are
// retired and receive no grant at all.
function canPublishWidget(role, userId, widget) {
  if (!["OWNER", "ADMIN", "MEMBER"].includes(role) ||
      typeof userId !== "string" || !userId || !widget) return false;
  return widget.type === "live-tab" && widget.createdBy === userId;
}
function publishedIdentityMatches(identity, widgetId) {
  return typeof widgetId === "string" && widgetId.length > 0 &&
    typeof identity === "string" && identity.startsWith("host:" + widgetId + ":");
}
module.exports = { canPublishWidget, publishedIdentityMatches };
