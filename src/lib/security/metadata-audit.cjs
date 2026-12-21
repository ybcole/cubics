"use strict";

// Intentionally read-only and redacted: this can run against a real database
// without exposing customer browsing URLs, widget titles or user IDs.
function assessWidgetMetadata(widget) {
  if (!widget || typeof widget !== "object") throw new TypeError("Invalid widget");
  const personal = widget.type !== "live-tab";
  const hasUrl = typeof widget.url === "string" &&
    widget.url !== "about:blank" && widget.url !== "tab-share" && widget.url !== "";
  const title = typeof widget.title === "string" && widget.title.trim().length > 0
    ? widget.title : "";
  const genericTitle = widget.type === "live-tab" ? "Streaming tab" : "Private tab";
  return {
    personalUrlStored: personal && hasUrl,
    personalTitleStored: personal && title !== genericTitle,
    liveUrlStored: widget.type === "live-tab" && hasUrl,
    liveTitleStored: widget.type === "live-tab" && title !== genericTitle,
    profileIdInSyncedMetadata: /bp1_[a-f0-9]{40}/.test(String(widget.url || "") + " " + title),
  };
}
function createAggregate() {
  return {
    rowsInspected:0, personalUrlStored:0, personalTitleStored:0,
    liveUrlStored:0, liveTitleStored:0,
    profileIdInSyncedMetadata:0,
  };
}
function countWidget(aggregate, widget) {
  const assessed=assessWidgetMetadata(widget);
  aggregate.rowsInspected++;
  for(const [key,value] of Object.entries(assessed)) if(value) aggregate[key]++;
  return aggregate;
}
module.exports={assessWidgetMetadata,createAggregate,countWidget};
