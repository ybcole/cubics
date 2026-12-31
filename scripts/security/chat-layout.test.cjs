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
  assert.match(css, /\.chat-dock-open \{[\s\S]*?background: var\(--color-canvas\);[\s\S]*?border: 1px solid var\(--color-line\);/);
  assert.match(css, /\.chat-dock-open \.chat-panel \{ flex: 1; min-height: 0; display: flex; flex-direction: column; padding: 12px 12px 0; \}/);
  assert.doesNotMatch(css, /\.chat-dock-open \.chat-panel::after/);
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
  assert.match(css, /\.chat-composer \{ @apply flex flex-col gap-2 px-3 py-2/);
  assert.match(css, /\.chat-input \{[\s\S]*?min-height: 34px;/);
  // Auto-scroll always pins to the newest message, including streamed deltas.
  assert.doesNotMatch(page, /const nearBottom = list\.scrollHeight/);
  assert.match(page, /const lastAiContentLength = aiMessages\.length > 0 \? aiMessages\[aiMessages\.length - 1\]\.content\.length : 0;/);
  assert.match(page, /requestAnimationFrame\(\(\) => \{[\s\S]{0,120}list\.scrollTop = list\.scrollHeight;/);
  assert.match(page, /aiBusy, lastAiContentLength, aiError, aiThreadLoading\]/);
  // The panel and composer form one continuous card with no gap.
  assert.match(css, /\.chat-dock \{[^}]*gap: 0;/);
  assert.match(css, /\.chat-dock-open \.chat-panel:not\(\.chat-panel-idle\) \{\s*background: transparent;\s*border: none;\s*border-radius: 0;/);
  assert.match(css, /\.chat-dock-open \.chat-composer \{\s*position: relative;\s*margin: 12px;\s*border: 1px solid var\(--color-line\);\s*border-radius: 8px;/);
  assert.match(css, /\.chat-dock-open \.chat-composer \{[\s\S]*?box-shadow: none;/);
  assert.match(css, /\.chat-dock-open \.menu,[\s\S]*?box-shadow: none;/);
  assert.doesNotMatch(css, /\.chat-composer::after/);
  // The AI model picker is a brand menu, not the native select popup.
  assert.match(page, /data-ai-model-menu/);
  assert.match(page, /role="listbox" aria-label="AI model"/);
  assert.match(page, /role="option"/);
  assert.match(page, /className="menu chat-model-menu" role="listbox" aria-label="AI model" data-ai-model-menu/);
  assert.match(page, /providerName: connection\.name/);
  assert.match(page, /choice\.modelName/);
  assert.match(page, /choice\.providerName/);
  assert.doesNotMatch(page, /<select[^>]*chat-ai-select/);
  assert.match(css, /\.chat-ai-select \{[^}]*display: flex/);
  assert.match(css, /\.chat-ai-select \{[\s\S]*?border: none;/);
  // The model menu matches the composer width and is tall enough for long lists.
  assert.match(css, /\.chat-model-menu \{[\s\S]*?left: 0;[\s\S]*?right: 0;[\s\S]*?max-height: min\(360px/);
  // Saved chats are called History and rows expose a delete action on hover.
  assert.match(page, /aria-label="History"/);
  assert.match(page, /<p className="menu-label">History<\/p>/);
  assert.match(page, /className="chat-history-delete"/);
  assert.match(page, /method: "DELETE"/);
  assert.match(css, /\.chat-history-row:hover \.chat-history-delete/);
});

test("M12 chat composer hides placeholder after Enter and removes focus outline", () => {
  const page = read("src/components/SpaceCanvasPage.tsx");
  const css = read("src/app/globals.css");
  assert.match(page, /const \[chatPlaceholderHidden, setChatPlaceholderHidden\] = useState\(false\)/);
  assert.match(page, /setChatPlaceholderHidden\(true\)/);
  assert.match(page, /placeholder=\{chatPlaceholderHidden \? undefined :/);
  assert.match(css, /\.chat-input:focus,\s*\.chat-input:focus-visible \{ outline: none !important; box-shadow: none !important; \}/);
  assert.match(css, /\.chat-send:focus-visible,\s*\.chat-stop:focus-visible \{ outline: none; box-shadow: none; \}/);
});
