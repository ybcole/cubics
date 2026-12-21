"use strict";

/**
 * BYOK AI chat (ADR-0020/0022).
 *
 * Owns the only copy of provider API keys: encrypted-at-rest with Electron
 * safeStorage inside the app's userData directory. Keys never enter the
 * renderer, the socket, Supabase or any Cubics server. Chat requests go
 * directly from the main process to the provider the user configured.
 *
 * Supported request shapes: OpenAI Chat Completions, OpenAI Responses and
 * Anthropic Messages. Niche providers work through a custom HTTPS base URL
 * with the same shapes. Custom hosts are SSRF-checked before every request.
 */
const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const dns = require("node:dns/promises");
const { randomUUID } = require("node:crypto");

const STYLE_LABELS = Object.freeze({
  chat: "Chat Completions",
  responses: "Responses",
  anthropic: "Messages",
});

const PROVIDERS = Object.freeze({
  openai: {
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    styles: ["chat", "responses"],
    models: ["gpt-4o-mini", "gpt-4o", "gpt-4.1-mini"],
  },
  anthropic: {
    label: "Anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    styles: ["anthropic"],
    models: ["claude-sonnet-4-5", "claude-haiku-4-5"],
  },
  groq: {
    label: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    styles: ["chat"],
    models: ["llama-3.3-70b-versatile", "llama-3.1-8b-instant"],
  },
  mistral: {
    label: "Mistral",
    baseUrl: "https://api.mistral.ai/v1",
    styles: ["chat"],
    models: ["mistral-small-latest", "mistral-large-latest"],
  },
  openrouter: {
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    styles: ["chat"],
    models: ["openai/gpt-4o-mini", "anthropic/claude-3.5-sonnet"],
  },
  together: {
    label: "Together",
    baseUrl: "https://api.together.xyz/v1",
    styles: ["chat"],
    models: ["meta-llama/Llama-3.3-70B-Instruct-Turbo"],
  },
  deepseek: {
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    styles: ["chat"],
    models: ["deepseek-chat", "deepseek-reasoner"],
  },
  xai: {
    label: "xAI",
    baseUrl: "https://api.x.ai/v1",
    styles: ["chat"],
    models: ["grok-2-latest"],
  },
  custom: {
    label: "Custom (OpenAI/Anthropic-compatible)",
    baseUrl: null,
    styles: ["chat", "responses", "anthropic"],
    models: [],
  },
});

const MAX_MESSAGES = 200;
const MAX_MESSAGE_CHARS = 12000;
const MAX_TOTAL_CHARS = 100000;
const MAX_RESPONSE_CHARS = 20000;
const MAX_RESPONSE_BYTES = 200000;
const REQUEST_TIMEOUT_MS = 45000;
const MODEL_PATTERN = /^[A-Za-z0-9._:/-]{1,120}$/;
const BLOCKED_HOSTS = new Set([
  "localhost", "metadata.google.internal", "metadata", "instance-data",
]);

function providerList() {
  return Object.entries(PROVIDERS).map(([id, value]) => ({
    id,
    label: value.label,
    styles: [...value.styles],
    defaultStyle: value.styles[0],
    models: [...value.models],
    custom: id === "custom",
  }));
}

function normalizeMessages(messages) {
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > MAX_MESSAGES) {
    throw new Error("Invalid conversation");
  }
  let total = 0;
  const normalized = messages.map((message) => {
    const role = message?.role;
    const content = message?.content;
    if (!["user", "assistant", "system"].includes(role) ||
        typeof content !== "string") {
      throw new Error("Invalid conversation");
    }
    const trimmed = content.trim();
    if (!trimmed || trimmed.length > MAX_MESSAGE_CHARS) throw new Error("Invalid conversation");
    total += trimmed.length;
    return { role, content: trimmed };
  });
  if (total > MAX_TOTAL_CHARS) throw new Error("Conversation is too long");
  return normalized;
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
    if (/^f[cd]/.test(lower)) return true;               // fc00::/7
    if (/^fe[89ab]/.test(lower)) return true;            // fe80::/10
    if (lower.startsWith("ff")) return true;             // multicast
    return false;
  }
  return true;
}

