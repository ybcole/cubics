"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const { Readable } = require("node:stream");
const {
  AiConnectionStore, assertProviderUrl, chatOnce, createPinnedLookup, discoverModels,
  normalizeLookupRecords, parseHeaders, streamChat, testConnection,
} = require("../../electron/ai-byok.cjs");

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
      const value = map.get(text.startsWith("enc:") ? text.slice(4) : "");
      if (!value) throw new Error("cannot decrypt");
      return value;
    },
  };
}

function tempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cubics-ai-"));
  const store = new AiConnectionStore(dir, fakeSafeStorage(), undefined,
    async () => [{ address: "8.8.8.8", family: 4 }]);
  return { dir, file: path.join(dir, "ai-keys.json"), store };
}

function streamOf(text) {
  return Readable.from([Buffer.from(text)]);
}

function fakeTransport(handler) {
  const transport = async (url, options) => {
    transport.calls.push({ url, options });
    return handler(url, options, transport.calls.length);
  };
  transport.calls = [];
  return transport;
}

const PUBLIC = { address: "8.8.8.8", family: 4 };

test("M05 every provider type can be configured with its required fields", async () => {
  const { dir, store } = tempStore();
  const inputs = [
    { type: "custom", name: "Custom", baseUrl: "https://ai.example.com/v1", wireApi: "chat", authMode: "api-key", apiKey: "sk-custom-123456" },
    { type: "anthropic", name: "Anthropic", baseUrl: "https://api.anthropic.com", wireApi: "anthropic", authMode: "api-key", apiKey: "sk-ant-12345678" },
    { type: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1", wireApi: "responses", authMode: "api-key", apiKey: "sk-openai-123456" },
    { type: "azure-openai", name: "Azure", baseUrl: "https://example.openai.azure.com", wireApi: "chat", authMode: "api-key", apiKey: "azure-key-123456", azureDeployment: "prod", azureApiVersion: "2024-10-21" },
    { type: "foundry", name: "Foundry", baseUrl: "https://foundry.example.com/v1", wireApi: "chat", authMode: "none" },
    { type: "foundry-local", name: "Foundry Local", baseUrl: "http://localhost:5273/v1", wireApi: "chat", authMode: "none" },
    { type: "ollama", name: "Ollama", baseUrl: "http://127.0.0.1:11434/v1", wireApi: "chat", authMode: "none" },
  ];
  for (const input of inputs) {
    const draft = await store.build(input);
    const result = await store.add(input);
    assert.equal(result.connection.type, input.type);
    assert.equal(result.connection.name, input.name);
    assert.ok(result.connection.baseUrl.length > 0);
    assert.equal(result.connection.wireApi, input.wireApi);
    assert.equal(result.connection.authMode, input.authMode);
    if (input.authMode === "api-key") assert.equal(result.connection.hasKey, true);
    if (input.type === "custom") assert.equal(draft.baseUrl, "https://ai.example.com/v1");
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test("M05 keys and custom headers are encrypted and never returned to the renderer", async () => {
  const { dir, file, store } = tempStore();
  const result = await store.add({
    type: "custom", name: "Custom", baseUrl: "https://ai.example.com/v1",
    wireApi: "chat", authMode: "api-key", apiKey: "sk-secret-value-123",
    headers: '{"X-Org":"acme"}',
  });
  const raw = fs.readFileSync(file, "utf8");
  assert.equal(raw.includes("sk-secret-value-123"), false);
  assert.equal(raw.includes("acme"), false);
  assert.equal(JSON.stringify(store.list()).includes("sk-secret"), false);
  assert.equal(result.connection.hasKey, true);
  assert.equal(result.connection.hasHeaders, true);
  const credentials = store.credentials(result.connection.id);
  assert.equal(credentials.apiKey, "sk-secret-value-123");
  assert.deepEqual(credentials.headers, { "X-Org": "acme" });
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("M05 v1 entries migrate into provider connections without decrypting keys", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cubics-ai-v1-"));
  const storage = fakeSafeStorage();
  const file = path.join(dir, "ai-keys.json");
  const keyEnc = storage.encryptString("sk-legacy-123456").toString("base64");
  fs.writeFileSync(file, JSON.stringify({ version: 1, entries: [{
    id: "legacy-1", provider: "openai", style: "chat", authStyle: "bearer",
    label: "Work OpenAI", model: "gpt-4o-mini", key: keyEnc, createdAt: new Date().toISOString(),
  }] }));
  const store = new AiConnectionStore(dir, storage, file);
  const list = store.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].type, "openai");
  assert.equal(list[0].models[0], "gpt-4o-mini");
  assert.equal(list[0].hasKey, true);
  assert.equal(store.credentials("legacy-1").apiKey, "sk-legacy-123456");
  // Legacy gateway presets keep their real host, not the OpenAI default.
  fs.writeFileSync(file, JSON.stringify({ version: 1, entries: [{
    id: "legacy-2", provider: "groq", style: "chat", label: "Groq",
    model: "llama-3.3-70b-versatile", key: keyEnc, createdAt: new Date().toISOString(),
  }] }));
  assert.equal(store.list()[0].baseUrl, "https://api.groq.com/openai/v1");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("M05 update replaces a key only when a new one is supplied and remove deletes the provider", async () => {
  const { dir, store } = tempStore();
  const added = await store.add({
    type: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1",
    wireApi: "chat", authMode: "api-key", apiKey: "sk-old-123456",
  });
  await store.update(added.connection.id, { name: "Renamed" });
  assert.equal(store.credentials(added.connection.id).apiKey, "sk-old-123456");
  await store.update(added.connection.id, { name: "Renamed", apiKey: "sk-new-654321" });
  assert.equal(store.credentials(added.connection.id).apiKey, "sk-new-654321");
  assert.equal(store.remove(added.connection.id), true);
  assert.equal(store.list().length, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("M05 model discovery and manual models preserve exact provider ids", async () => {
  const connection = {
    id: "c1", type: "custom", name: "Gateway", baseUrl: "https://ai.example.com/v1",
    wireApi: "chat", authMode: "api-key", models: [], hasKey: true,
  };
  const transport = fakeTransport(async () => ({
    status: 200, headers: {},
    stream: streamOf(JSON.stringify({ data: [{ id: "vendor/model-1" }, { id: "model-2" }, { id: "model@2026-01" }] })),
  }));
  const models = await discoverModels(connection, { apiKey: "sk-test", headers: {} }, { transport });
  assert.deepEqual(models, ["vendor/model-1", "model-2", "model@2026-01"]);
  const { dir, store } = tempStore();
  const added = await store.add({ type: "custom", name: "C", baseUrl: "https://ai.example.com/v1", wireApi: "chat", authMode: "api-key", apiKey: "sk-12345678" });
  store.setModels(added.connection.id, ["manual-model"]);
  assert.deepEqual(store.list()[0].models, ["manual-model"]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("M05 connection tests distinguish connected, auth failure, unreachable and model-list failure", async () => {
  const connection = {
    id: "c1", type: "custom", name: "C", baseUrl: "https://ai.example.com/v1",
    wireApi: "chat", authMode: "api-key", models: ["m"],
  };
  const credentials = { apiKey: "sk-test", headers: {} };
  const connected = await testConnection(connection, credentials, {
    transport: async () => ({ status: 200, headers: {}, stream: streamOf(JSON.stringify({ data: [{ id: "m" }] })) }),
  });
  assert.equal(connected.status, "connected");
  assert.deepEqual(connected.models, ["m"]);
  const auth = await testConnection(connection, credentials, {
    transport: async () => ({ status: 401, headers: {}, stream: streamOf("") }),
  });
  assert.equal(auth.status, "auth_failed");
  const unreachable = await testConnection(connection, credentials, {
    transport: async () => { throw new Error("network down"); },
  });
  assert.equal(unreachable.status, "unreachable");
  const modelsFailed = await testConnection({ ...connection, models: [] }, credentials, {
    transport: async () => ({ status: 404, headers: {}, stream: streamOf("") }),
  });
  assert.equal(modelsFailed.status, "models_failed");
  const probed = await testConnection(connection, credentials, {
    transport: async (url) => url.endsWith("/models")
      ? { status: 404, headers: {}, stream: streamOf("") }
      : { status: 200, headers: {}, stream: streamOf("{}") },
  });
  assert.equal(probed.status, "configured");
});

test("M05 URLs, headers and local endpoints are validated explicitly", async () => {
  const { dir, store } = tempStore();
  await assert.rejects(store.build({ type: "custom", baseUrl: "http://ai.example.com/v1", wireApi: "chat", authMode: "none" }), /HTTPS/);
  await assert.rejects(store.build({ type: "custom", baseUrl: "https://localhost/v1", wireApi: "chat", authMode: "none" }), /public host/);
  await assert.rejects(store.build({ type: "ollama", baseUrl: "http://example.com/v1", wireApi: "chat", authMode: "none" }), /localhost/);
  assert.ok(await store.build({ type: "ollama", baseUrl: "http://localhost:11434/v1", wireApi: "chat", authMode: "none" }));
  assert.throws(() => parseHeaders("{bad json}"), /valid JSON/);
  assert.throws(() => parseHeaders('["array"]'), /JSON object/);
  assert.deepEqual(parseHeaders('{"X-Org":"acme"}'), { "X-Org": "acme" });
  await assert.rejects(store.build({ type: "openai", baseUrl: "https://api.openai.com/v1", wireApi: "chat", authMode: "api-key", apiKey: "short" }), /API key/);
  await assert.rejects(store.build({ type: "custom", baseUrl: "https://ai.example.com/v1/chat/completions", wireApi: "chat", authMode: "none" }), /base URL/);
  assert.throws(() => parseHeaders('{"Host":"evil.example"}'), /not allowed/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("M05 remote DNS results are checked for private/rebinding addresses", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cubics-ai-dns-"));
  const privateStore = new AiConnectionStore(dir, fakeSafeStorage(), undefined,
    async () => [{ address: "10.0.0.8", family: 4 }]);
  await assert.rejects(privateStore.build({ type: "custom", baseUrl: "https://rebind.example/v1", wireApi: "chat", authMode: "none" }), /public host/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("M05 chat adapters send the right endpoints, auth and bodies; generation is never retried", async () => {
  const cases = [
    {
      connection: { type: "openai", baseUrl: "https://api.openai.com/v1", wireApi: "chat", authMode: "api-key" },
      expected: "https://api.openai.com/v1/chat/completions", header: "Authorization",
      payload: { choices: [{ message: { content: "hi" } }] },
    },
    {
      connection: { type: "openai", baseUrl: "https://api.openai.com/v1", wireApi: "responses", authMode: "api-key" },
      expected: "https://api.openai.com/v1/responses", header: "Authorization",
      payload: { output: [{ type: "message", content: [{ type: "output_text", text: "hi" }] }] },
    },
    {
      connection: { type: "anthropic", baseUrl: "https://api.anthropic.com", wireApi: "anthropic", authMode: "api-key" },
      expected: "https://api.anthropic.com/v1/messages", header: "x-api-key",
      payload: { content: [{ type: "text", text: "hi" }] },
    },
    {
      connection: { type: "azure-openai", baseUrl: "https://example.openai.azure.com", wireApi: "chat", authMode: "api-key", azureDeployment: "prod", azureApiVersion: "2024-10-21" },
      expected: "https://example.openai.azure.com/openai/deployments/prod/chat/completions?api-version=2024-10-21",
      header: "api-key", payload: { choices: [{ message: { content: "hi" } }] },
    },
  ];
  for (const item of cases) {
    const transport = fakeTransport(async () => ({ status: 200, headers: {}, stream: streamOf(JSON.stringify(item.payload)) }));
    const reply = await chatOnce(
      { ...item.connection, id: "c", name: "C", models: ["m"] },
      { apiKey: "sk-test", headers: {} }, "m",
      [{ role: "user", content: "hi" }], { transport },
    );
    assert.equal(reply, "hi");
    assert.equal(transport.calls[0].url, item.expected);
    assert.equal(transport.calls[0].options.headers[item.header].startsWith("Bearer ") || transport.calls[0].options.headers[item.header] === "sk-test" || transport.calls[0].options.headers[item.header] === "api-key", true);
    if (item.connection.type === "azure-openai") {
      assert.equal(JSON.parse(transport.calls[0].options.body).model, undefined,
        "Azure uses the deployment path, not a body model");
    }
  }
  let calls = 0;
  await assert.rejects(chatOnce(
    { type: "openai", baseUrl: "https://api.openai.com/v1", wireApi: "chat", authMode: "api-key", models: ["m"] },
    { apiKey: "sk-test", headers: {} }, "m", [{ role: "user", content: "hi" }],
    { transport: async () => { calls += 1; return { status: 429, headers: {}, stream: streamOf("") }; } },
  ), /rate-limited/);
  assert.equal(calls, 1, "generation requests are not retried");
});

test("M05 streaming parses chat, Responses and Anthropic deltas and enforces caps", async () => {
  const streamReply = async (connection, chunks) => {
    const deltas = [];
    const reply = await streamChat(connection, { apiKey: "sk-test", headers: {} }, "m",
      [{ role: "user", content: "hi" }], {
        onDelta: (text) => deltas.push(text),
        transport: async () => ({ status: 200, headers: { "content-type": "text/event-stream" }, stream: Readable.from(chunks.map((c) => Buffer.from(c))) }),
      });
    return { reply, deltas };
  };
  const chat = await streamReply({ type: "openai", baseUrl: "https://api.openai.com/v1", wireApi: "chat", authMode: "api-key", models: ["m"] },
    ['data: {"choices":[{"delta":{"content":"He"}}]}\n\n', 'data: {"choices":[{"delta":{"content":"llo"}}]}\n\n', "data: [DONE]\n\n"]);
  assert.equal(chat.reply, "Hello");
  assert.deepEqual(chat.deltas, ["He", "llo"]);
  const responses = await streamReply({ type: "openai", baseUrl: "https://api.openai.com/v1", wireApi: "responses", authMode: "api-key", models: ["m"] },
    ['data: {"type":"response.output_text.delta","delta":"Hi"}\n\n']);
  assert.equal(responses.reply, "Hi");
  const anthropic = await streamReply({ type: "anthropic", baseUrl: "https://api.anthropic.com", wireApi: "anthropic", authMode: "api-key", models: ["m"] },
    ['data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Yo"}}\n\n']);
  assert.equal(anthropic.reply, "Yo");
  await assert.rejects(streamReply({ type: "openai", baseUrl: "https://api.openai.com/v1", wireApi: "chat", authMode: "api-key", models: ["m"] },
    [`data: ${"x".repeat(70000)}\n\n`]), /event is too large/);
  await assert.rejects(streamReply({ type: "openai", baseUrl: "https://api.openai.com/v1", wireApi: "chat", authMode: "api-key", models: ["m"] },
    [Buffer.alloc(300000)]), /too large/);
});

test("M05 IPC surface is trusted-renderer only and renderer-compatible", () => {
  const read = (file) => fs.readFileSync(path.resolve(__dirname, "../../", file), "utf8");
  const main = read("electron/main.js");
  for (const event of ["ai-providers", "ai-list", "ai-add", "ai-update", "ai-remove", "ai-test", "ai-models", "ai-set-models", "ai-chat", "ai-stream"]) {
    const start = main.indexOf(`ipcMain.handle("cubics:${event}"`);
    assert.ok(start > 0, `${event} missing`);
    assert.match(main.slice(start, start + 260), /isTrustedRenderer\(event, mainWindow, appOrigin\)/);
  }
  const preload = read("electron/preload.js");
  assert.match(preload, /ai: \{/);
  assert.doesNotMatch(preload, /decryptString|encryptString/);
  const settings = read("src/components/AiSettings.tsx");
  assert.match(settings, /Model providers/);
  assert.match(settings, /Search providers/);
  assert.match(settings, /Custom endpoint/);
  assert.match(settings, /Azure OpenAI/);
  assert.match(settings, /Microsoft Foundry/);
  assert.match(settings, /Foundry Local/);
  assert.match(settings, /Ollama \(local\)/);
  assert.match(settings, /Custom headers/);
  assert.match(settings, /Test connection/);
  assert.match(settings, /Refresh models/);
  const page = read("src/components/SpaceCanvasPage.tsx");
  assert.match(page, /connectionId: target\.connectionId/);
  assert.match(page, /model: target\.model/);
});

test("M05 the AI schema has no credential columns", () => {
  const schema = fs.readFileSync(path.resolve(__dirname, "../../prisma/schema.prisma"), "utf8");
  const thread = schema.slice(schema.indexOf("model AiThread"), schema.indexOf("model AiMessage"));
  assert.doesNotMatch(thread, /apiKey|keyEnc|headers/i);
  const history = fs.readFileSync(path.resolve(__dirname, "../../src/app/api/ai/threads/route.ts"), "utf8");
  assert.doesNotMatch(history, /apiKey|keyEnc/);
});

test("M05 Azure deployments become selectable models", async () => {
  const { dir, store } = tempStore();
  const result = await store.add({
    type: "azure-openai", name: "Azure", baseUrl: "https://example.openai.azure.com",
    wireApi: "chat", authMode: "api-key", apiKey: "azure-key-123456",
    azureDeployment: "prod", azureApiVersion: "2024-10-21",
  });
  assert.deepEqual(result.connection.models, ["prod"]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("M05 transport hardening is present and generation is not retried", () => {
  const fs = require("node:fs");
  const module = fs.readFileSync(path.resolve(__dirname, "../../electron/ai-byok.cjs"), "utf8");
  // Pinned DNS lookup, redirects off, byte/SSE caps and abort plumbing.
  assert.match(module, /options\.lookup = createPinnedLookup\(pinned\)/);
  assert.match(module, /readCapped/);
  assert.match(module, /MAX_SSE_BUFFER/);
  assert.match(module, /MAX_SSE_EVENT/);
  assert.match(module, /signal\.addEventListener\("abort"/);
  // Azure CLI token acquisition is real, not a UI toggle.
  assert.match(module, /az\.cmd|"az"/);
  assert.match(module, /account", "get-access-token"/);
  // No generation retry loop in the chat/stream paths.
  const gen = module.slice(module.indexOf("async function chatOnce"), module.indexOf("module.exports"));
  assert.doesNotMatch(gen, /fetchWithRetry|setTimeout\(.*retry/i);
});

test("M05 DNS lookup records are normalized, including IPv6 and failures", async () => {
  assert.deepEqual(normalizeLookupRecords([{ address: "104.26.4.107", family: 4 }]),
    [{ address: "104.26.4.107", family: 4 }]);
  assert.deepEqual(normalizeLookupRecords([{ address: "2001:4860:4860::8888", family: 6 }]),
    [{ address: "2001:4860:4860::8888", family: 6 }]);
  assert.deepEqual(normalizeLookupRecords(["8.8.8.8"]), [{ address: "8.8.8.8", family: 4 }]);
  assert.throws(() => normalizeLookupRecords([]), /could not be resolved/);
  assert.throws(() => normalizeLookupRecords([{ address: undefined }]), /invalid address/);
  assert.throws(() => normalizeLookupRecords([null]), /invalid address/);
  await assert.rejects(
    assertProviderUrl("https://missing.example/v1", { lookupImpl: async () => { throw new Error("ENOTFOUND"); } }),
    /could not be resolved/,
  );
  await assert.rejects(
    assertProviderUrl("https://malformed.example/v1", { lookupImpl: async () => [{ address: "" }] }),
    /invalid address/,
  );
});

test("M05 public DNS resolves while private, IPv6-private and unsafe lookups are rejected", async () => {
  const publicLookup = async () => [{ address: "104.26.4.107", family: 4 }];
  assert.equal(await assertProviderUrl("https://tokenharbor.ai/v1", { lookupImpl: publicLookup }),
    "https://tokenharbor.ai/v1");
  for (const address of ["127.0.0.1", "10.0.0.1", "172.16.0.1", "192.168.1.1", "169.254.169.254", "::1", "fd00::1", "fe80::1"]) {
    await assert.rejects(
      assertProviderUrl("https://private.example/v1", { lookupImpl: async () => [{ address, family: address.includes(":") ? 6 : 4 }] }),
      /public host/,
    );
  }
});

test("M05 the pinned lookup returns an array when Node asks for all addresses", () => {
  const lookup = createPinnedLookup({ address: "104.26.4.107", family: 4 });
  let allResult;
  lookup("tokenharbor.ai", { all: true }, (_error, addresses) => { allResult = addresses; });
  assert.deepEqual(allResult, [{ address: "104.26.4.107", family: 4 }]);
  let singleResult;
  lookup("tokenharbor.ai", {}, (_error, address, family) => { singleResult = { address, family }; });
  assert.deepEqual(singleResult, { address: "104.26.4.107", family: 4 });
});

test("M05 real public HTTPS custom endpoint reaches the provider (network opt-in)", {
  skip: process.env.CUBICS_REAL_NETWORK !== "1",
}, async () => {
  const result = await testConnection({
    id: "c", type: "custom", name: "TokenHarbor",
    baseUrl: "https://tokenharbor.ai/v1", wireApi: "chat", authMode: "api-key",
    models: [], authStyle: "bearer",
  }, { apiKey: "sk-invalid-regression", headers: {} });
  assert.notEqual(result.detail, "Invalid IP address: undefined");
  assert.ok(["auth_failed", "models_failed", "configured", "connected"].includes(result.status),
    JSON.stringify(result));
});
