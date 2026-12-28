"use strict";

/**
 * BYOK model providers (ADR-0024).
 *
 * Main-process only: provider connections (non-secret config), encrypted API
 * keys and encrypted custom headers. The renderer receives metadata, model ids
 * and completions — never credentials. Requests go directly to the provider.
 *
 * v2 store: one provider connection can expose many models. v1 files (one entry
 * per model) are migrated on read; the original encrypted keys are preserved.
 */
const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const http = require("node:http");
const https = require("node:https");
const dns = require("node:dns/promises");
const { execFile } = require("node:child_process");
const { randomUUID } = require("node:crypto");

const PROVIDER_TYPES = Object.freeze({
  custom: {
    label: "Custom endpoint",
    description: "Any OpenAI-compatible HTTP endpoint (vLLM, OpenRouter, fine-tune, etc.).",
    defaultName: "Custom endpoint",
    wireApis: ["chat", "responses"],
    authModes: ["api-key", "none"],
    local: false,
  },
  anthropic: {
    label: "Anthropic",
    description: "Hosted Claude models over the Messages API.",
    defaultName: "Anthropic",
    baseUrl: "https://api.anthropic.com",
    wireApis: ["anthropic"],
    authModes: ["api-key"],
    local: false,
  },
  "azure-openai": {
    label: "Azure OpenAI",
    description: "Azure-hosted OpenAI deployments with an API key.",
    defaultName: "Azure OpenAI",
    wireApis: ["chat", "responses"],
    authModes: ["api-key"],
    azure: true,
    local: false,
  },
  foundry: {
    label: "Microsoft Foundry",
    description: "Microsoft Foundry hosted models with API key, Azure CLI or no auth.",
    defaultName: "Microsoft Foundry",
    wireApis: ["chat", "responses"],
    authModes: ["api-key", "azure-cli", "none"],
    local: false,
  },
  "foundry-local": {
    label: "Foundry Local",
    description: "Local runtime with no API key, over an OpenAI-compatible endpoint.",
    defaultName: "Foundry Local",
    baseUrl: "http://localhost:5273/v1",
    wireApis: ["chat"],
    authModes: ["none"],
    local: true,
  },
  ollama: {
    label: "Ollama (local)",
    description: "Local runtime with no API key, over the OpenAI-compatible /v1 endpoint.",
    defaultName: "Ollama (local)",
    baseUrl: "http://localhost:11434/v1",
    wireApis: ["chat"],
    authModes: ["none"],
    local: true,
  },
  openai: {
    label: "OpenAI",
    description: "Hosted models over the Chat Completions API.",
    defaultName: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    wireApis: ["chat", "responses"],
    authModes: ["api-key"],
    local: false,
  },
});

const MAX_MODELS = 500;
const MAX_MODEL_CHARS = 160;
const MAX_RESPONSE_BYTES = 262144;
// Model catalogs (e.g. ai-gateway.kilo.ai) include long descriptions and can
// exceed a few hundred KB; discovery is read-only metadata and gets a larger cap.
const MAX_MODEL_LIST_BYTES = 8 * 1024 * 1024;
const MAX_SSE_BUFFER = 262144;
const MAX_SSE_EVENT = 65536;
const MAX_RESPONSE_CHARS = 20000;
const REQUEST_TIMEOUT_MS = 60000;
const MODEL_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9._:/@+-]{0,159}$/;
const AZURE_API_VERSION = "2024-10-21";

const LEGACY_BASE_URLS = {
  openai: "https://api.openai.com/v1",
  groq: "https://api.groq.com/openai/v1",
  mistral: "https://api.mistral.ai/v1",
  openrouter: "https://openrouter.ai/api/v1",
  together: "https://api.together.xyz/v1",
  deepseek: "https://api.deepseek.com/v1",
  xai: "https://api.x.ai/v1",
  anthropic: "https://api.anthropic.com",
};

function providerCatalog() {
  return Object.entries(PROVIDER_TYPES).map(([id, value]) => ({
    id,
    label: value.label,
    description: value.description,
    defaultName: value.defaultName,
    baseUrl: value.baseUrl || "",
    wireApis: [...value.wireApis],
    authModes: [...value.authModes],
    local: value.local === true,
    azure: value.azure === true,
  }));
}

function isLoopbackHost(host) {
  const value = String(host || "").toLowerCase().replace(/^\[|\]$/g, "").replace(/\./g, "");
  return value === "localhost" || value === "127001" || value === "::1" || /^127\d+$/.test(value);
}

function isPrivateAddress(address) {
  if (typeof address !== "string") return true;
  const version = net.isIP(address);
  if (version === 4) {
    const parts = address.split(".").map(Number);
    if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
    const [a, b] = parts;
    return a === 0 || a === 10 || a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224;
  }
  if (version === 6) {
    const lower = address.toLowerCase().split("%")[0];
    if (["::", "::1"].includes(lower)) return true;
    if (lower.startsWith("::ffff:")) return isPrivateAddress(lower.slice(7));
    if (/^f[cd]/.test(lower)) return true;
    if (/^fe[89ab]/.test(lower)) return true;
    if (lower.startsWith("ff")) return true;
    return false;
  }
  return true;
}

function normalizeLookupRecords(records) {
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error("AI endpoint host could not be resolved");
  }
  const normalized = [];
  for (const record of records) {
    const address = typeof record === "string" ? record
      : record && typeof record.address === "string" ? record.address : "";
    const family = net.isIP(address);
    if (!family) throw new Error("AI endpoint DNS returned an invalid address");
    normalized.push({ address, family });
  }
  return normalized;
}