/**
 * Custom base URLs must be public HTTPS (no credentials, query, fragment or
 * redirects). DNS results are checked so a public name cannot resolve into a
 * private/loopback/metadata address.
 */
async function assertSafeBaseUrl(raw, lookupImpl = dns.lookup) {
  let url;
  try { url = new URL(String(raw).trim()); } catch { throw new Error("Enter a valid HTTPS endpoint"); }
  if (url.protocol !== "https:") throw new Error("AI endpoints must use HTTPS");
  if (url.username || url.password || url.hash || url.search) {
    throw new Error("AI endpoint cannot include credentials, a query or a fragment");
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!host || BLOCKED_HOSTS.has(host) || host.endsWith(".localhost") ||
      host.endsWith(".local") || host.endsWith(".internal")) {
    throw new Error("AI endpoint must be a public host");
  }
  if (net.isIP(host)) {
    if (isPrivateAddress(host)) throw new Error("AI endpoint must be a public host");
  } else {
    let records;
    try { records = await lookupImpl(host, { all: true, verbatim: true }); }
    catch { throw new Error("AI endpoint host could not be resolved"); }
    if (!Array.isArray(records) || records.length === 0 ||
        records.some((record) => isPrivateAddress(record?.address))) {
      throw new Error("AI endpoint must be a public host");
    }
  }
  const pathname = url.pathname.replace(/\/+$/, "");
  if (/\/chat\/completions$|\/responses$|\/messages$/.test(pathname)) {
    throw new Error("Enter the base URL without /chat/completions, /responses or /messages");
  }
  return `${url.origin}${pathname}`;
}

function publicEntry(entry) {
  return {
    id: entry.id,
    provider: entry.provider,
    style: entry.style || (PROVIDERS[entry.provider]?.styles[0] ?? "chat"),
    label: entry.label,
    model: entry.model,
    ...(entry.provider === "custom" && entry.baseUrl ? { baseUrl: entry.baseUrl } : {}),
    ...(entry.authStyle ? { authStyle: entry.authStyle } : {}),
  };
}

class AiKeyStore {
  constructor(userDataPath, safeStorage, filePath, lookupImpl = dns.lookup) {
    this.safeStorage = safeStorage;
    this.file = filePath || path.join(userDataPath, "ai-keys.json");
    this.lookup = lookupImpl;
  }

  available() {
    try { return this.safeStorage.isEncryptionAvailable() === true; } catch { return false; }
  }

