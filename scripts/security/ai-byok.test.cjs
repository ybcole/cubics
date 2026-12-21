"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const { AiKeyStore, chatWithProvider, normalizeMessages, providerList, streamChatWithProvider, validateKey } = require("../../electron/ai-byok.cjs");

function fakeSafeStorage() {
  const map = new Map();
  return {
    isEncryptionAvailable: () => true,
    encryptString(value) {
      const encoded = Buffer.from(value, "utf8").toString("base64");
      map.set(encoded, value);
      return Buffer.from(`enc:${encoded}`, "utf8");
    },
    decryptString(buffer) {
      const text = buffer.toString("utf8");
      const encoded = text.startsWith("enc:") ? text.slice(4) : null;
      const value = encoded && map.get(encoded);
      if (!value) throw new Error("cannot decrypt");
      return value;
    },
  };
}

function tempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cubics-ai-"));
  return { dir, file: path.join(dir, "ai-keys.json"), store: new AiKeyStore(dir, fakeSafeStorage()) };
}

test("M05 BYOK keys are encrypted at rest and never listed back to the renderer", async () => {
  const { dir, file, store } = tempStore();
  const secret = "sk-test-secret-value-123456";
  const entry = await store.add({ provider: "openai", model: "gpt-4o-mini", apiKey: secret });
  assert.deepEqual(Object.keys(entry).sort(), ["authStyle", "id", "label", "model", "provider", "style"]);
  assert.equal(JSON.stringify(store.list()).includes(secret), false);
  const raw = fs.readFileSync(file, "utf8");
  assert.equal(raw.includes(secret), false);
  assert.ok(raw.includes(entry.id));
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  }
  assert.equal(store.secret(entry.id).apiKey, secret);
  assert.equal(store.remove(entry.id), true);
  assert.deepEqual(store.list(), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("M05 BYOK accepts only allowlisted presets and valid models", async () => {
  const { dir, store } = tempStore();
  await assert.rejects(store.add({ provider: "nope", model: "x", apiKey: "sk-12345678" }), /Unsupported AI provider/);
  await assert.rejects(store.add({ provider: "openai", model: "bad model", apiKey: "sk-12345678" }), /valid model/);
  await assert.rejects(store.add({ provider: "openai", model: "gpt-4o-mini", apiKey: "short" }), /valid API key/);
  const presets = providerList();
  assert.ok(presets.some((item) => item.id === "openai" && item.styles.includes("responses")));
  assert.ok(presets.some((item) => item.id === "anthropic" && item.styles.includes("anthropic")));
  assert.ok(presets.some((item) => item.id === "custom" && item.custom));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("M05 AI conversations are bounded before any provider call", () => {
  assert.throws(() => normalizeMessages([]), /Invalid conversation/);
  assert.throws(() => normalizeMessages([{ role: "user", content: "x".repeat(12001) }]), /Invalid conversation/);
  assert.throws(() => normalizeMessages(Array.from({ length: 201 }, () => ({ role: "user", content: "hi" }))), /Invalid conversation/);
  assert.deepEqual(normalizeMessages([{ role: "user", content: "  hi  " }]), [{ role: "user", content: "hi" }]);
});

test("M05 AI requests go directly to the configured provider with the user's key", async () => {
  let captured;
  const fetchImpl = async (url, options) => {
    captured = { url, options };
    return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: "hello" } }] }) };
  };
  const reply = await chatWithProvider(
    { provider: "openai", model: "gpt-4o-mini", apiKey: "sk-hidden" },
    [{ role: "user", content: "hi" }],
    { fetchImpl }
  );
  assert.equal(reply, "hello");
  assert.equal(captured.url, "https://api.openai.com/v1/chat/completions");
  assert.equal(captured.options.headers.Authorization, "Bearer sk-hidden");
  assert.equal(JSON.parse(captured.options.body).model, "gpt-4o-mini");
});

