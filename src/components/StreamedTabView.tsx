"use client";

import { observeStreamVisibility } from "@/lib/canvas/visibility";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { MonitorOff, MonitorSmartphone } from "lucide-react";
import SafariTabBar from "@/components/SafariTabBar";
import type { RemoteVideoTrack } from "livekit-client";
import type { Widget } from "@/types";
import { hostTab, unhostTab, useHub, watchTab } from "@/lib/live/hub";
import { acquireSession, publishWidgetTrack, type LiveSession } from "@/lib/live/sfu";
import { clearDemand, reportDemand, useBudget } from "@/lib/live/budget";
import { captureWebview, type Capture } from "@/lib/live/capture";
import { hostTabDirect, watchTabDirect, type DirectHost } from "@/lib/live/p2p";
import { TAB_TRANSPORT } from "@/lib/live/transport";
import { useGuestPartition } from "@/lib/browser/useGuestPartition";
import { useGuestHistory } from "@/lib/browser/useGuestHistory";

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
  capturePage(): Promise<any>;
  sendInputEvent(event: Record<string, unknown>): Promise<void>;
}

interface StreamedTabViewProps {
  widget: Widget;
  currentUserId?: string | null;
  currentUserName: string;
  onDelete: () => void;
  onDuplicate: () => void;
  onMaximize?: () => void;
  maximized?: boolean;
  onUrlChange?: (widgetId: string, url: string) => void;
  isDragging?: boolean;
  isResizing?: boolean;
  /** Quantized canvas zoom — only changes in coarse steps so tabs don't re-render every wheel tick. */
  lodZoom?: number;
  /** True when another tab is above this one; body clicks then raise it first. */
  inactive?: boolean;
  onActivate?: () => void;
}

