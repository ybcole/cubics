"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const read = p => fs.readFileSync(path.resolve(__dirname, "../../", p), "utf8");

test("Safari tab toolbar has close, live toggle, back, forward, centered hostname and inline reload", () => {
  const chrome = read("src/components/SafariTabBar.tsx");
  assert.match(chrome, /<AddressField/);
  const bar = chrome + read("src/components/AddressField.tsx");
  assert.match(bar, /siteLabel\(url\)/);
  assert.match(bar, /url\.hostname\.replace/);
  assert.match(bar, /!grid-cols-\[32px_minmax\(0,1fr\)_auto\]/);
  assert.match(bar, /aria-label="Close tab"/);
  // No maximize button; double-clicking the header (not a control) maximizes.
  assert.doesNotMatch(bar, /Maximize2|Minimize2|Maximize tab|Restore tab/);
  assert.match(bar, /onDoubleClick=/);
  assert.match(bar, /closest\("\.tab-control"\)/);
  // Circular live control right of the URL field (grey -> red).
  assert.match(bar, /className=\{`live-toggle tab-control/);
  assert.match(bar, /aria-pressed=\{live === "on"\}/);
  assert.match(bar, /aria-label="Back"/);
  assert.match(bar, /aria-label="Forward"/);
  assert.match(bar, /aria-label="Reload"/);
  assert.doesNotMatch(bar, /Trash2|GripVertical|aria-label="Remove tab"/);
  assert.match(bar, /className="btn-icon-sm tab-control absolute right-1 top-1\/2/);
  assert.match(bar, /setEditing\(true\)/);
  assert.match(bar, /inputRef\.current\?\.select\(\)/);
  assert.match(bar, /editing \? "text-left" : "text-center"/);
  assert.match(bar, /inputRef\.current\?\.blur\(\)/);
  assert.match(bar, /if \(e\.key === "Escape"\)/);
  assert.match(bar, /onNavigate\(next\)/);
  assert.match(bar, /SEARCH_RESULTS_URL \+ encodeURIComponent\(raw\)/);
  assert.match(bar, /URL_INPUT_RE\.test\(raw\)/);
  assert.match(bar, /suggestAddress\(query\)/);
  assert.match(bar, /\}, 200\);/);
  assert.match(bar, /role="listbox"/);
  assert.match(bar, /e\.key === "ArrowDown"/);
  assert.doesNotMatch(bar, /suggestqueries\.google\.com|duckduckgo\.com/);
});
test("Personal and streaming tabs use ONE Safari header and keep drag cancellation", () => {
  const personal = read("src/components/PersonalTabView.tsx");
  const streamed = read("src/components/StreamedTabView.tsx");
  const canvas = read("src/components/SpaceCanvasPage.tsx");
  assert.match(personal, /<SafariTabBar/);
  assert.match(streamed, /<SafariTabBar/);
  assert.equal((streamed.match(/<SafariTabBar/g) || []).length, 1);
  assert.doesNotMatch(streamed, /aria-label="Tab URL"/);
  assert.doesNotMatch(streamed, /clearSharedBrowsing|className="widget-card-header"/);
  assert.doesNotMatch(personal, /clearPersonalBrowsing|className="widget-card-header"/);
  assert.match(canvas, /cancel="\.tab-control"/);
  assert.match(personal, /writePersonalNavigation/);
  assert.doesNotMatch(personal, /src=\{widget\.url\}/);
  assert.match(streamed, /<ViewerSurface/);
  // The live control is the header circle only: no floating "Streaming…"
  // label, dot panel or Pause/Resume text over the page.
  assert.doesNotMatch(streamed, /sharingLabel|status-dot|watched|Pause streaming this tab/);
  assert.match(read("src/components/SafariTabBar.tsx"), /live-toggle tab-control/);
});