  #load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
      if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.entries)) return [];
      return parsed.entries.filter((entry) => {
        const preset = PROVIDERS[entry?.provider];
        if (!entry || !preset || typeof entry.id !== "string" ||
            typeof entry.label !== "string" || typeof entry.model !== "string" ||
            typeof entry.key !== "string") return false;
        const style = entry.style || preset.styles[0];
        if (!preset.styles.includes(style)) return false;
        if (entry.provider === "custom" && typeof entry.baseUrl !== "string") return false;
        return true;
      });
    } catch { return []; }
  }

  #save(entries) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const temporary = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify({ version: 1, entries }), { mode: 0o600 });
    fs.renameSync(temporary, this.file);
  }

  list() {
    return this.#load().map(publicEntry);
  }

  async add(input) {
    if (!this.available()) throw new Error("Secure key storage is unavailable on this device");
    const provider = input?.provider;
    const preset = PROVIDERS[provider];
    if (!preset) throw new Error("Unsupported AI provider");
    const style = typeof input?.style === "string" && input.style ? input.style : preset.styles[0];
    if (!preset.styles.includes(style)) throw new Error("Unsupported API style for this provider");
    const authStyle = typeof input?.authStyle === "string" && AUTH_STYLES.includes(input.authStyle)
      ? input.authStyle
      : (style === "anthropic" ? "x-api-key" : "bearer");
    const model = typeof input?.model === "string" ? input.model.trim() : "";
    const label = typeof input?.label === "string" && input.label.trim()
      ? input.label.trim().slice(0, 60)
      : preset.label;
    const apiKey = typeof input?.apiKey === "string" ? input.apiKey.trim() : "";
    if (!MODEL_PATTERN.test(model)) throw new Error("Enter a valid model name");
    if (apiKey.length < 8 || apiKey.length > 512 || /[\r\n]/.test(apiKey)) {
      throw new Error("Enter a valid API key");
    }
    let baseUrl;
    if (provider === "custom") {
      baseUrl = await assertSafeBaseUrl(input?.baseUrl, this.lookup);
    }
    const entries = this.#load();
    if (entries.length >= 8) throw new Error("Remove an AI key before adding another");
    const entry = {
      id: randomUUID(),
      provider,
      style,
      authStyle,
      label,
      model,
      ...(baseUrl ? { baseUrl } : {}),
      key: this.safeStorage.encryptString(apiKey).toString("base64"),
      createdAt: new Date().toISOString(),
    };
    entries.push(entry);
    this.#save(entries);
    return publicEntry(entry);
  }

  remove(id) {
    if (typeof id !== "string") return false;
    const entries = this.#load();
    const next = entries.filter((entry) => entry.id !== id);
    if (next.length === entries.length) return false;
    this.#save(next);
    return true;
  }

  /** Main-process only: decrypts one key for an outbound provider request. */
  secret(id) {
    const entry = this.#load().find((candidate) => candidate.id === id);
    if (!entry) return null;
    try {
      return {
        id: entry.id,
        provider: entry.provider,
        style: entry.style || PROVIDERS[entry.provider].styles[0],
        authStyle: entry.authStyle,
        model: entry.model,
        baseUrl: entry.baseUrl,
        apiKey: this.safeStorage.decryptString(Buffer.from(entry.key, "base64")),
      };
    } catch {
      throw new Error("The stored AI key could not be unlocked");
    }
  }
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

const AUTH_STYLES = Object.freeze(["bearer", "x-api-key", "api-key"]);

function authHeaders(style, apiKey, authStyle) {
  const version = style === "anthropic" ? { "anthropic-version": "2023-06-01" } : {};
  if (authStyle === "x-api-key") return { "x-api-key": apiKey, ...version };
  if (authStyle === "api-key") return { "api-key": apiKey, ...version };
  if (style === "anthropic") return { "x-api-key": apiKey, ...version };
  return { Authorization: `Bearer ${apiKey}` };
}

function buildProviderRequest(style, model, conversation, stream) {
  if (style === "chat") {
    return { path: "/chat/completions", body: { model, messages: conversation, stream } };
  }
  if (style === "responses") {
    return { path: "/responses", body: { model, input: conversation, stream } };
  }
  if (style === "anthropic") {
    const system = conversation
      .filter((message) => message.role === "system")
      .map((message) => message.content)
      .join("\n\n");
    const messages = mergeConsecutive(
      conversation.filter((message) => message.role !== "system")
    );
    return {
      path: "/messages",
      body: { model, max_tokens: 4096, stream, ...(system ? { system } : {}), messages },
    };
  }
  throw new Error("Unsupported AI API style");
}

function extractContent(style, payload) {
  if (style === "chat") {
    const raw = payload?.choices?.[0]?.message?.content;
    return typeof raw === "string"
      ? raw
      : Array.isArray(raw) ? raw.map((part) => part?.text || "").join("") : "";
  }
  if (style === "responses") {
    if (typeof payload?.output_text === "string") return payload.output_text;
    if (!Array.isArray(payload?.output)) return "";
    return payload.output
      .filter((item) => item?.type === "message" && Array.isArray(item.content))
      .flatMap((item) => item.content)
      .filter((part) => part?.type === "output_text" && typeof part.text === "string")
      .map((part) => part.text)
      .join("");
  }
  if (style === "anthropic") {
    if (!Array.isArray(payload?.content)) return "";
    return payload.content
      .filter((block) => block?.type === "text" && typeof block.text === "string")
      .map((block) => block.text)
      .join("");
  }
  return "";
}

