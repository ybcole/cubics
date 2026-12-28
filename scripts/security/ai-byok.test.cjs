"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const { Readable } = require("node:stream");
const {
  AiConnectionStore, assertProviderUrl, chatOnce, createPinnedLookup, discoverModels,
  normalizeLookupRecords, parseHeaders, parseImageInput, streamChat, testConnection,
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
  assert.equal(list[0].discoveredModels[0].id, "gpt-4o-mini");
  assert.equal(list[0].selectedModels[0].id, "gpt-4o-mini");
  assert.equal(list[0].hasKey, true);
  assert.equal(store.credentials("legacy-1").apiKey, "sk-legacy-123456");
  // Legacy gateway presets keep their real host, not the OpenAI default.
  fs.writeFileSync(file, JSON.stringify({ version: 1, entries: [{
    id: "legacy-2", provider: "groq", style: "chat", label: "Groq",
    model: "llama-3.3-70b-versatile", key: keyEnc, createdAt: new Date().toISOString(),
  }] }));
  assert.equal(store.list()[0].baseUrl, "https://api.groq.com/openai/v1");
  // v2 flat model lists stay active after migration.
  fs.writeFileSync(file, JSON.stringify({ version: 2, connections: [{
    id: "legacy-v2", type: "openai", name: "Legacy", baseUrl: "https://api.openai.com/v1",
    wireApi: "chat", authMode: "api-key", models: ["gpt-4o", "gpt-4o-mini"],
    keyEnc, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  }] }));
  const migrated = store.list()[0];
  assert.deepEqual(migrated.discoveredModels.map((model) => model.id), ["gpt-4o", "gpt-4o-mini"]);
  assert.deepEqual(migrated.selectedModels.map((model) => model.id), ["gpt-4o", "gpt-4o-mini"]);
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
  assert.deepEqual(models.map((model) => model.id), ["vendor/model-1", "model-2", "model@2026-01"]);
  const { dir, store } = tempStore();
  const added = await store.add({ type: "custom", name: "C", baseUrl: "https://ai.example.com/v1", wireApi: "chat", authMode: "api-key", apiKey: "sk-12345678" });
  // Discovery alone must never activate models.
  store.setDiscovered(added.connection.id, ["model-a", "model-b"]);
  assert.deepEqual(store.list()[0].discoveredModels.map((model) => model.id), ["model-a", "model-b"]);
  assert.deepEqual(store.list()[0].selectedModels, []);
  store.setSelection(added.connection.id, [{ id: "model-b", name: "Model B", source: "discovered" }]);
  assert.deepEqual(store.list()[0].selectedModels.map((model) => model.id), ["model-b"]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("M05 connection tests distinguish connected, auth failure, unreachable and model-list failure", async () => {
  const connection = {
    id: "c1", type: "custom", name: "C", baseUrl: "https://ai.example.com/v1",
    wireApi: "chat", authMode: "api-key",
    discoveredModels: [{ id: "m", name: "m" }], selectedModels: [{ id: "m", name: "m", source: "discovered" }],
  };
  const credentials = { apiKey: "sk-test", headers: {} };
  const connected = await testConnection(connection, credentials, {
    transport: async () => ({ status: 200, headers: {}, stream: streamOf(JSON.stringify({ data: [{ id: "m" }] })) }),
  });
  assert.equal(connected.status, "connected");
  assert.deepEqual(connected.models.map((model) => model.id), ["m"]);
  const auth = await testConnection(connection, credentials, {
    transport: async () => ({ status: 401, headers: {}, stream: streamOf("") }),
  });
  assert.equal(auth.status, "auth_failed");
  const unreachable = await testConnection(connection, credentials, {
    transport: async () => { throw new Error("network down"); },
  });
  assert.equal(unreachable.status, "unreachable");
  const modelsFailed = await testConnection({ ...connection, selectedModels: [], discoveredModels: [] }, credentials, {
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
  for (const event of ["ai-providers", "ai-list", "ai-add", "ai-update", "ai-remove", "ai-test", "ai-models",
    "ai-set-selection", "ai-add-manual-model", "ai-remove-selected-model", "ai-chat", "ai-stream"]) {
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
  assert.match(settings, /Manage models/);
  assert.match(settings, /Select models/);
  assert.match(settings, /Save selection/);
  assert.match(settings, /Add model manually/);
  assert.match(settings, /Search models/);
  assert.match(settings, /Select all/);
  assert.match(settings, /Save selection/);
  assert.match(settings, /selectionSearch/);
  assert.match(settings, /model\.id\.toLowerCase\(\)\.includes\(q\)/);
  assert.match(settings, /model\.name\.toLowerCase\(\)\.includes\(q\)/);
  assert.match(settings, /No longer in the latest catalog/);
  const page = read("src/components/SpaceCanvasPage.tsx");
  assert.match(page, /connectionId: target\.connectionId/);
  assert.match(page, /model: target\.model/);
  assert.match(page, /connection\.selectedModels/);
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
  const discovered = store.setDiscovered(result.connection.id, ["prod"]);
  assert.deepEqual(discovered.discoveredModels.map((model) => model.id), ["prod"]);
  assert.deepEqual(discovered.selectedModels, []);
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

test("M05 discovery never auto-selects; refresh preserves selections and new models stay unselected", async () => {
  const { dir, store } = tempStore();
  const added = await store.add({
    type: "custom", name: "C", baseUrl: "https://ai.example.com/v1",
    wireApi: "chat", authMode: "api-key", apiKey: "sk-12345678",
  });
  const id = added.connection.id;
  let connection = store.setDiscovered(id, ["a", "b", "c"]);
  assert.equal(connection.selectedModels.length, 0);
  connection = store.setSelection(id, [{ id: "b", name: "B", source: "discovered" }]);
  assert.deepEqual(connection.selectedModels.map((model) => model.id), ["b"]);
  // Refresh: b is still present and selected, c is new and unselected.
  connection = store.setDiscovered(id, ["b", "c", "d"]);
  assert.deepEqual(connection.selectedModels.map((model) => model.id), ["b"]);
  assert.deepEqual(connection.discoveredModels.map((model) => model.id), ["b", "c", "d"]);
  // A selected model missing from the new catalog is preserved and removable.
  connection = store.setDiscovered(id, ["c"]);
  assert.deepEqual(connection.selectedModels.map((model) => model.id), ["b"]);
  connection = store.removeSelected(id, "b");
  assert.deepEqual(connection.selectedModels, []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("M05 manual models persist, reject duplicates and can be removed", async () => {
  const { dir, file, store } = tempStore();
  const added = await store.add({
    type: "custom", name: "C", baseUrl: "https://ai.example.com/v1",
    wireApi: "chat", authMode: "api-key", apiKey: "sk-12345678",
  });
  const id = added.connection.id;
  let connection = store.addManual(id, "vendor/model@2026", "Vendor Model");
  assert.deepEqual(connection.selectedModels, [{
    id: "vendor/model@2026", name: "Vendor Model", source: "manual",
  }]);
  // Cloudflare model IDs start with @ and must be accepted exactly.
  connection = store.addManual(id, "@cf/meta/llama-3.1-8b-instruct", "Cloudflare Llama");
  assert.ok(connection.selectedModels.some((model) => model.id === "@cf/meta/llama-3.1-8b-instruct"));
  assert.throws(() => store.addManual(id, "vendor/model@2026"), /already selected/);
  // Persisted across a restart.
  const reopened = new AiConnectionStore(path.dirname(file), fakeSafeStorage(), file);
  assert.deepEqual(reopened.list()[0].selectedModels[0].id, "vendor/model@2026");
  connection = store.removeSelected(id, "vendor/model@2026");
  connection = store.removeSelected(id, "@cf/meta/llama-3.1-8b-instruct");
  assert.deepEqual(connection.selectedModels, []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("M05 selections are isolated per provider and only selected models reach the picker", async () => {
  const { dir, store } = tempStore();
  const one = await store.add({ type: "openai", name: "One", baseUrl: "https://api.openai.com/v1", wireApi: "chat", authMode: "api-key", apiKey: "sk-one-123456" });
  const two = await store.add({ type: "anthropic", name: "Two", baseUrl: "https://api.anthropic.com", wireApi: "anthropic", authMode: "api-key", apiKey: "sk-two-123456" });
  store.setDiscovered(one.connection.id, ["gpt-a", "gpt-b"]);
  store.setDiscovered(two.connection.id, ["claude-a"]);
  store.setSelection(one.connection.id, [{ id: "gpt-b", name: "GPT B", source: "discovered" }]);
  const list = store.list();
  const first = list.find((item) => item.id === one.connection.id);
  const second = list.find((item) => item.id === two.connection.id);
  assert.deepEqual(first.selectedModels.map((model) => model.id), ["gpt-b"]);
  assert.deepEqual(second.selectedModels, []);
  const page = fs.readFileSync(path.resolve(__dirname, "../../src/components/SpaceCanvasPage.tsx"), "utf8");
  assert.match(page, /connection\.selectedModels/);
  assert.doesNotMatch(page, /connection\.discoveredModels\.map/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("M05 UI normalizes legacy flat model lists without losing active models", () => {
  const ts = require("typescript");
  const source = fs.readFileSync(path.resolve(__dirname, "../../src/lib/ai/models.ts"), "utf8");
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const mod = { exports: {} };
  new Function("module", "exports", "require", js)(mod, mod.exports, require);
  const { normalizeConnection } = mod.exports;
  const legacy = normalizeConnection({ id: "c", name: "Legacy", models: ["a", "b"] });
  assert.deepEqual(legacy.discoveredModels.map((model) => model.id), ["a", "b"]);
  assert.deepEqual(legacy.selectedModels.map((model) => model.id), ["a", "b"]);
  const current = normalizeConnection({
    id: "c", name: "Current",
    discoveredModels: [{ id: "a", name: "A" }, { id: "b", name: "B" }],
    selectedModels: [{ id: "b", name: "B", source: "discovered" }],
  });
  assert.deepEqual(current.selectedModels.map((model) => model.id), ["b"]);
  const v1Entry = normalizeConnection({ id: "e", label: "Entry", model: "m" });
  assert.equal(v1Entry.name, "Entry");
  assert.deepEqual(v1Entry.selectedModels.map((model) => model.id), ["m"]);
});

const TINY_PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII=";

test("M05 screenshot attachments are validated before reaching a provider", () => {
  const parsed = parseImageInput({ dataUrl: TINY_PNG });
  assert.equal(parsed.mediaType, "image/png");
  assert.ok(parsed.base64.length > 10);
  assert.throws(() => parseImageInput({ dataUrl: "data:text/plain;base64,aGk=" }), /Unsupported image/);
  assert.throws(() => parseImageInput({ dataUrl: "data:image/png;base64,AAAA" }), /does not match/);
  assert.throws(() => parseImageInput({ dataUrl: `data:image/jpeg;base64,${"A".repeat(7000000)}` }), /too large/);
  assert.equal(parseImageInput(undefined), null);
});

test("M05 screenshot content parts are built for chat, Responses and Anthropic", async () => {
  const image = parseImageInput({ dataUrl: TINY_PNG });
  const cases = [
    { wire: "chat", type: "openai", baseUrl: "https://api.openai.com/v1", payload: { choices: [{ message: { content: "ok" } }] } },
    { wire: "responses", type: "openai", baseUrl: "https://api.openai.com/v1", payload: { output_text: "ok" } },
    { wire: "anthropic", type: "anthropic", baseUrl: "https://api.anthropic.com", payload: { content: [{ type: "text", text: "ok" }] } },
  ];
  for (const item of cases) {
    const transport = fakeTransport(async () => ({
      status: 200, headers: {}, stream: streamOf(JSON.stringify(item.payload)),
    }));
    await chatOnce(
      { id: "c", type: item.type, name: "C", baseUrl: item.baseUrl, wireApi: item.wire, authMode: "api-key",
        discoveredModels: [], selectedModels: [{ id: "vision", name: "vision", source: "discovered" }] },
      { apiKey: "sk-test", headers: {} }, "vision",
      [{ role: "user", content: "What is this?" }], { transport, image },
    );
    const body = JSON.parse(transport.calls[0].options.body);
    if (item.wire === "chat") {
      assert.equal(body.messages[0].content[1].type, "image_url");
      assert.equal(body.messages[0].content[1].image_url.url, TINY_PNG);
    } else if (item.wire === "responses") {
      assert.equal(body.input[0].content[1].type, "input_image");
      assert.equal(body.input[0].content[1].image_url, TINY_PNG);
    } else {
      assert.equal(body.messages[0].content[1].type, "image");
      assert.equal(body.messages[0].content[1].source.media_type, "image/png");
      assert.equal(body.messages[0].content[1].source.data, image.base64);
    }
  }
});

test("M05 canvas capture builds a contact sheet of every tab and sends no image to history", () => {
  const read = (file) => fs.readFileSync(path.resolve(__dirname, "../../", file), "utf8");
  const page = read("src/components/SpaceCanvasPage.tsx");
  const personal = read("src/components/PersonalTabView.tsx");
  const streamed = read("src/components/StreamedTabView.tsx");
  for (const view of [personal, streamed]) {
    assert.match(view, /data-capture-tab=\{widget\.id\}/);
  }
  assert.match(personal, /data-capture-content="webview"/);
  assert.match(streamed, /data-capture-content="video"/);
  assert.match(streamed, /data-capture-content="image"/);
  assert.match(personal, /window\.addEventListener\("cubics:capture-start", onStart\)/);
  assert.match(personal, /\(\(guestAdmitted && hasEnteredViewport\) \|\| captureMount\)/);
  assert.match(page, /captureAllTabsSheet/);
  assert.match(page, /document\.querySelectorAll<HTMLElement>\("\[data-capture-content\]"\)/);
  assert.match(page, /computeSheetLayout\(captures\.length\)/);
  assert.match(page, /window\.dispatchEvent\(new Event\("cubics:capture-start"\)\)/);
  assert.match(page, /document\.body\.dataset\.capturing = "true"/);
  assert.match(page, /function waitForGuestLoad\(element: HTMLElement, timeoutMs = 4000\)/);
  assert.match(page, /if \(!loading && url && url !== "about:blank"\)/);
  assert.match(page, /window\.dispatchEvent\(new Event\("cubics:capture-end"\)\)/);
  assert.match(page, /guest\.capturePage\(\)/);
  // Sending with an armed capture recaptures the latest tabs first.
  assert.match(page, /let attachment = aiAttachment;/);
  assert.match(page, /const latest = await captureAllTabsSheet\(\);/);
  assert.match(page, /No tab content to capture/);
  assert.match(page, /What's on my tabs right now\?/);
  assert.doesNotMatch(page, /Attached image|contact sheet of the tabs|Describe the visible tab content in this screenshot/);
  assert.doesNotMatch(page, /captureVisibleTabContent/);
  const main = read("electron/main.js");
  assert.doesNotMatch(main, /cubics:capture-canvas/);
  const history = read("src/app/api/ai/threads/[id]/messages/route.ts");
  assert.doesNotMatch(history, /image|attachment|dataUrl/i);
});

test("M05 contact sheet layout stays compact and bounded", () => {
  const ts = require("typescript");
  const source = fs.readFileSync(path.resolve(__dirname, "../../src/lib/ai/capture-sheet.ts"), "utf8");
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const mod = { exports: {} };
  new Function("module", "exports", "require", js)(mod, mod.exports, require);
  const { computeSheetLayout } = mod.exports;
  const one = computeSheetLayout(1);
  assert.equal(one.cols, 1);
  assert.equal(one.rows, 1);
  assert.equal(one.width, 1600);
  const four = computeSheetLayout(4);
  assert.equal(four.cols, 2);
  assert.equal(four.rows, 2);
  const nine = computeSheetLayout(9);
  assert.equal(nine.cols, 3);
  assert.equal(nine.rows, 3);
  for (const count of [1, 2, 4, 5, 9, 12, 20]) {
    const layout = computeSheetLayout(count);
    assert.ok(layout.width <= 3072 && layout.height <= 3072, `sheet ${count} bounded`);
  }
});

test("M05 image rejection shows a friendly notice instead of Provider error 400", async () => {
  const image = parseImageInput({ dataUrl: TINY_PNG });
  const connection = {
    id: "c", type: "custom", name: "DeepSeek", baseUrl: "https://api.deepseek.com/v1",
    wireApi: "chat", authMode: "api-key", discoveredModels: [], selectedModels: [],
  };
  const credentials = { apiKey: "sk-test", headers: {} };
  const transport = async () => ({
    status: 400, headers: {},
    stream: streamOf(JSON.stringify({ error: { message: "Failed to deserialize the JSON body: messages[0]: unknown variant `image_url`, expected `text`" } })),
  });
  await assert.rejects(
    chatOnce(connection, credentials, "deepseek-chat", [{ role: "user", content: "look" }], { transport, image }),
    /doesn't support image capture/,
  );
  await assert.rejects(
    streamChat(connection, credentials, "deepseek-chat", [{ role: "user", content: "look" }], { transport, image }),
    /doesn't support image capture/,
  );
  // Without a screenshot the same 400 stays a normal provider error.
  await assert.rejects(
    chatOnce(connection, credentials, "deepseek-chat", [{ role: "user", content: "hi" }], { transport }),
    /Provider error \(400\)/,
  );
});

test("M05 provider 503 is reported as temporarily unavailable and never leaves chat busy", async () => {
  const transport = async () => ({ status: 503, headers: {}, stream: streamOf("Service Unavailable") });
  await assert.rejects(
    chatOnce({ id: "c", type: "openai", name: "C", baseUrl: "https://api.openai.com/v1", wireApi: "chat", authMode: "api-key", discoveredModels: [], selectedModels: [] },
      { apiKey: "sk-test", headers: {} }, "gpt", [{ role: "user", content: "hi" }], { transport }),
    /temporarily unavailable \(503\)/,
  );
  const read = (file) => fs.readFileSync(path.resolve(__dirname, "../../", file), "utf8");
  const page = read("src/components/SpaceCanvasPage.tsx");
  // Busy clears when the provider call settles, before history saving.
  assert.match(page, /setAiBusy\(false\);[\s\S]{0,220}?\}\s*\n\s*try \{\s*\n\s*if \(threadId\)/);
  assert.match(page, /signal: AbortSignal\.timeout\(10000\)/);
  assert.match(page, /signal: AbortSignal\.timeout\(8000\)/);
});

test("M05 Cloudflare result/name model lists and @cf ids are preserved", async () => {
  const connection = {
    id: "c1", type: "custom", name: "Cloudflare", baseUrl: "https://api.cloudflare.com/client/v4/accounts/abc/ai/v1",
    wireApi: "chat", authMode: "api-key", discoveredModels: [], selectedModels: [],
  };
  const transport = fakeTransport(async () => ({
    status: 200, headers: {},
    stream: streamOf(JSON.stringify({ success: true, result: [{ name: "@cf/meta/llama-4-scout-17b-16e-instruct" }] })),
  }));
  const models = await discoverModels(connection, { apiKey: "cf-token", headers: {} }, { transport });
  assert.equal(models[0].id, "@cf/meta/llama-4-scout-17b-16e-instruct");
});

test("M05 AI responses can be stopped mid-stream and capture shows only the armed icon", () => {
  const read = (file) => fs.readFileSync(path.resolve(__dirname, "../../", file), "utf8");
  const page = read("src/components/SpaceCanvasPage.tsx");
  const main = read("electron/main.js");
  const preload = read("electron/preload.js");
  assert.match(page, /const stopAiResponse = useCallback/);
  assert.match(page, /cancelStream\?\.\(\)/);
  assert.match(page, /className="chat-stop"/);
  assert.match(page, /if \(stopRequestedRef\.current\) \{/);
  assert.match(page, /else if \(stopRequestedRef\.current\)/);
  // No attachment preview chip; the capture icon is simply armed.
  assert.doesNotMatch(page, /chat-attachment/);
  assert.match(page, /className=\{`chat-attach\$\{aiAttachment \? " is-armed" : ""\}`\}/);
  // Clicking an armed capture disables/removes it instead of recapturing.
  assert.match(page, /const toggleCaptureForAi = useCallback/);
  assert.match(page, /if \(aiAttachment\) \{[\s\S]{0,120}setAiAttachment\(null\)/);
  assert.match(page, /aria-label=\{aiAttachment \? "Remove captured tabs" : "Capture all tabs for AI"\}/);
  assert.match(main, /ipcMain\.handle\("cubics:ai-cancel"/);
  assert.match(main, /activeAiStreams\.get\(requestId\)/);
  assert.match(main, /controller\.abort\(\);/);
  assert.match(preload, /cancelStream\(\)/);
  assert.match(preload, /activeStreamRequestId/);
  const inventory = JSON.parse(read("docs/security/runtime-inventory.json"));
  assert.ok(inventory.ipc.some((entry) => entry.event === "cubics:ai-cancel"));
});

test("M05 long streaming responses are not aborted after the header timeout", async () => {
  const connection = {
    id: "c", type: "custom", name: "C", baseUrl: "https://ai.example.com/v1",
    wireApi: "chat", authMode: "api-key", discoveredModels: [], selectedModels: [],
  };
  const transport = async (_url, options) => {
    const stream = Readable.from((async function* () {
      for (const chunk of [
        'data: {"choices":[{"delta":{"content":"He"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"llo"}}]}\n\n',
        "data: [DONE]\n\n",
      ]) {
        await new Promise((resolve) => setTimeout(resolve, 30));
        yield Buffer.from(chunk);
      }
    })());
    options.signal.addEventListener("abort", () => stream.destroy(new Error("aborted")));
    return { status: 200, headers: { "content-type": "text/event-stream" }, stream };
  };
  const deltas = [];
  const reply = await streamChat(connection, { apiKey: "sk-test", headers: {} }, "m",
    [{ role: "user", content: "hi" }],
    { transport, timeoutMs: 50, onDelta: (text) => deltas.push(text) });
  assert.equal(reply, "Hello");
  assert.deepEqual(deltas, ["He", "llo"]);
});

test("M05 large provider model catalogs (Kilo gateway) add and discover without failing", async () => {
  const connection = {
    id: "kilo", type: "custom", name: "Kilo", baseUrl: "https://ai-gateway.kilo.ai/api/v1",
    wireApi: "chat", authMode: "api-key",
  };
  const credentials = { apiKey: "sk-test", headers: {} };
  const catalog = JSON.stringify({
    data: Array.from({ length: 900 }, (_, i) => ({
      id: `kilo/model-${i}`, name: `Model ${i}`, description: "x".repeat(800),
    })),
  });
  assert.ok(Buffer.byteLength(catalog) > 262144 && Buffer.byteLength(catalog) < 8 * 1024 * 1024);
  const models = await discoverModels(connection, credentials, {
    transport: async () => ({ status: 200, headers: {}, stream: streamOf(catalog) }),
  });
  assert.equal(models.length, 500);
  assert.equal(models[0].id, "kilo/model-0");
  const checked = await testConnection(connection, credentials, {
    transport: async () => ({ status: 200, headers: {}, stream: streamOf(catalog) }),
  });
  assert.equal(checked.status, "connected");
  assert.equal(checked.models.length, 500);
  // Even a truly oversized catalog must not block adding an authenticated provider.
  const huge = await testConnection(connection, credentials, {
    transport: async () => ({ status: 200, headers: {}, stream: streamOf(Buffer.alloc(9 * 1024 * 1024, 120)) }),
  });
  assert.equal(huge.status, "connected");
  assert.deepEqual(huge.models, []);
});

test("M05 streamed AI text paints at most once per frame and prior chat lines stay memoized", () => {
  const page = fs.readFileSync(path.resolve(__dirname, "../../src/components/SpaceCanvasPage.tsx"), "utf8");
  assert.match(page, /deltaFrame = requestAnimationFrame\(\(\) => \{/);
  assert.match(page, /if \(deltaFrame !== null\) return;/);
  assert.match(page, /cancelAnimationFrame\(deltaFrame\)/);
  assert.match(page, /const AiChatLine = memo\(function AiChatLine/);
  assert.match(page, /<AiChatLine[\s\S]*?role=\{message\.role\}[\s\S]*?content=\{message\.content\}/);
});

test("M05 BYOK credentials and IPC are isolated per verified account", () => {
  const read = (file) => fs.readFileSync(path.resolve(__dirname, "../../", file), "utf8");
  const main = read("electron/main.js");
  assert.match(main, /const aiKeyStores = new Map\(\);/);
  assert.match(main, /function getAiKeyStore\(userId\)/);
  assert.match(main, /ai-keys-\$\{digest\}\.json/);
  assert.match(main, /async function verifyAiAccount\(expectedUserId\)/);
  const handlers = ["ai-providers", "ai-list", "ai-add", "ai-update", "ai-remove", "ai-test", "ai-models",
    "ai-set-selection", "ai-add-manual-model", "ai-remove-selected-model"];
  for (const event of handlers) {
    const start = main.indexOf(`ipcMain.handle("cubics:${event}"`);
    const slice = main.slice(start, start + 420);
    assert.match(slice, /verifyAiAccount\(expectedUserId\)/, `${event} must verify account`);
  }
  assert.match(main.slice(main.indexOf('ipcMain.handle("cubics:ai-chat"'), main.indexOf('ipcMain.handle("cubics:ai-chat"') + 500), /verifyAiAccount\(payload\?\.expectedUserId\)/);
  assert.match(main.slice(main.indexOf('ipcMain.handle("cubics:ai-stream"'), main.indexOf('ipcMain.handle("cubics:ai-stream"') + 500), /verifyAiAccount\(payload\?\.expectedUserId\)/);
  const preload = read("electron/preload.js");
  assert.match(preload, /function validAiUser\(value\)/);
  assert.match(preload, /expectedUserId/);
  const settings = read("src/components/AiSettings.tsx");
  assert.match(settings, /const \{ user \} = useUser\(\);/);
  assert.match(settings, /const userId = user\?\.id \?\? "";/);
  assert.match(settings, /ai\.providers\(userId\)/);
  assert.match(settings, /ai\.list\(userId\)/);
  const page = read("src/components/SpaceCanvasPage.tsx");
  assert.match(page, /window\.cubics\.ai\.list\(clerkUserId\)/);
  assert.match(page, /clerkUserId \|\| ""/);
  // Two stores never share a file path when constructed per account.
  const a = path.join(os.tmpdir(), "cubics-ai-a.json");
  const b = path.join(os.tmpdir(), "cubics-ai-b.json");
  const { AiConnectionStore } = require("../../electron/ai-byok.cjs");
  const storeA = new AiConnectionStore(os.tmpdir(), fakeSafeStorage(), a);
  const storeB = new AiConnectionStore(os.tmpdir(), fakeSafeStorage(), b);
  assert.notEqual(storeA.file, storeB.file);
});