/** Return a dns lookup compatible callback for a pinned address. Node may call
 * the lookup with `all: true`, which requires an array result — returning a
 * single address in that case throws `Invalid IP address: undefined`. */
function createPinnedLookup(pinned) {
  return (_hostname, options, callback) => {
    if (options?.all) {
      callback(null, [{ address: pinned.address, family: pinned.family }]);
      return;
    }
    callback(null, pinned.address, pinned.family);
  };
}

/** Validate a provider base URL. Local provider types get an explicit loopback
 * policy; remote/custom endpoints must be public HTTPS. */
async function assertProviderUrl(raw, { local = false, lookupImpl = dns.lookup } = {}) {
  let url;
  const text = String(raw || "").trim();
  try { url = new URL(text); } catch { throw new Error("Enter a valid base URL"); }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("The base URL cannot include credentials, a query or a fragment");
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (local) {
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error("Local providers must use http://localhost or https://localhost");
    }
    if (!isLoopbackHost(host)) throw new Error("Local providers must use localhost, 127.0.0.1 or [::1]");
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  }
  if (url.protocol !== "https:") throw new Error("Remote AI endpoints must use HTTPS");
  if (!host || host === "localhost" || host === "metadata.google.internal" || host === "metadata" ||
      host === "instance-data" || host.endsWith(".localhost") ||
      host.endsWith(".local") || host.endsWith(".internal")) {
    throw new Error("AI endpoint must be a public host");
  }
  if (/\/(chat\/completions|responses|messages)$/.test(url.pathname.replace(/\/+$/, ""))) {
    throw new Error("Enter the base URL without /chat/completions, /responses or /messages");
  }
  if (net.isIP(host)) {
    if (isPrivateAddress(host)) throw new Error("AI endpoint must be a public host");
  } else {
    let records;
    try { records = await lookupImpl(host, { all: true, verbatim: true }); }
    catch { throw new Error("AI endpoint host could not be resolved"); }
    const resolved = normalizeLookupRecords(records);
    if (resolved.some((record) => isPrivateAddress(record.address))) {
      throw new Error("AI endpoint must be a public host");
    }
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

function parseHeaders(raw) {
  if (raw === undefined || raw === null || raw === "") return {};
  let value = raw;
  if (typeof raw === "string") {
    try { value = JSON.parse(raw); } catch { throw new Error("Custom headers must be valid JSON"); }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Custom headers must be a JSON object");
  }
  const headers = {};
  for (const [key, headerValue] of Object.entries(value)) {
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,80}$/.test(key)) {
      throw new Error(`Invalid custom header name: ${key}`);
    }
    if (["host", "content-length", "transfer-encoding", "connection"].includes(key.toLowerCase())) {
      throw new Error(`Custom header ${key} is not allowed`);
    }
    if (typeof headerValue !== "string" || headerValue.length > 2048 || /[\r\n]/.test(headerValue)) {
      throw new Error(`Invalid value for custom header ${key}`);
    }
    headers[key] = headerValue;
  }
  if (JSON.stringify(headers).length > 4096) throw new Error("Custom headers are too large");
  return headers;
}

function normalizeDiscovered(models) {
  const seen = new Set();
  const result = [];
  for (const model of Array.isArray(models) ? models : []) {
    const rawId = typeof model === "string" ? model : model?.id;
    if (typeof rawId !== "string") continue;
    const id = rawId.trim();
    if (!MODEL_PATTERN.test(id) || seen.has(id)) continue;
    const rawName = typeof model?.name === "string" ? model.name.trim() : "";
    seen.add(id);
    result.push({ id, name: (rawName || id).slice(0, 160) });
    if (result.length >= MAX_MODELS) break;
  }
  return result;
}

function normalizeSelected(selected) {
  const seen = new Set();
  const result = [];
  for (const model of Array.isArray(selected) ? selected : []) {
    const rawId = typeof model === "string" ? model : model?.id;
    if (typeof rawId !== "string") continue;
    const id = rawId.trim();
    if (!MODEL_PATTERN.test(id) || seen.has(id)) continue;
    const rawName = typeof model?.name === "string" ? model.name.trim() : "";
    seen.add(id);
    result.push({
      id,
      name: (rawName || id).slice(0, 160),
      source: model?.source === "manual" ? "manual" : "discovered",
    });
  }
  return result.slice(0, MAX_MODELS);
}

function publicConnection(connection) {
  return {
    id: connection.id,
    type: connection.type,
    name: connection.name,
    baseUrl: connection.baseUrl,
    wireApi: connection.wireApi,
    authMode: connection.authMode,
    discoveredModels: normalizeDiscovered(connection.discoveredModels),
    selectedModels: normalizeSelected(connection.selectedModels),
    ...(connection.azureDeployment ? { azureDeployment: connection.azureDeployment } : {}),
    ...(connection.azureApiVersion ? { azureApiVersion: connection.azureApiVersion } : {}),
    hasKey: typeof connection.keyEnc === "string" && connection.keyEnc.length > 0,
    hasHeaders: typeof connection.headersEnc === "string" && connection.headersEnc.length > 0,
    local: PROVIDER_TYPES[connection.type]?.local === true,
    createdAt: connection.createdAt,
    updatedAt: connection.updatedAt,
  };
}

class AiConnectionStore {
  constructor(userDataPath, safeStorage, filePath, lookupImpl = dns.lookup) {
    this.safeStorage = safeStorage;
    this.lookup = lookupImpl;
    this.file = filePath || path.join(userDataPath, "ai-keys.json");
  }

  available() {
    try { return this.safeStorage.isEncryptionAvailable() === true; } catch { return false; }
  }