function statusError(status) {
  if (status === 401 || status === 403) return new Error("The provider rejected this API key");
  if (status === 429) return new Error("The provider rate-limited this request");
  return new Error(`Provider error (${status})`);
}

async function resolveBaseUrl(secret, options = {}) {
  const preset = PROVIDERS[secret?.provider];
  if (!preset) throw new Error("Unsupported AI provider");
  if (preset.baseUrl) return preset.baseUrl;
  return assertSafeBaseUrl(secret.baseUrl, options.lookupImpl || dns.lookup);
}

async function fetchWithRetry(fetchImpl, url, init, attempts = 3) {
  let response;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    response = await fetchImpl(url, init);
    if (![429, 500, 502, 503, 504].includes(response.status) || attempt === attempts - 1) {
      return response;
    }
    let wait = 400 * 2 ** attempt + Math.random() * 200;
    const header = Number(response.headers?.get?.("retry-after"));
    if (Number.isFinite(header) && header > 0) wait = Math.min(4000, header * 1000);
    try { await response.body?.cancel?.(); } catch { /* ignore */ }
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
  return response;
}

async function* sseData(response) {
  if (!response.body || typeof response.body.getReader !== "function") {
    const text = await response.text();
    for (const line of String(text).split("\n")) {
      const trimmed = line.replace(/\r$/, "");
      if (trimmed.startsWith("data:")) yield trimmed.slice(5).trim();
    }
    return;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index).replace(/\r$/, "");
      buffer = buffer.slice(index + 1);
      if (line.startsWith("data:")) yield line.slice(5).trim();
    }
  }
  const tail = buffer.trim();
  if (tail.startsWith("data:")) yield tail.slice(5).trim();
}

function deltaFromEvent(style, data) {
  if (!data || data === "[DONE]") return "";
  let payload;
  try { payload = JSON.parse(data); } catch { return ""; }
  if (style === "chat") {
    const delta = payload?.choices?.[0]?.delta;
    if (typeof delta?.content === "string") return delta.content;
    if (Array.isArray(delta?.content)) {
      return delta.content.map((part) => part?.text || "").join("");
    }
    return "";
  }
  if (style === "responses") {
    if (payload?.type === "response.output_text.delta" && typeof payload.delta === "string") {
      return payload.delta;
    }
    if (typeof payload?.delta === "string" && String(payload?.type).includes("output_text")) {
      return payload.delta;
    }
    return "";
  }
  if (style === "anthropic") {
    if (payload?.type === "content_block_delta" &&
        payload?.delta?.type === "text_delta" &&
        typeof payload.delta.text === "string") {
      return payload.delta.text;
    }
    return "";
  }
  return "";
}

async function requestCommon(secret, messages, stream, options = {}) {
  const preset = PROVIDERS[secret?.provider];
  if (!preset) throw new Error("Unsupported AI provider");
  const style = secret.style || preset.styles[0];
  if (!preset.styles.includes(style)) throw new Error("Unsupported AI API style");
  if (!MODEL_PATTERN.test(secret.model || "")) throw new Error("Enter a valid model name");
  const conversation = normalizeMessages(messages);
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new Error("Network unavailable");
  const baseUrl = await resolveBaseUrl(secret, options);
  const request = buildProviderRequest(style, secret.model, conversation, stream);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || REQUEST_TIMEOUT_MS);
  return { preset, style, conversation, fetchImpl, baseUrl, request, controller, timer };
}

