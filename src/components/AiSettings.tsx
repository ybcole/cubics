"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useUser } from "@clerk/nextjs";
import {
  Bot, Check, ChevronLeft, Cloud, Cpu, Globe, ListChecks, Plus, RefreshCw,
  Search, Server, Sparkles, Trash2, X,
} from "lucide-react";
import type { AiConnection, AiModelEntry, AiProviderPreset } from "@/types";
import { normalizeConnection } from "@/lib/ai/models";

const TYPE_ICONS: Record<string, typeof Bot> = {
  custom: Globe, anthropic: Sparkles, "azure-openai": Cloud,
  foundry: Server, "foundry-local": Cpu, ollama: Cpu, openai: Bot,
};
const WIRE_LABELS: Record<string, string> = {
  chat: "Chat Completions", responses: "Responses", anthropic: "Messages",
};
const STATUS_LABELS: Record<string, string> = {
  connected: "Connected", configured: "Configured", auth_failed: "Authentication failed",
  unreachable: "Unreachable", models_failed: "Models unavailable",
};
const EMPTY_FORM = {
  name: "", baseUrl: "", wireApi: "chat", authMode: "api-key",
  apiKey: "", headers: "{}", azureDeployment: "", azureApiVersion: "",
};
const PAGE_SIZE = 100;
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
  };
}