  #readRaw() {
    try { return JSON.parse(fs.readFileSync(this.file, "utf8")); } catch { return null; }
  }

  #load() {
    const parsed = this.#readRaw();
    if (!parsed) return [];
    const raw = parsed.version === 3 && Array.isArray(parsed.connections)
      ? parsed.connections
      : Array.isArray(parsed.connections) ? parsed.connections
      : Array.isArray(parsed.entries) ? parsed.entries.map((entry) => this.#migrateV1(entry)) : [];
    return raw
      .filter((item) => item && typeof item.id === "string" && PROVIDER_TYPES[item.type] &&
        typeof item.name === "string" && typeof item.baseUrl === "string" &&
        typeof item.wireApi === "string" && typeof item.authMode === "string")
      .map((item) => this.#migrateV2(item));
  }

  #migrateV1(entry) {
    const legacy = String(entry?.provider || "custom");
    const type = legacy === "anthropic" ? "anthropic"
      : legacy === "custom" ? "custom" : "openai";
    const preset = PROVIDER_TYPES[type];
    return {
      id: entry.id || randomUUID(),
      type,
      name: entry.label || preset.defaultName,
      baseUrl: entry.baseUrl || LEGACY_BASE_URLS[legacy] || preset.baseUrl || "https://api.openai.com/v1",
      wireApi: entry.style === "responses" ? "responses"
        : entry.style === "anthropic" ? "anthropic" : "chat",
      authMode: "api-key",
      authStyle: entry.authStyle === "x-api-key" || entry.authStyle === "api-key"
        ? entry.authStyle : undefined,
      models: [entry.model].filter(Boolean),
      keyEnc: entry.key,
      headersEnc: undefined,
      createdAt: entry.createdAt || new Date().toISOString(),
      updatedAt: entry.createdAt || new Date().toISOString(),
    };
  }

  #migrateV2(connection) {
    if (Array.isArray(connection.discoveredModels) || Array.isArray(connection.selectedModels)) {
      return {
        ...connection,
        discoveredModels: normalizeDiscovered(connection.discoveredModels || []),
        selectedModels: normalizeSelected(connection.selectedModels || []),
      };
    }
    // v1/v2 files only had `models`: everything previously active becomes both
    // discovered and selected so existing workflows keep working.
    const legacyModels = normalizeDiscovered(connection.models || []);
    return {
      ...connection,
      discoveredModels: legacyModels,
      selectedModels: legacyModels.map((model) => ({ ...model, source: "discovered" })),
    };
  }

  #save(connections) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const temporary = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify({ version: 3, connections }), { mode: 0o600 });
    fs.renameSync(temporary, this.file);
  }

  list() {
    return this.#load().map(publicConnection);
  }

  get(id) {
    return this.#load().find((item) => item.id === id) || null;
  }

  async build(input, { requireKey = true } = {}) {
    const type = input?.type;
    const preset = PROVIDER_TYPES[type];
    if (!preset) throw new Error("Unsupported provider type");
    const name = (typeof input?.name === "string" && input.name.trim())
      ? input.name.trim().slice(0, 60) : preset.defaultName;
    const wireApi = typeof input?.wireApi === "string" && input.wireApi
      ? input.wireApi : preset.wireApis[0];
    if (!preset.wireApis.includes(wireApi)) throw new Error("Unsupported wire API for this provider");
    const authMode = typeof input?.authMode === "string" && input.authMode
      ? input.authMode : preset.authModes[0];
    if (!preset.authModes.includes(authMode)) throw new Error("Unsupported authentication for this provider");
    const rawBase = input?.baseUrl || preset.baseUrl;
    if (!rawBase) throw new Error("Enter a base URL");
    const baseUrl = await assertProviderUrl(rawBase, {
      local: preset.local === true, lookupImpl: this.lookup,
    });
    const azureDeployment = preset.azure ? String(input?.azureDeployment || "").trim() : "";
    const azureApiVersion = preset.azure ? String(input?.azureApiVersion || AZURE_API_VERSION).trim() : "";
    if (preset.azure && (!azureDeployment || !MODEL_PATTERN.test(azureDeployment))) {
      throw new Error("Enter the Azure deployment name");
    }
    if (preset.azure && !/^[0-9A-Za-z.-]{1,40}$/.test(azureApiVersion)) {
      throw new Error("Enter a valid Azure API version");
    }
    const apiKey = authMode === "none" ? "" : (typeof input?.apiKey === "string" ? input.apiKey.trim() : "");
    if (requireKey && authMode === "api-key" && type !== "custom" &&
        (apiKey.length < 8 || apiKey.length > 512 || /[\r\n]/.test(apiKey))) {
      throw new Error("Enter a valid API key");
    }
    if (apiKey && (apiKey.length > 512 || /[\r\n]/.test(apiKey))) {
      throw new Error("Enter a valid API key");
    }
    const headers = parseHeaders(input?.headers);
    const authStyle = input?.authStyle === "x-api-key" || input?.authStyle === "api-key"
      ? input.authStyle
      : (type === "anthropic" ? "x-api-key" : type === "azure-openai" || type === "foundry" ? "api-key" : "bearer");
    return {
      id: input?.id || randomUUID(),
      type, name, baseUrl, wireApi, authMode, authStyle,
      discoveredModels: [], selectedModels: [],
      ...(azureDeployment ? { azureDeployment } : {}),
      ...(azureApiVersion ? { azureApiVersion } : {}),
      ...(apiKey ? { apiKey } : {}),
      headers,
      createdAt: input?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  }

  #encrypt(connection) {
    const { apiKey, headers, ...rest } = connection;
    const keyEnc = apiKey ? this.safeStorage.encryptString(apiKey).toString("base64") : undefined;
    const headersEnc = Object.keys(headers).length > 0
      ? this.safeStorage.encryptString(JSON.stringify(headers)).toString("base64") : undefined;
    return {
      ...rest,
      ...(keyEnc ? { keyEnc } : {}),
      ...(headersEnc ? { headersEnc } : {}),
    };
  }

  async add(input) {
    if (!this.available()) throw new Error("Secure credential storage is unavailable on this device");
    const draft = await this.build(input, { requireKey: true });
    const connections = this.#load();
    if (connections.length >= 20) throw new Error("Remove a provider before adding another");
    const stored = this.#encrypt(draft);
    connections.push(stored);
    this.#save(connections);
    return { connection: publicConnection(stored), draft };
  }

  async update(id, input) {
    const connections = this.#load();
    const index = connections.findIndex((item) => item.id === id);
    if (index < 0) throw new Error("Provider not found");
    const existing = connections[index];
    const draft = await this.build({
      type: existing.type,
      name: existing.name,
      baseUrl: existing.baseUrl,
      wireApi: existing.wireApi,
      authMode: existing.authMode,
      discoveredModels: existing.discoveredModels,
      selectedModels: existing.selectedModels,
      ...(existing.azureDeployment ? { azureDeployment: existing.azureDeployment } : {}),
      ...(existing.azureApiVersion ? { azureApiVersion: existing.azureApiVersion } : {}),
      ...input,
      id: existing.id,
      createdAt: existing.createdAt,
      apiKey: "",
    }, { requireKey: false });
    const replacementKey = draft.authMode === "none" ? "" : (typeof input?.apiKey === "string" ? input.apiKey.trim() : "");
    if (draft.authMode === "api-key" && draft.type !== "custom" &&
        !replacementKey && !existing.keyEnc) {
      throw new Error("Enter an API key");
    }
    const keyEnc = replacementKey
      ? this.safeStorage.encryptString(replacementKey).toString("base64")
      : (draft.authMode === "none" ? undefined : existing.keyEnc);
    const headersEnc = input?.headers !== undefined
      ? this.safeStorage.encryptString(JSON.stringify(draft.headers)).toString("base64")
      : existing.headersEnc;
    const { apiKey: _apiKey, headers: _headers, ...rest } = draft;
    const stored = { ...rest, ...(keyEnc ? { keyEnc } : {}), ...(headersEnc ? { headersEnc } : {}) };
    connections[index] = stored;
    this.#save(connections);
    return {
      connection: publicConnection(stored),
      draft: { ...draft, apiKey: replacementKey },
    };
  }

  remove(id) {
    const connections = this.#load();
    const next = connections.filter((item) => item.id !== id);
    if (next.length === connections.length) return false;
    this.#save(next);
    return true;
  }

  setDiscovered(id, models) {
    const connections = this.#load();
    const index = connections.findIndex((item) => item.id === id);
    if (index < 0) return null;
    const discovered = normalizeDiscovered(models);
    const selected = normalizeSelected(connections[index].selectedModels);
    // Fill names for still-present selections without changing which are active.
    const selectedWithNames = selected.map((model) => {
      const match = discovered.find((candidate) => candidate.id === model.id);
      return match && model.source === "discovered" ? { ...model, name: match.name } : model;
    });
    connections[index] = {
      ...connections[index],
      discoveredModels: discovered,
      selectedModels: selectedWithNames,
      updatedAt: new Date().toISOString(),
    };
    this.#save(connections);
    return publicConnection(connections[index]);
  }

  setSelection(id, selected) {
    const connections = this.#load();
    const index = connections.findIndex((item) => item.id === id);
    if (index < 0) return null;
    const discovered = normalizeDiscovered(connections[index].discoveredModels);
    const normalized = normalizeSelected(selected).map((model) => {
      const match = discovered.find((candidate) => candidate.id === model.id);
      return match && model.source === "discovered" ? { ...model, name: match.name } : model;
    });
    connections[index] = {
      ...connections[index],
      selectedModels: normalized,
      updatedAt: new Date().toISOString(),
    };
    this.#save(connections);
    return publicConnection(connections[index]);
  }

  addManual(id, modelId, name) {
    const connections = this.#load();
    const index = connections.findIndex((item) => item.id === id);
    if (index < 0) return null;
    const trimmed = typeof modelId === "string" ? modelId.trim() : "";
    if (!MODEL_PATTERN.test(trimmed)) throw new Error("Enter a valid model ID");
    const selected = normalizeSelected(connections[index].selectedModels);
    if (selected.some((model) => model.id === trimmed)) {
      throw new Error("That model is already selected");
    }
    selected.push({ id: trimmed, name: (typeof name === "string" && name.trim()) ? name.trim().slice(0, 160) : trimmed, source: "manual" });
    connections[index] = {
      ...connections[index],
      selectedModels: selected,
      updatedAt: new Date().toISOString(),
    };
    this.#save(connections);
    return publicConnection(connections[index]);
  }

  removeSelected(id, modelId) {
    const connections = this.#load();
    const index = connections.findIndex((item) => item.id === id);
    if (index < 0) return null;
    connections[index] = {
      ...connections[index],
      selectedModels: normalizeSelected(connections[index].selectedModels)
        .filter((model) => model.id !== modelId),
      updatedAt: new Date().toISOString(),
    };
    this.#save(connections);
    return publicConnection(connections[index]);
  }

  /** Main-process only. */
  credentials(id) {
    const connection = this.get(id);
    if (!connection) return null;
    try {
      return {
        connection,
        apiKey: connection.keyEnc
          ? this.safeStorage.decryptString(Buffer.from(connection.keyEnc, "base64")) : "",
        headers: connection.headersEnc
          ? JSON.parse(this.safeStorage.decryptString(Buffer.from(connection.headersEnc, "base64")))
          : {},
      };
    } catch {
      throw new Error("The stored credentials could not be unlocked");
    }
  }
}