async function chatWithProvider(secret, messages, options = {}) {
  const common = await requestCommon(secret, messages, false, options);
  try {
    const response = await fetchWithRetry(common.fetchImpl, `${common.baseUrl}${common.request.path}`, {
      method: "POST",
      redirect: "manual",
      headers: { "Content-Type": "application/json", ...authHeaders(common.style, secret.apiKey, secret.authStyle) },
      body: JSON.stringify(common.request.body),
      signal: common.controller.signal,
    });
    if (response.status >= 300 && response.status < 400) {
      throw new Error("AI endpoint redirects are not allowed");
    }
    const text = await response.text();
    if (typeof text !== "string" || text.length > MAX_RESPONSE_BYTES) {
      throw new Error("The provider response was too large");
    }
    if (!response.ok) throw statusError(response.status);
    let payload;
    try { payload = JSON.parse(text); } catch { throw new Error("The provider returned an invalid response"); }
    const reply = extractContent(common.style, payload).trim();
    if (!reply) throw new Error("The provider returned an empty response");
    return reply.slice(0, MAX_RESPONSE_CHARS);
  } catch (error) {
    if (error?.name === "AbortError") throw new Error("The provider request timed out");
    throw error;
  } finally {
    clearTimeout(common.timer);
  }
}

/** Stream a completion, calling onDelta(text) as tokens arrive. Returns the
 * final text. Some gateways ignore stream=true and return JSON; that is handled. */
async function streamChatWithProvider(secret, messages, options = {}) {
  const onDelta = typeof options.onDelta === "function" ? options.onDelta : () => {};
  const common = await requestCommon(secret, messages, true, options);
  try {
    const response = await fetchWithRetry(common.fetchImpl, `${common.baseUrl}${common.request.path}`, {
      method: "POST",
      redirect: "manual",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        ...authHeaders(common.style, secret.apiKey, secret.authStyle),
      },
      body: JSON.stringify(common.request.body),
      signal: common.controller.signal,
    });
    if (response.status >= 300 && response.status < 400) {
      throw new Error("AI endpoint redirects are not allowed");
    }
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      if (typeof text === "string" && text.length > MAX_RESPONSE_BYTES) {
        throw new Error("The provider response was too large");
      }
      throw statusError(response.status);
    }
    const contentType = String(response.headers?.get?.("content-type") || "");
    if (contentType.includes("application/json")) {
      const text = await response.text();
      if (text.length > MAX_RESPONSE_BYTES) throw new Error("The provider response was too large");
      let payload;
      try { payload = JSON.parse(text); } catch { throw new Error("The provider returned an invalid response"); }
      const reply = extractContent(common.style, payload).trim();
      if (!reply) throw new Error("The provider returned an empty response");
      onDelta(reply);
      return reply.slice(0, MAX_RESPONSE_CHARS);
    }
    let full = "";
    for await (const data of sseData(response)) {
      const delta = deltaFromEvent(common.style, data);
      if (!delta) continue;
      full += delta;
      if (full.length > MAX_RESPONSE_CHARS) {
        full = full.slice(0, MAX_RESPONSE_CHARS);
        break;
      }
      onDelta(delta);
    }
    const reply = full.trim();
    if (!reply) throw new Error("The provider returned an empty response");
    return reply;
  } catch (error) {
    if (error?.name === "AbortError") throw new Error("The provider request timed out");
    throw error;
  } finally {
    clearTimeout(common.timer);
  }
}