export function AiSettings() {
  const { user } = useUser();
  const userId = user?.id ?? "";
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

  const [selectionId, setSelectionId] = useState<string | null>(null);
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [manualNames, setManualNames] = useState<Record<string, string>>({});
  const [selectionSearch, setSelectionSearch] = useState("");
  const [selectionLimit, setSelectionLimit] = useState(PAGE_SIZE);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualId, setManualId] = useState("");
  const [manualName, setManualName] = useState("");
  const [selectionBusy, setSelectionBusy] = useState(false);

  const load = useCallback(async () => {
    if (!userId) {
      setAvailable(false);
      setBridge("ready");
      setConnections([]);
      setError("Sign in to manage model providers for your account.");
      return;
    }
    if (!window.cubics?.ai) {
      setAvailable(false);
      setBridge("missing");
      setError("AI support is not loaded. Restart the Cubics desktop app (npm run app:dev).");
      return;
    }
    try {
      const [providerResult, listResult] = await Promise.all([
        window.cubics.ai.providers(userId),
        window.cubics.ai.list(userId),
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
      const rawConnections = Array.isArray(listResult.connections)
        ? listResult.connections
        : Array.isArray((listResult as unknown as { entries?: unknown[] }).entries)
          ? (listResult as unknown as { entries: unknown[] }).entries as Partial<AiConnection>[]
          : [];
      setConnections(rawConnections.map((connection) => normalizeConnection(connection)));
    } catch (err) {
      setAvailable(false);
      setBridge("missing");
      setError(err instanceof Error ? err.message : "The AI bridge is unavailable.");
    }
  }, [userId]);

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

  const preset = form ? providers.find((item) => item.id === formType) : null;
  const selectionConnection = selectionId ? connections.find((item) => item.id === selectionId) || null : null;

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

  const discovered = selectionConnection?.discoveredModels || [];
  const staleSelected = useMemo(() => {
    if (!selectionConnection) return [];
    return selectionConnection.selectedModels.filter((model) =>
      model.source !== "manual" && !discovered.some((candidate) => candidate.id === model.id));
  }, [selectionConnection, discovered]);
  const manualSelected = useMemo(() => {
    if (!selectionConnection) return [];
    return selectionConnection.selectedModels.filter((model) => model.source === "manual");
  }, [selectionConnection]);
  const filteredDiscovered = useMemo(() => {
    const query = selectionSearch.trim().toLowerCase();
    const list = query
      ? discovered.filter((model) => model.id.toLowerCase().includes(query) ||
          model.name.toLowerCase().includes(query))
      : discovered;
    return list.slice(0, selectionLimit);
  }, [discovered, selectionSearch, selectionLimit]);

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

  const beginSelection = (connection: AiConnection) => {
    setSelectionId(connection.id);
    setSelection(new Set(connection.selectedModels.map((model) => model.id)));
    setManualNames(Object.fromEntries(connection.selectedModels
      .filter((model) => model.source === "manual")
      .map((model) => [model.id, model.name])));
    setSelectionSearch("");
    setSelectionLimit(PAGE_SIZE);
    setManualOpen(false);
    setManualId("");
    setManualName("");
    setError("");
    setNotice("");
  };

  const openModels = async (connection: AiConnection) => {
    beginSelection(connection);
    setSelectionBusy(true);
    try {
      const result = await window.cubics?.ai?.models(connection.id, userId);
      if (result?.connection) {
        const connection = normalizeConnection(result.connection);
        setSelection(new Set(connection.selectedModels.map((model) => model.id)));
        setManualNames(Object.fromEntries(connection.selectedModels
          .filter((model) => model.source === "manual")
          .map((model) => [model.id, model.name])));
        if (result.models.length === 0) setNotice("No models returned. You can add model IDs manually.");
      }
      await load();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Model discovery unavailable; add models manually.");
    } finally {
      setSelectionBusy(false);
    }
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
        ...(form.authMode === "api-key" && form.apiKey.trim() ? { apiKey: form.apiKey.trim() } : {}),
        ...(headersTouched ? { headers: form.headers.trim() || "{}" } : {}),
        ...(providerType === "azure-openai" ? {
          azureDeployment: form.azureDeployment.trim(),
          azureApiVersion: form.azureApiVersion.trim(),
        } : {}),
      };
      const wasEditing = !!editingId;
      const result = wasEditing
        ? await window.cubics.ai.update(editingId!, payload, userId)
        : await window.cubics.ai.add(payload, userId);
      setStatuses((current) => ({ ...current, [result.connection.id]: result.status }));
      await load();
      setForm(null);
      setFormType("");
      setEditingId(null);
      window.dispatchEvent(new Event("cubics:ai-keys-changed"));
      if (!wasEditing) {
        // Discovery results are not activated automatically: the user chooses.
        beginSelection(normalizeConnection(result.connection));
        setNotice(result.models.length > 0
          ? `${result.models.length} models discovered. Select the ones to use.`
          : "Provider saved. Add or select models to use it in chat.");
      } else {
        setNotice(result.status === "connected"
          ? `Connected · ${result.models.length} models discovered`
          : STATUS_LABELS[result.status] || "Saved");
      }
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
      const result = await window.cubics?.ai?.test(id, userId);
      if (!result) return;
      setStatuses((current) => ({ ...current, [id]: result.status }));
      if (result.status === "connected") setNotice(`Connected · ${result.models.length} models discovered`);
      else setNotice(STATUS_LABELS[result.status] || result.status);
      await load();
      window.dispatchEvent(new Event("cubics:ai-keys-changed"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Connection test failed.");
    }
  };

  const remove = async (id: string) => {
    if (!window.confirm("Remove this provider and its stored key?")) return;
    try {
      await window.cubics?.ai?.remove(id, userId);
      if (selectionId === id) setSelectionId(null);
      await load();
      window.dispatchEvent(new Event("cubics:ai-keys-changed"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove the provider.");
    }
  };

  const refreshSelectionCatalog = async () => {
    if (!selectionConnection) return;
    setError("");
    setNotice("");
    setSelectionBusy(true);
    try {
      const result = await window.cubics?.ai?.models(selectionConnection.id, userId);
      if (result?.connection) {
        const connection = normalizeConnection(result.connection);
        setSelection(new Set(connection.selectedModels.map((model) => model.id)));
        setManualNames(Object.fromEntries(connection.selectedModels
          .filter((model) => model.source === "manual")
          .map((model) => [model.id, model.name])));
        setNotice(`${result.models.length} models discovered · selections preserved`);
      }
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Model discovery failed; select manually.");
    } finally {
      setSelectionBusy(false);
    }
  };

  const saveSelection = async () => {
    if (!selectionConnection || !window.cubics?.ai) return;
    setError("");
    setNotice("");
    setSelectionBusy(true);
    try {
      const entries: AiModelEntry[] = [...selection].map((id) => {
        const fromDiscovered = selectionConnection.discoveredModels.find((model) => model.id === id);
        const existing = selectionConnection.selectedModels.find((model) => model.id === id);
        const manual = existing?.source === "manual" || Object.prototype.hasOwnProperty.call(manualNames, id);
        return {
          id,
          name: manual ? (manualNames[id] || existing?.name || id)
            : (fromDiscovered?.name || existing?.name || id),
          source: manual ? "manual" : "discovered",
        };
      });
      const updated = await window.cubics.ai.setSelection(selectionConnection.id, entries, userId);
      if (updated) {
        setSelection(new Set(updated.selectedModels.map((model) => model.id)));
        setNotice(`${updated.selectedModels.length} models selected`);
      }
      await load();
      window.dispatchEvent(new Event("cubics:ai-keys-changed"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the selection.");
    } finally {
      setSelectionBusy(false);
    }
  };

  const addManual = async () => {
    if (!selectionConnection || !window.cubics?.ai) return;
    const id = manualId.trim();
    if (!id) { setError("Enter a model ID."); return; }
    if (selection.has(id) || selectionConnection.discoveredModels.some((model) => model.id === id)) {
      setError("That model is already selected or discovered.");
      return;
    }
    try {
      const updated = await window.cubics.ai.addManualModel(selectionConnection.id, {
        modelId: id,
        ...(manualName.trim() ? { name: manualName.trim() } : {}),
      }, userId);
      if (updated) {
        setSelection(new Set(updated.selectedModels.map((model) => model.id)));
        setManualNames(Object.fromEntries(updated.selectedModels
          .filter((model) => model.source === "manual")
          .map((model) => [model.id, model.name])));
      }
      setManualOpen(false);
      setManualId("");
      setManualName("");
      setError("");
      await load();
      window.dispatchEvent(new Event("cubics:ai-keys-changed"));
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
          {!selectionConnection && (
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
                          className="menu-item w-full text-left items-start" onClick={() => openAdd(provider)}>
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
          )}
        </div>
        {error && <p className="alert-danger mt-3" role="alert">{error}</p>}
        {notice && <p className="text-small text-fg-muted mt-3" role="status">{notice}</p>}
      </header>

      <div className="settings-fields">
        {selectionConnection ? (
          <div className="settings-field">
            <div className="flex items-center gap-2">
              <button type="button" className="btn-icon-sm" aria-label="Back to providers"
                onClick={() => { setSelectionId(null); setError(""); setNotice(""); }}>
                <ChevronLeft className="w-4 h-4" />
              </button>
              <div className="min-w-0">
                <h3 className="text-body font-medium text-fg truncate">{selectionConnection.name}</h3>
                <p className="text-caption text-fg-muted">
                  {STATUS_LABELS[statuses[selectionConnection.id] || "configured"] || "Configured"} ·{" "}
                  {discovered.length} models available · {selection.size} selected
                </p>
              </div>
              <button type="button" className="btn btn-secondary btn-sm ml-auto"
                onClick={() => { void refreshSelectionCatalog(); }} disabled={selectionBusy}>
                <RefreshCw className="w-3.5 h-3.5" /> Refresh
              </button>
            </div>
            <h4 className="text-body font-medium text-fg mt-4">Select models</h4>
            <p className="field-hint">
              Choose which models you want to make available in Cubics. You can change your selection at any time.
            </p>
            <div className="flex items-center gap-2 mt-3">
              <input className="input-base input-sm flex-1" value={selectionSearch}
                onChange={(e) => { setSelectionSearch(e.target.value); setSelectionLimit(PAGE_SIZE); }}
                placeholder="Search models..." spellCheck={false} aria-label="Search models" />
              <button type="button" className="btn btn-secondary btn-sm"
                onClick={() => setSelection((current) => {
                  const next = new Set(current);
                  for (const model of discovered) next.add(model.id);
                  return next;
                })}>Select all</button>
              <button type="button" className="btn btn-secondary btn-sm"
                onClick={() => setSelection((current) => {
                  const manual = new Set(manualSelected.map((model) => model.id));
                  return new Set([...current].filter((id) => manual.has(id)));
                })}>Clear</button>
            </div>
            <div className="mt-2 max-h-72 overflow-y-auto border border-line rounded-sm">
              {filteredDiscovered.length === 0 && (
                <p className="text-small text-fg-muted p-3">No discovered models. Add a model ID manually.</p>
              )}
              {filteredDiscovered.map((model) => (
                <label key={model.id} className="flex items-start gap-2 px-3 py-2 border-b border-line last:border-b-0 cursor-pointer">
                  <input type="checkbox" className="mt-0.5"
                    checked={selection.has(model.id)}
                    onChange={(e) => {
                      setSelection((current) => {
                        const next = new Set(current);
                        if (e.target.checked) next.add(model.id); else next.delete(model.id);
                        return next;
                      });
                    }} />
                  <span className="min-w-0">
                    <span className="block text-small text-fg truncate">{model.name}</span>
                    <span className="block text-caption text-fg-subtle truncate">{model.id}</span>
                  </span>
                </label>
              ))}
              {filteredDiscovered.length < discovered.filter((model) => {
                const q = selectionSearch.trim().toLowerCase();
                return !q || model.id.toLowerCase().includes(q) || model.name.toLowerCase().includes(q);
              }).length && (
                <div className="p-2">
                  <button type="button" className="btn btn-secondary btn-sm w-full"
                    onClick={() => setSelectionLimit((limit) => limit + PAGE_SIZE)}>Show more</button>
                </div>
              )}
            </div>
            {staleSelected.some((model) => selection.has(model.id)) && (
              <div className="mt-3">
                <p className="text-caption text-fg-muted">No longer in the latest catalog (still selected):</p>
                {staleSelected.filter((model) => selection.has(model.id)).map((model) => (
                  <label key={model.id} className="flex items-start gap-2 py-1 text-small text-fg-muted">
                    <input type="checkbox" checked={selection.has(model.id)}
                      onChange={() => setSelection((current) => {
                        const next = new Set(current);
                        if (next.has(model.id)) next.delete(model.id); else next.add(model.id);
                        return next;
                      })} />
                    <span className="truncate">{model.name} · {model.id}</span>
                  </label>
                ))}
              </div>
            )}
            {manualSelected.length > 0 && (
              <div className="mt-3">
                <p className="text-caption text-fg-muted">Manual models:</p>
                {manualSelected.map((model) => (
                  <label key={model.id} className="flex items-start gap-2 py-1 text-small text-fg">
                    <input type="checkbox" checked={selection.has(model.id)}
                      onChange={() => setSelection((current) => {
                        const next = new Set(current);
                        if (next.has(model.id)) next.delete(model.id); else next.add(model.id);
                        return next;
                      })} />
                    <span className="truncate">{model.name} · {model.id}</span>
                  </label>
                ))}
              </div>
            )}
            <div className="mt-3">
              {!manualOpen ? (
                <button type="button" className="text-small text-fg-muted hover:underline"
                  onClick={() => setManualOpen(true)}>+ Add model manually</button>
              ) : (
                <div className="grid gap-2 border border-line rounded-sm p-3">
                  <input className="input-base input-sm" value={manualId}
                    onChange={(e) => setManualId(e.target.value)} placeholder="Model ID" spellCheck={false} autoFocus />
                  <input className="input-base input-sm" value={manualName}
                    onChange={(e) => setManualName(e.target.value)} placeholder="Display name (optional)" />
                  <div className="flex items-center gap-2">
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => { void addManual(); }}>Add</button>
                    <button type="button" className="btn btn-secondary btn-sm"
                      onClick={() => { setManualOpen(false); setManualId(""); setManualName(""); }}>Cancel</button>
                  </div>
                </div>
              )}
            </div>
            <div className="settings-actions mt-4">
              <span className="settings-save-status">{selection.size} selected</span>
              <button type="button" className="btn btn-secondary"
                onClick={() => setSelectionId(null)} disabled={selectionBusy}>Back</button>
              <button type="button" className="btn btn-primary"
                onClick={() => { void saveSelection(); }} disabled={selectionBusy}>
                <Check className="w-4 h-4" /> Save selection
              </button>
            </div>
          </div>
        ) : form ? (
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
                  {preset?.local ? "Local providers must use localhost, 127.0.0.1 or [::1]."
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
                  placeholder={editingId && editingHasHeaders(connections, editingId) ? "Stored headers are kept unless replaced" : '{"X-Org": "acme"}'}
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
                            {connection.selectedModels.slice(0, 5).map((model) => (
                              <span key={model.id} className="badge text-caption">{model.name || model.id}</span>
                            ))}
                            {connection.selectedModels.length > 5 && (
                              <span className="text-caption text-fg-muted">+{connection.selectedModels.length - 5}</span>
                            )}
                            <span className="text-caption text-fg-muted">
                              {connection.selectedModels.length} selected · {connection.discoveredModels.length} discovered
                            </span>
                          </div>
                        </div>
                        <div className="flex items-center gap-1">
                          <button type="button" className="btn-icon-sm" aria-label="Test connection" title="Test connection"
                            onClick={() => { void test(connection.id); }}><RefreshCw className="w-4 h-4" /></button>
                          <button type="button" className="btn-icon-sm" aria-label="Manage models" title="Manage models"
                            onClick={() => { void openModels(connection); }}><ListChecks className="w-4 h-4" /></button>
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

function editingHasHeaders(connections: AiConnection[], id: string): boolean {
  return connections.find((connection) => connection.id === id)?.hasHeaders === true;
}