function isAzure(connection) {
  return connection.type === "azure-openai";
}

function endpointFor(connection, kind, model) {
  const base = connection.baseUrl.replace(/\/+$/, "");
  if (isAzure(connection)) {
    const apiVersion = encodeURIComponent(connection.azureApiVersion || AZURE_API_VERSION);
    const deployment = encodeURIComponent(connection.azureDeployment || model || "");
    if (kind === "models") return `${base}/openai/models?api-version=${apiVersion}`;
    const suffix = kind === "responses" ? "responses" : "chat/completions";
    return `${base}/openai/deployments/${deployment}/${suffix}?api-version=${apiVersion}`;
  }
  if (connection.wireApi === "anthropic" || connection.type === "anthropic") {
    const root = /\/v1$/.test(base) ? base : `${base}/v1`;
    return `${root}/${kind === "models" ? "models" : "messages"}`;
  }
  if (kind === "models") return `${base}/models`;
  return `${base}/${kind === "responses" ? "responses" : "chat/completions"}`;
}

function authHeaders(connection, credentials, extra = {}) {
  const headers = { ...credentials.headers, ...extra };
  const hasAuth = Object.keys(headers).some((key) => key.toLowerCase() === "authorization");
  const hasApiKey = Object.keys(headers).some((key) => key.toLowerCase() === "api-key");
  if (connection.authMode === "azure-cli") return { ...headers, "Content-Type": "application/json" };
  if (connection.authMode !== "api-key" || !credentials.apiKey) return { ...headers, "Content-Type": "application/json" };
  if (connection.type === "anthropic") {
    if (!hasApiKey) headers["x-api-key"] = credentials.apiKey;
    if (!Object.keys(headers).some((key) => key.toLowerCase() === "anthropic-version")) {
      headers["anthropic-version"] = "2023-06-01";
    }
  } else if (connection.authStyle === "x-api-key") {
    if (!hasApiKey) headers["x-api-key"] = credentials.apiKey;
  } else if (connection.authStyle === "api-key" || isAzure(connection) || connection.type === "foundry") {
    if (!hasApiKey) headers["api-key"] = credentials.apiKey;
  } else if (!hasAuth) {
    headers.Authorization = `Bearer ${credentials.apiKey}`;
  }
  return { ...headers, "Content-Type": "application/json" };
}

