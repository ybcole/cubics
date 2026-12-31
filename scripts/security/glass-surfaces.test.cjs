"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const read = p => fs.readFileSync(path.resolve(__dirname, "../../", p), "utf8");

test("Search bar, suggestions, chat, menus and modals use glassmorphism", () => {
  const css = read("src/app/globals.css");
  // Glass recipe belongs to the search bar and its suggestions.
  assert.match(css, /\.hud-glass \{[\s\S]*?background: linear-gradient\(135deg, rgba\(255, 255, 255, 0\.82\), rgba\(255, 255, 255, 0\.68\)\);[\s\S]*?backdrop-filter: blur\(24px\) saturate\(170%\);/);
  assert.doesNotMatch(css, /\.hud-glass,\s*\.app-tooltip/);
  assert.doesNotMatch(css, /\.menu,\s*\.chat-panel/);
  // Menus, tooltips and chat share the glass recipe.
  assert.match(css, /\.menu,\s*\.app-tooltip,\s*\.chat-panel:not\(\.chat-panel-idle\),\s*\.chat-composer \{[\s\S]*?background: linear-gradient\(135deg, rgba\(255, 255, 255, 0\.82\), rgba\(255, 255, 255, 0\.68\)\);[\s\S]*?backdrop-filter: blur\(24px\) saturate\(170%\);/);
  assert.match(css, /\.modal,\s*\.modal-settings,[\s\S]*?background: linear-gradient\(135deg, rgba\(255, 255, 255, 0\.82\), rgba\(255, 255, 255, 0\.68\)\);/);
  assert.match(css, /\.chat-bubble \{\s*background: rgba\(255, 255, 255, 0\.5\);/);
  assert.match(css, /\.modal-settings \{[\s\S]*?background: linear-gradient\(135deg, rgba\(255, 255, 255, 0\.92\), rgba\(255, 255, 255, 0\.82\)\);/);
  assert.doesNotMatch(css, /\.modal \{\s*background: rgba\(255, 255, 255, 0\.6\)/);
  assert.match(css, /\.modal \{\s*@apply flex flex-col[^}]*bg-canvas/);
  // Chat bubbles/status/model row are flat and opaque.
  assert.match(css, /\.chat-bubble \{[^}]*background: var\(--chat-other-bg\)/);
  assert.match(css, /\.chat-bubble-self \{ background: var\(--chat-self-bg\)/);
  assert.match(css, /\.chat-status \{ @apply inline-block[^}]*bg-hover/);
  assert.match(css, /\.chat-ai-select \{[^}]*bg-transparent/);
  assert.match(css, /\.menu\.search-suggestions \{[\s\S]*?background: linear-gradient\(135deg, rgba\(255, 255, 255, 0\.82\), rgba\(255, 255, 255, 0\.68\)\);[\s\S]*?backdrop-filter: blur\(24px\) saturate\(170%\);/);
  assert.doesNotMatch(css, /\.chat-bubble::before/);
  // Reduced transparency falls glass surfaces back to solid canvas.
  assert.match(css, /@media \(prefers-reduced-transparency: reduce\) \{\s*\.hud-glass \{/);
  assert.match(css, /@media \(prefers-reduced-transparency: reduce\) \{\s*\.menu,[\s\S]*?background: var\(--color-canvas\);/);
});

test("HUD menus and address suggestions use the glass surface", () => {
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

test("History dropdown inside chat uses the glass menu surface", () => {
  const page = read("src/components/SpaceCanvasPage.tsx");
  const css = read("src/app/globals.css");
  assert.match(page, /className="menu chat-history-menu absolute right-3 top-11 z-30/);
  // No nested glass override for chat menus.
  assert.doesNotMatch(css, /\.chat-panel \.menu[^{]*backdrop-filter/);
});

test("nested UI uses a lighter secondary glass level while single surfaces stay original", () => {
  const css = read("src/app/globals.css");
  assert.match(css, /\.chat-dock-open \.menu,\s*\.modal \.menu,\s*\.modal-settings \.menu,\s*\.chat-dock-open \.app-tooltip \{[\s\S]*?background: linear-gradient\(135deg, rgba\(255, 255, 255, 0\.64\), rgba\(255, 255, 255, 0\.46\)\);[\s\S]*?backdrop-filter: blur\(24px\) saturate\(180%\);/);
  assert.match(css, /\.settings-sidebar \{[\s\S]*?background: linear-gradient\(135deg, rgba\(255, 255, 255, 0\.6\), rgba\(255, 255, 255, 0\.42\)\);/);
  assert.match(css, /\.settings-live-row \{[\s\S]*?background: linear-gradient\(135deg, rgba\(255, 255, 255, 0\.6\), rgba\(255, 255, 255, 0\.42\)\);/);
  // Single-layer controls stay in their original opaque/accent forms.
  assert.match(css, /\.widget-card \{[^}]*@apply flex flex-col overflow-hidden relative bg-canvas/);
  assert.match(css, /\.input-base \{[^}]*@apply px-3 py-2 text-body leading-5 bg-canvas/);
  assert.match(css, /\.btn-primary \{ @apply bg-accent text-canvas hover:bg-accent-hover; \}/);
});