test("M05 provider errors never leak request details", async () => {
  const cases = [
    [401, "The provider rejected this API key"],
    [429, "The provider rate-limited this request"],
    [500, "Provider error (500)"],
  ];
  for (const [status, expected] of cases) {
    const fetchImpl = async () => ({ ok: false, status, text: async () => "raw secret-ish body" });
    await assert.rejects(
      chatWithProvider({ provider: "openai", model: "gpt-4o-mini", apiKey: "sk-hidden" },
        [{ role: "user", content: "hi" }], { fetchImpl }),
      (error) => error.message === expected && !error.message.includes("sk-hidden")
    );
  }
});

test("M05 BYOK IPC is trusted-renderer only and exposes no key material", () => {
  const read = (p) => fs.readFileSync(path.resolve(__dirname, "../../", p), "utf8");
  const main = read("electron/main.js");
  for (const event of ["ai-providers", "ai-list", "ai-add", "ai-remove", "ai-chat"]) {
    const start = main.indexOf(`ipcMain.handle("cubics:${event}"`);
    assert.ok(start > 0, `${event} handler missing`);
    const block = main.slice(start, start + 320);
    assert.match(block, /isTrustedRenderer\(event, mainWindow, appOrigin\)/, `${event} must verify the caller`);
  }
  const preload = read("electron/preload.js");
  assert.match(preload, /ai: \{/);
  assert.doesNotMatch(preload, /decryptString|encryptString/);
  const inventory = JSON.parse(read("docs/security/runtime-inventory.json"));
  for (const event of ["cubics:ai-providers", "cubics:ai-list", "cubics:ai-add", "cubics:ai-remove", "cubics:ai-chat"]) {
    assert.ok(inventory.ipc.some((item) => item.event === event), `${event} missing from inventory`);
  }
  assert.ok(inventory.externalServices.some((item) => item.service === "BYOK AI providers"));
});

test("M18 chat switches to a separate AI thread with a BYOK dropdown", () => {
  const read = (p) => fs.readFileSync(path.resolve(__dirname, "../../", p), "utf8");
  const page = read("src/components/SpaceCanvasPage.tsx");
  assert.match(page, /chat-heading-row/);
  assert.match(page, /chat-mode-switch/);
  assert.match(page, /<h2 className="chat-heading">\{roomName \|\| "Space"\}<\/h2>/);
  assert.doesNotMatch(page, /Room chat/);
  assert.match(page, /chatMode === "ai" \? "Ask AI…" : "Message the space\.\.\."/);
  assert.match(page, /chat-ai-select/);
  assert.match(page, /cubics:open-settings/);
  // AI replies never touch the realtime socket.
  const aiBlock = page.slice(page.indexOf("const sendAiMessage"), page.indexOf("const handleSendMessage"));
  assert.doesNotMatch(aiBlock, /mainSocketRef|emit\("chat:send"/);
  assert.match(aiBlock, /window\.cubics\.ai\.chat/);
  const settings = read("src/components/SettingsModal.tsx");
  assert.match(settings, /AiSettings/);
  assert.match(settings, /id: "ai", label: "AI keys"/);
  const aiSettings = read("src/components/AiSettings.tsx");
  assert.match(aiSettings, /type="password"/);
  assert.match(aiSettings, /cubics:ai-keys-changed/);
  // Multi-style presets and the SSRF-guarded custom endpoint are configurable.
  assert.match(aiSettings, /API style/);
  assert.match(aiSettings, /Base URL/);
  assert.match(aiSettings, /https:\/\/api\.provider\.com\/v1/);
  assert.match(aiSettings, /preset\?\.custom/);
  // Industry-standard BYOK: validate on add, fetch models, stream replies.
  assert.match(aiSettings, /Load models/);
  assert.match(aiSettings, /Key verified/);
  assert.match(aiSettings, /does not expose a model list/);
  const canvasPage = read("src/components/SpaceCanvasPage.tsx");
  assert.match(canvasPage, /chatStream/);
});

test("M05 long AI threads stay in the UI while provider requests window context", () => {
  const ts = require("typescript");
  const source = fs.readFileSync(path.resolve(__dirname, "../../src/lib/ai/context-window.ts"), "utf8");
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const mod = { exports: {} };
  new Function("module", "exports", "require", js)(mod, mod.exports, require);
  const { buildAiContext, AI_CONTEXT_CHARS } = mod.exports;
  const messages = Array.from({ length: 40 }, (_, index) => ({
    role: index % 2 === 0 ? "user" : "assistant",
    content: "x".repeat(4000),
  }));
  const context = buildAiContext(messages);
  assert.ok(context.length <= 200);
  assert.equal(context[0].role, "user");
  assert.equal(context.at(-1).content, messages.at(-1).content);
  assert.ok(context.reduce((sum, message) => sum + message.content.length, 0) <= AI_CONTEXT_CHARS);
  // A thread that starts with an assistant reply drops it rather than sending it.
  assert.deepEqual(buildAiContext([
    { role: "assistant", content: "orphan" },
    { role: "user", content: "hi" },
  ]), [{ role: "user", content: "hi" }]);
});

test("M05 Anthropic Messages requests use the right endpoint, headers and parsing", async () => {
  let captured;
  const fetchImpl = async (url, options) => {
    captured = { url, options };
    return { ok: true, status: 200, text: async () => JSON.stringify({
      content: [{ type: "text", text: "hi from claude" }],
    }) };
  };
  const reply = await chatWithProvider(
    { provider: "anthropic", style: "anthropic", model: "claude-sonnet-4-5", apiKey: "sk-ant" },
    [{ role: "user", content: "hi" }],
    { fetchImpl }
  );
  assert.equal(reply, "hi from claude");
  assert.equal(captured.url, "https://api.anthropic.com/v1/messages");
  assert.equal(captured.options.headers["x-api-key"], "sk-ant");
  assert.equal(captured.options.headers.Authorization, undefined);
  assert.equal(captured.options.headers["anthropic-version"], "2023-06-01");
  const body = JSON.parse(captured.options.body);
  assert.equal(body.model, "claude-sonnet-4-5");
  assert.equal(body.max_tokens, 4096);
});

test("M05 OpenAI Responses requests parse output blocks", async () => {
  let captured;
  const fetchImpl = async (url, options) => {
    captured = { url, options };
    return { ok: true, status: 200, text: async () => JSON.stringify({
      output: [{ type: "message", content: [{ type: "output_text", text: "hello responses" }] }],
    }) };
  };
  const reply = await chatWithProvider(
    { provider: "openai", style: "responses", model: "gpt-4o-mini", apiKey: "sk-test" },
    [{ role: "user", content: "hi" }],
    { fetchImpl }
  );
  assert.equal(reply, "hello responses");
  assert.equal(captured.url, "https://api.openai.com/v1/responses");
  assert.equal(JSON.parse(captured.options.body).input.length, 1);
});

test("M05 custom endpoints are public HTTPS only and block SSRF targets", async () => {
  const { assertSafeBaseUrl, isPrivateAddress } = require("../../electron/ai-byok.cjs");
  for (const address of ["127.0.0.1", "10.1.2.3", "172.20.1.1", "192.168.1.5", "169.254.169.254", "::1", "fd00::1", "fe80::1"]) {
    assert.equal(isPrivateAddress(address), true, address);
  }
  for (const address of ["8.8.8.8", "1.1.1.1", "2001:4860:4860::8888"]) {
    assert.equal(isPrivateAddress(address), false, address);
  }
  const publicLookup = async () => [{ address: "8.8.8.8", family: 4 }];
  assert.equal(await assertSafeBaseUrl("https://api.example.com/v1", publicLookup), "https://api.example.com/v1");
  await assert.rejects(assertSafeBaseUrl("http://api.example.com/v1", publicLookup), /HTTPS/);
  await assert.rejects(assertSafeBaseUrl("https://127.0.0.1/v1", publicLookup), /public host/);
  await assert.rejects(assertSafeBaseUrl("https://localhost/v1", publicLookup), /public host/);
  await assert.rejects(assertSafeBaseUrl("https://internal.example/v1", async () => [{ address: "10.0.0.1", family: 4 }]), /public host/);
  await assert.rejects(assertSafeBaseUrl("https://api.example.com/v1/chat/completions", publicLookup), /base URL/);
  await assert.rejects(assertSafeBaseUrl("https://user:pass@api.example.com/v1", publicLookup), /credentials/);
});

test("M05 a custom provider stores its base URL and calls the selected API shape", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cubics-ai-custom-"));
  const lookupImpl = async () => [{ address: "8.8.8.8", family: 4 }];
  const store = new AiKeyStore(dir, fakeSafeStorage(), undefined, lookupImpl);
  const entry = await store.add({
    provider: "custom", style: "responses", model: "my-model",
    baseUrl: "https://ai.example.com/v1", apiKey: "sk-custom-123456",
  });
  assert.equal(entry.baseUrl, "https://ai.example.com/v1");
  let captured;
  const fetchImpl = async (url, options) => {
    captured = { url, options };
    return { ok: true, status: 200, text: async () => JSON.stringify({ output_text: "custom ok" }) };
  };
  const reply = await chatWithProvider(store.secret(entry.id), [{ role: "user", content: "hi" }], {
    fetchImpl, lookupImpl,
  });
  assert.equal(reply, "custom ok");
  assert.equal(captured.url, "https://ai.example.com/v1/responses");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("M05 provider redirects are refused", async () => {
  const fetchImpl = async () => ({ ok: false, status: 307, text: async () => "" });
  await assert.rejects(
    chatWithProvider({ provider: "openai", style: "chat", model: "gpt-4o-mini", apiKey: "sk-test" },
      [{ role: "user", content: "hi" }], { fetchImpl }),
    /redirects are not allowed/
  );
});

function sseResponse(chunks, contentType = "text/event-stream") {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return { ok: true, status: 200, headers: { get: () => contentType }, body, text: async () => "" };
}

test("M05 streaming parses OpenAI chat, Responses and Anthropic deltas", async () => {
  const chatDeltas = [];
  const chatReply = await streamChatWithProvider(
    { provider: "openai", style: "chat", model: "gpt-4o-mini", apiKey: "sk-test" },
    [{ role: "user", content: "hi" }],
    {
      onDelta: (text) => chatDeltas.push(text),
      fetchImpl: async () => sseResponse([
        'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"lo"}}]}\n\n',
        "data: [DONE]\n\n",
      ]),
    }
  );
  assert.equal(chatReply, "Hello");
  assert.deepEqual(chatDeltas, ["Hel", "lo"]);

  const responseReply = await streamChatWithProvider(
    { provider: "openai", style: "responses", model: "gpt-4o-mini", apiKey: "sk-test" },
    [{ role: "user", content: "hi" }],
    {
      fetchImpl: async () => sseResponse([
        'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Hi"}\n\n',
        'data: {"type":"response.completed"}\n\n',
      ]),
    }
  );
  assert.equal(responseReply, "Hi");

  const anthropicReply = await streamChatWithProvider(
    { provider: "anthropic", style: "anthropic", model: "claude-sonnet-4-5", apiKey: "sk-ant" },
    [{ role: "user", content: "hi" }],
    {
      fetchImpl: async () => sseResponse([
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Yo"}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ]),
    }
  );
  assert.equal(anthropicReply, "Yo");
});

test("M05 streaming tolerates gateways that ignore stream=true", async () => {
  const reply = await streamChatWithProvider(
    { provider: "openai", style: "chat", model: "gpt-4o-mini", apiKey: "sk-test" },
    [{ role: "user", content: "hi" }],
    {
      fetchImpl: async () => ({
        ok: true, status: 200,
        headers: { get: () => "application/json" },
        text: async () => JSON.stringify({ choices: [{ message: { content: "json reply" } }] }),
      }),
    }
  );
  assert.equal(reply, "json reply");
});

test("M05 key validation rejects bad keys and tolerates gateways without /models", async () => {
  const good = await validateKey(
    { provider: "openai", style: "chat", model: "gpt-4o-mini", apiKey: "sk-test" },
    { fetchImpl: async () => ({ ok: true, status: 200, headers: { get: () => "application/json" }, text: async () => JSON.stringify({ data: [{ id: "gpt-4o-mini" }, { id: "gpt-4o" }] }) }) }
  );
  assert.deepEqual(good, { verified: true, models: ["gpt-4o-mini", "gpt-4o"] });

  await assert.rejects(validateKey(
    { provider: "openai", style: "chat", model: "gpt-4o-mini", apiKey: "sk-bad" },
    { fetchImpl: async () => ({ ok: false, status: 401, headers: { get: () => "application/json" }, text: async () => "" }) }
  ), /rejected this API key/);

  const unverified = await validateKey(
    { provider: "openai", style: "chat", model: "gpt-4o-mini", apiKey: "sk-test" },
    {
      fetchImpl: async (url) => url.endsWith("/models")
        ? { ok: false, status: 404, headers: { get: () => "application/json" }, text: async () => "" }
        : { ok: true, status: 200, headers: { get: () => "application/json" }, text: async () => "{}" },
    }
  );
  assert.deepEqual(unverified, { verified: false, models: [], probed: true });
});

test("M05 rate limits retry with backoff before failing", async () => {
  let attempts = 0;
  const reply = await chatWithProvider(
    { provider: "openai", style: "chat", model: "gpt-4o-mini", apiKey: "sk-test" },
    [{ role: "user", content: "hi" }],
    {
      fetchImpl: async () => {
        attempts += 1;
        if (attempts === 1) {
          return { ok: false, status: 429, headers: { get: () => "0" }, body: { cancel: async () => {} }, text: async () => "" };
        }
        return { ok: true, status: 200, headers: { get: () => "application/json" }, text: async () => JSON.stringify({ choices: [{ message: { content: "after retry" } }] }) };
      },
      timeoutMs: 8000,
    }
  );
  assert.equal(reply, "after retry");
  assert.equal(attempts, 2);
});

test("M05 restricted model listing probes a one-token completion before rejecting", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.endsWith("/models")) {
      return { ok: false, status: 404, headers: { get: () => "application/json" }, text: async () => "" };
    }
    return { ok: true, status: 200, headers: { get: () => "application/json" }, text: async () => "{}" };
  };
  const result = await validateKey(
    { provider: "custom", style: "chat", authStyle: "bearer", model: "m", apiKey: "sk-test", baseUrl: "https://ai.example.com/v1" },
    { fetchImpl, lookupImpl: async () => [{ address: "8.8.8.8", family: 4 }] }
  );
  assert.equal(result.verified, false);
  assert.equal(result.probed, true);
  assert.ok(calls.some((url) => url.endsWith("/chat/completions")));
  assert.ok(calls.length >= 2);
});

test("M05 custom auth header styles are honoured", async () => {
  let captured;
  const fetchImpl = async (url, options) => {
    captured = { url, options };
    return { ok: true, status: 200, headers: { get: () => "application/json" }, text: async () => JSON.stringify({ choices: [{ message: { content: "ok" } }] }) };
  };
  await chatWithProvider(
    { provider: "custom", style: "chat", authStyle: "api-key", model: "m", apiKey: "secret-key", baseUrl: "https://ai.example.com/v1" },
    [{ role: "user", content: "hi" }],
    { fetchImpl, lookupImpl: async () => [{ address: "8.8.8.8", family: 4 }] }
  );
  assert.equal(captured.options.headers["api-key"], "secret-key");
  assert.equal(captured.options.headers.Authorization, undefined);
});

test("M05 the add path allows an explicit skip of validation", () => {
  const read = (file) => fs.readFileSync(path.resolve(__dirname, "../../", file), "utf8");
  const main = read("electron/main.js");
  assert.match(main, /payload\?\.skipValidation === true/);
  assert.match(main, /verified: false, models: \[\], skipped: true/);
  const settings = read("src/components/AiSettings.tsx");
  assert.match(settings, /Save without testing/);
  assert.match(settings, /Auth header/);
});