let azureTokenCache = { token: "", expiresAt: 0 };
async function azureCliToken() {
  if (azureTokenCache.token && Date.now() < azureTokenCache.expiresAt - 60000) return azureTokenCache.token;
  const command = process.platform === "win32" ? "az.cmd" : "az";
  const result = await new Promise((resolve, reject) => {
    execFile(command, [
      "account", "get-access-token",
      "--resource", "https://cognitiveservices.azure.com",
      "--output", "json",
    ], { timeout: 15000, maxBuffer: 64 * 1024, windowsHide: true }, (error, stdout) => {
      if (error) reject(new Error("Azure CLI authentication is unavailable. Run `az login` first."));
      else resolve(stdout);
    });
  });
  let payload;
  try { payload = JSON.parse(result); } catch { throw new Error("Azure CLI returned an invalid token response"); }
  if (typeof payload?.accessToken !== "string" || !payload.accessToken) {
    throw new Error("Azure CLI did not return an access token");
  }
  const expiresAt = payload.expiresOn ? Date.parse(payload.expiresOn) : Date.now() + 10 * 60000;
  azureTokenCache = { token: payload.accessToken, expiresAt: Number.isFinite(expiresAt) ? expiresAt : Date.now() + 10 * 60000 };
  return azureTokenCache.token;
}

async function requestHeaders(connection, credentials) {
  if (connection.authMode === "azure-cli") {
    return authHeaders(connection, credentials, { Authorization: `Bearer ${await azureCliToken()}` });
  }
  return authHeaders(connection, credentials);
}

/** Default transport: https with a pinned DNS lookup for remote hosts (rebinding
 * defence), no redirect following, a hard timeout and streaming response. */
async function defaultTransport(target, { method = "GET", headers = {}, body, signal, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  const url = new URL(target);
  let pinned = null;
  if (url.protocol === "https:") {
    const host = url.hostname;
    if (!isLoopbackHost(host)) {
      if (!net.isIP(host)) {
        let records;
        try { records = await dns.lookup(host, { all: true, verbatim: true }); }
        catch { throw new Error("AI endpoint host could not be resolved"); }
        const resolved = normalizeLookupRecords(records);
        if (resolved.some((record) => isPrivateAddress(record.address))) {
          throw new Error("AI endpoint must be a public host");
        }
        pinned = resolved[0];
      } else if (isPrivateAddress(host)) {
        throw new Error("AI endpoint must be a public host");
      }
    }
  }
  return new Promise((resolve, reject) => {
    const options = { method, headers, timeout: timeoutMs, agent: false };
    if (pinned) options.lookup = createPinnedLookup(pinned);
    const request = (url.protocol === "https:" ? https : http).request(url, options, (response) => {
      resolve({ status: response.statusCode || 0, headers: response.headers || {}, stream: response });
    });
    request.on("timeout", () => request.destroy(new Error("The provider request timed out")));
    request.on("error", reject);
    if (signal) {
      if (signal.aborted) request.destroy(new Error("The request was aborted"));
      else signal.addEventListener("abort", () => request.destroy(new Error("The request was aborted")), { once: true });
    }
    if (body) request.write(body);
    request.end();
  });
}

async function readCapped(stream, maxBytes = MAX_RESPONSE_BYTES) {
  const chunks = [];
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.length;
    if (total > maxBytes) {
      stream.destroy?.();
      throw new Error("The provider response was too large");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function* sseData(stream) {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of stream) {
    buffer += decoder.decode(chunk, { stream: true });
    if (buffer.length > MAX_SSE_BUFFER) throw new Error("The provider stream buffer is too large");
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index).replace(/\r$/, "");
      buffer = buffer.slice(index + 1);
      if (line.length > MAX_SSE_EVENT) throw new Error("The provider event is too large");
      if (line.startsWith("data:")) yield line.slice(5).trim();
    }
  }
  if (buffer.length > MAX_SSE_EVENT) throw new Error("The provider event is too large");
  if (buffer.startsWith("data:")) yield buffer.slice(5).trim();
}

