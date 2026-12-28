"use client";

import { memo, useCallback, useEffect, useRef, useState } from "react";
import type { Widget } from "@/types";
import { useGuestPartition } from "@/lib/browser/useGuestPartition";
import { useGuestHistory } from "@/lib/browser/useGuestHistory";
import { observeColdGuest } from "@/lib/canvas/visibility";
import SafariTabBar from "@/components/SafariTabBar";

const isElectron = typeof window !== "undefined" && Boolean(window.cubics?.isElectron);

interface WebviewElement extends HTMLElement {
  goBack(): void;
  goForward(): void;
  executeJavaScript(code: string): Promise<unknown>;
  canGoBack(): boolean;
  canGoForward(): boolean;
  reload(): void;
  loadURL(url: string): Promise<void>;
  getURL(): string;
  getWebContentsId(): number;
  isLoading?(): boolean;
}

interface PersonalTabViewProps {
  widget: Widget;
  userId?: string | null;
  onDelete: () => void;
  onDuplicate: () => void;
  onMaximize?: () => void;
  maximized?: boolean;
  isDragging?: boolean;
  /** Turn this tab into a Live tab at its current URL (shares the page). */
  onGoLive?: (url: string) => void;
  /** True when another tab is above this one; body clicks then raise it first. */
  inactive?: boolean;
  onActivate?: () => void;
}

