"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const read = (p) => fs.readFileSync(path.resolve(__dirname, "../../", p), "utf8");

test("M05 AI history schema is text-only, account-scoped and cascaded", () => {
  const schema = read("prisma/schema.prisma");
  assert.match(schema, /model AiThread \{[\s\S]*?userId\s+String[\s\S]*?title\s+String/);
  assert.match(schema, /user\s+User\s+@relation\(fields: \[userId\], references: \[id\], onDelete: Cascade\)/);
  assert.match(schema, /model AiMessage \{[\s\S]*?threadId\s+String[\s\S]*?role\s+String[\s\S]*?content\s+String/);
  assert.match(schema, /thread\s+AiThread\s+@relation\(fields: \[threadId\], references: \[id\], onDelete: Cascade\)/);
  assert.match(schema, /@@index\(\[userId, updatedAt\]\)/);
  assert.match(schema, /@@index\(\[threadId, createdAt\]\)/);
  // Keys/model parameters/headers are never part of persisted history.
  const threadModel = schema.slice(schema.indexOf("model AiThread"), schema.indexOf("model AiThread") + 700);
  assert.doesNotMatch(threadModel, /apiKey|keyEnc|provider|baseUrl|headers/i);
});

test("M05 AI history migration is prepared with indexes, cascade and deny-by-default RLS", () => {
  const sql = read("supabase/migrations/20261220120000_cubics_ai_chat_threads.sql");
  assert.match(sql, /CREATE TABLE public\."AiThread"/);
  assert.match(sql, /CREATE TABLE public\."AiMessage"/);
  assert.match(sql, /AiMessage_role_check/);
  assert.match(sql, /ON DELETE CASCADE/);
  assert.match(sql, /AiThread_userId_updatedAt_idx/);
  assert.match(sql, /AiMessage_threadId_createdAt_idx/);
  assert.match(sql, /ALTER TABLE public\."AiThread" ENABLE ROW LEVEL SECURITY;/);
  assert.match(sql, /ALTER TABLE public\."AiMessage" ENABLE ROW LEVEL SECURITY;/);
  assert.match(sql, /Do not apply|DO NOT apply/i);
  assert.doesNotMatch(sql, /apiKey|api_key|"key"/i);
});

test("M05 AI routes are Clerk-authenticated and owner-scoped", () => {
  const list = read("src/app/api/ai/threads/route.ts");
  const one = read("src/app/api/ai/threads/[id]/route.ts");
  const messages = read("src/app/api/ai/threads/[id]/messages/route.ts");
  for (const route of [list, one, messages]) {
    assert.match(route, /const \{ userId \} = await auth\(\);/);
    assert.match(route, /if \(!userId\) return NextResponse\.json\(\{ error: "Unauthorized" \}, \{ status: 401 \}\);/);
    assert.doesNotMatch(route, /apiKey|api_key|providerKey/);
  }
  assert.match(list, /where: \{ userId \}/);
  assert.match(one, /where: \{ id, userId \}/);
  assert.match(messages, /where: \{ id, userId \}/);
});

test("M05 AI history enforces the rolling 200 window and 100-chat cap", () => {
  const list = read("src/app/api/ai/threads/route.ts");
  const one = read("src/app/api/ai/threads/[id]/route.ts");
  const messages = read("src/app/api/ai/threads/[id]/messages/route.ts");
  const limits = read("src/lib/ai/threads.ts");
  assert.match(limits, /AI_MAX_THREADS = 100/);
  assert.match(limits, /AI_MAX_MESSAGES = 200/);
  // Creating at the cap retires the least recently updated chat.
  assert.match(list, /count >= AI_MAX_THREADS/);
  assert.match(list, /orderBy: \{ updatedAt: "asc" \}/);
  assert.match(list, /aiThread\.delete/);
  // Appending a turn prunes everything older than the newest 200 in one transaction.
  assert.match(messages, /prisma\.\$transaction/);
  assert.match(messages, /skip: AI_MAX_MESSAGES/);
  assert.match(messages, /deleteMany/);
  // Reads return newest 200 in reading order.
  assert.match(one, /take: AI_MAX_MESSAGES/);
  assert.match(one, /messages\.reverse\(\)/);
  assert.match(messages, /AI_MAX_USER_CHARS/);
  assert.match(messages, /AI_MAX_ASSISTANT_CHARS/);
});

test("M05 AI chat UI saves new chats, lists saved chats and never broadcasts them", () => {
  const page = read("src/components/SpaceCanvasPage.tsx");
  assert.match(page, /fetch\("\/api\/ai\/threads"/);
  assert.match(page, /\/messages`/);
  assert.match(page, /title="New chat"/);
  assert.match(page, /title="History"/);
  assert.match(page, /<p className="menu-label">History<\/p>/);
  assert.match(page, /method: "DELETE"/);
  assert.match(page, /className="chat-history-delete"/);
  assert.match(page, /Chats are saved to your account\./);
  const aiBlock = page.slice(page.indexOf("const sendAiMessage"), page.indexOf("const handleSendMessage"));
  assert.doesNotMatch(aiBlock, /mainSocketRef|emit\("chat:/);
  // Keys stay in the BYOK bridge, never in the history payload.
  assert.doesNotMatch(aiBlock, /apiKey|api_key|providerKey|keyEnc/);
  const inventory = JSON.parse(read("docs/security/runtime-inventory.json"));
  for (const file of [
    "src/app/api/ai/threads/route.ts",
    "src/app/api/ai/threads/[id]/route.ts",
    "src/app/api/ai/threads/[id]/messages/route.ts",
  ]) {
    assert.ok(inventory.apis.some((entry) => entry.file === file), `${file} missing from inventory`);
  }
  assert.ok(inventory.dataClasses.some((entry) => entry.class === "AI chat history"));
});

test("M05 AI titles are bounded and whitespace-normalized", () => {
  const ts = require("typescript");
  const source = read("src/lib/ai/threads.ts");
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const mod = { exports: {} };
  new Function("module", "exports", "require", js)(mod, mod.exports, require);
  const { cleanTitle, AI_MAX_TITLE } = mod.exports;
  assert.equal(cleanTitle("  hello   world  "), "hello world");
  assert.equal(cleanTitle("x".repeat(200)).length, AI_MAX_TITLE);
  assert.equal(cleanTitle("   "), "New chat");
  assert.equal(cleanTitle(null), "New chat");
});

test("M05 screenshot failures keep the provider notice and save a text placeholder", () => {
  const page = read("src/components/SpaceCanvasPage.tsx");
  // Empty screenshot-only sends still have valid history text.
  assert.match(page, /userContent: userMessage\.content \|\| content \|\| "Screenshot"/);
  // A provider error is not overwritten by a secondary save error.
  assert.match(page, /if \(!saved\.ok && !failure\) setAiError\("This chat could not be saved\."\)/);
  assert.match(page, /if \(!failure\) setAiError\("This chat could not be saved\."\)/);
  assert.match(page, /let failure = "";/);
});
