"use strict";

/** M05: Server-owned viewer redaction; never relay raw Personal navigation.
 * Only a streaming widget may disclose anything to spectators, and even then
 * the URL is withheld (the stream carries the pixels). Retired shared/legacy
 * widgets fall back to the private shape, so unknown kinds fail closed.
 */
function isPersonalWidget(widget) {
  return !!widget && widget.type !== "live-tab";
}
function redactWidgetForViewer(widget, authenticatedUserId) {
  if (!widget || typeof widget !== "object") throw new TypeError("Widget required");
  const ownerCanView = typeof authenticatedUserId === "string" &&
    authenticatedUserId.length > 0 && widget.createdBy === authenticatedUserId;
  if (ownerCanView) return { ...widget };
  if (isPersonalWidget(widget)) {
    return { ...widget, title: "Private tab", url: "about:blank" };
  }
  return { ...widget, title: "Streaming tab", url: "about:blank" };
}
module.exports = { isPersonalWidget, redactWidgetForViewer };
