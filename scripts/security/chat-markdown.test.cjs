"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const ts = require("typescript");
const { renderToStaticMarkup } = require("react-dom/server");

const source = fs.readFileSync(path.resolve(__dirname, "../../src/lib/chat/markdown.tsx"), "utf8");
const js = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2020,
    jsx: ts.JsxEmit.ReactJSX,
    esModuleInterop: true,
  },
}).outputText;
const mod = { exports: {} };
new Function("module", "exports", "require", js)(mod, mod.exports, require);
const { renderMarkdown } = mod.exports;

const render = (text) => renderToStaticMarkup(renderMarkdown(text));

test("M18 assistant markdown renders bold, italic, strike, code and links safely", () => {
  const html = render("**bold** and *italic* and ~~gone~~ and `code` and [site](https://example.com/path)");
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<em>italic<\/em>/);
  assert.match(html, /<del>gone<\/del>/);
  assert.match(html, /<code>code<\/code>/);
  assert.match(html, /<a href="https:\/\/example\.com\/path" target="_blank" rel="noreferrer noopener">site<\/a>/);
  // Unsafe schemes stay plain text.
  const unsafe = render("[click](javascript:alert(1))");
  assert.doesNotMatch(unsafe, /<a /);
  assert.match(unsafe, /\[click\]\(javascript:alert\(1\)\)/);
  // Raw HTML is escaped, not injected.
  const raw = render('<img src=x onerror="alert(1)"> <script>alert(1)</script>');
  assert.doesNotMatch(raw, /<img|<script/);
  assert.match(raw, /&lt;script&gt;/);
});

test("M18 markdown blocks cover lists, code, headings, quotes and tables", () => {
  const list = render("- one\n- two");
  assert.match(list, /<ul><li>one<\/li><li>two<\/li><\/ul>/);
  const ordered = render("1. first\n2. second");
  assert.match(ordered, /<ol><li>first<\/li><li>second<\/li><\/ol>/);
  const code = render("```js\nconst a = 1 < 2;\n```");
  assert.match(code, /<pre><code class="language-js">const a = 1 &lt; 2;<\/code><\/pre>/);
  assert.match(render("## Heading"), /<h4>Heading<\/h4>/);
  assert.match(render("> quoted"), /<blockquote>quoted<\/blockquote>/);
  const table = render("| A | B |\n| --- | --- |\n| 1 | 2 |");
  assert.match(table, /<table><thead><tr><th>A<\/th><th>B<\/th><\/tr><\/thead><tbody><tr><td>1<\/td><td>2<\/td><\/tr><\/tbody><\/table>/);
});

test("M18 assistant AI replies are plain text with markdown; user bubbles are light", () => {
  const page = fs.readFileSync(path.resolve(__dirname, "../../src/components/SpaceCanvasPage.tsx"), "utf8");
  assert.match(page, /plain=\{role === "assistant"\}/);
  assert.match(page, /<AiChatLine/);
  assert.match(page, /if \(plain && !isSelf\) \{/);
  assert.match(page, /className="chat-msg chat-msg-plain"/);
  assert.match(page, /className="chat-plain-text chat-markdown">\{renderMarkdown\(msg\.content\)\}/);
  const css = fs.readFileSync(path.resolve(__dirname, "../../src/app/globals.css"), "utf8");
  assert.match(css, /--chat-self-bg: var\(--color-hover\);/);
  assert.match(css, /--chat-self-fg: var\(--color-fg\);/);
  assert.match(css, /\.chat-msg-plain \{ display: block; width: 100%; \}/);
  assert.match(css, /\.chat-markdown pre \{/);
});