function statusError(status) {
  if (status === 401 || status === 403) return new Error("The provider rejected this API key");
  if (status === 429) return new Error("The provider rate-limited this request");
  if (status === 502 || status === 503 || status === 504) {
    return new Error(`The provider is temporarily unavailable (${status}). Try again in a moment.`);
  }
  if (status === 404) return new Error("AI endpoint not found — check the base URL");
  return new Error(`Provider error (${status})`);
}

function normalizeMessages(messages) {
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > 200) {
    throw new Error("Invalid conversation");
  }
  let total = 0;
  const normalized = messages.map((message) => {
    const role = message?.role;
    const content = message?.content;
    if (!["user", "assistant", "system"].includes(role) || typeof content !== "string") {
      throw new Error("Invalid conversation");
    }
    const trimmed = content.trim();
    if (!trimmed || trimmed.length > 12000) throw new Error("Invalid conversation");
    total += trimmed.length;
    return { role, content: trimmed };
  });
  if (total > 100000) throw new Error("Conversation is too long");
  return normalized;
}

function mergeConsecutive(messages) {
  const merged = [];
  for (const message of messages) {
    const last = merged[merged.length - 1];
    if (last && last.role === message.role) last.content += `\n\n${message.content}`;
    else merged.push({ role: message.role, content: message.content });
  }
  return merged;
}

function parseImageInput(input) {
  if (!input) return null;
  if (typeof input?.dataUrl !== "string") throw new Error("Invalid image attachment");
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(input.dataUrl);
  if (!match) throw new Error("Unsupported image attachment");
  const mediaType = `image/${match[1]}`;
  const base64 = match[2];
  if (base64.length > 6_000_000) throw new Error("Image is too large");
  const buffer = Buffer.from(base64, "base64");
  if (buffer.length === 0 || buffer.length > 4_000_000) throw new Error("Image is too large");
  const valid = (match[1] === "png" && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) ||
    (match[1] === "jpeg" && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) ||
    (match[1] === "webp" && buffer.subarray(0, 4).toString() === "RIFF" && buffer.subarray(8, 12).toString() === "WEBP");
  if (!valid) throw new Error("Image data does not match its type");
  return { dataUrl: input.dataUrl, mediaType, base64 };
}

function withImage(wire, messages, image) {
  if (!image) return messages;
  let lastUser = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === "user") { lastUser = index; break; }
  }
  if (lastUser < 0) return messages;
  const text = messages[lastUser].content || "Describe this screenshot.";
  return messages.map((message, index) => {
    if (index !== lastUser) return message;
    if (wire === "anthropic") {
      return {
        role: "user",
        content: [
          { type: "text", text },
          { type: "image", source: { type: "base64", media_type: image.mediaType, data: image.base64 } },
        ],
      };
    }
    if (wire === "responses") {
      return {
        role: "user",
        content: [
          { type: "input_text", text },
          { type: "input_image", image_url: image.dataUrl },
        ],
      };
    }
    return {
      role: "user",
      content: [
        { type: "text", text },
        { type: "image_url", image_url: { url: image.dataUrl } },
      ],
    };
  });
}

function mergeAnthropicMessages(messages) {
  const merged = [];
  const parts = (message) => Array.isArray(message.content)
    ? message.content : [{ type: "text", text: String(message.content) }];
  for (const message of messages) {
    const last = merged[merged.length - 1];
    if (last && last.role === message.role) last.content = [...parts(last), ...parts(message)];
    else merged.push({ role: message.role, content: parts(message) });
  }
  return merged;
}

function requestBody(connection, model, messages, stream, image) {
  const wire = connection.wireApi;
  const body = buildBody(connection, wire, model, messages, stream, image);
  if (connection.type === "azure-openai") delete body.model;
  return body;
}

function buildBody(connection, wire, model, messages, stream, image) {
  if (wire === "anthropic") {
    const system = messages.filter((message) => message.role === "system")
      .map((message) => message.content).join("\n\n");
    const nonSystem = withImage(wire, messages.filter((message) => message.role !== "system"), image);
    return {
      model: model || connection.azureDeployment || connection.selectedModels?.[0]?.id,
      max_tokens: 4096,
      stream,
      ...(system ? { system } : {}),
      messages: image ? mergeAnthropicMessages(nonSystem)
        : mergeConsecutive(messages.filter((message) => message.role !== "system")),
    };
  }
  if (wire === "responses") {
    return {
      model: model || connection.azureDeployment || connection.selectedModels?.[0]?.id,
      input: withImage(wire, messages, image),
      stream,
    };
  }
  return {
    model: model || connection.azureDeployment || connection.selectedModels?.[0]?.id,
    messages: withImage(wire, messages, image),
    stream,
  };
}

