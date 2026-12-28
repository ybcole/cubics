"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const read = p => fs.readFileSync(path.resolve(__dirname, "../../", p), "utf8");

test("Maximize is a header double-click; the button is gone and the cursor stays an arrow", () => {
  const chrome = read("src/components/SafariTabBar.tsx");
  assert.doesNotMatch(chrome, /Maximize2|Minimize2|Maximize tab|Restore tab/);
  assert.match(chrome, /onDoubleClick=\{\(e\) => \{/);
  assert.match(chrome, /if \(\(e\.target as HTMLElement\)\.closest\("\.tab-control"\)\) return;/);
  assert.match(chrome, /onMaximize\?\.\(\)/);

  const css = read("src/app/globals.css");
  assert.match(css, /\.widget-card-header \{[\s\S]*?cursor-default;/);
  assert.doesNotMatch(css, /\.widget-card-header \{[\s\S]{0,200}cursor-grab/);
  assert.doesNotMatch(read("src/components/SpaceCanvasPage.tsx"), /cursor-move/);
});

test("Every tab header has the circular live toggle; grey off, red live", () => {
  const chrome = read("src/components/SafariTabBar.tsx");
  assert.match(chrome, /live\?: "off" \| "on" \| "unavailable"/);
  assert.match(chrome, /className=\{`live-toggle tab-control \$\{live === "on" \? "is-live" : ""\}`\}/);
  assert.match(chrome, /aria-pressed=\{live === "on"\}/);

  const css = read("src/app/globals.css");
  assert.match(css, /\.live-toggle \.live-dot \{[^}]*background: var\(--color-fg-subtle\)/);
  assert.match(css, /\.live-toggle\.is-live \.live-dot \{ background: var\(--color-success\)/);
  assert.match(css, /\.live-toggle \{[^}]*border: none;/);
  assert.doesNotMatch(css, /\.live-toggle \{[^}]*border: 1px solid/);
});

test("Cloud spaces create streaming tabs only; Home creates local tabs and has no live option", () => {
  const canvas = read("src/components/SpaceCanvasPage.tsx");
  assert.match(canvas, /const kind: Widget\["type"\] = localMode \? "iframe" : "live-tab"/);
  // No Private-tab picker remains in cloud spaces, and no live option exists in Home.
  assert.doesNotMatch(canvas, /const TabPicker|showTabPicker|label: "Private tab"|label: "Shared tab"/);
  assert.match(canvas, /if \(e\.key === "Tab"\) \{[\s\S]*?openNewTabRef\.current\?\.\(DEFAULT_TAB_URL\)/);
  // Existing cloud Private tabs are retired in place; Home local tabs still render.
  assert.match(canvas, /!localMode && widget\.type === "iframe"/);
  assert.match(canvas, /Private tabs were retired/);
  const personal = read("src/components/PersonalTabView.tsx");
  const bar = read("src/components/SafariTabBar.tsx");
  assert.match(personal, /showLive=\{\!\!onGoLive\}/);
  assert.match(bar, /showLive = true/);
  assert.match(bar, /\{showLive && \(/);
  assert.match(bar, /live-toggle tab-control/);
});

test("A new tab appears instantly; persistence runs in the background", () => {
  const canvas = read("src/components/SpaceCanvasPage.tsx");
  // The tab is inserted before the network round trip, so it is never gated
  // on PostgreSQL or Clerk latency.
  assert.match(canvas, /const optimistic: Widget = \{/);
  assert.match(canvas, /pending: true,/);
  assert.match(canvas, /setWidgets\(prev => \[\.\.\.prev, optimistic\]\);\s*\n\s*setZOrder/);
  // The client chooses the ID, so the persisted row matches the mounted tab
  // (different IDs would remount the tab, reload the page and drop the share).
  const route = read("src/app/api/spaces/[id]/widgets/route.ts");
  assert.match(route, /body\.id !== undefined/);
  assert.match(route, /\[0-9a-f\]\{8\}-\[0-9a-f\]\{4\}-\[0-9a-f\]\{4\}/);
  assert.match(route, /Invalid widget ID/);
  assert.match(route, /\.\.\.\(widgetId \? \{ id: widgetId \} : \{\}\)/);
  // The authority cannot grant a share slot before the row exists: hosting
  // waits for the save, local browsing starts immediately.
  const streamed = read("src/components/StreamedTabView.tsx");
  assert.match(streamed, /const pendingCreate = widget\.pending === true/);
  assert.match(streamed, /if \(!hosting \|\| pendingCreate\) return;/);
  // Closing an optimistic tab before the save settles must not resurrect it.
  assert.match(canvas, /cancelledCreatesRef\.current\.delete\(widgetId\)/);
});

test("Sharing pauses in place: the tab stays, viewers see who paused", () => {
  const streamed = read("src/components/StreamedTabView.tsx");
  // Pause keeps the tab mounted; only the host slot and capture stop.
  assert.match(streamed, /const stopHosting = useCallback\(\(\) => \{\s*setHosting\(false\);\s*setActive\(false\);/s);
  assert.match(streamed, /const \[started, setStarted\] = useState\(liveByDefault\)/);
  assert.match(streamed, /\) : started \? \(/);
  // Live tabs share as soon as they exist.
  // Live tabs are live on mount: no button, no callback, no gate.
  assert.match(streamed, /const liveByDefault = !!widget\.url && isCreator/);
  assert.match(streamed, /const \[hosting, setHosting\] = useState\(liveByDefault\)/);
  assert.match(streamed, /const \[started, setStarted\] = useState\(liveByDefault\)/);
  assert.doesNotMatch(streamed, /autoHost|autoStartedRef/);
  // Viewers are told who paused.
  assert.match(streamed, /lastHostNameRef\.current = hostState\.hostName/);
  assert.match(streamed, /\{lastHostNameRef\.current\} paused sharing this tab/);
  assert.match(streamed, /live=\{hosting \? "on"/);
  assert.match(streamed, /onToggleLive=\{hosting \? stopHosting : startHosting\}/);
});

test("Personal and Live are one tab: the circle converts the box and starts hosting", () => {
  const personal = read("src/components/PersonalTabView.tsx");
  assert.match(personal, /onGoLive\?: \(url: string\) => void/);
  assert.match(personal, /const canGoLive = !!onGoLive && !!currentUrl && currentUrl !== "about:blank"/);
  assert.match(personal, /live=\{canGoLive \? "off" : "unavailable"\}/);

  const canvas = read("src/components/SpaceCanvasPage.tsx");
  assert.match(canvas, /const convertToLive = useCallback/);
  assert.match(canvas, /body: JSON\.stringify\(\{ title, url, type: "live-tab", x: source\.x, y: source\.y, w: source\.w, h: source\.h \}\)/);
  assert.match(canvas, /await deleteWidget\(id\)/);
  assert.match(canvas, /await deleteWidget\(id\)/);
  assert.match(canvas, /onGoLive=\{localMode \? undefined : \(url\) => onGoLive\(widget\.id, url\)\}/);
});