/** One-token completion used only when /models is unavailable or restricted. */
async function probeCompletion(secret, options = {}) {
  const baseUrl = await resolveBaseUrl(secret, options);
  const preset = PROVIDERS[secret.provider];
  const style = secret.style || preset.styles[0];
  if (!preset.styles.includes(style)) throw new Error("Unsupported AI API style");
  const request = buildProviderRequest(style, secret.model, [{ role: "user", content: "ping" }], false);
  if (style === "chat") request.body.max_tokens = 1;
  if (style === "responses") request.body.max_output_tokens = 1;
  if (style === "anthropic") request.body.max_tokens = 1;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || 15000);
  try {
    const response = await fetchImpl(`${baseUrl}${request.path}`, {
      method: "POST",
      redirect: "manual",
      headers: { "Content-Type": "application/json", ...authHeaders(style, secret.apiKey, secret.authStyle) },
      body: JSON.stringify(request.body),
      signal: controller.signal,
    });
    if (response.status >= 300 && response.status < 400) {
      throw new Error("AI endpoint redirects are not allowed");
    }
    if (response.status === 401 || response.status === 403) {
      throw new Error("The provider rejected this API key");
    }
    if (response.status === 404 || response.status === 405) {
      throw new Error("AI endpoint not found — check the base URL");
    }
    if (response.status >= 500) throw statusError(response.status);
    // 2xx/400/422/429: the endpoint authenticated the key (model or quota may
    // still be wrong), so save it as unverified rather than blocking.
    return { verified: false, models: [], probed: true };
  } catch (error) {
    if (error?.name === "AbortError") throw new Error("The provider request timed out");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** Validate a draft key by reading the provider's model list. Unsigned gateways
 * without /models are accepted as unverified, never silently trusted. */
async function validateKey(secret, options = {}) {
  const baseUrl = await resolveBaseUrl(secret, options);
  const style = secret.style || PROVIDERS[secret.provider]?.styles[0] || "chat";
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || 15000);
  try {
    const response = await fetchWithRetry(fetchImpl, `${baseUrl}/models`, {
      method: "GET",
      redirect: "manual",
      headers: { Accept: "application/json", ...authHeaders(style, secret.apiKey, secret.authStyle) },
      signal: controller.signal,
    }, 2);
    if (response.status >= 300 && response.status < 400) {
      throw new Error("AI endpoint redirects are not allowed");
    }
    if (response.status === 401 || response.status === 403 ||
        response.status === 404 || response.status === 405) {
      // Some gateways restrict /models. Probe a one-token completion before
      // declaring the key invalid.
      return probeCompletion(secret, options);
    }
    if (!response.ok) throw statusError(response.status);
    const text = await response.text();
    if (text.length > MAX_RESPONSE_BYTES) throw new Error("The provider response was too large");
    let payload;
    try { payload = JSON.parse(text); } catch { throw new Error("The provider returned an invalid response"); }
    const list = Array.isArray(payload) ? payload
      : Array.isArray(payload?.data) ? payload.data
      : Array.isArray(payload?.models) ? payload.models : [];
    const models = [...new Set(list
      .map((item) => typeof item === "string" ? item
        : typeof item?.id === "string" ? item.id
        : typeof item?.name === "string" ? item.name : "")
      .filter((id) => MODEL_PATTERN.test(id)))]
      .slice(0, 500);
    return { verified: true, models };
  } catch (error) {
    if (error?.name === "AbortError") throw new Error("The provider request timed out");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function draftSecret(input, options = {}) {
  const preset = PROVIDERS[input?.provider];
  if (!preset) throw new Error("Unsupported AI provider");
  const style = typeof input?.style === "string" && input.style ? input.style : preset.styles[0];
  if (!preset.styles.includes(style)) throw new Error("Unsupported AI API style for this provider");
  const model = typeof input?.model === "string" ? input.model.trim() : "";
  const apiKey = typeof input?.apiKey === "string" ? input.apiKey.trim() : "";
  if (!MODEL_PATTERN.test(model)) throw new Error("Enter a valid model name");
  if (apiKey.length < 8 || apiKey.length > 512 || /[\r\n]/.test(apiKey)) {
    throw new Error("Enter a valid API key");
  }
  const baseUrl = input?.provider === "custom"
    ? await assertSafeBaseUrl(input?.baseUrl, options.lookupImpl || dns.lookup)
    : undefined;
  const authStyle = typeof input?.authStyle === "string" && AUTH_STYLES.includes(input.authStyle)
    ? input.authStyle
    : (style === "anthropic" ? "x-api-key" : "bearer");
  return { provider: input.provider, style, authStyle, model, apiKey, ...(baseUrl ? { baseUrl } : {}) };
}

module.exports = {
  PROVIDERS,
  STYLE_LABELS,
  AUTH_STYLES,
  AiKeyStore,
  assertSafeBaseUrl,
  chatWithProvider,
  draftSecret,
  isPrivateAddress,
  normalizeMessages,
  providerList,
  streamChatWithProvider,
  validateKey,
  MAX_MESSAGES,
  MAX_MESSAGE_CHARS,
  MAX_TOTAL_CHARS,
};
