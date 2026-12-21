"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Bot, Cloud, Cpu, Globe, Plus, RefreshCw, Search, Server, Sparkles, Trash2, X,
} from "lucide-react";
import type { AiProviderPreset, AiConnection } from "@/types";

const TYPE_ICONS: Record<string, typeof Bot> = {
  custom: Globe,
  anthropic: Sparkles,
  "azure-openai": Cloud,
  foundry: Server,
  "foundry-local": Cpu,
  ollama: Cpu,
  openai: Bot,
};

const WIRE_LABELS: Record<string, string> = {
  chat: "Chat Completions",
  responses: "Responses",
  anthropic: "Messages",
};

const STATUS_LABELS: Record<string, string> = {
  connected: "Connected",
  configured: "Configured",
  auth_failed: "Authentication failed",
  unreachable: "Unreachable",
  models_failed: "Models unavailable",
};

const EMPTY_FORM = {
  name: "", baseUrl: "", wireApi: "chat", authMode: "api-key",
  apiKey: "", headers: "{}", azureDeployment: "", azureApiVersion: "",
};

type FormState = typeof EMPTY_FORM;

function typeLabel(id: string): string {
  return id === "custom" ? "Custom endpoint"
    : id === "azure-openai" ? "Azure OpenAI"
    : id === "foundry" ? "Microsoft Foundry"
    : id === "foundry-local" ? "Foundry Local"
    : id === "ollama" ? "Ollama (local)"
    : id === "anthropic" ? "Anthropic"
    : id === "openai" ? "OpenAI" : id;
}

function buildForm(preset: AiProviderPreset): FormState {
  return {
    ...EMPTY_FORM,
    name: preset.defaultName,
    baseUrl: preset.baseUrl,
    wireApi: preset.wireApis[0] || "chat",
    authMode: preset.authModes[0] || "api-key",
    headers: "{}",
  };
}

/** Settings → Model providers. Provider connections are stored by the main
 * process; keys never appear here after saving. */