function PersonalTabView({ widget, userId, onDelete, onDuplicate, onMaximize, maximized = false, isDragging = false, onGoLive, inactive = false, onActivate }: PersonalTabViewProps) {
  const frameRef = useRef<WebviewElement | null>(null);
  const registeredGuestRef = useRef(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  // The guest must be told its new pixel size whenever the card changes size
  // (free resize, fullscreen, window resize). Percentages alone can leave the
  // embedded page at its previous viewport, so feed explicit layout pixels.
  const [guestBox, setGuestBox] = useState<{ width: number; height: number } | null>(null);
  const [hasEnteredViewport, setHasEnteredViewport] = useState(false);
  const [captureMount, setCaptureMount] = useState(false);
  const [guestAdmitted, setGuestAdmitted] = useState(false);
  const [ready, setReady] = useState(false);
  const { partition, generation } = useGuestPartition("personal", userId, widget.id, hasEnteredViewport);
  const [srcUrl, setSrcUrl] = useState<string | null>(null);
  const [currentUrl, setCurrentUrl] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const { history, seed: seedHistory, record: recordHistory, move: moveHistory, reset: resetHistory } = useGuestHistory(frameRef);

  useEffect(() => {
    const node = stageRef.current;
    if (!node) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      // clientWidth/clientHeight are layout pixels; they ignore the canvas
      // camera transform, so zooming never resizes the page inside.
      const width = Math.round(node.clientWidth);
      const height = Math.round(node.clientHeight);
      if (!width || !height) return;
      setGuestBox(prev => prev && prev.width === width && prev.height === height
        ? prev : { width, height });
    };
    const schedule = () => { if (!frame) frame = window.requestAnimationFrame(measure); };
    measure();
    const observer = new ResizeObserver(schedule);
    observer.observe(node);
    return () => {
      observer.disconnect();
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, []);
  // The personal URL is private device state, not the cloud Widget.url.
  useEffect(() => {
    let cancelled = false;
    setSrcUrl(null);
    setCurrentUrl("");
    setReady(false);
    setLoading(true);
    if (!isElectron || !partition || !userId) {
      setLoading(false);
      return () => { cancelled = true; };
    }
    void window.cubics!.readPersonalNavigation(widget.roomId, widget.id, userId)
      .then(({ url }) => {
        if (cancelled) return;
        setSrcUrl(url);
        setCurrentUrl(url === "about:blank" ? "" : url);
        setError("");
      })
      .catch(() => {
        if (!cancelled) setError("Unlock your system keychain to access this Personal tab.");
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [partition, generation, userId, widget.roomId, widget.id]);

  // Lazily mount the Chromium guest, but keep it mounted across canvas pans.
  useEffect(() => {
    if (!isElectron) return;
    const el = containerRef.current;
    if (!el) return;
    return observeColdGuest(el, () => setHasEnteredViewport(true));
  }, []);

  // "Capture all tabs" temporarily mounts off-screen guests so their pages can
  // be included in the AI contact sheet.
  useEffect(() => {
    const onStart = () => setCaptureMount(true);
    const onEnd = () => setCaptureMount(false);
    window.addEventListener("cubics:capture-start", onStart);
    window.addEventListener("cubics:capture-end", onEnd);
    return () => {
      window.removeEventListener("cubics:capture-start", onStart);
      window.removeEventListener("cubics:capture-end", onEnd);
    };
  }, []);

  // Async keychain/profile work may finish after a pan starts. Gate the final
  // native guest mount as well as the initial authorization; never evict warm guests.
  useEffect(() => {
    setGuestAdmitted(false);
    const element = containerRef.current;
    if (!isElectron || !element || !partition || !srcUrl || srcUrl === "about:blank") return;
    // Recheck proximity too: the camera may have left while authorization ran.
    return observeColdGuest(element, () => setGuestAdmitted(true));
  }, [partition, generation, srcUrl]);

  useEffect(() => {
    const frame = frameRef.current;
    if (!isElectron || !frame) return;
    const registerSession = () => {
      if (!isElectron || !window.cubics?.registerBrowserSession || !userId) return;
      let guestId = 0;
      try { guestId = frame.getWebContentsId(); } catch { guestId = 0; }
      if (!Number.isSafeInteger(guestId) || guestId <= 0 || registeredGuestRef.current === guestId) return;
      registeredGuestRef.current = guestId;
      // M06.01: report the native guest so main owns tab lifecycle state.
      window.cubics.registerBrowserSession("personal", widget.id, widget.roomId, userId, guestId)
        .catch(() => { registeredGuestRef.current = 0; });
    };
    const onReady = () => {
      setReady(true);
      try { seedHistory(frame.getURL()); } catch {}
      registerSession();
      try { (frame as any).setZoomFactor?.(1); } catch {}
    };
    const onNavigate = (event: Event) => {
      if ((event as Event & { isMainFrame?: boolean }).isMainFrame === false) return;
      const next = (event as Event & { url?: string }).url || frame.getURL();
      recordHistory(next);
      if (!next || next === "about:blank" || !userId || !partition) return;
      setCurrentUrl(next);
      // Navigation and redirects update only the encrypted per-device vault.
      void window.cubics?.writePersonalNavigation(widget.roomId, widget.id, userId, next)
        .catch(() => setError("Could not save this destination securely."));
    };
    frame.addEventListener("dom-ready", onReady);
    frame.addEventListener("did-finish-load", onReady);
    frame.addEventListener("did-navigate", onNavigate);
    frame.addEventListener("did-navigate-in-page", onNavigate);
    try { if (frame.isLoading && !frame.isLoading()) onReady(); } catch {}
    return () => {
      frame.removeEventListener("dom-ready", onReady);
      frame.removeEventListener("did-finish-load", onReady);
      frame.removeEventListener("did-navigate", onNavigate);
      frame.removeEventListener("did-navigate-in-page", onNavigate);
    };
  }, [guestAdmitted, srcUrl, partition, generation, userId, widget.roomId, widget.id, seedHistory, recordHistory]);

  useEffect(() => {
    resetHistory();
  }, [partition, generation, resetHistory]);

  const open = useCallback(async (url: string) => {
    if (!isElectron || !window.cubics || !partition || !userId) return;
    try {
      // Persist before navigating so a failed OS keychain cannot silently
      // downgrade a private URL into the cloud or unencrypted preferences.
      await window.cubics.writePersonalNavigation(widget.roomId, widget.id, userId, url);
      setError("");
      setCurrentUrl(url);
      const frame = frameRef.current;
      if (frame) await frame.loadURL(url);
      else setSrcUrl(url);
    } catch {
      setError("Could not open or encrypt that URL. Your cloud data was not changed.");
    }
  }, [partition, userId, widget.roomId, widget.id]);

  const navigate = useCallback((action: "back" | "forward" | "reload") => {
    const frame = frameRef.current;
    if (!frame || !ready) return;
    if (action === "back") moveHistory("back");
    else if (action === "forward") moveHistory("forward");
    else frame.reload();
  }, [ready, moveHistory]);

  // Personal tabs can switch to Live (same box, broadcasts the page).
  const canGoLive = !!onGoLive && !!currentUrl && currentUrl !== "about:blank";

  return (
    <div
      ref={containerRef}
      className="widget-card h-full flex flex-col"
      data-camera-guest="true"
    >
      <SafariTabBar
        url={currentUrl}
        onBack={() => navigate("back")}
        onForward={() => navigate("forward")}
        onReload={() => navigate("reload")}
        onNavigate={open}
        onDelete={onDelete}
        onDuplicate={onDuplicate}
        onMaximize={onMaximize}
        maximized={maximized}
        canGoBack={ready && history.back}
        canGoForward={ready && history.forward}
        canReload={ready}
        editable={isElectron && !!partition && !!userId && !loading}
        placeholder="Search or enter URL"
        live={canGoLive ? "off" : "unavailable"}
        onToggleLive={canGoLive ? () => onGoLive?.(currentUrl) : undefined}
        showLive={!!onGoLive}
      />
      {error && <p className="text-caption text-danger px-2 py-1" role="alert">{error}</p>}
      <div className="widget-card-body flex-1 min-h-0 flex flex-col">
        {inactive && onActivate && (
          <div
            className="widget-raise-shield"
            aria-hidden="true"
            onPointerDown={(e) => { e.preventDefault(); e.stopPropagation(); onActivate(); }}
          />
        )}
        {isElectron ? (
          // Same structure as a streaming tab's own page: a flexible, clipped
          // wrapper that the guest (and its preview) fills exactly, so resizing
          // and fullscreen reflow the page instead of pinning its old size.
          <div ref={stageRef} className="flex-1 min-h-0 relative overflow-hidden">
            {((guestAdmitted && hasEnteredViewport) || captureMount) && partition && srcUrl && srcUrl !== "about:blank" ? (
              <webview
                key={partition + ":" + generation}
                ref={frameRef as any}
                data-widget-id={widget.id}
                data-capture-tab={widget.id}
                data-capture-content="webview"
                src={srcUrl}
                partition={partition}
                className="w-full h-full border-0"
                style={{
                  display: "inline-flex",
                  width: guestBox ? `${guestBox.width}px` : "100%",
                  height: guestBox ? `${guestBox.height}px` : "100%",
                }}
              />
            ) : (
              <div className="w-full h-full flex items-center justify-center bg-surface px-3">
                <span className="text-small text-fg-muted">
                  {loading ? "Unlocking private tab..." : srcUrl && srcUrl !== "about:blank" ? "Opening tab..." : "Enter a URL above"}
                </span>
              </div>
            )}
          </div>
        ) : (
          <div className="flex-1 flex items-center justify-center bg-surface px-3 text-center">
            <span className="text-small text-fg-muted">
              Personal tabs require the Cubics desktop app and secure device storage.
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

export default memo(PersonalTabView);
