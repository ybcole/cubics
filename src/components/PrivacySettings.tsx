"use client";

import { useCallback, useEffect, useState } from "react";
import { useClerk, useUser } from "@clerk/nextjs";
import { Download, Eraser, FileJson, LogOut, ShieldCheck, Trash2 } from "lucide-react";

type Busy = "" | "clear" | "export" | "account" | "ai" | "signout" | "delete";

export function PrivacySettings() {
  const { user } = useUser();
  const clerk = useClerk();
  const [busy, setBusy] = useState<Busy>("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [aiCount, setAiCount] = useState<number | null>(null);
  const [confirmAi, setConfirmAi] = useState(false);
  const [desktop, setDesktop] = useState(false);
  const [liveTabs, setLiveTabs] = useState<Array<{ id: string; title: string; space: string }>>([]);
  const [liveBusy, setLiveBusy] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteAck, setDeleteAck] = useState(false);

  useEffect(() => {
    setDesktop(Boolean(window.cubics?.isElectron));
  }, []);

  useEffect(() => {
    if (!user?.id || !desktop) { setLiveTabs([]); return; }
    let cancelled = false;
    (async () => {
      try {
        const spacesRes = await fetch("/api/spaces", { cache: "no-store", signal: AbortSignal.timeout(8000) });
        if (!spacesRes.ok) return;
        const spaces = await spacesRes.json();
        const list = Array.isArray(spaces) ? spaces.slice(0, 20) : [];
        const groups = await Promise.all(list.map(async (space: { id: string; name?: string }) => {
          const res = await fetch(`/api/spaces/${encodeURIComponent(space.id)}/widgets`, { cache: "no-store", signal: AbortSignal.timeout(8000) });
          if (!res.ok) return [];
          const widgets = await res.json();
          return (Array.isArray(widgets) ? widgets : [])
            .filter((widget: { type?: string; id?: string }) => widget.type === "live-tab" && typeof widget.id === "string")
            .map((widget: { id: string; title?: string }) => ({
              id: widget.id, title: widget.title || "Live tab", space: space.name || "Space",
            }));
        }));
        if (!cancelled) setLiveTabs(groups.flat().slice(0, 50));
      } catch { /* list is optional */ }
    })();
    return () => { cancelled = true; };
  }, [user?.id, desktop]);

  const bridgeReady = desktop && Boolean(window.cubics);

  const clearLiveTabData = useCallback(async (tabId: string) => {
    if (!bridgeReady || !window.cubics || !user?.id) return;
    setLiveBusy(`clear:${tabId}`); setNotice(""); setError("");
    try {
      await window.cubics.getBrowserPartition("tab", tabId, user.id);
      const result = await window.cubics.clearBrowserData("tab", tabId, user.id);
      if (result.cleared) setNotice("Live tab browsing data cleared for this tab only.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not clear this Live tab's data.");
    } finally { setLiveBusy(""); }
  }, [bridgeReady, user?.id]);

  const exportLiveProfile = useCallback(async (tabId: string) => {
    if (!bridgeReady || !window.cubics || !user?.id) return;
    setLiveBusy(`export:${tabId}`); setNotice(""); setError("");
    try {
      await window.cubics.getBrowserPartition("tab", tabId, user.id);
      const result = await window.cubics.exportBrowserProfileInfo("tab", tabId, user.id);
      if (result.exported) setNotice("Live tab profile information exported. No browsing data or credentials are included.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not export this Live tab's profile information.");
    } finally { setLiveBusy(""); }
  }, [bridgeReady, user?.id]);

  useEffect(() => {
    if (!user?.id || !desktop) { setAiCount(null); return; }
    let cancelled = false;
    fetch("/api/ai/threads", { cache: "no-store", signal: AbortSignal.timeout(8000) })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => { if (!cancelled) setAiCount(Array.isArray(data?.threads) ? data.threads.length : null); })
      .catch(() => { if (!cancelled) setAiCount(null); });
    return () => { cancelled = true; };
  }, [user?.id, desktop]);

  const clearHomeData = useCallback(async () => {
    if (!bridgeReady || !window.cubics) return;
    setBusy("clear"); setNotice(""); setError("");
    try {
      // Local guest scope is the Home/personal browser profile identity.
      await window.cubics.getBrowserPartition("personal", null, "local");
      const result = await window.cubics.clearBrowserData("personal", null, "local");
      if (result.cleared) setNotice("Home browsing data cleared: cookies, cache and site storage were removed.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not clear Home browsing data.");
    } finally { setBusy(""); }
  }, [bridgeReady]);

  const exportProfile = useCallback(async () => {
    if (!bridgeReady || !window.cubics) return;
    setBusy("export"); setNotice(""); setError("");
    try {
      await window.cubics.getBrowserPartition("personal", null, "local");
      const result = await window.cubics.exportBrowserProfileInfo("personal", null, "local");
      if (result.exported) setNotice("Profile information exported. The file contains no browsing data or credentials.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not export profile information.");
    } finally { setBusy(""); }
  }, [bridgeReady]);

  const exportAccount = useCallback(async () => {
    if (!user?.id) return;
    setBusy("account"); setNotice(""); setError("");
    try {
      const res = await fetch("/api/users/export", { cache: "no-store" });
      if (!res.ok) throw new Error("Could not export account data.");
      const data = await res.json();
      const blob = new Blob([JSON.stringify(data, null, 2) + "\n"], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "cubics-account-export.json";
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setNotice("Account export downloaded. It contains no browser data, credentials, or provider keys.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not export account data.");
    } finally { setBusy(""); }
  }, [user?.id]);

  const deleteAiHistory = useCallback(async () => {
    if (!user?.id) return;
    setBusy("ai"); setNotice(""); setError("");
    try {
      const listRes = await fetch("/api/ai/threads", { cache: "no-store" });
      if (!listRes.ok) throw new Error("Could not load AI chat history.");
      const data = await listRes.json();
      const threads: Array<{ id: string }> = Array.isArray(data.threads) ? data.threads : [];
      const results = await Promise.all(threads.map((thread) =>
        fetch(`/api/ai/threads/${encodeURIComponent(thread.id)}`, { method: "DELETE" })
          .then((res) => res.ok || res.status === 404)
          .catch(() => false)));
      const failed = results.filter((ok) => !ok).length;
      if (failed > 0) {
        setError(`${failed} AI chat${failed === 1 ? "" : "s"} could not be deleted. Try again.`);
      } else {
        setAiCount(0);
        setNotice(threads.length > 0 ? "All AI chat history was deleted from your account." : "There was no AI chat history to delete.");
      }
      setConfirmAi(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete AI chat history.");
    } finally { setBusy(""); }
  }, [user?.id]);

  const deleteAccount = useCallback(async () => {
    if (!user?.id || !deleteAck) return;
    setBusy("delete"); setNotice(""); setError("");
    try {
      const res = await fetch("/api/users/account", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmation: "DELETE MY ACCOUNT" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "Could not delete your account.");
        if (data.dataDeleted) setNotice("Your Cubics spaces and data were deleted.");
        return;
      }
      await clerk?.signOut?.().catch(() => {});
      window.location.assign("/sign-in");
    } catch {
      setError("Could not delete your account. Check your connection and try again.");
    } finally { setBusy(""); }
  }, [user?.id, deleteAck, clerk]);

  const signOut = useCallback(async () => {
    if (!clerk?.signOut) return;
    setBusy("signout");
    try {
      await clerk.signOut();
      window.location.assign("/sign-in");
    } catch {
      setError("Could not sign out. Try again.");
      setBusy("");
    }
  }, [clerk]);

  return (
    <div className="settings-account">
      <header className="settings-section-header">
        <h2 id="privacy-settings-title" className="text-h2 text-fg">Privacy</h2>
        <p className="text-small text-fg-muted mt-1.5">
          Control what stays on this device and what is stored in your Cubics account.
        </p>
      </header>
      <div className="settings-fields">
        <section className="settings-field" aria-labelledby="privacy-browser-title">
          <div className="flex items-start gap-3">
            <span className="settings-placeholder-icon" aria-hidden="true"><ShieldCheck /></span>
            <div className="min-w-0">
              <h3 id="privacy-browser-title" className="text-body font-medium text-fg">Home browsing data</h3>
              <p className="text-small text-fg-muted mt-1">
                Cookies, site storage, and cache for Home tabs live only in this device&apos;s protected browser profile. Clearing them signs you out of websites in Home tabs; your canvas, tab destinations, and cloud spaces are not deleted.
              </p>
              <div className="settings-privacy-actions">
                <button type="button" className="btn btn-secondary" disabled={!bridgeReady || busy !== ""} onClick={() => { void clearHomeData(); }}>
                  <Eraser className="w-4 h-4" aria-hidden="true" />
                  {busy === "clear" ? "Clearing…" : "Clear Home browsing data"}
                </button>
                <button type="button" className="btn btn-secondary" disabled={!bridgeReady || busy !== ""} onClick={() => { void exportProfile(); }}>
                  <Download className="w-4 h-4" aria-hidden="true" />
                  {busy === "export" ? "Exporting…" : "Export profile information"}
                </button>
              </div>
              {!desktop && <p className="text-caption text-fg-muted mt-2">Browser data controls require the Cubics desktop app.</p>}
              <p className="text-caption text-fg-subtle mt-2">Export contains profile metadata only — never sites, cookies, or credentials.</p>
            </div>
          </div>
        </section>

        {liveTabs.length > 0 && (
          <section className="settings-field" aria-labelledby="privacy-live-title">
            <div className="flex items-start gap-3">
              <span className="settings-placeholder-icon" aria-hidden="true"><ShieldCheck /></span>
              <div className="min-w-0 flex-1">
                <h3 id="privacy-live-title" className="text-body font-medium text-fg">Live tab profiles</h3>
                <p className="text-small text-fg-muted mt-1">
                  Each streaming tab has its own device-local browser profile. Clearing one signs out its websites and removes its local site data without affecting other tabs.
                </p>
                <div className="settings-live-list">
                  {liveTabs.map((tab) => (
                    <div key={tab.id} className="settings-live-row">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-small text-fg">{tab.title}</span>
                        <span className="block truncate text-caption text-fg-subtle">{tab.space}</span>
                      </span>
                      <button type="button" className="btn btn-secondary" disabled={!bridgeReady || liveBusy !== ""}
                        onClick={() => { void clearLiveTabData(tab.id); }}>
                        {liveBusy === `clear:${tab.id}` ? "Clearing…" : "Clear data"}
                      </button>
                      <button type="button" className="btn btn-secondary" disabled={!bridgeReady || liveBusy !== ""}
                        onClick={() => { void exportLiveProfile(tab.id); }}>
                        {liveBusy === `export:${tab.id}` ? "Exporting…" : "Export info"}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </section>
        )}

        {user?.id && (
          <section className="settings-field" aria-labelledby="privacy-export-title">
            <div className="flex items-start gap-3">
              <span className="settings-placeholder-icon" aria-hidden="true"><FileJson /></span>
              <div className="min-w-0">
                <h3 id="privacy-export-title" className="text-body font-medium text-fg">Your account data</h3>
                <p className="text-small text-fg-muted mt-1">
                  Download a JSON copy of your profile, spaces, and AI chat text. Browser cookies, Personal destinations, and provider keys are never exported.
                </p>
                <div className="settings-privacy-actions">
                  <button type="button" className="btn btn-secondary" disabled={busy !== ""} onClick={() => { void exportAccount(); }}>
                    <FileJson className="w-4 h-4" aria-hidden="true" />
                    {busy === "account" ? "Exporting…" : "Export account data"}
                  </button>
                </div>
              </div>
            </div>
          </section>
        )}

        <section className="settings-field" aria-labelledby="privacy-ai-title">
          <div className="flex items-start gap-3">
            <span className="settings-placeholder-icon" aria-hidden="true"><Trash2 /></span>
            <div className="min-w-0">
              <h3 id="privacy-ai-title" className="text-body font-medium text-fg">AI chat history</h3>
              <p className="text-small text-fg-muted mt-1">
                AI chat text is saved to your Cubics account when you are signed in. Screenshots and provider keys are never included in chat history.
              </p>
              {user?.id ? (
                <>
                  <div className="settings-privacy-actions">
                    {!confirmAi ? (
                      <button type="button" className="btn btn-danger" disabled={busy !== "" || aiCount === 0} onClick={() => setConfirmAi(true)}>
                        <Trash2 className="w-4 h-4" aria-hidden="true" />
                        {aiCount === null ? "Delete AI chat history" : aiCount === 0 ? "No AI chats to delete" : `Delete all AI chats (${aiCount})`}
                      </button>
                    ) : (
                      <>
                        <button type="button" className="btn btn-danger" disabled={busy !== ""} onClick={() => { void deleteAiHistory(); }}>
                          {busy === "ai" ? "Deleting…" : "Confirm delete all"}
                        </button>
                        <button type="button" className="btn btn-secondary" disabled={busy !== ""} onClick={() => setConfirmAi(false)}>
                          Cancel
                        </button>
                      </>
                    )}
                  </div>
                  {confirmAi && <p className="text-caption text-danger mt-2">This permanently deletes every AI chat in your account. It cannot be undone.</p>}
                </>
              ) : (
                <p className="text-caption text-fg-muted mt-2">Sign in to manage account AI chat history.</p>
              )}
            </div>
          </div>
        </section>

        {user?.id && (
          <section className="settings-field" aria-labelledby="privacy-account-title">
            <div className="flex items-start gap-3">
              <span className="settings-placeholder-icon" aria-hidden="true"><LogOut /></span>
              <div className="min-w-0">
                <h3 id="privacy-account-title" className="text-body font-medium text-fg">Account on this device</h3>
                <p className="text-small text-fg-muted mt-1">
                  Sign out to stop syncing spaces and AI chats on this device. Home stays available locally.
                </p>
                <div className="settings-privacy-actions">
                  <button type="button" className="btn btn-secondary" disabled={busy !== ""} onClick={() => { void signOut(); }}>
                    <LogOut className="w-4 h-4" aria-hidden="true" />
                    {busy === "signout" ? "Signing out…" : "Sign out"}
                  </button>
                </div>
              </div>
            </div>
          </section>
        )}

        {user?.id && (
          <section className="settings-field" aria-labelledby="privacy-delete-title">
            <div className="flex items-start gap-3">
              <span className="settings-placeholder-icon" aria-hidden="true"><Trash2 /></span>
              <div className="min-w-0">
                <h3 id="privacy-delete-title" className="text-body font-medium text-fg">Delete account</h3>
                <p className="text-small text-fg-muted mt-1">
                  Permanently deletes your sign-in identity, spaces you own, memberships, and AI chats from Cubics. Tabs you created in other people&apos;s spaces stay but are no longer linked to you. Export anything you need first.
                </p>
                {!confirmDelete ? (
                  <div className="settings-privacy-actions">
                    <button type="button" className="btn btn-danger" disabled={busy !== ""} onClick={() => setConfirmDelete(true)}>
                      Delete account…
                    </button>
                  </div>
                ) : (
                  <>
                    <label className="flex items-start gap-2 text-small text-fg mt-3">
                      <input type="checkbox" checked={deleteAck} onChange={(e) => setDeleteAck(e.target.checked)} className="mt-0.5" />
                      <span>I understand this permanently deletes my Cubics account and data and cannot be undone.</span>
                    </label>
                    <div className="settings-privacy-actions">
                      <button type="button" className="btn btn-danger" disabled={!deleteAck || busy !== ""} onClick={() => { void deleteAccount(); }}>
                        {busy === "delete" ? "Deleting…" : "Permanently delete account"}
                      </button>
                      <button type="button" className="btn btn-secondary" disabled={busy !== ""} onClick={() => { setConfirmDelete(false); setDeleteAck(false); }}>
                        Cancel
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>
          </section>
        )}

        {notice && <p className="settings-privacy-status text-small text-success" role="status">{notice}</p>}
        {error && <p className="settings-privacy-status text-small text-danger" role="alert">{error}</p>}
      </div>
    </div>
  );
}
