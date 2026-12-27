"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const main = fs.readFileSync(path.resolve(__dirname, "../../electron/main.js"), "utf8");

test("M10 guest webviews stay at 100% so Home tabs match space tab content scale", () => {
  assert.match(main, /const resetGuestZoom = \(\) => \{/);
  assert.match(main, /guest\.getZoomFactor\(\) - 1/);
  assert.match(main, /guest\.setZoomFactor\(1\)/);
  assert.match(main, /guest\.on\("zoom-changed", \(event\) => \{ event\.preventDefault\(\); resetGuestZoom\(\); \}\)/);
  assert.match(main, /guest\.on\("did-finish-load", resetGuestZoom\)/);
  assert.match(main, /guest\.on\("did-navigate", resetGuestZoom\)/);
  // Personal and streaming hosts keep identical explicit guest sizing.
  for (const file of ["src/components/PersonalTabView.tsx", "src/components/StreamedTabView.tsx"]) {
    const source = fs.readFileSync(path.resolve(__dirname, "../../", file), "utf8");
    assert.match(source, /className="w-full h-full border-0"/);
    assert.match(source, /width: guestBox \? `\$\{guestBox\.width\}px` : "100%"/);
    assert.match(source, /height: guestBox \? `\$\{guestBox\.height\}px` : "100%"/);
  }
});
