"use client";

import { useCallback, useEffect, useState } from "react";
import type { AiKeyEntry, AiProviderPreset } from "@/types";

const STYLE_LABELS: Record<string, string> = {
  chat: "Chat Completions",
  responses: "Responses",
  anthropic: "Messages",
};
function styleLabel(style: string): string {
  return STYLE_LABELS[style] || style;
}

/** BYOK AI keys. The key is written once to the desktop app's encrypted store;
 * this component only ever sees provider metadata and entry labels. */
export function AiSettings() {
  const [providers, setProviders] = useState<AiProviderPreset[]>([]);
  const [entries, setEntries] = useState<AiKeyEntry[]>([]);
  const [available, setAvailable] = useState(false);
  const [provider, setProvider] = useState("");
  const [style, setStyle] = useState("chat");
  const [baseUrl, setBaseUrl] = useState("");
  const [authStyle, setAuthStyle] = useState("bearer");
  const [skipValidation, setSkipValidation] = useState(false);
  const [model, setModel] = useState("");
  const [label, setLabel] = useState("");
  const [suggestedModels, setSuggestedModels] = useState<string[]>([]);
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [bridge, setBridge] = useState<"unknown" | "ready" | "missing">("unknown");

  const load = useCallback(async () => {
    if (!window.cubics?.ai) {
      setAvailable(false);
      setBridge("missing");
      setError("AI support is not loaded. Restart the Cubics desktop app (npm run app:dev).");
      return;
    }
    try {
      const [providerResult, entryResult] = await Promise.all([
        window.cubics.ai.providers(),
        window.cubics.ai.list(),
      ]);
      setBridge("ready");
      // Tolerate an older Electron main process that predates styles/custom:
      // the settings workspace must never crash on missing metadata.
      const providers = (Array.isArray(providerResult.providers) ? providerResult.providers : []).map((item) => {
        const styles = Array.isArray(item.styles) && item.styles.length ? item.styles : ["chat"];
        return {
          ...item,
          styles,
          defaultStyle: item.defaultStyle || styles[0] || "chat",
          models: Array.isArray(item.models) ? item.models : [],
          custom: item.custom === true,
        };
      });
      setProviders(providers);
      setAvailable(providerResult.available && entryResult.available);
      setEntries(Array.isArray(entryResult.entries) ? entryResult.entries : []);
      const first = providers[0];
      setProvider((current) => current || first?.id || "");
      setStyle((current) => current || first?.defaultStyle || "chat");
      setModel((current) => current || first?.models[0] || "");
    } catch (err) {
      setAvailable(false);
      setBridge("missing");
      setError(err instanceof Error ? err.message : "The AI bridge is unavailable. Restart the desktop app.");
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const preset = providers.find((item) => item.id === provider);

  const chooseProvider = (id: string) => {
    setProvider(id);
    const next = providers.find((item) => item.id === id);
    setStyle(next?.defaultStyle || "chat");
    setAuthStyle(next?.defaultStyle === "anthropic" ? "x-api-key" : "bearer");
    setModel(next?.models[0] || "");
    setBaseUrl(next?.custom ? baseUrl : "");
    setSuggestedModels([]);
  };

  const addKey = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError("");
    setNotice("");
    if (!window.cubics?.ai) { setError("AI keys require the Cubics desktop app."); return; }
    setBusy(true);
    try {
      if (preset?.custom && !baseUrl.trim()) {
        setError("Enter the provider base URL.");
        return;
      }
      const result = await window.cubics.ai.add({
        provider,
        style,
        authStyle,
        model: model.trim(),
        ...(label.trim() ? { label: label.trim() } : {}),
        ...(preset?.custom ? { baseUrl: baseUrl.trim() } : {}),
        ...(skipValidation ? { skipValidation: true } : {}),
        apiKey,
      });
      setApiKey("");
      setLabel("");
      if (preset?.custom) setBaseUrl("");
      if (Array.isArray(result.models) && result.models.length > 0) {
        setSuggestedModels(result.models);
      }
      setNotice(result.skipped
        ? "Key saved without testing. If chat fails, verify the base URL and auth header."
        : result.verified
          ? `Key verified · ${(result.models || []).length} models available.`
          : result.probed
            ? "Key saved. The provider authenticated it but does not list models."
            : "Key saved. This provider does not expose a model list.");
      await load();
      window.dispatchEvent(new Event("cubics:ai-keys-changed"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the AI key.");
    } finally {
      setBusy(false);
    }
  };

  const loadModels = async () => {
    if (!window.cubics?.ai) { setError("AI keys require the Cubics desktop app."); return; }
    if (!apiKey.trim()) { setError("Enter the API key to load models."); return; }
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const result = await window.cubics.ai.models({
        provider,
        style,
        authStyle,
        model: model.trim() || undefined,
        apiKey,
        ...(preset?.custom ? { baseUrl: baseUrl.trim() } : {}),
      });
      setSuggestedModels(Array.isArray(result.models) ? result.models : []);
      if (!result.verified) setNotice("This provider does not expose a model list.");
      else if (!result.models.length) setNotice("The provider returned no models.");
      else setNotice(`${result.models.length} models loaded.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load models.");
    } finally {
      setBusy(false);
    }
  };

  const removeKey = async (id: string) => {
    setError("");
    setNotice("");
    try {
      await window.cubics?.ai?.remove(id);
      await load();
      window.dispatchEvent(new Event("cubics:ai-keys-changed"));
    } catch {
      setError("Could not remove the AI key.");
    }
  };

  return (
    <div className="settings-account">
      <header className="settings-section-header">
        <h2 id="ai-settings-title" className="text-h2 text-fg">AI keys</h2>
        <p className="text-small text-fg-muted mt-1.5">
          Bring your own provider key to chat with AI inside a space. Keys are encrypted on this
          device with your OS keychain, never sent to Cubics, and never synced.
        </p>
      </header>
      <div className="settings-fields">
        <div className="settings-field">
          <h3 className="text-body font-medium text-fg">Your AI</h3>
          {!available ? (
            <p className="text-small text-fg-muted mt-2">
              {bridge === "missing"
                ? "AI support is not loaded. Fully restart the Cubics desktop app (npm run app:dev), then reopen Settings."
                : "Secure key storage is only available in the Cubics desktop app."}
            </p>
          ) : entries.length === 0 ? (
            <p className="text-small text-fg-muted mt-2">No AI keys yet.</p>
          ) : (
            <div className="mt-3 flex flex-col gap-2">
              {entries.map((entry) => (
                <div key={entry.id} className="card flex items-center justify-between gap-3 px-3 py-2">
                  <div className="min-w-0">
                    <div className="text-body text-fg truncate">{entry.label}</div>
                    <div className="text-caption text-fg-muted truncate">
                    {entry.provider} · {styleLabel(entry.style || "chat")} · {entry.model}
                    {entry.authStyle ? ` · ${entry.authStyle}` : ""}
                    {entry.baseUrl ? ` · ${entry.baseUrl}` : ""}
                  </div>
                  </div>
                  <button type="button" className="btn btn-danger btn-sm" onClick={() => { void removeKey(entry.id); }}>
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
        <form id="ai-add-key-form" className="settings-field" onSubmit={addKey}>
          <h3 className="text-body font-medium text-fg">Add a key</h3>
          <p className="field-hint mt-1">The key is stored once and cannot be read back by the app UI.</p>
          {error && <p className="alert-danger mt-2" role="alert">{error}</p>}
          {notice && <p className="text-small text-fg-muted mt-2" role="status">{notice}</p>}
          <div className="mt-3 grid gap-3">
            <label className="flex flex-col gap-1">
              <span className="field-label">Provider</span>
              <select className="input-base" value={provider} onChange={(e) => chooseProvider(e.target.value)} disabled={!available || busy}>
                {providers.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
              </select>
            </label>
            {!!preset && (preset.styles?.length ?? 0) > 1 && (
              <label className="flex flex-col gap-1">
                <span className="field-label">API style</span>
                <select className="input-base" value={style}
                  onChange={(e) => {
                    const next = e.target.value;
                    setStyle(next);
                    if (next === "anthropic") setAuthStyle("x-api-key");
                  }}
                  disabled={!available || busy}>
                  {(preset.styles || []).map((item) => <option key={item} value={item}>{styleLabel(item)}</option>)}
                </select>
              </label>
            )}
            {preset?.custom && (
              <>
                <label className="flex flex-col gap-1">
                  <span className="field-label">Base URL</span>
                  <input className="input-base" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)}
                    placeholder="https://api.provider.com/v1" spellCheck={false} autoComplete="off"
                    disabled={!available || busy} />
                  <span className="field-hint">Public HTTPS base URL; /chat/completions, /responses or /messages is appended.</span>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="field-label">Auth header</span>
                  <select className="input-base" value={authStyle} onChange={(e) => setAuthStyle(e.target.value)} disabled={!available || busy}>
                    <option value="bearer">Authorization: Bearer</option>
                    <option value="x-api-key">x-api-key</option>
                    <option value="api-key">api-key</option>
                  </select>
                  <span className="field-hint">Match your gateway’s docs. Anthropic-style endpoints usually use x-api-key.</span>
                </label>
              </>
            )}
            <label className="flex flex-col gap-1">
              <span className="field-label">Model</span>
              <div className="flex items-center gap-2">
                <input className="input-base flex-1" value={model} onChange={(e) => setModel(e.target.value)}
                  placeholder="Model name" spellCheck={false} autoComplete="off" list="ai-model-suggestions"
                  disabled={!available || busy} />
                <button type="button" className="btn btn-secondary btn-sm"
                  onClick={() => { void loadModels(); }} disabled={!available || busy || !apiKey.trim()}>
                  Load models
                </button>
              </div>
              <datalist id="ai-model-suggestions">
                {(suggestedModels.length ? suggestedModels : (preset?.models || []))
                  .map((name) => <option key={name} value={name} />)}
              </datalist>
            </label>
            <label className="flex flex-col gap-1">
              <span className="field-label">Label <span className="text-fg-subtle">(optional)</span></span>
              <input className="input-base" value={label} onChange={(e) => setLabel(e.target.value)}
                placeholder="e.g. Work OpenAI" maxLength={60} disabled={!available || busy} />
            </label>
            <label className="flex flex-col gap-1">
              <span className="field-label">API key</span>
              <input className="input-base" type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)}
                placeholder="sk-…" autoComplete="off" spellCheck={false} disabled={!available || busy} />
            </label>
            <label className="flex items-start gap-2 text-small text-fg-muted">
              <input type="checkbox" checked={skipValidation} onChange={(e) => setSkipValidation(e.target.checked)}
                disabled={!available || busy} />
              <span>Save without testing (some gateways reject model listing or one-token probes).</span>
            </label>
          </div>
        </form>
      </div>
      <div className="settings-actions">
        <button type="submit" form="ai-add-key-form" className="btn btn-primary"
          disabled={!available || busy || !apiKey.trim()}>
          {busy ? "Saving…" : "Add key"}
        </button>
      </div>
    </div>
  );
}
