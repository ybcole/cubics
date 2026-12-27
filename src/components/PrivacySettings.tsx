"use client";

import { useCallback, useEffect, useState } from "react";
import { useClerk, useUser } from "@clerk/nextjs";
import { Download, Eraser, LogOut, ShieldCheck, Trash2 } from "lucide-react";

type Busy = "" | "clear" | "export" | "ai" | "signout";

export function PrivacySettings() {
  const { user } = useUser();
  const clerk = useClerk();
  const [busy, setBusy] = useState<Busy>("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [aiCount, setAiCount] = useState<number | null>(null);
  const [confirmAi, setConfirmAi] = useState(false);
  const [desktop, setDesktop] = useState(false);

  useEffect(() => {
    setDesktop(Boolean(window.cubics?.isElectron));
  }, []);

  useEffect(() => {
    if (!user?.id || !desktop) { setAiCount(null); return; }
    let cancelled = false;
    fetch("/api/ai/threads", { cache: "no-store", signal: AbortSignal.timeout(8000) })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => { if (!cancelled) setAiCount(Array.isArray(data?.threads) ? data.threads.length : null); })
      .catch(() => { if (!cancelled) setAiCount(null); });
    return () => { cancelled = true; };
  }, [user?.id, desktop]);

  const bridgeReady = desktop && Boolean(window.cubics);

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

        {notice && <p className="settings-privacy-status text-small text-success" role="status">{notice}</p>}
        {error && <p className="settings-privacy-status text-small text-danger" role="alert">{error}</p>}
      </div>
    </div>
  );
}
