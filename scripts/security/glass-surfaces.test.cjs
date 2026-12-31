"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const read = p => fs.readFileSync(path.resolve(__dirname, "../../", p), "utf8");

test("Search bar and suggestions are glass; chat and other menus are opaque", () => {
  const css = read("src/app/globals.css");
  // Glass recipe belongs to the search bar and its suggestions.
  assert.match(css, /\.hud-glass \{\s*background: rgba\(255, 255, 255, 0\.6\);\s*-webkit-backdrop-filter: blur\(18px\) saturate\(160%\);/);
  assert.doesNotMatch(css, /\.hud-glass,\s*\.app-tooltip/);
  assert.doesNotMatch(css, /\.menu,\s*\.chat-panel/);
  // Menus, tooltips, chat panel/composer and modal shells are opaque.
  assert.match(css, /\.menu,\s*\.app-tooltip,\s*\.chat-panel:not\(\.chat-panel-idle\),\s*\.chat-composer \{\s*background: var\(--color-canvas\);\s*-webkit-backdrop-filter: none;[\s\S]*?border: 1px solid var\(--color-line\);/);
  assert.doesNotMatch(css, /\.modal \{\s*background: rgba\(255, 255, 255, 0\.6\)/);
  assert.match(css, /\.modal \{\s*@apply flex flex-col[^}]*bg-canvas/);
  // Chat bubbles/status/model row are flat and opaque.
  assert.match(css, /\.chat-bubble \{[^}]*background: var\(--chat-other-bg\)/);
  assert.match(css, /\.chat-bubble-self \{ background: var\(--chat-self-bg\)/);
  assert.match(css, /\.chat-status \{ @apply inline-block[^}]*bg-hover/);
  assert.match(css, /\.chat-ai-select \{[^}]*bg-transparent/);
  assert.match(css, /\.menu\.search-suggestions \{[\s\S]*?background: rgba\(255, 255, 255, 0\.6\);[\s\S]*?backdrop-filter: blur\(18px\) saturate\(160%\);/);
  assert.doesNotMatch(css, /\.chat-bubble::before/);
  // Reduced transparency affects the glass surfaces.
  assert.match(css, /@media \(prefers-reduced-transparency: reduce\) \{\s*\.hud-glass \{/);
});

test("HUD menus are opaque while address suggestions use the glass surface", () => {
  const header = read("src/components/AppHeader.tsx");
  const address = read("src/components/AddressField.tsx");
  assert.match(header, /className="menu absolute right-0 top-full/);
  assert.match(header, /className="menu pointer-events-auto fixed/);
  assert.doesNotMatch(header, /hud-glass/);
  assert.match(address, /hud-glass/);
  assert.match(address, /role="listbox"/);
  assert.match(address, /floating \? "[^"]*menu search-suggestions/);
  assert.match(address, /"menu search-suggestions absolute left-0 right-0 top-full[^"]*"/);
});

test("History dropdown inside chat uses the opaque menu surface", () => {
  const page = read("src/components/SpaceCanvasPage.tsx");
  const css = read("src/app/globals.css");
  assert.match(page, /className="menu chat-history-menu absolute right-3 top-11 z-30/);
  // No nested glass override for chat menus.
  assert.doesNotMatch(css, /\.chat-panel \.menu[^{]*backdrop-filter/);
});