export function AiSettings() {
  const [providers, setProviders] = useState<AiProviderPreset[]>([]);
  const [connections, setConnections] = useState<AiConnection[]>([]);
  const [available, setAvailable] = useState(false);
  const [bridge, setBridge] = useState<"unknown" | "ready" | "missing">("unknown");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [form, setForm] = useState<FormState | null>(null);
  const [formType, setFormType] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [headersTouched, setHeadersTouched] = useState(true);
  const [statuses, setStatuses] = useState<Record<string, string>>({});
  const [modelDraft, setModelDraft] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    if (!window.cubics?.ai) {
      setAvailable(false);
      setBridge("missing");
      setError("AI support is not loaded. Restart the Cubics desktop app (npm run app:dev).");
      return;
    }
    try {
      const [providerResult, listResult] = await Promise.all([
        window.cubics.ai.providers(),
        window.cubics.ai.list(),
      ]);
      setBridge("ready");
      setProviders((Array.isArray(providerResult.providers) ? providerResult.providers : []).map((item) => ({
        ...item,
        description: item.description || "",
        defaultName: item.defaultName || item.label,
        baseUrl: item.baseUrl || "",
        wireApis: Array.isArray(item.wireApis) && item.wireApis.length ? item.wireApis : ["chat"],
        authModes: Array.isArray(item.authModes) && item.authModes.length ? item.authModes : ["api-key"],
        local: item.local === true,
        azure: item.azure === true,
      })));
      setAvailable(providerResult.available && listResult.available);
      setConnections(Array.isArray(listResult.connections) ? listResult.connections : []);
    } catch (err) {
      setAvailable(false);
      setBridge("missing");
      setError(err instanceof Error ? err.message : "The AI bridge is unavailable.");
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!(event.target as Element | null)?.closest?.("[data-ai-provider-menu]")) setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") setMenuOpen(false); };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  const editing = editingId ? connections.find((item) => item.id === editingId) : null;
  const preset = form ? providers.find((item) => item.id === formType) : null;
  const visibleProviders = useMemo(() => {
    const order = ["custom", "anthropic", "azure-openai", "foundry-local", "foundry", "ollama", "openai"];
    const sorted = [...providers].sort((a, b) => {
      const ai = order.indexOf(a.id); const bi = order.indexOf(b.id);
      return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
    });
    const query = search.trim().toLowerCase();
    if (!query) return sorted;
    return sorted.filter((item) =>
      item.label.toLowerCase().includes(query) || item.description.toLowerCase().includes(query));
  }, [providers, search]);

  const openAdd = (provider: AiProviderPreset) => {
    setEditingId(null);
    setFormType(provider.id);
    setHeadersTouched(true);
    setForm(buildForm(provider));
    setMenuOpen(false);
    setSearch("");
    setError("");
    setNotice("");
  };

  const openEdit = (connection: AiConnection) => {
    const provider = providers.find((item) => item.id === connection.type);
    setEditingId(connection.id);
    setFormType(connection.type);
    setHeadersTouched(false);
    setForm(provider ? {
      name: connection.name,
      baseUrl: connection.baseUrl,
      wireApi: connection.wireApi,
      authMode: connection.authMode,
      apiKey: "",
      headers: "",
      azureDeployment: connection.azureDeployment || "",
      azureApiVersion: connection.azureApiVersion || "",
    } : null);
    setError("");
    setNotice("");
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!form || !window.cubics?.ai) return;
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const providerType = formType;
      if (!providerType) throw new Error("Choose a provider type");
      const payload = {
        type: providerType,
        name: form.name.trim() || typeLabel(providerType),
        baseUrl: form.baseUrl.trim(),
        wireApi: form.wireApi,
        authMode: form.authMode,
        ...(form.apiKey.trim() ? { apiKey: form.apiKey.trim() } : {}),
        ...(headersTouched ? { headers: form.headers.trim() || "{}" } : {}),
        ...(providerType === "azure-openai" ? {
          azureDeployment: form.azureDeployment.trim(),
          azureApiVersion: form.azureApiVersion.trim(),
        } : {}),
      };
      const result = editingId
        ? await window.cubics.ai.update(editingId, payload)
        : await window.cubics.ai.add(payload);
      setStatuses((current) => ({ ...current, [result.connection.id]: result.status }));
      setNotice(result.status === "connected"
        ? `Connected · ${(result.models || result.connection.models || []).length} models`
        : STATUS_LABELS[result.status] || "Saved");
      setForm(null);
      setFormType("");
      setEditingId(null);
      await load();
      window.dispatchEvent(new Event("cubics:ai-keys-changed"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the provider.");
    } finally {
      setBusy(false);
    }
  };

  const test = async (id: string) => {
    setError("");
    setNotice("");
    try {
      const result = await window.cubics?.ai?.test(id);
      if (!result) return;
      setStatuses((current) => ({ ...current, [id]: result.status }));
      if (result.status === "connected") setNotice(`Connected · ${result.models.length} models`);
      else setNotice(STATUS_LABELS[result.status] || result.status);
      await load();
      window.dispatchEvent(new Event("cubics:ai-keys-changed"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Connection test failed.");
    }
  };

  const refreshModels = async (id: string) => {
    setError("");
    setNotice("");
    try {
      const result = await window.cubics?.ai?.models(id);
      if (!result) return;
      setNotice(`${result.models.length} models`);
      await load();
      window.dispatchEvent(new Event("cubics:ai-keys-changed"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Model discovery failed.");
    }
  };

  const remove = async (id: string) => {
    if (!window.confirm("Remove this provider and its stored key?")) return;
    try {
      await window.cubics?.ai?.remove(id);
      await load();
      window.dispatchEvent(new Event("cubics:ai-keys-changed"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove the provider.");
    }
  };

  const addModel = async (connection: AiConnection) => {
    const model = (modelDraft[connection.id] || "").trim();
    if (!model || !window.cubics?.ai) return;
    try {
      const updated = await window.cubics.ai.setModels(connection.id, [...connection.models, model]);
      setModelDraft((current) => ({ ...current, [connection.id]: "" }));
      if (updated) {
        await load();
        window.dispatchEvent(new Event("cubics:ai-keys-changed"));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add the model.");
    }
  };

  return (
    <div className="settings-account">
      <header className="settings-section-header">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="ai-settings-title" className="text-h2 text-fg">Model providers</h2>
            <p className="text-small text-fg-muted mt-1.5">
              Access models from other providers with your own API keys. Keys stay private and go straight to the provider.
            </p>
          </div>
          <div className="relative" data-ai-provider-menu>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setMenuOpen((open) => !open)} disabled={!available || busy}>
              <Plus className="w-4 h-4" aria-hidden="true" />
              Add provider
            </button>
            {menuOpen && (
              <div className="menu absolute right-0 top-10 z-20 w-80" role="menu">
                <div className="flex items-center gap-2 px-2 py-1.5">
                  <Search className="w-3.5 h-3.5 text-fg-muted" aria-hidden="true" />
                  <input autoFocus value={search} onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search providers..." className="chat-input" aria-label="Search providers" />
                </div>
                <div className="max-h-80 overflow-y-auto">
                  {visibleProviders.length === 0 && <div className="menu-item" aria-disabled="true">No providers</div>}
                  {visibleProviders.map((provider) => {
                    const Icon = TYPE_ICONS[provider.id] || Bot;
                    return (
                      <button key={provider.id} type="button" role="menuitem"
                        className="menu-item w-full text-left items-start"
                        onClick={() => openAdd(provider)}>
                        <Icon className="w-4 h-4 mt-0.5" aria-hidden="true" />
                        <span className="min-w-0">
                          <span className="block text-body text-fg">{provider.label}</span>
                          <span className="block text-caption text-fg-muted whitespace-normal">{provider.description}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
        {error && <p className="alert-danger mt-3" role="alert">{error}</p>}
        {notice && <p className="text-small text-fg-muted mt-3" role="status">{notice}</p>}
      </header>

      <div className="settings-fields">
        {form ? (
          <form className="settings-field" onSubmit={submit}>
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-body font-medium text-fg">
                {editingId ? "Edit" : "Add"} {preset?.label || typeLabel(formType)}
              </h3>
              <button type="button" className="btn-icon-sm" aria-label="Cancel" onClick={() => setForm(null)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="mt-3 grid gap-3">
              <label className="flex flex-col gap-1">
                <span className="field-label">Display name</span>
                <input className="input-base" value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })} disabled={busy} />
              </label>
              <label className="flex flex-col gap-1">
                <span className="field-label">{formType === "azure-openai" ? "Endpoint" : "Base URL"}</span>
                <input className="input-base" value={form.baseUrl}
                  onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
                  placeholder={preset?.baseUrl || "https://api.example.com/v1"}
                  spellCheck={false} autoComplete="off" disabled={busy} />
                <span className="field-hint">
                  {preset?.local
                    ? "Local providers must use localhost, 127.0.0.1 or [::1]."
                    : "Include the API root; partial paths are appended by Cubics."}
                </span>
              </label>
              {preset && preset.wireApis.length > 1 && (
                <label className="flex flex-col gap-1">
                  <span className="field-label">Wire API</span>
                  <select className="input-base" value={form.wireApi}
                    onChange={(e) => setForm({ ...form, wireApi: e.target.value })} disabled={busy}>
                    {preset.wireApis.map((wire) => <option key={wire} value={wire}>{WIRE_LABELS[wire] || wire}</option>)}
                  </select>
                </label>
              )}
              {preset && preset.authModes.length > 1 && (
                <label className="flex flex-col gap-1">
                  <span className="field-label">Authentication</span>
                  <select className="input-base" value={form.authMode}
                    onChange={(e) => setForm({ ...form, authMode: e.target.value })} disabled={busy}>
                    {preset.authModes.map((mode) => (
                      <option key={mode} value={mode}>
                        {mode === "api-key" ? "API key" : mode === "azure-cli" ? "Azure CLI" : "None"}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {form.authMode === "api-key" && (
                <label className="flex flex-col gap-1">
                  <span className="field-label">
                    API key {editingId ? <span className="text-fg-subtle">(leave blank to keep)</span> : null}
                  </span>
                  <input className="input-base" type="password" value={form.apiKey}
                    onChange={(e) => setForm({ ...form, apiKey: e.target.value })}
                    placeholder={editingId ? "••••••••" : "sk-…"} autoComplete="off" spellCheck={false} disabled={busy} />
                </label>
              )}
              {formType === "azure-openai" && (
                <>
                  <label className="flex flex-col gap-1">
                    <span className="field-label">Deployment</span>
                    <input className="input-base" value={form.azureDeployment}
                      onChange={(e) => setForm({ ...form, azureDeployment: e.target.value })} disabled={busy} />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="field-label">API version</span>
                    <input className="input-base" value={form.azureApiVersion}
                      onChange={(e) => setForm({ ...form, azureApiVersion: e.target.value })}
                      placeholder="2024-10-21" disabled={busy} />
                  </label>
                </>
              )}
              <label className="flex flex-col gap-1">
                <span className="field-label">Custom headers (JSON) <span className="text-fg-subtle">(optional)</span></span>
                <textarea className="input-base font-mono text-caption" rows={3} value={form.headers}
                  onChange={(e) => { setHeadersTouched(true); setForm({ ...form, headers: e.target.value }); }}
                  placeholder={editingId && editing?.hasHeaders ? "Stored headers are kept unless replaced" : '{"X-Org": "acme"}'}
                  spellCheck={false} disabled={busy} />
              </label>
            </div>
            <div className="settings-actions mt-4">
              <button type="button" className="btn btn-secondary" onClick={() => setForm(null)} disabled={busy}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy ? "Saving…" : editingId ? "Save provider" : "Add provider"}
              </button>
            </div>
          </form>
        ) : (
          <div className="settings-field">
            <h3 className="text-body font-medium text-fg">Configured providers</h3>
            {!available ? (
              <p className="text-small text-fg-muted mt-2">
                {bridge === "missing"
                  ? "AI support is not loaded. Fully restart the Cubics desktop app (npm run app:dev)."
                  : "Secure credential storage is only available in the Cubics desktop app."}
              </p>
            ) : connections.length === 0 ? (
              <p className="text-small text-fg-muted mt-2">No providers configured yet.</p>
            ) : (
              <div className="mt-3 flex flex-col gap-2">
                {connections.map((connection) => {
                  const Icon = TYPE_ICONS[connection.type] || Bot;
                  const status = statuses[connection.id] || "configured";
                  return (
                    <div key={connection.id} className="card px-3 py-3">
                      <div className="flex items-start gap-3">
                        <span className="settings-placeholder-icon !w-9 !h-9 !mb-0"><Icon className="w-4 h-4" /></span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="text-body font-medium text-fg truncate">{connection.name}</span>
                            <span className="status-dot" aria-hidden="true"
                              style={status === "connected" ? undefined : { background: "var(--color-fg-subtle)" }} />
                            <span className="text-caption text-fg-muted">{STATUS_LABELS[status] || status}</span>
                          </div>
                          <div className="text-caption text-fg-muted truncate">
                            {typeLabel(connection.type)} · {WIRE_LABELS[connection.wireApi] || connection.wireApi}
                            {connection.authMode !== "api-key" ? ` · ${connection.authMode === "azure-cli" ? "Azure CLI" : "No auth"}` : ""}
                          </div>
                          <div className="text-caption text-fg-subtle truncate">{connection.baseUrl}</div>
                          <div className="flex items-center gap-1.5 mt-2 flex-wrap">
                            {connection.models.slice(0, 6).map((model) => (
                              <span key={model} className="badge text-caption">{model}</span>
                            ))}
                            {connection.models.length > 6 && <span className="text-caption text-fg-muted">+{connection.models.length - 6}</span>}
                            {connection.models.length === 0 && <span className="text-caption text-fg-muted">No models discovered</span>}
                          </div>
                          <div className="flex items-center gap-1.5 mt-2">
                            <input className="input-base input-sm flex-1" value={modelDraft[connection.id] || ""}
                              onChange={(e) => setModelDraft((current) => ({ ...current, [connection.id]: e.target.value }))}
                              placeholder="Add model ID manually" spellCheck={false} />
                            <button type="button" className="btn btn-secondary btn-sm"
                              onClick={() => { void addModel(connection); }} disabled={!modelDraft[connection.id]?.trim()}>
                              Add
                            </button>
                          </div>
                        </div>
                        <div className="flex items-center gap-1">
                          <button type="button" className="btn-icon-sm" aria-label="Test connection" title="Test connection"
                            onClick={() => { void test(connection.id); }}><RefreshCw className="w-4 h-4" /></button>
                          <button type="button" className="btn-icon-sm" aria-label="Refresh models" title="Refresh models"
                            onClick={() => { void refreshModels(connection.id); }}><Bot className="w-4 h-4" /></button>
                          <button type="button" className="btn-icon-sm" aria-label="Edit provider" title="Edit provider"
                            onClick={() => openEdit(connection)}><Server className="w-4 h-4" /></button>
                          <button type="button" className="btn-icon-sm text-danger" aria-label="Remove provider" title="Remove provider"
                            onClick={() => { void remove(connection.id); }}><Trash2 className="w-4 h-4" /></button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