function normalizeUrl(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

/** Last frame of each streaming tab, kept as a small still for when it pauses. */
const posters = new Map<string, string>();

function snapshot(video: HTMLVideoElement, id: string, done: (url: string) => void) {
  if (!video.videoWidth || !video.videoHeight) return;
  const c = document.createElement("canvas");
  c.width = 320;
  c.height = Math.max(1, Math.round((320 * video.videoHeight) / video.videoWidth));
  try {
    c.getContext("2d")?.drawImage(video, 0, 0, c.width, c.height);
  } catch {
    return;
  }
  c.toBlob(
    (blob) => {
      if (!blob) return;
      const old = posters.get(id);
      if (old) URL.revokeObjectURL(old);
      const url = URL.createObjectURL(blob);
      posters.set(id, url);
      done(url);
    },
    "image/jpeg",
    0.7
  );
}

// ---------------------------------------------------------------------------
// Viewer surface: SFU subscription or a direct P2P connection, only while the
// budget allows it.
// ---------------------------------------------------------------------------

interface ViewerSurfaceProps {
  widget: Widget;
  hostName: string;
  userName: string;
  lodZoom: number;
}

function ViewerSurface({ widget, hostName, userName, lodZoom }: ViewerSurfaceProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const streamRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const trackRef = useRef<RemoteVideoTrack | null>(null);
  const sessionRef = useRef<LiveSession | null>(null);
  const aliveRef = useRef(true);
  const [visible, setVisible] = useState(false);
  const [ratio, setRatio] = useState(0);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [playing, setPlaying] = useState(false);
  const [poster, setPoster] = useState<string | null>(() => posters.get(widget.id) ?? null);
  const [error, setError] = useState("");
  const tier = useBudget((s) => s.tiers[widget.id] ?? "off");
  const socketId = useHub((s) => s.socketId);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  // on-screen visibility (accounts for scroll clipping and canvas zoom)
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    return observeStreamVisibility(el, (visible, ratio) => {
      setVisible(visible);
      setRatio(ratio);
    });
  }, []);

  // Measure the surface's real on-screen size. getBoundingClientRect includes
  // the canvas camera scale and the fullscreen size, so the stream resolution
  // always matches what the viewer actually sees: the same tab is pixel-sharp
  // windowed and in fullscreen, and never stretched to fit a guessed size.
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const rect = el.getBoundingClientRect();
      setBox(prev =>
        Math.abs(prev.w - rect.width) < 0.5 && Math.abs(prev.h - rect.height) < 0.5
          ? prev
          : { w: rect.width, h: rect.height });
    };
    const schedule = () => { if (!frame) frame = window.requestAnimationFrame(measure); };
    measure();
    const observer = new ResizeObserver(schedule);
    observer.observe(el);
    return () => {
      observer.disconnect();
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [lodZoom]);

  // tell the budget how many screen pixels this tab is worth
  const area = visible ? box.w * box.h * Math.max(ratio, 0.05) : 0;
  useEffect(() => {
    if (area > 0) reportDemand(widget.id, area);
    else clearDemand(widget.id);
  }, [area, widget.id]);
  useEffect(() => () => clearDemand(widget.id), [widget.id]);

  const attachStream = useCallback((stream: MediaStream | null) => {
    const video = videoRef.current;
    if (!video) return;
    video.srcObject = stream;
    if (stream) video.play().catch(() => {});
  }, []);

  const attachTrack = useCallback((track: RemoteVideoTrack | null) => {
    const video = videoRef.current;
    const prev = trackRef.current;
    if (prev && video) prev.detach(video);
    trackRef.current = track;
    if (track && video) {
      track.attach(video);
      video.play().catch(() => {});
    } else {
      setPlaying(false);
    }
  }, []);

  const applyView = useCallback(() => {
    const session = sessionRef.current;
    if (!session) return;
    if (tier === "low") {
      session.setView(widget.id, { low: true });
      return;
    }
    if (box.w < 1 || box.h < 1) return;
    const dpr = window.devicePixelRatio || 1;
    session.setView(widget.id, {
      width: Math.round(box.w * dpr),
      height: Math.round(box.h * dpr),
    });
  }, [tier, widget.id, box.w, box.h]);
  const applyViewRef = useRef(applyView);
  applyViewRef.current = applyView;

  // subscribe / unsubscribe by tier
  const streaming = tier !== "off";

  useEffect(() => {
    if (!streaming || TAB_TRANSPORT !== "sfu") return;
    let stopped = false;
    let stopWatch: (() => void) | null = null;
    setError("");
    const lease = acquireSession(widget.roomId, userName);
    const leave = watchTab(widget.id);
    lease.session
      .then((session) => {
        if (stopped) return;
        sessionRef.current = session;
        stopWatch = session.watch(widget.id, {
          onTrack: (track) => {
            attachTrack(track);
            applyViewRef.current();
          },
        });
      })
      .catch((err: Error) => {
        if (!stopped) setError(err.message || "Live server unavailable");
      });
    return () => {
      stopped = true;
      const video = videoRef.current;
      if (video) {
        snapshot(video, widget.id, (url) => {
          if (aliveRef.current) setPoster(url);
        });
      }
      stopWatch?.();
      attachTrack(null);
      sessionRef.current = null;
      leave();
      lease.release();
    };
  }, [streaming, widget.id, widget.roomId, userName, attachTrack]);

  // Direct transport: no SFU session or subscription — one P2P connection
  // straight to the host, opened only while the budget keeps it visible.
  useEffect(() => {
    if (!streaming || TAB_TRANSPORT !== "p2p") return;
    let stopped = false;
    setError("");
    const leave = watchTab(widget.id);
    const stop = watchTabDirect(widget.id, {
      onStream: (stream) => { if (!stopped) attachStream(stream); },
      onState: (state) => {
        if (!stopped && state === "failed") setError("Direct stream unavailable");
      },
    });
    return () => {
      stopped = true;
      const video = videoRef.current;
      if (video) {
        snapshot(video, widget.id, (url) => {
          if (aliveRef.current) setPoster(url);
        });
      }
      stop();
      attachStream(null);
      leave();
    };
    // A reconnect drops the server's peer registry, so the direct connection
    // must be re-requested (the tab itself is not reloaded).
  }, [streaming, widget.id, attachStream, socketId]);

  // keep requested quality in step with tier / zoom / size
  useEffect(() => {
    applyView();
  }, [applyView]);

  const showVideo = streaming && playing;
  return (
    <div
      ref={boxRef}
      className="flex-1 relative bg-black overflow-hidden"
      data-camera-guest="true"
    >
      <div
        ref={streamRef}
        className="absolute inset-0 outline-none live-tab-container"
      >
        {poster && !showVideo && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={poster} alt="" draggable={false} data-capture-tab={widget.id} data-capture-content="image" className="absolute inset-0 w-full h-full object-contain select-none opacity-70" />
        )}
        <video
          data-capture-tab={widget.id}
          data-capture-content="video"
          ref={videoRef}
          autoPlay
          playsInline
          muted
          onPlaying={() => setPlaying(true)}
          onEmptied={() => setPlaying(false)}
          className="absolute inset-0 w-full h-full object-contain select-none"
          style={{ opacity: showVideo ? 1 : 0 }}
        />
      </div>
      {error ? (
        <div className="absolute inset-0 flex items-center justify-center px-4 text-center">
          <span className="text-small text-fg-muted">{error}</span>
        </div>
      ) : streaming && !playing ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 pointer-events-none">
          <div className="spinner" />
          <span className="text-small text-fg-muted">Connecting to {hostName || "host"}...</span>
        </div>
      ) : !streaming && !poster ? (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <span className="text-small text-fg-muted">Streaming · {hostName || "host"}</span>
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------

function StreamedTabView({
  widget,
  currentUserId,
  currentUserName,
  onDelete,
  onDuplicate,
  onMaximize,
  maximized = false,
  onUrlChange,
  isDragging = false,
  isResizing = false,
  lodZoom = 1,
  inactive = false,
  onActivate,
}: StreamedTabViewProps) {
  const webviewRef = useRef<WebviewElement | null>(null);
  const registeredGuestRef = useRef(0);
  const stageRef = useRef<HTMLDivElement>(null);
  const [guestBox, setGuestBox] = useState<{ width: number; height: number } | null>(null);
  const { partition: browserPartition, generation: browserGeneration } =
    useGuestPartition("tab", currentUserId, widget.id);
  const { history, seed: seedHistory, record: recordHistory, move: moveHistory, reset: resetHistory } = useGuestHistory(webviewRef);
  const lastPersistedUrl = useRef(widget.url || "");
  const hostInfoRef = useRef({ kind: "live" as const, ownerId: widget.createdBy || currentUserId, hostName: currentUserName });
  hostInfoRef.current = { kind: "live" as const, ownerId: widget.createdBy || currentUserId, hostName: currentUserName };

  const hostState = useHub((s) => s.hostStates[widget.id]);
  const hostStateLoaded = useHub((s) => s.snapshotLoaded);
  const mySocketId = useHub((s) => s.socketId);
  const viewerCount = useHub((s) => s.viewerCounts[widget.id] ?? 0);

  const isCreator = !widget.createdBy || widget.createdBy === currentUserId;
  const canStart = isCreator;
  // A Live tab is live the moment it exists: start sharing on mount, no click.
  const liveByDefault = !!widget.url && isCreator;

  const [hosting, setHosting] = useState(liveByDefault);
  // The tab is "started" once its owner is browsing it locally; sharing can be
  // paused without tearing the tab (and its page) down.
  const [started, setStarted] = useState(liveByDefault);
  const [ready, setReady] = useState(false);
  // Zooming a space used to be slower than Home because the host's live
  // webview was repainted under the camera transform while Personal tabs
  // swap to a static snapshot. Reuse the same private, in-memory preview so
  // both modes move identically.

  // Keep the guest at the wrapper's real layout pixels so free resize,
  // fullscreen and window resize reflow the page instead of pinning it.
  useEffect(() => {
    if (!isElectron || !started) return;
    const node = stageRef.current;
    if (!node) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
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
  }, [started]);
  const [active, setActive] = useState(false);
  const [startUrl, setStartUrl] = useState(widget.url || "");
  const [draftUrl, setDraftUrl] = useState(widget.url || "");
  const [urlValue, setUrlValue] = useState(widget.url || "");
  const [error, setError] = useState("");
  const lastHostNameRef = useRef("");

  const isHost = hosting || (!!mySocketId && hostState?.hostId === mySocketId);
  // Optimistically-created tabs render before their row is persisted. The
  // authority cannot grant a share slot for an unknown widget, so register
  // only once the save settles (the local browsing starts immediately).
  const pendingCreate = widget.pending === true;

  // register with the server as host
  useEffect(() => {
    if (!hosting || pendingCreate) return;
    hostTab(widget.id, hostInfoRef.current);
    return () => unhostTab(widget.id);
  }, [hosting, widget.id, pendingCreate]);

  // someone else won the host slot -> stand down
  useEffect(() => {
    if (hosting && hostState?.hostId && hostState.hostId !== mySocketId) setHosting(false);
  }, [hosting, hostState?.hostId, mySocketId]);

  useEffect(() => {
    if (!canStart && hosting) setHosting(false);
  }, [canStart, hosting]);

  // Remember who was sharing so viewers can say "<name> paused sharing this tab".
  useEffect(() => {
    if (hostState?.hostName) lastHostNameRef.current = hostState.hostName;
  }, [hostState?.hostName]);

  useEffect(() => {
    if (started) return;
    const nextUrl = widget.url || "";
    setStartUrl(nextUrl);
    setDraftUrl(nextUrl);
    setUrlValue(nextUrl);
  }, [widget.url, started]);

  // host: wait for the webview (the owner keeps browsing while paused)
  useEffect(() => {
    if (!started || !isElectron) return;
    const wv = webviewRef.current;
    if (!wv) return;
    const registerSession = () => {
      if (!isElectron || !window.cubics?.registerBrowserSession || !currentUserId) return;
      let guestId = 0;
      try { guestId = wv.getWebContentsId(); } catch { guestId = 0; }
      if (!Number.isSafeInteger(guestId) || guestId <= 0 || registeredGuestRef.current === guestId) return;
      registeredGuestRef.current = guestId;
      // M06.01: report the native guest so main owns tab lifecycle state.
      window.cubics.registerBrowserSession("tab", widget.id, widget.roomId, currentUserId, guestId)
        .catch(() => { registeredGuestRef.current = 0; });
    };
    const onReady = () => {
      setReady(true);
      try { seedHistory(wv.getURL()); } catch {}
      registerSession();
      try { (wv as any).setZoomFactor?.(1); } catch {}
    };
    const onNavigate = (event: Event) => {
      if ((event as Event & { isMainFrame?: boolean }).isMainFrame === false) return;
      const value = (event as Event & { url?: string }).url || wv.getURL();
      if (value && value !== "about:blank") {
        setUrlValue(value);
        setDraftUrl(value);
        recordHistory(value);
      }
    };
    wv.addEventListener("dom-ready", onReady);
    wv.addEventListener("did-finish-load", onReady);
    wv.addEventListener("did-navigate", onNavigate);
    wv.addEventListener("did-navigate-in-page", onNavigate);
    try {
      if (typeof (wv as any).isLoading === "function" && !(wv as any).isLoading()) onReady();
    } catch {}
    return () => {
      wv.removeEventListener("dom-ready", onReady);
      wv.removeEventListener("did-finish-load", onReady);
      wv.removeEventListener("did-navigate", onNavigate);
      wv.removeEventListener("did-navigate-in-page", onNavigate);
    };
  }, [started, startUrl, currentUserId, widget.id, widget.roomId, seedHistory, recordHistory]);

  useEffect(() => {
    resetHistory();
  }, [browserPartition, browserGeneration, started, resetHistory]);

  // host: only capture/encode while someone is actually watching
  useEffect(() => {
    if (viewerCount > 0) {
      setActive(true);
      return;
    }
    const t = setTimeout(() => setActive(false), 5000);
    return () => clearTimeout(t);
  }, [viewerCount]);

  // host: direct transport lifecycle. Registering here (before capture) lets
  // viewer requests queue until the first frame exists.
  const directHostRef = useRef<DirectHost | null>(null);
  useEffect(() => {
    if (TAB_TRANSPORT !== "p2p" || !isHost || !isElectron || pendingCreate) return;
    directHostRef.current = hostTabDirect(widget.id);
    return () => {
      directHostRef.current?.close();
      directHostRef.current = null;
    };
  }, [isHost, pendingCreate, widget.id]);

  // host: capture -> transport
  useEffect(() => {
    if (!isHost || !ready || !active || !isElectron) return;
    const wv = webviewRef.current;
    if (!wv) return;
    let cancelled = false;
    let capture: Capture | null = null;
    let stopPublish: (() => Promise<void> | void) | null = null;
    (async () => {
      try {
        const cap = await captureWebview(wv);
        if (cancelled) return cap.stop();
        capture = cap;
        if (TAB_TRANSPORT === "p2p") {
          directHostRef.current?.setTrack(cap.track);
          stopPublish = () => { directHostRef.current?.setTrack(null); };
        } else {
          const published = await publishWidgetTrack(
            widget.roomId, widget.id, cap.track, currentUserName
          );
          stopPublish = published.stop;
        }
        if (cancelled) {
          await stopPublish?.();
          cap.stop();
        }
      } catch (err) {
        if (!cancelled) setError((err as Error).message || "Could not start streaming");
      }
    })();

    return () => {
      cancelled = true;
      capture?.stop();
      void stopPublish?.();
    };
  }, [isHost, ready, active, widget.id, widget.roomId, currentUserName]);

  const startHosting = useCallback(() => {
    setError("");
    if (!canStart) return;
    const url = normalizeUrl(draftUrl || startUrl || widget.url || "");
    if (!url) {
      setError("Enter a URL first.");
      return;
    }
    setStartUrl(url);
    setDraftUrl(url);
    setUrlValue(url);
    lastPersistedUrl.current = url;
    setStarted(true);
    setHosting(true);
  }, [canStart, draftUrl, startUrl, widget.url]);

  // Pause sharing: stop publishing and withdraw the host slot (viewers see
  // "<name> paused sharing this tab") but keep the tab and its page mounted.
  const stopHosting = useCallback(() => {
    setHosting(false);
    setActive(false);
  }, []);

  const navigate = useCallback((target: string) => {
    const url = normalizeUrl(target);
    if (!url) return;
    setUrlValue(url);
    setDraftUrl(url);
    lastPersistedUrl.current = url;
    onUrlChange?.(widget.id, url);
    const wv = webviewRef.current;
    if (wv) void wv.loadURL(url).catch(() => {});
    else setStartUrl(url);
  }, [onUrlChange, widget.id]);


  return (
    <div
      className="widget-card h-full flex flex-col"
      data-camera-guest="true"
    >
      <SafariTabBar
        url={started ? urlValue : hostState?.hostId ? widget.url : draftUrl}
        onBack={started && ready ? () => moveHistory("back") : undefined}
        onForward={started && ready ? () => moveHistory("forward") : undefined}
        onReload={started && ready ? () => webviewRef.current?.reload() : undefined}
        onNavigate={navigate}
        onDelete={onDelete}
        onDuplicate={onDuplicate}
        onMaximize={onMaximize}
        maximized={maximized}
        canGoBack={started && ready && history.back}
        canGoForward={started && ready && history.forward}
        canReload={started && ready}
        editable={isElectron && hostStateLoaded && (started || (!hostState?.hostId && canStart))}
        placeholder="Tab URL"
        live={hosting ? "on"
          : hostState?.hostId && mySocketId && hostState.hostId !== mySocketId ? "unavailable"
            : canStart ? "off" : "unavailable"}
        onToggleLive={hosting ? stopHosting : startHosting}
      />
      <div className="widget-card-body flex-1 min-h-0 flex flex-col">
        {inactive && onActivate && (
          <div
            className="widget-raise-shield"
            aria-hidden="true"
            onPointerDown={(e) => { e.preventDefault(); e.stopPropagation(); onActivate(); }}
          />
        )}
        <div className="widget-drag-placeholder" aria-hidden style={{ display: isDragging && !isResizing ? "flex" : "none" }} />

        {!isElectron ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-1 px-4 text-center bg-surface">
            <span className="text-small text-fg-muted">This tab needs the Cubics desktop app</span>
          </div>
        ) : !hostStateLoaded ? (
          <div className="flex-1 flex items-center justify-center bg-surface">
            <div className="spinner" />
          </div>
        ) : started ? (
          <>
            <div ref={stageRef} className="flex-1 min-h-0 relative overflow-hidden">
              {startUrl && browserPartition ? (
                <webview
                  key={browserPartition + ":" + browserGeneration}
                  ref={webviewRef as any}
                  data-widget-id={widget.id}
                  data-capture-tab={widget.id}
                  data-capture-content="webview"
                  src={startUrl}
                  partition={browserPartition}
                  className="w-full h-full border-0"
                  style={{
                    display: "inline-flex",
                    width: guestBox ? `${guestBox.width}px` : "100%",
                    height: guestBox ? `${guestBox.height}px` : "100%",
                  }}
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center bg-surface">
                  <span className="text-small text-fg-muted">{startUrl ? "Verifying browser account..." : "Enter a URL to start"}</span>
                </div>
              )}
              {error && (
                <div className="absolute bottom-1 left-1 right-1 alert-danger">{error}</div>
              )}
            </div>
          </>
        ) : hostState?.hostId ? (
          <ViewerSurface
            widget={widget}
            hostName={hostState.hostName}
            userName={currentUserName}
            lodZoom={lodZoom}
          />
        ) : lastHostNameRef.current ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-2 p-4">
            <MonitorOff className="w-5 h-5 text-fg-subtle" />
            <p className="text-small text-fg-muted text-center">
              {lastHostNameRef.current} paused sharing this tab
            </p>
          </div>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center gap-3 p-4">
            <MonitorSmartphone className="w-5 h-5 text-fg-subtle" />
            <p className="text-small text-fg-muted text-center">Start streaming this tab</p>
            <p className="text-caption text-fg-subtle text-center">
              Only you can control it. Everyone else watches.
            </p>
            {!draftUrl && <p className="text-caption text-fg-muted">Enter a URL in the bar above.</p>}
            {canStart ? (
              <button onClick={startHosting} className="btn btn-primary btn-sm">Go live</button>
            ) : (
              <p className="text-caption text-fg-subtle text-center">Waiting for the creator to start</p>
            )}
            {error && <p className="text-caption text-danger text-center">{error}</p>}
            {!isCreator && (
              <p className="text-caption text-fg-subtle text-center">Only the creator can start streaming this tab.</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export default memo(StreamedTabView);