function extractText(wire, payload) {
  if (wire === "chat") {
    const raw = payload?.choices?.[0]?.message?.content;
    return typeof raw === "string" ? raw
      : Array.isArray(raw) ? raw.map((part) => part?.text || "").join("") : "";
  }
  if (wire === "responses") {
    if (typeof payload?.output_text === "string") return payload.output_text;
    if (!Array.isArray(payload?.output)) return "";
    return payload.output
      .filter((item) => item?.type === "message" && Array.isArray(item.content))
      .flatMap((item) => item.content)
      .filter((part) => part?.type === "output_text" && typeof part.text === "string")
      .map((part) => part.text).join("");
  }
  if (wire === "anthropic") {
    if (!Array.isArray(payload?.content)) return "";
    return payload.content.filter((block) => block?.type === "text" && typeof block.text === "string")
      .map((block) => block.text).join("");
  }
  return "";
}

function deltaFromEvent(wire, data) {
  if (!data || data === "[DONE]") return "";
  let payload;
  try { payload = JSON.parse(data); } catch { return ""; }
  if (wire === "chat") {
    const delta = payload?.choices?.[0]?.delta;
    if (typeof delta?.content === "string") return delta.content;
    if (Array.isArray(delta?.content)) return delta.content.map((part) => part?.text || "").join("");
    return "";
  }
  if (wire === "responses") {
    if (payload?.type === "response.output_text.delta" && typeof payload.delta === "string") return payload.delta;
    return "";
  }
  if (wire === "anthropic") {
    if (payload?.type === "content_block_delta" && payload?.delta?.type === "text_delta" &&
        typeof payload.delta.text === "string") return payload.delta.text;
  }
  return "";
}

async function readModelsPayload(payload) {
  const list = Array.isArray(payload) ? payload
    : Array.isArray(payload?.data) ? payload.data
    : Array.isArray(payload?.models) ? payload.models
    : Array.isArray(payload?.result) ? payload.result : [];
  return normalizeDiscovered(list.map((item) => typeof item === "string" ? { id: item }
    : typeof item?.id === "string" ? { id: item.id, name: item.name || item.display_name }
    : typeof item?.name === "string" ? { id: item.name, name: item.display_name } : {}));
}

async function testConnection(connection, credentials, options = {}) {
  const transport = options.transport || defaultTransport;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || 20000);
  try {
    const response = await transport(endpointFor(connection, "models"), {
      method: "GET",
      headers: await requestHeaders(connection, credentials),
      signal: controller.signal,
      timeoutMs: options.timeoutMs || 20000,
    });
    if (response.status >= 300 && response.status < 400) {
      return { status: "configured", models: [], detail: "Redirects are not allowed" };
    }
    if (response.status === 401 || response.status === 403) {
      return { status: "auth_failed", models: [], detail: "Authentication failed" };
    }
    if (response.status >= 200 && response.status < 300) {
      try {
        const text = await readCapped(response.stream, MAX_MODEL_LIST_BYTES);
        const models = await readModelsPayload(JSON.parse(text));
        return { status: "connected", models };
      } catch (error) {
        // Auth succeeded even if the catalog is malformed or unusually large;
        // the provider can still be added and models entered manually.
        return {
          status: "connected", models: [],
          detail: /too large/.test(String(error?.message || ""))
            ? "Model list was too large; add models manually"
            : "Model list could not be parsed",
        };
      }
    }
    if (response.status >= 500) {
      return { status: "unreachable", models: [], detail: `Provider error (${response.status})` };
    }
    if (response.status === 404 || response.status === 405) {
      // Auth may still be valid; probe a one-token completion when a model is known.
      const model = connection.azureDeployment ||
        connection.selectedModels?.[0]?.id || connection.discoveredModels?.[0]?.id;
      if (!model) return { status: "models_failed", models: [], detail: "Model listing unavailable" };
      return probeConnection(connection, credentials, model, options);
    }
    return { status: "models_failed", models: [], detail: `Provider error (${response.status})` };
  } catch (error) {
    return { status: "unreachable", models: [], detail: error?.message || "Unreachable" };
  } finally {
    clearTimeout(timer);
  }
}

async function probeConnection(connection, credentials, model, options = {}) {
  const transport = options.transport || defaultTransport;
  const body = requestBody(connection, model, [{ role: "user", content: "ping" }], false);
  if (connection.wireApi === "chat") body.max_tokens = 1;
  if (connection.wireApi === "responses") body.max_output_tokens = 1;
  if (connection.wireApi === "anthropic") body.max_tokens = 1;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || 20000);
  try {
    const response = await transport(endpointFor(connection, connection.wireApi === "responses" ? "responses" : "chat", model), {
      method: "POST",
      headers: await requestHeaders(connection, credentials),
      body: JSON.stringify(body),
      signal: controller.signal,
      timeoutMs: options.timeoutMs || 20000,
    });
    if (response.status === 401 || response.status === 403) {
      return { status: "auth_failed", models: [], detail: "Authentication failed" };
    }
    if (!response.status) return { status: "unreachable", models: [], detail: "Unreachable" };
    return { status: "configured", models: [], detail: "Authentication accepted; model listing unavailable" };
  } catch (error) {
    return { status: "unreachable", models: [], detail: error?.message || "Unreachable" };
  } finally {
    clearTimeout(timer);
  }
}

async function discoverModels(connection, credentials, options = {}) {
  const transport = options.transport || defaultTransport;
  const response = await transport(endpointFor(connection, "models"), {
    method: "GET",
    headers: await requestHeaders(connection, credentials),
    timeoutMs: options.timeoutMs || 20000,
  });
  if (response.status === 401 || response.status === 403) throw new Error("The provider rejected this API key");
  if (response.status >= 300 && response.status < 400) throw new Error("AI endpoint redirects are not allowed");
  if (!response.status || response.status >= 500) throw new Error("The provider is unreachable");
  if (response.status !== 200) throw new Error(`Model discovery failed (${response.status})`);
  const text = await readCapped(response.stream, MAX_MODEL_LIST_BYTES);
  let payload;
  try { payload = JSON.parse(text); } catch { throw new Error("The provider returned an invalid model list"); }
  return readModelsPayload(payload);
}

