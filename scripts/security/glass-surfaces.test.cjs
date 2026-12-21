"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const read = p => fs.readFileSync(path.resolve(__dirname, "../../", p), "utf8");

test("One glass recipe covers every floating surface; the search bar is the reference", () => {
  const css = read("src/app/globals.css");
  // Shared recipe lists HUD chrome, tooltips, menus/autosuggestions and chat.
  assert.match(css, /\.hud-glass,\s*\.app-tooltip,\s*\.menu,\s*\.chat-panel:not\(\.chat-panel-idle\),\s*\.chat-composer \{/);
  assert.match(css, /background: rgba\(255, 255, 255, 0\.6\)/);
  assert.match(css, /blur\(18px\) saturate\(160%\)/);
  // Modal shell opts into the same recipe (it keeps its 12px radius).
  assert.match(css, /\.modal \{\s*background: rgba\(255, 255, 255, 0\.6\);/);
  assert.match(css, /\.modal \{\s*background: rgba\(255, 255, 255, 0\.6\);\s*-webkit-backdrop-filter: blur\(18px\)/);
  // Reduced-transparency fallback covers menus and modals.
  assert.match(css, /\.hud-glass, \.app-tooltip, \.menu, \.chat-panel:not\(\.chat-panel-idle\), \.chat-composer \{/);
  assert.match(css, /@media \(prefers-reduced-transparency: reduce\) \{\s*\.modal \{/);
});

test("Address autosuggestions are menu surfaces, so they inherit the glass", () => {
  const address = read("src/components/AddressField.tsx");
  assert.match(address, /role="listbox"/);
  assert.match(address, /floating \? "[^"]*menu/);
  assert.match(address, /"menu absolute left-0 right-0 top-full[^"]*"/);
});