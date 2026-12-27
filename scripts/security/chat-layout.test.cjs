"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const read = (p) => fs.readFileSync(path.resolve(__dirname, "../../", p), "utf8");

test("M18 open space and AI chat share one fixed height while history scrolls", () => {
  const css = read("src/app/globals.css");
  const page = read("src/components/SpaceCanvasPage.tsx");
  // One dock height for both modes; the panel and history flex inside it.
  assert.match(css, /\.chat-dock-open \{\s*height: min\(420px, calc\(100dvh - 32px\)\);/);
  assert.match(css, /\.chat-dock-open \.chat-panel \{ flex: 1; min-height: 0; display: flex; flex-direction: column; \}/);
  assert.match(css, /\.chat-dock-open \.chat-history \{ flex: 1; min-height: 0; max-height: none; \}/);
  // The open dock gets this class; closed/idle keeps its own footprint.
  assert.match(page, /className=\{`\$\{maximizedId \? "chat-dock invisible" : "chat-dock"\}\$\{chatOpen \? " chat-dock-open" : ""\}`\}/);
  // The AI model row lives in the composer, so it shrinks history rather than
  // changing the dock height.
  assert.match(page, /className="chat-composer-bar"/);
  const barStart = page.indexOf('className="chat-composer-bar"');
  const bar = page.slice(barStart, page.indexOf('</form>', barStart));
  assert.ok(bar.indexOf('chat-attach') > 0);
  assert.ok(bar.indexOf('chat-attach') < bar.indexOf('data-ai-model-menu'));
  assert.ok(bar.indexOf('data-ai-model-menu') < bar.indexOf('data-chat-menu'));
  assert.ok(bar.indexOf('data-chat-menu') < bar.indexOf('chat-send'));
  assert.match(bar, /aria-label="More options"/);
  assert.match(bar, /BYOK/);
  assert.match(bar, /New chat/);
  assert.match(css, /\.chat-composer \{ @apply flex flex-col gap-2 px-4 py-3/);
  assert.match(css, /\.chat-input \{[\s\S]*?min-height: 40px;/);
  // The panel and composer form one continuous card with no gap.
  assert.match(css, /\.chat-dock \{[^}]*gap: 0;/);
  assert.match(css, /\.chat-dock-open \.chat-panel:not\(\.chat-panel-idle\) \{\s*border-bottom: none;\s*border-radius: 8px 8px 0 0;/);
  assert.match(css, /\.chat-dock-open \.chat-composer \{\s*position: relative;\s*border-top: none;/);
  assert.match(css, /\.chat-dock-open \.chat-composer::after \{[\s\S]*?inset: 4px;[\s\S]*?border: 1px solid var\(--color-line\);/);
  // The AI model picker is a brand menu, not the native select popup.
  assert.match(page, /data-ai-model-menu/);
  assert.match(page, /role="listbox" aria-label="AI model"/);
  assert.match(page, /role="option"/);
  assert.doesNotMatch(page, /<select[^>]*chat-ai-select/);
  assert.match(css, /\.chat-ai-select \{[^}]*display: flex/);
  assert.match(css, /\.chat-ai-select \{[\s\S]*?border: none;/);
});