const IMAGE_REJECTION = /image|vision|multimodal|modalit|unknown variant|expected.*text|content.*(type|array)|unsupported/i;

/** Map provider HTTP failures. A 400/422 caused by an attached screenshot gets
 * a specific notice instead of a bare "Provider error (400)". */
async function providerHttpError(response, hasImage) {
  const status = response.status;
  // Only an image-bearing 400/422 needs the provider body to decide between a
  // vision notice and a generic error. Everything else fails fast without
  // waiting for a possibly long-lived error stream.
  if (!((status === 400 || status === 422) && hasImage)) {
    try { response.stream?.destroy?.(); } catch { /* ignore */ }
    return statusError(status);
  }
  let body = "";
  try {
    body = await readCapped(response.stream, 16_384);
  } catch {
    try { response.stream?.destroy?.(); } catch { /* ignore */ }
  }
  let message = body;
  try {
    const parsed = JSON.parse(body);
    message = parsed?.error?.message || parsed?.message || parsed?.error || body;
  } catch { /* plain text body */ }
  if (typeof message !== "string") message = JSON.stringify(message || "");
  if (!message.trim() || IMAGE_REJECTION.test(message)) {
    return new Error("This model doesn't support image capture. Choose a vision-capable model or remove the screenshot.");
  }
  return statusError(status);
}

async function chatOnce(connection, credentials, model, messages, options = {}) {
  const transport = options.transport || defaultTransport;
  const wire = connection.wireApi;
  const conversation = normalizeMessages(messages);
  const body = JSON.stringify(requestBody(connection, model, conversation, false, options.image));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || REQUEST_TIMEOUT_MS);
  if (options.signal) options.signal.addEventListener("abort", () => controller.abort(), { once: true });
  try {
    const response = await transport(endpointFor(connection, wire === "responses" ? "responses" : "chat", model), {
      method: "POST",
      headers: await requestHeaders(connection, credentials),
      body,
      signal: controller.signal,
      timeoutMs: options.timeoutMs || REQUEST_TIMEOUT_MS,
    });
    // The timer only bounds waiting for response headers; long generations must
    // not be aborted mid-stream (socket inactivity still guards stalls).
    clearTimeout(timer);
    if (response.status >= 300 && response.status < 400) throw new Error("AI endpoint redirects are not allowed");
    if (!response.status) throw new Error("The provider is unreachable");
    if (response.status !== 200) throw await providerHttpError(response, Boolean(options.image));
    const text = await readCapped(response.stream);
    let payload;
    try { payload = JSON.parse(text); } catch { throw new Error("The provider returned an invalid response"); }
    const reply = extractText(wire, payload).trim();
    if (!reply) throw new Error("The provider returned an empty response");
    return reply.slice(0, MAX_RESPONSE_CHARS);
  } finally {
    clearTimeout(timer);
  }
}

async function streamChat(connection, credentials, model, messages, options = {}) {
  const transport = options.transport || defaultTransport;
  const onDelta = typeof options.onDelta === "function" ? options.onDelta : () => {};
  const wire = connection.wireApi;
  const conversation = normalizeMessages(messages);
  const body = JSON.stringify(requestBody(connection, model, conversation, true, options.image));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || REQUEST_TIMEOUT_MS);
  if (options.signal) options.signal.addEventListener("abort", () => controller.abort(), { once: true });
  try {
    const response = await transport(endpointFor(connection, wire === "responses" ? "responses" : "chat", model), {
      method: "POST",
      headers: { ...(await requestHeaders(connection, credentials)), Accept: "text/event-stream" },
      body,
      signal: controller.signal,
      timeoutMs: options.timeoutMs || REQUEST_TIMEOUT_MS,
    });
    // Stop the total-duration abort once the stream has started.
    clearTimeout(timer);
    if (response.status >= 300 && response.status < 400) {
      response.stream?.destroy?.();
      throw new Error("AI endpoint redirects are not allowed");
    }
    if (response.status !== 200) throw await providerHttpError(response, Boolean(options.image));
    const contentType = String(response.headers?.["content-type"] || "");
    if (contentType.includes("application/json")) {
      const text = await readCapped(response.stream);
      let payload;
      try { payload = JSON.parse(text); } catch { throw new Error("The provider returned an invalid response"); }
      const reply = extractText(wire, payload).trim();
      if (!reply) throw new Error("The provider returned an empty response");
      onDelta(reply);
      return reply.slice(0, MAX_RESPONSE_CHARS);
    }
    let full = "";
    for await (const data of sseData(response.stream)) {
      const delta = deltaFromEvent(wire, data);
      if (!delta) continue;
      full += delta;
      if (full.length > MAX_RESPONSE_CHARS) { full = full.slice(0, MAX_RESPONSE_CHARS); break; }
      onDelta(delta);
    }
    const reply = full.trim();
    if (!reply) throw new Error("The provider returned an empty response");
    return reply;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  PROVIDER_TYPES,
  AiConnectionStore,
  assertProviderUrl,
  assertSafeBaseUrl: assertProviderUrl,
  chatOnce,
  createPinnedLookup,
  discoverModels,
  isPrivateAddress,
  normalizeLookupRecords,
  normalizeMessages,
  parseImageInput,
  parseHeaders,
  providerCatalog,
  streamChat,
  testConnection,
};
