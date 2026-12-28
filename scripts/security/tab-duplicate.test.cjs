"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const read = (p) => fs.readFileSync(path.resolve(__dirname, "../../", p), "utf8");

test("M12/M10 tab header exposes a working rightmost duplicate action", () => {
  const bar = read("src/components/SafariTabBar.tsx");
  const streamed = read("src/components/StreamedTabView.tsx");
  const personal = read("src/components/PersonalTabView.tsx");
  const page = read("src/components/SpaceCanvasPage.tsx");
  assert.match(bar, /import \{[^}]*Copy[^}]*\} from "lucide-react"/);
  assert.match(bar, /onDuplicate\?: \(\) => void/);
  assert.match(bar, /!grid-cols-\[32px_minmax\(0,1fr\)_auto\]/);
  assert.match(bar, /title="Duplicate tab" aria-label="Duplicate tab"/);
  assert.match(bar, /onClick=\{onDuplicate\}/);
  // The duplicate button follows the live dot middle group in the header.
  assert.ok(bar.indexOf('onDuplicate &&') > bar.indexOf('showLive &&'));
  assert.match(streamed, /onDuplicate=\{onDuplicate\}/);
  assert.match(personal, /onDuplicate=\{onDuplicate\}/);
  // Duplicate reads current URL from the vault or guest, then creates an offset copy.
  assert.match(page, /const duplicateWidget = useCallback\(async \(id: string\) => \{/);
  assert.match(page, /readPersonalNavigation\?\.\(/);
  assert.match(page, /webview\[data-widget-id\]/);
  assert.match(page, /position: \{ x: \(source\.x \?\? 0\) \+ 28, y: \(source\.y \?\? 0\) \+ 28 \}/);
  assert.match(page, /await addWidgetFromUrl\(\{/);
  assert.match(page, /onDuplicate=\{duplicateWidget\}/);
  assert.match(page, /onDuplicate=\{handleDuplicate\}/);
});
