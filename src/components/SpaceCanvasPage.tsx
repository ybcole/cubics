"use client";

import { useEffect, useLayoutEffect, useMemo, startTransition, useState, useCallback, useRef, memo } from "react";
import { flushSync } from "react-dom";

import { useAuth, useUser } from "@clerk/nextjs";
import { useHostedCubicsApi } from "@/lib/cloud/feature-flags";
import { useWorkspaceOutbox } from "@/lib/sync/useWorkspaceOutbox";
import { createRoomJoinRecovery } from "@/lib/cloud/room-join-recovery.cjs";
import { resolveRealtimeOrigin } from "@/lib/cloud/realtime-origin";
import { Rnd } from "react-rnd";
import {
  MessageCircle,
  ArrowUp,
  ZoomIn,
  ZoomOut,
  ChevronLeft,
  ChevronRight,
  MonitorOff,
  Globe,
  Camera,
  User,
  Copy,
  Check,
  Mic,
  MicOff,
  Edit2,
  MonitorSmartphone,
  Sparkles,
  ChevronDown,
  Square,
  MoreHorizontal,
  Plus,
  History,
  Trash2 } from "lucide-react";
import { createPreviewMotion } from "@/lib/canvas/preview-motion";
import { cameraDiagnostics } from "@/lib/canvas/frame-diagnostics";
import { canvasWork } from "@/lib/canvas/deferred-work";
import { createCameraGesture } from "@/lib/canvas/camera-gesture";
import { cameraForTab, canNavigateCanvas, findDirectionalTab, keyDirection, tabCenter } from "@/lib/canvas/directional-navigation";
import { createWindowCameraMotion } from "@/lib/canvas/camera-motion";
import type { Widget } from "@/types";
import { normalizeConnection } from "@/lib/ai/models";
import { renderMarkdown } from "@/lib/chat/markdown";
import { computeSheetLayout } from "@/lib/ai/capture-sheet";
import { buildAiContext } from "@/lib/ai/context-window";
import { Modal } from "@/components/ui/Modal";
import { AppHeader } from "@/components/AppHeader";
import PersonalTabView from "@/components/PersonalTabView";
import StreamedTabView from "@/components/StreamedTabView";
import RemoteCursors, { cursorBus } from "@/components/RemoteCursors";
import { attachSocket, detachSocket } from "@/lib/live/hub";
import {
  LOCAL_USER_ID, ensureLocalHome, getLocalSpace, readLocalWidgets,
  createLocalWidget, patchLocalWidgets, deleteLocalWidget, updateLocalSpace,
} from "@/lib/local/space-store";

const CANVAS_W = 100000;
const CANVAS_H = 100000;
const DEFAULT_W = 800;
const DEFAULT_H = 600;
const DEFAULT_TAB_URL = "https://www.google.com";
const DEFAULT_TAB_TITLE = "Google";

// Chat: a new message stays on screen this long, then fades out.
const CHAT_VISIBLE_MS = 5000;
const CHAT_FADE_MS = 500;
const CHAT_MAX = 200;

interface ChatMessage {
  id: string;
  type?: "user" | "system";
  content: string;
  userName?: string;
  userId?: string;
  imageUrl?: string | null;
  createdAt: string;
}

interface SpaceCanvasPageProps {
  roomId: string;
  localMode?: boolean;
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Could not read image"));
    image.src = src;
  });
}

function drawContained(
  context: CanvasRenderingContext2D,
  source: CanvasImageSource,
  naturalWidth: number,
  naturalHeight: number,
  x: number, y: number, width: number, height: number,
) {
  if (!naturalWidth || !naturalHeight) return;
  const scale = Math.min(width / naturalWidth, height / naturalHeight);
  const drawWidth = naturalWidth * scale;
  const drawHeight = naturalHeight * scale;
  context.drawImage(
    source,
    x + (width - drawWidth) / 2,
    y + (height - drawHeight) / 2,
    drawWidth,
    drawHeight,
  );
}

function waitForGuestLoad(element: HTMLElement, timeoutMs = 4000): Promise<void> {
  return new Promise((resolve) => {
    const guest = element as unknown as { isLoading?: () => boolean; getURL?: () => string };
    const startedAt = performance.now();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    element.addEventListener("did-finish-load", finish, { once: true });
    element.addEventListener("did-fail-load", finish, { once: true });
    const check = () => {
      if (done) return;
      const loading = typeof guest.isLoading === "function" ? guest.isLoading() : false;
      const url = typeof guest.getURL === "function" ? guest.getURL() : "";
      if (!loading && url && url !== "about:blank") { finish(); return; }
      if (performance.now() - startedAt >= timeoutMs) { finish(); return; }
      setTimeout(check, 100);
    };
    check();
  });
}

interface TabCapture {
  image: CanvasImageSource;
  width: number;
  height: number;
}

/** Capture every mounted tab (forcing off-screen webviews to mount first) and
 * combine them into one compact contact-sheet image. Browser chrome, HUD,
 * placeholders and empty tabs are never included. */
async function captureAllTabsSheet(): Promise<string> {
  window.dispatchEvent(new Event("cubics:capture-start"));
  document.body.dataset.capturing = "true";
  try {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
    // Give newly force-mounted guests a beat to start navigating before waiting.
    await new Promise((resolve) => setTimeout(resolve, 120));
    const webviews = Array.from(document.querySelectorAll<HTMLElement>("webview[data-capture-content]"));
    await Promise.race([
      Promise.all(webviews.map((element) => waitForGuestLoad(element))),
      new Promise<void>((resolve) => setTimeout(resolve, 4500)),
    ]);

    const groups = new Map<string, HTMLElement[]>();
    let fallback = 0;
    for (const element of Array.from(document.querySelectorAll<HTMLElement>("[data-capture-content]"))) {
      const tabId = element.dataset.captureTab || element.dataset.widgetId || `tab-${fallback++}`;
      const list = groups.get(tabId) || [];
      list.push(element);
      groups.set(tabId, list);
    }

    const captures: TabCapture[] = [];
    for (const elements of groups.values()) {
      const webview = elements.find((element) => element.dataset.captureContent === "webview");
      const video = elements.find((element) => element.dataset.captureContent === "video") as HTMLVideoElement | undefined;
      const image = elements.find((element) => element.dataset.captureContent === "image") as HTMLImageElement | undefined;
      try {
        if (webview) {
          const guest = webview as unknown as {
            capturePage?: () => Promise<{ isEmpty?: () => boolean; toDataURL?: () => string }>;
          };
          if (!guest.capturePage) continue;
          const native = await guest.capturePage();
          if (!native || native.isEmpty?.()) continue;
          const url = native.toDataURL?.();
          if (!url) continue;
          const bitmap = await loadImageElement(url);
          captures.push({ image: bitmap, width: bitmap.width, height: bitmap.height });
          continue;
        }
        if (video && video.videoWidth > 0 && video.videoHeight > 0) {
          const frame = document.createElement("canvas");
          frame.width = video.videoWidth;
          frame.height = video.videoHeight;
          frame.getContext("2d")?.drawImage(video, 0, 0);
          captures.push({ image: frame, width: frame.width, height: frame.height });
          continue;
        }
        if (image && image.complete && image.naturalWidth > 0) {
          captures.push({ image, width: image.naturalWidth, height: image.naturalHeight });
        }
      } catch { /* skip a guest/frame that cannot be read */ }
    }
    if (captures.length === 0) throw new Error("No tab content to capture.");

    const layout = computeSheetLayout(captures.length);
    const sheet = document.createElement("canvas");
    sheet.width = layout.width;
    sheet.height = layout.height;
    const context = sheet.getContext("2d");
    if (!context) throw new Error("Could not prepare the screenshot.");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, sheet.width, sheet.height);
    captures.forEach((capture, index) => {
      const column = index % layout.cols;
      const row = Math.floor(index / layout.cols);
      const x = column * (layout.cellWidth + layout.gap);
      const y = row * (layout.cellHeight + layout.gap);
      drawContained(context, capture.image, capture.width, capture.height,
        x, y, layout.cellWidth, layout.cellHeight);
    });
    return sheet.toDataURL("image/jpeg", 0.88);
  } finally {
    delete document.body.dataset.capturing;
    window.dispatchEvent(new Event("cubics:capture-end"));
  }
}

export default function SpaceCanvasPage({ roomId, localMode = false }: SpaceCanvasPageProps) {
  const { user: clerkUser } = useUser();
  const { getToken } = useAuth();
  const { enqueueOperation } = useWorkspaceOutbox({ workspaceId: roomId, getToken });
  const userName = localMode ? "You" : (clerkUser?.fullName || clerkUser?.firstName || clerkUser?.emailAddresses?.[0]?.emailAddress || "You");
  const clerkUserId = localMode ? LOCAL_USER_ID : clerkUser?.id;
  const clerkUserImageUrl = clerkUser?.imageUrl ?? null;
  const userNameRef = useRef(userName);
  const [widgets, setWidgets] = useState<Widget[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [newMessage, setNewMessage] = useState("");
  const [chatOpen, setChatOpen] = useState(false);
  // id -> phase for messages that are briefly shown while the chat box is closed
  const [recentChat, setRecentChat] = useState<Record<string, "shown" | "fading">>({});
  // Space chat and AI chat are separate threads. AI messages stay on this
  // device and are never emitted to the realtime service.
  const [chatMode, setChatMode] = useState<"space" | "ai">("space");
  const [aiChoices, setAiChoices] = useState<Array<{
    connectionId: string; model: string; modelName: string; providerName: string;
  }>>([]);
  const [aiTarget, setAiTarget] = useState("");
  const [aiMessages, setAiMessages] = useState<Array<{
    id: string; role: "user" | "assistant" | "system"; content: string; createdAt: string;
  }>>([]);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiMenuOpen, setAiMenuOpen] = useState(false);
  const [chatMenuOpen, setChatMenuOpen] = useState(false);
  const [aiAttachment, setAiAttachment] = useState<{ dataUrl: string; mediaType: string } | null>(null);
  const [captureBusy, setCaptureBusy] = useState(false);
  const [aiStopping, setAiStopping] = useState(false);
  const capturingRef = useRef(false);
  const stopRequestedRef = useRef(false);
  const [aiError, setAiError] = useState("");
  const [aiThreads, setAiThreads] = useState<Array<{
    id: string; title: string; createdAt: string; updatedAt: string;
  }>>([]);
  const [aiThreadId, setAiThreadId] = useState<string | null>(null);
  const [aiThreadsOpen, setAiThreadsOpen] = useState(false);
  const [aiThreadLoading, setAiThreadLoading] = useState(false);
  const aiThreadSeq = useRef(0);
  const chatTimers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const chatInputRef = useRef<HTMLInputElement>(null);
  const chatListRef = useRef<HTMLDivElement>(null);
  const chatRootRef = useRef<HTMLDivElement>(null);
  const aiMenuRef = useRef<HTMLDivElement>(null);
  const chatMenuRef = useRef<HTMLDivElement>(null);
  // True while a pointer press started inside the chat dock, so a blur caused by
  // clicking the panel (a non-focusable area) does not close the chat.
  const chatPointerInsideRef = useRef(false);
  const [members, setMembers] = useState<any[]>([]);
  const [presenceMembers, setPresenceMembers] = useState<any[]>([]);
  const [roomMembers, setRoomMembers] = useState<any[]>([]);
  const [showMembers, setShowMembers] = useState(false);
  const membersRef = useRef<HTMLDivElement>(null);
  const roomAvatarInputRef = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);
  const [roomName, setRoomName] = useState("");
  const [roomAvatar, setRoomAvatar] = useState<string | null>(null);
  const [roomOwnerId, setRoomOwnerId] = useState<string | null>(null);
  const isHome = roomName === "Home";
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [selectionMenu, setSelectionMenu] = useState<{ x: number; y: number } | null>(null);
  const selectedIdsRef = useRef<Set<string>>(new Set());
  const isSelectingRef = useRef(false);
  const marqueeStartRef = useRef<{ x: number; y: number } | null>(null);
  const suppressContextMenuRef = useRef(false);
  const [headerOpen, setHeaderOpen] = useState(false);
  const [zOrder, setZOrder] = useState<string[]>([]);
  // Maximize is a local, per-device view: the tab is promoted into the browser
  // top layer (system fullscreen) at its natural size, never resized in the
  // shared canvas geometry or broadcast to other members.
  const [maximizedId, setMaximizedId] = useState<string | null>(null);
  const widgetsRef = useRef<Widget[]>([]);
  // IDs of optimistically-created tabs closed by the user before their save
  // settled; the response handler deletes the row instead of announcing it.
  const cancelledCreatesRef = useRef<Set<string>>(new Set());
  const [isPanningActive, setIsPanningActive] = useState(false);
  const isPanning = useRef(false);
  const panStart = useRef({ x: 0, y: 0 });
  const scrollAtStart = useRef({ x: 0, y: 0 });
  const mainRef = useRef<HTMLDivElement>(null);
  const openNewTabRef = useRef<((url: string) => void) | null>(null);
  const viewportSizeRef = useRef({ width: 0, height: 0, left: 0, top: 0 });
  useLayoutEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    const update = () => {
      const rect = main.getBoundingClientRect();
      viewportSizeRef.current = { width: main.clientWidth, height: main.clientHeight, left: rect.left, top: rect.top };
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(main);
    return () => observer.disconnect();
  }, []);
  // Size of the maximized tab only. Kept out of the camera/zoom render path so
  // normal canvas zooming never re-renders tab wrappers.
  const [maximizedViewport, setMaximizedViewport] = useState({ width: 0, height: 0 });
  const mainSocketRef = useRef<any>(null);
  const zoomRef = useRef(1);
  const [zoom, _setZoom] = useState(1);
  const renderedZoomRef = useRef(zoom);
  const zoomCommitKey = useRef({});
  const interactionHold = useRef({});
  const zoomLabelRef = useRef<HTMLSpanElement>(null);
  const zoomRangeRef = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    // Track committed scale, not an interruptible concurrent render.
    renderedZoomRef.current = zoom;
    const percent = String(Math.round(zoomRef.current * 100));
    if (zoomLabelRef.current && zoomLabelRef.current.textContent !== percent + "%") zoomLabelRef.current.textContent = percent + "%";
    if (zoomRangeRef.current && zoomRangeRef.current.value !== percent) zoomRangeRef.current.value = percent;
  }, [zoom]);
  const [zoomHudVisible, setZoomHudVisible] = useState(false);
  const zoomHudVisibleRef = useRef(false);
  const zoomHudTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [micOn, setMicOn] = useState(false);

  const viewRef = useRef({ scrollLeft: 0, scrollTop: 0, zoom: 1 });
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const saveView = useCallback(() => {
    if (typeof window === "undefined") return;
    viewRef.current.zoom = zoomRef.current;
    try {
      localStorage.setItem(`cubics:view:${roomId}`, JSON.stringify(viewRef.current));
    } catch {}
  }, [roomId]);

  const scheduleSaveView = useCallback(() => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(saveView, 150);
  }, [saveView]);

  // The canvas is NOT a scroll container. A camera (screen-space offset, same meaning the old
  // scrollLeft/scrollTop had) is applied as a transform to the world layer, so wheel, space,
  // focus and scroll-chaining from tabs can never move it. Only drag-pan, pinch/ctrl+wheel and
  // the zoom controls change the camera.
  const camRef = useRef({ x: 0, y: 0 });
  const maximizedRef = useRef<string | null>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const previewMotionRef = useRef<ReturnType<typeof createPreviewMotion> | null>(null);
  const applyCamera = useCallback(() => {
    const main = mainRef.current;
    const world = worldRef.current;
    if (!main || !world) return;
    const { x, y } = camRef.current;
    const z = zoomRef.current;
    canvasWork.touch();
    const { width, height } = viewportSizeRef.current;
    previewMotionRef.current?.sample({ x, y, zoom: z }, Math.max(width, height));
    const percent = String(Math.round(z * 100));
    if (zoomLabelRef.current && zoomLabelRef.current.textContent !== percent + "%") zoomLabelRef.current.textContent = percent + "%";
    if (zoomRangeRef.current && zoomRangeRef.current.value !== percent) zoomRangeRef.current.value = percent;
    // A maximized tab covers the viewport at scale 1. Neutralize the camera
    // transform so it is never scaled (blurry header/webview) or clipped.
    world.style.transform = maximizedRef.current
      ? "none"
      : `translate3d(${-x}px, ${-y}px, 0) scale(${z})`;
  }, []);

  useEffect(() => {
    if (process.env.NEXT_PUBLIC_CUBICS_MOTION_PREVIEWS === "0") return;
    const motion = createPreviewMotion({ now: () => performance.now(),
      schedule: (callback, ms) => window.setTimeout(callback, ms), cancel: id => window.clearTimeout(id),
    }, { ...camRef.current, zoom: zoomRef.current }, moving => {
      const world = worldRef.current;
      if (!world) return;
      if (moving) world.dataset.cameraMoving = "true";
      else delete world.dataset.cameraMoving;
    });
    previewMotionRef.current = motion;
    return () => { motion.dispose(); previewMotionRef.current = null; };
  }, [roomId, createPreviewMotion]);

  const setCamera = useCallback((x: number, y: number, save = true) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const { width, height } = viewportSizeRef.current;
    const z = zoomRef.current;
    const nx = Math.max(-width, Math.min(CANVAS_W * z, x));
    const ny = Math.max(-height, Math.min(CANVAS_H * z, y));
    camRef.current = { x: nx, y: ny };
    viewRef.current.scrollLeft = nx;
    viewRef.current.scrollTop = ny;
    applyCamera();
    if (save) scheduleSaveView();
  }, [applyCamera, scheduleSaveView]);

  const cameraMotionRef = useRef<ReturnType<typeof createWindowCameraMotion> | null>(null);
  const navigationTargetRef = useRef<{ id: string; x: number; y: number; w: number; h: number } | null>(null);

  const stopTabNavigation = useCallback(() => {
    if (cameraMotionRef.current?.stop()) scheduleSaveView();
    navigationTargetRef.current = null;
  }, [scheduleSaveView]);

  useEffect(() => {
    const motion = createWindowCameraMotion(window, (point) => {
      camRef.current = point;
      viewRef.current.scrollLeft = point.x;
      viewRef.current.scrollTop = point.y;
      applyCamera();
    }, () => {
      navigationTargetRef.current = null;
      scheduleSaveView();
    });
    cameraMotionRef.current = motion;
    const onHidden = () => { if (document.hidden) stopTabNavigation(); };
    window.addEventListener("blur", stopTabNavigation);
    window.addEventListener("pagehide", stopTabNavigation);
    window.addEventListener("resize", stopTabNavigation);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      motion.stop();
      cameraMotionRef.current = null;
      navigationTargetRef.current = null;
      window.removeEventListener("blur", stopTabNavigation);
      window.removeEventListener("pagehide", stopTabNavigation);
      window.removeEventListener("resize", stopTabNavigation);
      document.removeEventListener("visibilitychange", onHidden);
    };
  }, [roomId, applyCamera, scheduleSaveView, stopTabNavigation]);

  useEffect(() => {
    if (process.env.NODE_ENV !== "development") return;
    const host = window as Window & { __CUBICS_CAMERA_PERF__?: { read: () => unknown; reset: () => void } };
    const api = { read: () => ({ mode: "development", ...cameraDiagnostics.read() }), reset: () => cameraDiagnostics.reset() };
    host.__CUBICS_CAMERA_PERF__ = api;
    let observer: PerformanceObserver | null = null;
    if (typeof PerformanceObserver !== "undefined") {
      try {
        observer = new PerformanceObserver(list => { for (const entry of list.getEntries()) cameraDiagnostics.longTask(entry.duration); });
        observer.observe({ type: "longtask" });
      } catch { observer?.disconnect(); observer = null; }
    }
    return () => {
      observer?.disconnect();
      if (host.__CUBICS_CAMERA_PERF__ === api) delete host.__CUBICS_CAMERA_PERF__;
    };
  }, []);

  const lastCursorEmit = useRef(0);
  const gestures = useMemo(() => createCameraGesture({
    measure: process.env.NODE_ENV === "development" ? {
      now: () => performance.now(), frame: (wait, work) => cameraDiagnostics.frame(wait, work),
    } : undefined,
    request: callback => window.requestAnimationFrame(callback),
    cancel: id => window.cancelAnimationFrame(id),
    read: () => ({ ...camRef.current, zoom: zoomRef.current }),
    constrain: camera => {
      const { width, height } = viewportSizeRef.current;
      return { x: Math.max(-width, Math.min(CANVAS_W * camera.zoom, camera.x)),
        y: Math.max(-height, Math.min(CANVAS_H * camera.zoom, camera.y)), zoom: camera.zoom };
    },
    write: camera => {
      zoomRef.current = camera.zoom;
      setCamera(camera.x, camera.y, false);
      if (renderedZoomRef.current !== camera.zoom) {
        const key = zoomCommitKey.current;
        canvasWork.enqueue(key, () => {
          startTransition(() => _setZoom(zoomRef.current));
          scheduleSaveView();
        }, -2);
      }
    },
    pointer: point => {
      const now = performance.now();
      if (now - lastCursorEmit.current < 33 || !mainSocketRef.current) return;
      lastCursorEmit.current = now;
      const { left, top } = viewportSizeRef.current;
      const z = zoomRef.current;
      mainSocketRef.current.volatile.emit("cursor:move", {
        x: (camRef.current.x + point.x - left) / z,
        y: (camRef.current.y + point.y - top) / z,
        userName, color: "#000000", userId: clerkUserId,
      });
    },
  }), [setCamera, scheduleSaveView, userName, clerkUserId]);
  useEffect(() => {
    const key = zoomCommitKey.current;
    const hold = interactionHold.current;
    const onBlur = () => {
      gestures.endPan();
      canvasWork.release(hold);
      previewMotionRef.current?.release(hold);
      isPanning.current = false;
      setIsPanningActive(false);
      scheduleSaveView();
    };
    const onHidden = () => { if (document.hidden) onBlur(); };
    window.addEventListener("blur", onBlur);
    window.addEventListener("pagehide", onBlur);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("pagehide", onBlur);
      document.removeEventListener("visibilitychange", onHidden);
      gestures.cancel();
      canvasWork.cancel(key);
      canvasWork.release(hold);
      previewMotionRef.current?.release(hold);
      isPanning.current = false;
    };
  }, [gestures, roomId, scheduleSaveView]);

  const navigateTab = useCallback((direction: "up" | "down" | "left" | "right") => {
    const main = mainRef.current;
    const motion = cameraMotionRef.current;
    if (!main || !motion || isPanning.current || (window as any).__CUBICS_DRAGGING_ID__) return;
    gestures.flush();
    const z = zoomRef.current;
    const width = main.clientWidth, height = main.clientHeight;
    const pending = navigationTargetRef.current;
    const origin = pending ? tabCenter(pending) : {
      x: (camRef.current.x + width / 2) / z,
      y: (camRef.current.y + height / 2) / z,
    };
    const next = findDirectionalTab(widgetsRef.current, origin, direction, pending?.id);
    if (!next) return;
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    if (isPanning.current || (window as any).__CUBICS_DRAGGING_ID__) return;
    // WASD is a short animation to an offscreen target; exact captures here only
    // steal frames from it. Use prepared snapshots (never live-capture leftovers)
    // and refresh after arrival.
    previewMotionRef.current?.begin?.();
    navigationTargetRef.current = { id: next.id, x: next.x, y: next.y, w: next.w, h: next.h };
    setZOrder(prev => [...prev.filter(id => id !== next.id), next.id]);
    motion.move(camRef.current, cameraForTab(next, z, width, height), window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }, [gestures]);

  useEffect(() => {
    if (typeof window === "undefined" || !roomId) return;
    let raf1 = 0, raf2 = 0;
    let retry: ReturnType<typeof setTimeout> | null = null;
    try {
      const raw = localStorage.getItem(`cubics:view:${roomId}`);
      if (!raw) {
        setCamera(0, 0, false);
        return;
      }
      const v = JSON.parse(raw);
      const restoredZoom = typeof v.zoom === "number" && Number.isFinite(v.zoom) ? Math.max(0.1, Math.min(5, v.zoom)) : 1;
      viewRef.current = {
        scrollLeft: Number(v.scrollLeft) || 0,
        scrollTop: Number(v.scrollTop) || 0,
        zoom: restoredZoom,
      };
      zoomRef.current = restoredZoom;
      _setZoom(restoredZoom);
      const applyScroll = () => {
        const main = mainRef.current;
        if (!main) {
          retry = setTimeout(applyScroll, 50);
          return;
        }
        setCamera(viewRef.current.scrollLeft, viewRef.current.scrollTop, false);
      };
      raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(applyScroll);
      });
    } catch {}
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      if (retry) clearTimeout(retry);
    };
  }, [roomId, setCamera]);

  useEffect(() => {
    const onHide = () => saveView();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") saveView();
    };
    window.addEventListener("pagehide", onHide);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", onHide);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [saveView]);

  const isOwner = localMode || (!!clerkUser && roomOwnerId === clerkUser.id);

  const handleRoomAvatarChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !isOwner) return;
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = reader.result as string;
      setRoomAvatar(dataUrl);
      if (localMode) {
        updateLocalSpace(roomId, { avatar: dataUrl });
        return;
      }
      try {
        const res = await fetch(`/api/spaces/${roomId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ avatar: dataUrl }),
        });
        if (res.ok) {
          const data = await res.json();
          setRoomAvatar(data.avatar || dataUrl);
        }
      } catch (err) {
        console.error(err);
      }
    };
    reader.readAsDataURL(file);
    if (roomAvatarInputRef.current) roomAvatarInputRef.current.value = "";
  };

  const isMemberActive = useCallback((m: any) => {
    return presenceMembers.some((p: any) => (p.userId && p.userId === m.userId) || p.userName === m.name);
  }, [presenceMembers]);

  const clearRecentChat = useCallback(() => {
    chatTimers.current.forEach(clearTimeout);
    chatTimers.current.clear();
    setRecentChat({});
  }, []);

  const markRecentChat = useCallback((id: string) => {
    setRecentChat(prev => ({ ...prev, [id]: "shown" }));
    const fade = setTimeout(() => {
      chatTimers.current.delete(fade);
      setRecentChat(prev => (prev[id] ? { ...prev, [id]: "fading" } : prev));
    }, CHAT_VISIBLE_MS);
    const drop = setTimeout(() => {
      chatTimers.current.delete(drop);
      setRecentChat(prev => {
        if (!prev[id]) return prev;
        const { [id]: _gone, ...rest } = prev;
        return rest;
      });
    }, CHAT_VISIBLE_MS + CHAT_FADE_MS);
    chatTimers.current.add(fade);
    chatTimers.current.add(drop);
  }, []);

  useEffect(() => {
    const timers = chatTimers.current;
    return () => {
      timers.forEach(clearTimeout);
      timers.clear();
    };
  }, []);

  useEffect(() => {
    setChatMessages([]);
    clearRecentChat();

  }, [roomId, clearRecentChat]);

  useEffect(() => {
    if (!chatOpen) return;
    const onDown = (e: MouseEvent) => {
      if (capturingRef.current) return;
      if (chatRootRef.current && !chatRootRef.current.contains(e.target as Node)) {
        setChatOpen(false);
      }
    };
    const resetPointer = () => { chatPointerInsideRef.current = false; };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("pointerup", resetPointer);
    document.addEventListener("pointercancel", resetPointer);
    window.addEventListener("blur", resetPointer);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("pointerup", resetPointer);
      document.removeEventListener("pointercancel", resetPointer);
      window.removeEventListener("blur", resetPointer);
    };
  }, [chatOpen]);

  useEffect(() => {
    if (localMode || !roomId || !clerkUserId) return;
    let socket: any;
    let cancelled = false;
    let refreshTimer: ReturnType<typeof setInterval> | null = null;
    let joinRecovery: ReturnType<typeof createRoomJoinRecovery> | null = null;
    import("socket.io-client").then(({ default: io }) => {
      if (cancelled) return;
      socket = io(resolveRealtimeOrigin(), {
        transports: ["websocket"],
        auth: (provide: (credentials: { token: string | null }) => void) => {
          getToken().then(token => provide({ token })).catch(() => provide({ token: null }));
        },
      });
      mainSocketRef.current = socket;
      (window as any).__CUBICS_SOCKET__ = socket;

      const joinSpace = () => {
        socket.emit("room:join", {
          roomId,
          userName,
          imageUrl: clerkUserImageUrl,
          roomName: roomId,
        });
      };
      joinRecovery = createRoomJoinRecovery({
        roomId, join: joinSpace, isConnected: () => socket.connected,
        onDenied: (reason: string) => console.error("[Cubics] Realtime workspace connection failed:", reason),
        onUnavailable: () => console.warn("[Cubics] Workspace verification temporarily unavailable; retrying."),
      });
      socket.on("connect", joinRecovery.connect);
      socket.on("room:joined", joinRecovery.joined);
      socket.on("room:denied", joinRecovery.denied);
      if (socket.connected) joinRecovery.connect();
      // Hub publishes/subscribes only after server's authenticated room:joined.
      attachSocket(socket);
      socket.on("connect_error", (error: Error) => {
        console.error("[Cubics] Realtime authentication failed:", error.message);
      });
      socket.on("auth:expired", async () => {
        // Renew in place. Reconnecting here would rejoin the room and flash
        // every streaming tab back through its loading state.
        try {
          const token = await getToken();
          if (token) { socket.emit("auth:refresh", { token }); return; }
        } catch { /* fall through to a clean reconnect */ }
        socket.disconnect().connect();
      });
      socket.on("disconnect", (reason: string) => {
        joinRecovery?.disconnect();
        if (reason === "io server disconnect") socket.connect();
      });
      // Clerk JWTs are short lived. Refresh token in place so a healthy live
      // browser/stream is not destroyed on a routine auth renewal.
      refreshTimer = setInterval(async () => {
        if (!socket.connected) return;
        try {
          const token = await getToken();
          if (token) socket.emit("auth:refresh", { token });
        } catch {
          // Retry next interval; server rejects expired session tokens.
        }
      }, 25000);

      socket.on("chat:history", (list: ChatMessage[]) => {
        setChatMessages(Array.isArray(list) ? list.slice(-CHAT_MAX) : []);
      });

      socket.on("chat:message", (msg: ChatMessage) => {
        if (!msg || typeof msg.id !== "string") return;
        setChatMessages(prev => (prev.some(m => m.id === msg.id) ? prev : [...prev, msg].slice(-CHAT_MAX)));
        if (msg.type !== "system") markRecentChat(msg.id);
      });

      socket.on("presence:update", ({ roomId: rid, members }: { roomId: string; members: any[] }) => {
        if (rid !== roomId) return;
        setPresenceMembers(Array.isArray(members) ? members : []);
      });

      socket.on("cursor:move", ({ id, x, y, userName: cursorUserName, color, userId: cursorUserId }: { id: string; x: number; y: number; userName: string; color: string; userId?: string }) => {
        if (cursorUserId && clerkUserId && cursorUserId === clerkUserId) return;
        cursorBus.move(id, { x, y, userName: cursorUserName, color });
      });

      socket.on("cursor:leave", ({ id }: { id: string }) => {
        cursorBus.leave(id);
      });

      // Socket notifications cannot carry personal browsing metadata.
      // Fetch the server-authorized per-viewer shape; other members receive
      // only the private tab's generic label and placeholder URL.
      const refreshWidgetFromServer = async (widgetId: string) => {
        if (!widgetId || widgetId.length > 128) return;
        try {
          const response = await fetch(`/api/spaces/${encodeURIComponent(roomId)}/widgets`, {
            cache: "no-store",
          });
          if (!response.ok) return;
          const data: Widget[] = await response.json();
          if (cancelled || !Array.isArray(data)) return;
          const widget = data.find(w => w.id === widgetId);
          if (!widget) return;
          const normalized = {
            ...widget,
            type: widget.url === "tab-share" ? ("tab-share" as const) :
              ((widget.type || "iframe") as Widget["type"]),
            x: widget.x ?? 0,
            y: widget.y ?? 0,
            w: widget.w ?? DEFAULT_W,
            h: widget.h ?? DEFAULT_H,
          };
          setWidgets(prev => prev.some(w => w.id === widgetId)
            ? prev.map(w => w.id === widgetId ? normalized : w)
            : [...prev, normalized]);
          setZOrder(prev => prev.includes(widgetId) ? prev : [...prev, widgetId]);
        } catch { /* Retry via next room snapshot; never trust peer-provided metadata. */ }
      };

      socket.on("widget:add", (announcement: { id?: string }) => {
        if (typeof announcement?.id === "string") {
          void refreshWidgetFromServer(announcement.id);
        }
      });

      socket.on("widget:update", (patch: { id?: string; x?: number; y?: number; w?: number; h?: number; metadataChanged?: boolean }) => {
        if (typeof patch?.id !== "string") return;
        if (patch.metadataChanged) void refreshWidgetFromServer(patch.id);
        if (patch.id === (window as any).__CUBICS_DRAGGING_ID__) return;
        // Do not spread a server payload into a widget; exact geometry keys only.
        const geometry: Partial<Widget> = {};
        for (const key of ["x", "y", "w", "h"] as const) {
          if (typeof patch[key] === "number" && Number.isFinite(patch[key])) {
            geometry[key] = patch[key];
          }
        }
        setWidgets(prev => prev.map(w => w.id === patch.id ? { ...w, ...geometry } : w));
      });

      socket.on("widget:delete", (id: string) => {
        setWidgets(prev => prev.filter(w => w.id !== id));
        setZOrder(prev => prev.filter(z => z !== id));
      });
    });
    return () => {
      cancelled = true;
      if (refreshTimer) clearInterval(refreshTimer);
      joinRecovery?.dispose();
      mainSocketRef.current = null;
      (window as any).__CUBICS_SOCKET__ = null;
      detachSocket();
      socket?.disconnect();
    };
  }, [roomId, clerkUserId, clerkUserImageUrl, userName, markRecentChat, getToken, localMode]);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (membersRef.current && !membersRef.current.contains(e.target as Node)) {
        setShowMembers(false);
      }
    };
    if (showMembers) document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [showMembers]);

  const revealZoomHud = useCallback(() => {
    if (!zoomHudVisibleRef.current) {
      zoomHudVisibleRef.current = true;
      setZoomHudVisible(true);
    }
    if (zoomHudTimer.current) clearTimeout(zoomHudTimer.current);
    zoomHudTimer.current = setTimeout(() => {
      zoomHudVisibleRef.current = false;
      setZoomHudVisible(false);
    }, 1200);
  }, []);

  useEffect(() => {
    return () => {
      if (zoomHudTimer.current) clearTimeout(zoomHudTimer.current);
    };
  }, []);

  const zoomTo = useCallback((value: number) => {
    stopTabNavigation();
    revealZoomHud();
    if ((window as any).__CUBICS_DRAGGING_ID__) return;
    previewMotionRef.current?.begin?.();
    const { width, height } = viewportSizeRef.current;
    gestures.zoomTo(value, { x: width / 2, y: height / 2 });
  }, [gestures, revealZoomHud, stopTabNavigation]);

  const zoomBy = useCallback((delta: number) => {
    zoomTo(gestures.current().zoom + delta);
  }, [zoomTo, gestures]);

  useEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      stopTabNavigation();
      if ((window as any).__CUBICS_DRAGGING_ID__) return;
      revealZoomHud();
      const { left, top, height } = viewportSizeRef.current;
      const anchor = { x: event.clientX - left, y: event.clientY - top };
      canvasWork.touch();
      previewMotionRef.current?.begin?.();
      gestures.wheel(event.deltaY, event.deltaMode, event.ctrlKey, anchor, height);
    };
    main.addEventListener("wheel", onWheel, { passive: false });
    return () => main.removeEventListener("wheel", onWheel);
  }, [gestures, revealZoomHud, stopTabNavigation]);

  // When the rail expands / collapses / enters focus mode, the canvas viewport moves. Shift the
  // camera by the same amount so the content stays exactly where it is on screen.
  useEffect(() => {
    const main = mainRef.current;
    if (!main || typeof ResizeObserver === "undefined") return;
    let enabled = false;
    let lastLeft = 0;
    let lastTop = 0;
    const arm = setTimeout(() => {
      const r = main.getBoundingClientRect();
      lastLeft = r.left;
      lastTop = r.top;
      enabled = true;
    }, 400);
    const ro = new ResizeObserver(() => {
      if (!enabled) return;
      const r = main.getBoundingClientRect();
      const dx = r.left - lastLeft;
      const dy = r.top - lastTop;
      lastLeft = r.left;
      lastTop = r.top;
      if (dx || dy) { gestures.flush(); stopTabNavigation(); }
      if ((dx || dy) && isPanning.current) {
        // Reflow must move the drag anchor too; otherwise the next pointer
        // frame restores its old camera origin and visibly snaps backwards.
        scrollAtStart.current.x += dx;
        scrollAtStart.current.y += dy;
      }
      if (dx || dy) setCamera(camRef.current.x + dx, camRef.current.y + dy, false);
    });
    ro.observe(main);
    return () => {
      clearTimeout(arm);
      ro.disconnect();
    };
  }, [setCamera, stopTabNavigation, gestures]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const direction = keyDirection(e.key);
      if (direction && canNavigateCanvas(e, mainRef.current)) {
        e.preventDefault();
        navigateTab(direction);
        return;
      }
      if (e.key === "Escape") {
        stopTabNavigation();
        setChatOpen(false);
        setHeaderOpen(false);
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.defaultPrevented || e.isComposing || e.repeat || e.metaKey || e.ctrlKey || e.altKey ||
          document.querySelector('[role="dialog"]') ||
          target?.closest('button, a, [role="button"], [role="combobox"], [contenteditable="true"]')) return;
      if (e.key === "Enter" && !e.shiftKey) {
        // Summon the frameless top HUD; focus its search field after it mounts.
        e.preventDefault();
        setChatOpen(false);
        setHeaderOpen(true);
        requestAnimationFrame(() => document.getElementById("cubics-global-search")?.focus());
        return;
      }
      if (e.key === "Tab") {
        e.preventDefault();
        e.stopPropagation();
        openNewTabRef.current?.(DEFAULT_TAB_URL);
      } else if (e.key === "/" && !isHome && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setChatOpen(true);
        requestAnimationFrame(() => chatInputRef.current?.focus());
      } else if (e.code === "Space" && (target === document.body || target === mainRef.current)) {
        e.preventDefault();
      } else if (e.key === "[") {
        e.preventDefault();
        zoomBy(-0.1);
      } else if (e.key === "]") {
        e.preventDefault();
        zoomBy(0.1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [zoomBy, isHome, navigateTab, stopTabNavigation]);

  const zoomSaveReady = useRef(false);
  useEffect(() => {
    if (!zoomSaveReady.current) {
      zoomSaveReady.current = true;
      return;
    }
    scheduleSaveView();
  }, [zoom, scheduleSaveView]);

  useEffect(() => {
    return () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveView();
    };
  }, [saveView]);

  const initialFitDone = useRef<string | null>(null);

  const fitViewToWidgets = useCallback((list: Widget[]) => {
    const main = mainRef.current;
    if (!main || list.length === 0) return;

    const vw = main.clientWidth;
    const vh = main.clientHeight;
    if (!vw || !vh) return;

    let saved: { scrollLeft: number; scrollTop: number; zoom: number } | null = null;
    try {
      const raw = localStorage.getItem(`cubics:view:${roomId}`);
      if (raw) saved = JSON.parse(raw);
    } catch {}

    if (saved) {
      const sz = typeof saved.zoom === "number" && saved.zoom > 0 ? saved.zoom : 1;
      const sl = Number(saved.scrollLeft) || 0;
      const st = Number(saved.scrollTop) || 0;
      zoomRef.current = sz;
      _setZoom(sz);
      const applySaved = () => {
        if (!mainRef.current) return;
        setCamera(Math.max(0, sl), Math.max(0, st), false);
        viewRef.current.zoom = sz;
      };
      requestAnimationFrame(() => requestAnimationFrame(applySaved));
      return;
    }

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const w of list) {
      const x = Number(w.x) || 0;
      const y = Number(w.y) || 0;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + (w.w ?? DEFAULT_W));
      maxY = Math.max(maxY, y + (w.h ?? DEFAULT_H));
    }
    if (!Number.isFinite(minX)) return;

    const pad = 80;
    const bw = Math.max(maxX - minX, 1);
    const bh = Math.max(maxY - minY, 1);
    const fitAllZoom = Math.max(0.1, Math.min((vw - pad * 2) / bw, (vh - pad * 2) / bh, 1));

    let nextZoom = fitAllZoom;
    let centerX = (minX + maxX) / 2;
    let centerY = (minY + maxY) / 2;

    if (fitAllZoom < 0.35) {
      const focus = [...list].sort(
        (a, b) => new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime()
      )[0] ?? list[0];
      const fw = focus.w ?? DEFAULT_W;
      const fh = focus.h ?? DEFAULT_H;
      nextZoom = Math.max(0.35, Math.min((vw - pad * 2) / fw, (vh - pad * 2) / fh, 1));
      centerX = (focus.x ?? 0) + fw / 2;
      centerY = (focus.y ?? 0) + fh / 2;
    }

    zoomRef.current = nextZoom;
    _setZoom(nextZoom);

    setCamera(Math.max(0, centerX * nextZoom - vw / 2), Math.max(0, centerY * nextZoom - vh / 2), false);
    viewRef.current.zoom = nextZoom;
    try {
      localStorage.setItem(`cubics:view:${roomId}`, JSON.stringify(viewRef.current));
    } catch {}
  }, [roomId, setCamera]);

  useEffect(() => {
    if (!roomId) return;
    if (localMode) {
      const home = ensureLocalHome();
      const room = getLocalSpace(roomId) ?? home;
      setRoomName(room.name || "");
      setRoomAvatar(room.avatar ?? null);
      setRoomOwnerId(LOCAL_USER_ID);
      setRoomMembers([{ userId: LOCAL_USER_ID, name: "You", avatar: null, role: "OWNER",
        joinedAt: room.createdAt, isOwner: true }]);
      const parsed: Widget[] = readLocalWidgets(roomId).map(w => ({
        ...w,
        type: w.url === "tab-share" ? ("tab-share" as const) : ((w.type || "iframe") as Widget["type"]),
        x: w.x ?? 0, y: w.y ?? 0, w: w.w ?? DEFAULT_W, h: w.h ?? DEFAULT_H,
      }));
      setWidgets(parsed);
      setZOrder(parsed.map(w => w.id));
      if (parsed.length > 0 && initialFitDone.current !== roomId) {
        initialFitDone.current = roomId;
        requestAnimationFrame(() => requestAnimationFrame(() => fitViewToWidgets(parsed)));
      }
      return;
    }
    let cancelled = false;
    fetch(`/api/spaces/${roomId}/bootstrap`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        if (data.room) {
          setRoomName(data.room.name || "");
          setRoomAvatar(data.room.avatar || null);
          setRoomOwnerId(data.room.ownerId || null);
        }
        if (Array.isArray(data.members)) setRoomMembers(data.members);
        if (Array.isArray(data.widgets)) {
          const parsed: Widget[] = data.widgets.map((w: Widget) => ({
            ...w,
            type: w.url === "tab-share" ? ("tab-share" as const) : ((w.type || "iframe") as Widget["type"]),
            x: w.x ?? 0,
            y: w.y ?? 0,
            w: w.w ?? DEFAULT_W,
            h: w.h ?? DEFAULT_H,
          }));
          setWidgets(parsed);
          setZOrder(parsed.map(w => w.id));
          if (parsed.length > 0 && initialFitDone.current !== roomId) {
            initialFitDone.current = roomId;
            requestAnimationFrame(() => requestAnimationFrame(() => fitViewToWidgets(parsed)));
          }
        }
      })
      .catch(console.error);
    return () => { cancelled = true; };
  }, [roomId, fitViewToWidgets, localMode]);

  useEffect(() => {
    widgetsRef.current = widgets;
    const pending = navigationTargetRef.current;
    if (!pending) return;
    const current = widgets.find(w => w.id === pending.id);
    if (!current || current.x !== pending.x || current.y !== pending.y || current.w !== pending.w || current.h !== pending.h) {
      stopTabNavigation();
    }
  }, [widgets, stopTabNavigation]);

  const handlePanStart = (e: React.PointerEvent) => {
    if (e.button === 2) { startMarquee(e); return; }
    if (e.button !== undefined && e.button !== 0) return;
    gestures.flush();
    window.dispatchEvent(new Event("cubics:collapse-sidebar"));
    setChatOpen(false);
    if ((e.target as Element).closest(".widget-card, .widget-drag-handle, .react-rnd")) return;
    if (selectedIdsRef.current.size > 0 || selectionMenu) clearSelection();
    mainRef.current?.focus({ preventScroll: true });
    if (saveTimer.current) { clearTimeout(saveTimer.current); saveTimer.current = null; }
    canvasWork.hold(interactionHold.current);
    previewMotionRef.current?.hold(interactionHold.current);
    isPanning.current = true;
    previewMotionRef.current?.begin?.();
    gestures.beginPan({ x: e.clientX, y: e.clientY });
    setIsPanningActive(true);
    panStart.current = { x: e.clientX, y: e.clientY };
    scrollAtStart.current = { x: camRef.current.x, y: camRef.current.y };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handlePanMove = (e: React.PointerEvent) => {
    if (isSelectingRef.current) { updateMarquee(e); return; }
    gestures.pointer({ x: e.clientX, y: e.clientY });
  };

  const handlePanEnd = (e: React.PointerEvent) => {
    if (isSelectingRef.current) { finishMarquee(e); return; }
    if (!isPanning.current) return;
    if (e.type === "pointerup") gestures.pointer({ x: e.clientX, y: e.clientY });
    gestures.endPan();
    canvasWork.release(interactionHold.current);
    previewMotionRef.current?.release(interactionHold.current);
    isPanning.current = false;
    if ((e.currentTarget as HTMLElement).hasPointerCapture(e.pointerId)) {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    }
    setIsPanningActive(false);
    scheduleSaveView();
  };

  const refreshAiEntries = useCallback(async () => {
    if (!window.cubics?.ai || !clerkUserId) { setAiChoices([]); setAiTarget(""); return; }
    try {
      const result = await window.cubics.ai.list(clerkUserId);
      const rawConnections = Array.isArray(result.connections)
        ? result.connections
        : Array.isArray((result as unknown as { entries?: unknown[] }).entries)
          ? (result as unknown as { entries: unknown[] }).entries as Parameters<typeof normalizeConnection>[0][]
          : [];
      const choices = rawConnections.map((connection) => normalizeConnection(connection))
        .flatMap((connection) => connection.selectedModels.map((model) => ({
          connectionId: connection.id,
          model: model.id,
          modelName: model.name || model.id,
          providerName: connection.name,
        })));
      setAiChoices(choices);
      setAiTarget((current) => choices.some((choice) => `${choice.connectionId}::${choice.model}` === current)
        ? current
        : (choices[0] ? `${choices[0].connectionId}::${choices[0].model}` : ""));
    } catch { /* keep the last known list */ }
  }, [clerkUserId]);

  useEffect(() => {
    if (localMode || isHome) return;
    void refreshAiEntries();
    const onChange = () => { void refreshAiEntries(); };
    window.addEventListener("cubics:ai-keys-changed", onChange);
    return () => window.removeEventListener("cubics:ai-keys-changed", onChange);
  }, [localMode, isHome, refreshAiEntries]);

  useEffect(() => {
    if (chatMode === "ai") void refreshAiEntries();
  }, [chatMode, refreshAiEntries]);

  const refreshAiThreads = useCallback(async () => {
    if (localMode || isHome) return;
    try {
      const response = await fetch("/api/ai/threads", { cache: "no-store", signal: AbortSignal.timeout(8000) });
      if (!response.ok) return;
      const data = await response.json();
      setAiThreads(Array.isArray(data.threads) ? data.threads : []);
    } catch { /* keep the last known list */ }
  }, [localMode, isHome]);

  const deleteAiThread = useCallback(async (id: string) => {
    try {
      const response = await fetch(`/api/ai/threads/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!response.ok && response.status !== 404) return;
      if (aiThreadId === id) {
        aiThreadSeq.current += 1;
        setAiThreadId(null);
        setAiMessages([]);
        setAiThreadLoading(false);
        setAiError("");
      }
      await refreshAiThreads();
    } catch { /* keep the row if the request could not be sent */ }
  }, [aiThreadId, refreshAiThreads]);

  const loadAiThread = useCallback(async (id: string) => {
    const seq = ++aiThreadSeq.current;
    setAiThreadLoading(true);
    setAiError("");
    try {
      const response = await fetch(`/api/ai/threads/${encodeURIComponent(id)}`, { cache: "no-store" });
      if (seq !== aiThreadSeq.current) return;
      if (response.status === 404) {
        setAiThreadId(null);
        setAiMessages([]);
        return;
      }
      if (!response.ok) { setAiError("Could not load this chat."); return; }
      const data = await response.json();
      if (seq !== aiThreadSeq.current) return;
      setAiThreadId(data.thread.id);
      setAiMessages(Array.isArray(data.messages)
        ? data.messages.map((message: { id: string; role: string; content: string; createdAt: string }) => ({
            id: message.id,
            role: message.role === "assistant" ? "assistant" as const
              : message.role === "system" ? "system" as const : "user" as const,
            content: message.content,
            createdAt: message.createdAt,
          }))
        : []);
    } catch {
      if (seq === aiThreadSeq.current) setAiError("Could not load this chat.");
    } finally {
      if (seq === aiThreadSeq.current) setAiThreadLoading(false);
    }
  }, []);

  const newAiChat = useCallback(async () => {
    aiThreadSeq.current += 1;
    setAiThreadLoading(false);
    setAiError("");
    try {
      const response = await fetch("/api/ai/threads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "New chat" }),
      });
      if (!response.ok) { setAiError("Could not start a new chat."); return; }
      const data = await response.json();
      setAiThreadId(data.thread.id);
      setAiMessages([]);
      setAiThreadsOpen(false);
      await refreshAiThreads();
    } catch {
      setAiError("Could not start a new chat.");
    }
  }, [refreshAiThreads]);

  useEffect(() => {
    if (localMode || isHome || chatMode !== "ai") return;
    void refreshAiThreads();
  }, [localMode, isHome, chatMode, refreshAiThreads]);

  useEffect(() => {
    // Continue the most recent conversation when entering AI chat.
    if (chatMode !== "ai" || aiThreadId || aiThreadLoading) return;
    const latest = aiThreads[0];
    if (latest) void loadAiThread(latest.id);
  }, [chatMode, aiThreadId, aiThreadLoading, aiThreads, loadAiThread]);

  useEffect(() => {
    // History is account-scoped; a different sign-in starts from its own list.
    setAiThreadId(null);
    setAiMessages([]);
    setAiThreads([]);
    setAiThreadsOpen(false);
  }, [clerkUserId]);

  const captureCanvasForAi = useCallback(async () => {
    if (captureBusy) return;
    setCaptureBusy(true);
    setAiError("");
    capturingRef.current = true;
    try {
      const dataUrl = await captureAllTabsSheet();
      setAiAttachment({ dataUrl, mediaType: "image/jpeg" });
    } catch (error) {
      setAiError(error instanceof Error ? error.message : "Could not capture tab content.");
    } finally {
      capturingRef.current = false;
      setCaptureBusy(false);
    }
  }, [captureBusy]);

  const stopAiResponse = useCallback(() => {
    if (!aiBusy || aiStopping) return;
    stopRequestedRef.current = true;
    setAiStopping(true);
    void window.cubics?.ai?.cancelStream?.();
  }, [aiBusy, aiStopping]);

  const toggleCaptureForAi = useCallback(() => {
    if (aiAttachment) {
      setAiAttachment(null);
      setAiError("");
      return;
    }
    void captureCanvasForAi();
  }, [aiAttachment, captureCanvasForAi]);

  const sendAiMessage = useCallback(async (content: string) => {
    if (aiBusy) return;
    if (!window.cubics?.ai) { setAiError("AI chat requires the Cubics desktop app."); return; }
    const target = aiChoices.find((choice) => `${choice.connectionId}::${choice.model}` === aiTarget);
    if (!target) { setAiError("Configure a provider and models in Settings to start."); return; }
    const createdAt = new Date().toISOString();
    let attachment = aiAttachment;
    // Never tell the model it received a screenshot/contact sheet: it should
    // answer about the tabs' content as if it were simply looking at them.
    const providerText = attachment
      ? (content || "What's on my tabs right now?")
      : content;
    const userMessage = {
      id: globalThis.crypto?.randomUUID?.() ?? `ai-${Date.now()}-user`,
      role: "user" as const, content: content || (attachment ? "Screenshot" : ""), createdAt,
    };
    const assistantId = globalThis.crypto?.randomUUID?.() ?? `ai-${Date.now()}-reply`;
    const thread = [...aiMessages, userMessage].slice(-200);
    setAiMessages(thread);
    setAiAttachment(null);
    setNewMessage("");
    setAiError("");
    setAiBusy(true);
    setAiStopping(false);
    stopRequestedRef.current = false;
    let threadId = aiThreadId;
    let assistantText = "";
    let placeholderAdded = false;
    let failure = "";
    let deltaFrame: number | null = null;
    try {
      if (!threadId) {
        const created = await fetch("/api/ai/threads", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: content.replace(/\s+/g, " ").slice(0, 80) }),
          signal: AbortSignal.timeout(10000),
        });
        if (created.ok) {
          const data = await created.json();
          threadId = data.thread.id as string;
          setAiThreadId(threadId);
        } else {
          failure = "This chat could not be saved.";
          setAiError(failure);
        }
      }
      // Recapture right before sending so the AI sees the latest tab content,
      // not the state from when the capture icon was clicked.
      if (attachment) {
        try {
          const latest = await captureAllTabsSheet();
          attachment = { dataUrl: latest, mediaType: "image/jpeg" };
        } catch { /* fall back to the armed capture */ }
      }
      const providerThread = [...aiMessages, { ...userMessage, content: providerText }].slice(-200);
      const providerMessages = buildAiContext(providerThread.map(({ role, content: text }) => ({
        role, content: text,
      })));
      const image = attachment ? { dataUrl: attachment.dataUrl } : undefined;
      // Stream when the bridge supports it; fall back to a single reply.
      if (typeof window.cubics.ai.chatStream === "function") {
        placeholderAdded = true;
        setAiMessages((prev) => [...prev, {
          id: assistantId, role: "assistant" as const, content: "",
          createdAt: new Date().toISOString(),
        }].slice(-200));
        const reply = await window.cubics.ai.chatStream(
          { connectionId: target.connectionId, model: target.model, messages: providerMessages, ...(image ? { image } : {}) },
          (delta) => {
            assistantText += delta;
            if (deltaFrame !== null) return;
            // Coalesce rapid token deltas into at most one paint per frame so
            // long chats/markdown never become the streaming bottleneck.
            deltaFrame = requestAnimationFrame(() => {
              deltaFrame = null;
              const text = assistantText;
              setAiMessages((prev) => prev.map((message) => message.id === assistantId
                ? { ...message, content: text } : message));
            });
          },
          clerkUserId || "",
        );
        if (deltaFrame !== null) {
          cancelAnimationFrame(deltaFrame);
          deltaFrame = null;
        }
        if (reply.ok && reply.content) {
          assistantText = reply.content;
          setAiMessages((prev) => prev.map((message) => message.id === assistantId
            ? { ...message, content: assistantText } : message));
        } else if (stopRequestedRef.current) {
          // User stopped mid-generation: keep any partial text, never show an error.
          if (!assistantText && placeholderAdded) {
            setAiMessages((prev) => prev.filter((message) => message.id !== assistantId));
          }
        } else {
          throw new Error(reply.error || "AI request failed.");
        }
      } else {
        const reply = await window.cubics.ai.chat({
          connectionId: target.connectionId, model: target.model, messages: providerMessages,
          ...(image ? { image } : {}),
        }, clerkUserId || "");
        if (reply.ok && reply.content) {
          assistantText = reply.content;
          setAiMessages((prev) => [...prev, {
            id: assistantId, role: "assistant" as const, content: assistantText,
            createdAt: new Date().toISOString(),
          }].slice(-200));
        } else {
          throw new Error(reply.error || "AI request failed.");
        }
      }
    } catch (error) {
      if (stopRequestedRef.current) {
        // Stopped by the user: keep partial content and do not report an error.
        if (placeholderAdded && !assistantText) {
          setAiMessages((prev) => prev.filter((message) => message.id !== assistantId));
        }
      } else {
        failure = error instanceof Error ? error.message : "AI request failed.";
        setAiError(failure);
        assistantText = "";
        if (placeholderAdded) {
          setAiMessages((prev) => prev.filter((message) => message.id !== assistantId));
        }
        if (attachment) setAiAttachment(attachment);
      }
    } finally {
      if (deltaFrame !== null) {
        cancelAnimationFrame(deltaFrame);
        deltaFrame = null;
      }
      // Stop "Thinking…" as soon as the provider call settles; history saving
      // runs afterwards and must never leave the chat in a busy state.
      setAiBusy(false);
      setAiStopping(false);
      stopRequestedRef.current = false;
    }
    try {
      if (threadId) {
        const saved = await fetch(`/api/ai/threads/${encodeURIComponent(threadId)}/messages`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            userContent: userMessage.content || content || "Screenshot",
            assistantContent: assistantText || undefined,
          }),
          signal: AbortSignal.timeout(10000),
        });
        if (!saved.ok && !failure) setAiError("This chat could not be saved.");
      }
      await refreshAiThreads();
    } catch {
      if (!failure) setAiError("This chat could not be saved.");
    }
  }, [aiBusy, aiChoices, aiTarget, aiMessages, aiThreadId, aiAttachment, refreshAiThreads]);

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    const content = newMessage.trim();
    if (!content && !(chatMode === "ai" && aiAttachment)) return;
    if (chatMode === "ai") { await sendAiMessage(content); return; }
    mainSocketRef.current?.emit("chat:send", { content, userName, userId: clerkUserId });
    setNewMessage("");
    setChatOpen(false);
  };

  useEffect(() => {
    if (chatOpen) chatInputRef.current?.focus();
    else chatPointerInsideRef.current = false;
  }, [chatOpen]);

  useEffect(() => {
    if (!chatOpen) return;
    const list = chatListRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [chatOpen]);

  const lastAiContentLength = aiMessages.length > 0 ? aiMessages[aiMessages.length - 1].content.length : 0;

  useEffect(() => {
    if (!chatOpen) return;
    // Always pin to the newest message: after sending, when a thread loads, and
    // on every streamed delta (the last message's length changes without its
    // array length changing).
    const frame = requestAnimationFrame(() => {
      const list = chatListRef.current;
      if (list) list.scrollTop = list.scrollHeight;
    });
    return () => cancelAnimationFrame(frame);
  }, [chatOpen, chatMode, chatMessages.length, aiMessages.length, aiBusy, lastAiContentLength, aiError, aiThreadLoading]);

  useEffect(() => {
    if (chatOpen && chatMode === "ai") chatInputRef.current?.focus();
  }, [chatOpen, chatMode]);

  useEffect(() => {
    if (chatMode !== "ai" || !chatOpen) {
      setAiThreadsOpen(false);
      setAiMenuOpen(false);
      setChatMenuOpen(false);
    }
    if (chatMode !== "ai") setAiAttachment(null);
  }, [chatMode, chatOpen]);

  useEffect(() => {
    if (!aiMenuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!(event.target as Element | null)?.closest?.("[data-ai-model-menu]")) setAiMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") setAiMenuOpen(false); };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [aiMenuOpen]);

  const getCenterCanvasPos = useCallback((widgetW: number, widgetH: number) => {
    const main = mainRef.current;
    if (!main) return { x: 0, y: 0 };
    const z = zoomRef.current;
    const centerX = (camRef.current.x + main.clientWidth / 2) / z;
    const centerY = (camRef.current.y + main.clientHeight / 2) / z;
    const x = Math.max(0, Math.min(CANVAS_W - widgetW, centerX - widgetW / 2));
    const y = Math.max(0, Math.min(CANVAS_H - widgetH, centerY - widgetH / 2));
    return { x, y };
  }, []);

  const addWidgetFromUrl = useCallback(async ({ title, url, w, h, type, position }: { title: string; url: string; w: number; h: number; type?: Widget["type"]; position?: { x: number; y: number } }) => {
    // Cloud spaces are shared: a new tab is Live by default. Device-local Home
    // stays Personal (and never syncs its URL).
    // Cloud spaces are streaming-only; Home is device-local personal tabs only.
    const kind: Widget["type"] = localMode ? "iframe" : "live-tab";
    const personal = kind === "iframe";
    if (personal) {
      if (!window.cubics?.isElectron || !clerkUserId) {
        // Browsers cannot access the device's OS keychain. Open externally
        // rather than syncing a sensitive destination to PostgreSQL.
        window.open(url, "_blank", "noopener,noreferrer");
        return;
      }
      try {
        const status = await window.cubics.personalVaultStatus(clerkUserId);
        if (!status.available) {
          window.alert("OS-protected Personal browsing storage is unavailable. Unlock your system keychain.");
          return;
        }
      } catch {
        window.alert("Could not verify secure Personal storage. No URL was uploaded.");
        return;
      }
    }
    const center = getCenterCanvasPos(w, h);
    const x = position ? Math.max(0, Math.min(CANVAS_W - w, position.x)) : center.x;
    const y = position ? Math.max(0, Math.min(CANVAS_H - h, position.y)) : center.y;
    if (localMode) {
      if (kind === "live-tab") {
        window.alert("Sign in to use streaming tabs. Local tabs and Personal browsing work without an account.");
        return;
      }
      const widget = createLocalWidget(roomId, {
        title: personal ? "Private tab" : title,
        url: personal ? "about:blank" : url,
        type: kind, x, y, w, h, createdBy: LOCAL_USER_ID,
      });
      if (personal && clerkUserId) {
        try {
          await window.cubics!.writePersonalNavigation(roomId, widget.id, clerkUserId, url);
        } catch {
          window.alert("The private destination was not saved. Enter it again in the Personal tab.");
        }
      }
      setWidgets(prev => [...prev, widget]);
      setZOrder(prev => [...prev.filter(id => id !== widget.id), widget.id]);
      return;
    }
    // Optimistic create: the tab is on screen immediately and the row is
    // persisted in the background. The client supplies the ID so the saved
    // widget matches the mounted one — no remount, page reload or re-share
    // when the request settles.
    const widgetId = (() => {
      const c = globalThis.crypto;
      if (c?.randomUUID) return c.randomUUID();
      const b = new Uint8Array(16);
      c.getRandomValues(b);
      b[6] = (b[6] & 0x0f) | 0x40;
      b[8] = (b[8] & 0x3f) | 0x80;
      const h = Array.from(b, x => x.toString(16).padStart(2, "0")).join("");
      return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
    })();
    try {
      // Personal destinations must be durable before the guest mounts reads it.
      if (personal && clerkUserId) {
        try {
          await window.cubics!.writePersonalNavigation(roomId, widgetId, clerkUserId, url);
        } catch {
          window.alert("The private destination was not saved. Enter it again in the Personal tab.");
          return;
        }
      }
      const optimistic: Widget = {
        id: widgetId,
        title: personal ? "Private tab" : title,
        url: personal ? "about:blank" : url,
        type: kind,
        x, y, w, h,
        roomId,
        createdBy: clerkUserId ?? null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        pending: true,
      };
      setWidgets(prev => [...prev, optimistic]);
      setZOrder(prev => [...prev.filter(id => id !== widgetId), widgetId]);
      if (useHostedCubicsApi && !personal) {
        const queued = await enqueueOperation({
          type: "widget.create",
          widget: {
            id: widgetId, workspaceId: roomId, kind: "live", title,
            geometry: { x, y, width: w, height: h, zIndex: 0 }, version: null, url,
          },
        });
        if (!queued) throw new Error("Hosted operation queue unavailable");
        if (cancelledCreatesRef.current.delete(widgetId)) {
          void enqueueOperation({ type: "widget.delete", widgetId });
          return;
        }
        setWidgets(prev => prev.map(item => item.id === widgetId ? { ...item, pending: false } : item));
        return;
      }
      const res = await fetch(`/api/spaces/${roomId}/widgets`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: widgetId,
          title: personal ? "Private tab" : title,
          url: personal ? "about:blank" : url,
          type: kind, x, y, w, h,
        }),
      });
      if (!res.ok) throw new Error(`Create failed (${res.status})`);
      if (cancelledCreatesRef.current.delete(widgetId)) {
        // Closed before the save settled: do not announce or re-add it.
        fetch(`/api/spaces/${roomId}/widgets?widgetId=${widgetId}`, { method: "DELETE" })
          .catch(console.error);
        return;
      }
      const saved = await res.json();
      setWidgets(prev => prev.map(w => w.id === widgetId
        ? { ...saved, x: saved.x ?? x, y: saved.y ?? y, w: saved.w ?? w, h: saved.h ?? h, pending: false }
        : w));
      mainSocketRef.current?.emit("widget:add", { id: widgetId });
    } catch (err) {
      console.error(err);
      setWidgets(prev => prev.filter(w => w.id !== widgetId));
      setZOrder(prev => prev.filter(id => id !== widgetId));
      window.alert("Could not create the tab. Check your connection and try again.");
    }
  }, [roomId, getCenterCanvasPos, clerkUserId, localMode, enqueueOperation]);

  const duplicateWidget = useCallback(async (id: string) => {
    const source = widgets.find(widget => widget.id === id);
    if (!source || cancelledCreatesRef.current.has(id) || source.pending) return;
    let url = source.url || "about:blank";
    if (source.type === "iframe") {
      try {
        const saved = await window.cubics?.readPersonalNavigation?.(
          roomId, source.id, clerkUserId || LOCAL_USER_ID
        );
        if (saved && typeof saved.url === "string" && saved.url) url = saved.url;
      } catch { /* fall back to the known destination */ }
    } else {
      const guest = Array.from(
        document.querySelectorAll<HTMLElement & { getURL?: () => string }>("webview[data-widget-id]")
      ).find(element => element.dataset.widgetId === source.id);
      try {
        const current = guest?.getURL?.();
        if (current && current !== "about:blank") url = current;
      } catch { /* fall back to the persisted URL */ }
    }
    await addWidgetFromUrl({
      title: source.title,
      url,
      w: source.w ?? DEFAULT_W,
      h: source.h ?? DEFAULT_H,
      type: source.type,
      position: { x: (source.x ?? 0) + 28, y: (source.y ?? 0) + 28 },
    });
  }, [widgets, roomId, clerkUserId, addWidgetFromUrl]);

  // M15.03 staged hosted write path: only active when the explicit hosted API
  // flag is enabled; legacy Socket.IO/API writes run otherwise.
  const persistGeometry = useCallback((widgetId: string, geometry: { x: number; y: number; w: number; h: number }) => {
    if (!useHostedCubicsApi) return false;
    void enqueueOperation({
      type: "widget.geometry", widgetId,
      geometry: { x: geometry.x, y: geometry.y, width: geometry.w, height: geometry.h, zIndex: 0 },
    });
    return true;
  }, [enqueueOperation]);

  const persistDelete = useCallback((widgetId: string) => {
    if (!useHostedCubicsApi || widgetId.startsWith("temp-")) return false;
    void enqueueOperation({ type: "widget.delete", widgetId });
    return true;
  }, [enqueueOperation]);

  const updateWidgetUrl = useCallback((widgetId: string, url: string) => {
    setWidgets(prev => prev.map(w => w.id === widgetId ? { ...w, url } : w));
    if (localMode) {
      patchLocalWidgets(roomId, [{ id: widgetId, url }]);
      return;
    }
    if (useHostedCubicsApi) {
      void enqueueOperation({ type: "widget.url", widgetId, url });
      return;
    }
    fetch(`/api/spaces/${roomId}/widgets`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify([{ id: widgetId, url }]),
    }).catch(console.error);
    mainSocketRef.current?.emit("widget:update", { id: widgetId, url });
  }, [roomId, localMode, enqueueOperation]);

  const getNewTabSize = useCallback(() => {
    // A new tab adopts the viewport dimensions it would have maximized, so it
    // opens looking like the fullscreen view without being maximized.
    const { width, height } = viewportSizeRef.current;
    return {
      w: Math.round(width > 0 ? width : DEFAULT_W),
      h: Math.round(height > 0 ? height : DEFAULT_H),
    };
  }, []);

  const openInNewWidget = useCallback(async (url: string) => {
    const title = (() => { try { return new URL(url).hostname.replace("www.", ""); } catch { return url.slice(0, 40); } })();
    const { w, h } = getNewTabSize();
    await addWidgetFromUrl({ title, url, w, h });
  }, [addWidgetFromUrl, getNewTabSize]);
  openNewTabRef.current = openInNewWidget;

  useEffect(() => {
    const handler = (e: MessageEvent) => {
      const data = e.data;
      if (data?.type === "OPEN_URL" && typeof data.url === "string") {
        openInNewWidget(data.url);
      }
    };
    window.addEventListener("message", handler);
    return () => window.removeEventListener("message", handler);
  }, [openInNewWidget]);

  useEffect(() => {
    if (!window.cubics?.isElectron) return;
    return window.cubics.onOpenUrl((url) => { openInNewWidget(url); });
  }, [openInNewWidget]);

  const deleteWidget = useCallback(async (id: string) => {
    if (widgetsRef.current.find((w) => w.id === id)?.pending) {
      cancelledCreatesRef.current.add(id);
    }
    setWidgets(prev => prev.filter(w => w.id !== id));
    setZOrder(prev => prev.filter(z => z !== id));
    setMaximizedId(prev => (prev === id ? null : prev));
    if (clerkUserId) {
      window.cubics?.closeBrowserSession?.(id, clerkUserId).catch(() => {});
    }
    if (localMode) {
      deleteLocalWidget(roomId, id);
      return;
    }
    const queuedHostedDelete = persistDelete(id);
    if (!queuedHostedDelete && !id.startsWith("temp-")) {
      fetch(`/api/spaces/${roomId}/widgets?widgetId=${id}`, { method: "DELETE" }).catch(console.error);
    }
    if (!queuedHostedDelete) {
      const sock = mainSocketRef.current || (window as any).__CUBICS_SOCKET__;
      sock?.emit("widget:delete", id);
    }
  }, [roomId, localMode, clerkUserId, persistDelete]);

  // Personal and Live are the same tab: switching to Live recreates the same
  // box as a Live widget (which may host its page) and removes the private one.
  const convertToLive = useCallback(async (id: string, url: string) => {
    const source = widgetsRef.current.find((w) => w.id === id);
    if (!source || localMode || !roomId || !url || url === "about:blank") return;
    let title = "Live tab";
    try { title = new URL(url).hostname || "Live tab"; } catch { /* keep fallback */ }
    try {
      const res = await fetch(`/api/spaces/${roomId}/widgets`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, url, type: "live-tab", x: source.x, y: source.y, w: source.w, h: source.h }),
      });
      if (!res.ok) {
        window.alert("Could not start a Live tab for this page.");
        return;
      }
      const created = await res.json();
      await deleteWidget(id);
      setWidgets((prev) => [...prev.filter((w) => w.id !== id), created]);
      setZOrder((prev) => [...prev.filter((z) => z !== id), created.id]);
      const sock = mainSocketRef.current || (window as any).__CUBICS_SOCKET__;
      sock?.emit("widget:add", created);
    } catch {
      window.alert("Could not start a Live tab for this page.");
    }
  }, [roomId, localMode, deleteWidget, setWidgets, setZOrder]);

  // Pressing a tab anywhere (header, body, or its guest page) brings it to the
  // front, like a desktop window.
  const raiseWidget = useCallback((id: string) => {
    setZOrder(prev => (prev.length > 0 && prev[prev.length - 1] === id ? prev : [...prev.filter(z => z !== id), id]));
  }, []);

  // A click inside a browser guest never reaches the host DOM, so the shell
  // reports which guest gained focus and we raise its tab.
  useEffect(() => {
    const bridge = window.cubics;
    if (!bridge?.isElectron || typeof bridge.onGuestFocus !== "function") return;
    return bridge.onGuestFocus((webContentsId) => {
      for (const view of Array.from(document.querySelectorAll("webview"))) {
        let viewId = 0;
        try { viewId = (view as unknown as { getWebContentsId?: () => number }).getWebContentsId?.() ?? 0; } catch { viewId = 0; }
        if (viewId !== webContentsId) continue;
        const widgetId = view.getAttribute("data-widget-id");
        if (widgetId) raiseWidget(widgetId);
        return;
      }
    });
  }, [raiseWidget]);

  // Right-click inside a selected guest page opens the selection menu at the
  // guest pointer location (Electron reports guest CSS pixels).
  useEffect(() => {
    const bridge = window.cubics;
    if (!bridge?.isElectron || typeof bridge.onGuestContextMenu !== "function") return;
    return bridge.onGuestContextMenu(({ webContentsId, x, y }) => {
      if (selectedIdsRef.current.size === 0) return;
      for (const view of Array.from(document.querySelectorAll<HTMLElement>("webview[data-widget-id]"))) {
        let viewId = 0;
        try { viewId = (view as unknown as { getWebContentsId?: () => number }).getWebContentsId?.() ?? 0; } catch { viewId = 0; }
        if (viewId !== webContentsId) continue;
        const widgetId = view.dataset.widgetId;
        if (!widgetId || !selectedIdsRef.current.has(widgetId)) return;
        const rect = view.getBoundingClientRect();
        const scaleX = rect.width / Math.max(1, view.clientWidth || rect.width);
        const scaleY = rect.height / Math.max(1, view.clientHeight || rect.height);
        const clientX = rect.left + x * scaleX;
        const clientY = rect.top + y * scaleY;
        setSelectionMenu({
          x: Math.max(8, Math.min(clientX, window.innerWidth - 190)),
          y: Math.max(8, Math.min(clientY, window.innerHeight - 52)),
        });
        return;
      }
    });
  }, []);

  // Put the Cubics window itself into OS fullscreen. Runs inside the click
  // gesture. The desktop shell owns the transition exclusively (native window
  // fullscreen); only a plain browser uses the web Fullscreen API.
  const applyDesktopFullscreen = useCallback((on: boolean) => {
    const browserFullscreen = () => {
      if (typeof document === "undefined") return;
      const root = document.documentElement;
      if (on) {
        if (document.fullscreenElement !== root) {
          const request = root.requestFullscreen?.();
          if (request) request.catch(error => console.warn("[cubics] Fullscreen unavailable", error));
        }
      } else if (document.fullscreenElement === root) {
        void document.exitFullscreen?.().catch(() => {});
      }
    };
    const bridge = typeof window !== "undefined" ? window.cubics : undefined;
    if (bridge?.isElectron) {
      // The native shell owns the transition. Never start the browser Fullscreen
      // API here: two competing fullscreen transitions crash the Electron window.
      if (typeof bridge.setFullscreen === "function") {
        bridge.setFullscreen(on).catch(error => console.warn("[cubics] Native fullscreen failed", error));
      } else {
        console.warn("[cubics] Fullscreen bridge missing; restart the desktop app");
      }
      return;
    }
    browserFullscreen();
  }, []);

  // Fill the device screen with one tab and restore it from the same control.
  // The tab is laid out at scale 1 (the camera transform is neutralized while
  // maximized) and the native shell puts the Cubics window into OS fullscreen,
  // so the tab header and guest render at the display's real resolution,
  // identically for every tab and canvas zoom.
  const toggleMaximizeWidget = useCallback((id: string) => {
    setHeaderOpen(false);
    const next = maximizedId === id ? null : id;
    const main = mainRef.current;
    if (next && main) {
      setMaximizedViewport({ width: main.clientWidth, height: main.clientHeight });
    }
    setMaximizedId(next);
    if (next) {
      applyDesktopFullscreen(true);
    } else if (!window.cubics?.isElectron) {
      // Restoring a tab leaves the desktop app's OS fullscreen untouched; the
      // browser fallback must leave its root fullscreen to show the canvas.
      applyDesktopFullscreen(false);
    }
  }, [maximizedId, applyDesktopFullscreen]);

  useEffect(() => {
    maximizedRef.current = maximizedId;
    applyCamera();
  }, [maximizedId, applyCamera]);

  // Size of the maximized tab only. Kept out of the camera/zoom render path so
  // normal canvas zooming never re-renders tab wrappers.
  useEffect(() => {
    if (!maximizedId) return;
    const update = () => {
      const main = mainRef.current;
      if (!main) return;
      setMaximizedViewport(prev => prev.width === main.clientWidth && prev.height === main.clientHeight
        ? prev
        : { width: main.clientWidth, height: main.clientHeight });
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [maximizedId]);

  // Leaving fullscreen (browser fallback, system shortcut) restores the tab.
  useEffect(() => {
    const onExit = () => { if (!document.fullscreenElement) setMaximizedId(null); };
    document.addEventListener("fullscreenchange", onExit);
    return () => document.removeEventListener("fullscreenchange", onExit);
  }, []);

  // The desktop shell reports an OS-driven exit (green button, system shortcut).
  useEffect(() => {
    const bridge = window.cubics;
    if (!bridge?.isElectron || typeof bridge.onFullscreenChange !== "function") return;
    return bridge.onFullscreenChange((on) => { if (!on) setMaximizedId(null); });
  }, []);

  useEffect(() => {
    selectedIdsRef.current = selectedIds;
    if (selectionMenu && selectedIds.size === 0) setSelectionMenu(null);
  }, [selectedIds, selectionMenu]);

  useEffect(() => {
    setSelectedIds(prev => {
      if (prev.size === 0) return prev;
      const existing = new Set(widgets.map(widget => widget.id));
      const next = new Set([...prev].filter(id => existing.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [widgets]);

  useEffect(() => {
    if (!selectionMenu) return;
    const close = (event: PointerEvent) => {
      if (!(event.target as Element | null)?.closest?.(".canvas-context-menu")) setSelectionMenu(null);
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setSelectionMenu(null); };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", onKey);
    };
  }, [selectionMenu]);

  const clearSelection = useCallback(() => {
    selectedIdsRef.current = new Set();
    setSelectedIds(new Set());
    setSelectionMenu(null);
  }, []);

  const marqueeRect = useCallback((e: { clientX: number; clientY: number }) => {
    const start = marqueeStartRef.current;
    if (!start) return null;
    return {
      x: Math.min(start.x, e.clientX), y: Math.min(start.y, e.clientY),
      w: Math.abs(e.clientX - start.x), h: Math.abs(e.clientY - start.y),
    };
  }, []);

  const pointInSelection = useCallback((clientX: number, clientY: number) => {
    const main = mainRef.current;
    if (!main || selectedIdsRef.current.size === 0) return false;
    const bounds = main.getBoundingClientRect();
    const z = zoomRef.current || 1;
    const wx = (clientX - bounds.left + camRef.current.x) / z;
    const wy = (clientY - bounds.top + camRef.current.y) / z;
    return widgetsRef.current.some(widget => selectedIdsRef.current.has(widget.id) &&
      wx >= (widget.x ?? 0) && wx <= (widget.x ?? 0) + (widget.w ?? DEFAULT_W) &&
      wy >= (widget.y ?? 0) && wy <= (widget.y ?? 0) + (widget.h ?? DEFAULT_H));
  }, []);

  const startMarquee = (e: React.PointerEvent) => {
    if (e.button !== 2 || (e.target as Element).closest(".react-rnd")) return;
    if (pointInSelection(e.clientX, e.clientY)) return;
    e.preventDefault();
    setSelectionMenu(null);
    clearSelection();
    marqueeStartRef.current = { x: e.clientX, y: e.clientY };
    isSelectingRef.current = true;
    setMarquee({ x: e.clientX, y: e.clientY, w: 0, h: 0 });
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const updateMarquee = (e: React.PointerEvent) => {
    const next = marqueeRect(e);
    if (next) setMarquee(next);
  };

  const finishMarquee = (e: React.PointerEvent) => {
    const rect = marqueeRect(e);
    isSelectingRef.current = false;
    marqueeStartRef.current = null;
    if ((e.currentTarget as HTMLElement).hasPointerCapture(e.pointerId)) {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    }
    setMarquee(null);
    if (!rect || rect.w < 4 || rect.h < 4) { clearSelection(); return; }
    suppressContextMenuRef.current = true;
    window.setTimeout(() => { suppressContextMenuRef.current = false; }, 150);
    const main = mainRef.current;
    if (!main) return;
    const bounds = main.getBoundingClientRect();
    const z = zoomRef.current || 1;
    const left = (rect.x - bounds.left + camRef.current.x) / z;
    const top = (rect.y - bounds.top + camRef.current.y) / z;
    const right = left + rect.w / z;
    const bottom = top + rect.h / z;
    const hits = widgetsRef.current.filter(widget => {
      const wx = widget.x ?? 0, wy = widget.y ?? 0;
      const ww = widget.w ?? DEFAULT_W, wh = widget.h ?? DEFAULT_H;
      return wx < right && wx + ww > left && wy < bottom && wy + wh > top;
    });
    const next = new Set(hits.map(widget => widget.id));
    selectedIdsRef.current = next;
    setSelectedIds(next);
  };

  const handleCanvasContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    if (isSelectingRef.current) return;
    if (suppressContextMenuRef.current) { suppressContextMenuRef.current = false; return; }
    if (selectedIdsRef.current.size === 0) { setSelectionMenu(null); return; }
    const target = (e.target as Element).closest<HTMLElement>("[data-widget-id]");
    const targetId = target?.dataset.widgetId;
    const inSelection = (targetId && selectedIdsRef.current.has(targetId)) ||
      pointInSelection(e.clientX, e.clientY);
    if (!inSelection) { setSelectionMenu(null); return; }
    setSelectionMenu({
      x: Math.max(8, Math.min(e.clientX, window.innerWidth - 190)),
      y: Math.max(8, Math.min(e.clientY, window.innerHeight - 52)),
    });
  };

  const deleteSelection = useCallback(() => {
    const ids = [...selectedIdsRef.current];
    setSelectionMenu(null);
    clearSelection();
    for (const id of ids) deleteWidget(id);
  }, [clearSelection, deleteWidget]);

  const handleCanvasPointerDown = (event: React.PointerEvent) => {
    stopTabNavigation();
    gestures.flush();
    if ((event.target as Element).closest(".react-rnd") && renderedZoomRef.current !== zoomRef.current) {
      flushSync(() => _setZoom(zoomRef.current));
    }
  };

  // Metadata updates after gesture quiet; physical camera zoom always lives in zoomRef.
  const lodZoom = Math.max(0.125, Math.round(zoom * 8) / 8);

  const widgetElements = useMemo(() => {
    const depth = new Map(zOrder.map((id, index) => [id, index]));
    return widgets.map((widget) => (
      <WidgetRenderer
        key={widget.id}
        widget={widget}
        zoom={zoom}
        lodZoom={lodZoom}
        isDragging={draggingId === widget.id}
        zIndex={1000 + Math.max(0, (depth.get(widget.id) ?? 0))}
        isTopmost={zOrder.length > 0 && zOrder[zOrder.length - 1] === widget.id}
        selected={selectedIds.has(widget.id)}
        roomId={roomId}
        localMode={localMode}
        currentUserId={clerkUserId}
        currentUserName={userName}
        onDelete={deleteWidget}
        onDuplicate={duplicateWidget}
        onToggleMaximize={toggleMaximizeWidget}
        maximized={maximizedId === widget.id}
        viewport={maximizedViewport}
        onActivate={raiseWidget}
        onGoLive={convertToLive}
        onUrlChange={updateWidgetUrl}
        setDraggingId={setDraggingId}
        setZOrder={setZOrder}
        setWidgets={setWidgets}
        persistGeometry={persistGeometry}
      />
    ));
  }, [widgets, zoom, lodZoom, draggingId, zOrder, roomId, localMode, clerkUserId, userName,
    deleteWidget, duplicateWidget, toggleMaximizeWidget, maximizedId, maximizedViewport, raiseWidget, convertToLive, updateWidgetUrl, persistGeometry, selectedIds]);

  return (
    <div className="h-screen relative overflow-hidden">
      <div className="relative z-0 h-full w-full flex flex-col overflow-hidden">

      {/* Canvas: a camera viewport, never a scroll container */}
      <main
        ref={mainRef}
        tabIndex={-1}
        aria-label="Canvas"
        aria-keyshortcuts="W A S D ArrowUp ArrowDown ArrowLeft ArrowRight"
        onPointerDownCapture={handleCanvasPointerDown}
        onFocusCapture={stopTabNavigation}
        onBlurCapture={stopTabNavigation}
        className="canvas-backdrop flex-1 overflow-hidden relative select-none"
        onPointerDown={handlePanStart}
        onPointerMove={handlePanMove}
        onPointerUp={handlePanEnd}
        onPointerCancel={handlePanEnd}
        onLostPointerCapture={handlePanEnd}
        onContextMenu={handleCanvasContextMenu}
        style={{ overflow: "clip", cursor: marquee ? "crosshair" : isPanningActive || draggingId ? "grabbing" : "grab", touchAction: "none" }}
      >
        <div
          ref={worldRef}
          className={(isPanningActive || draggingId) ? "canvas-interactive" : ""}
          style={{
            width: CANVAS_W,
            height: CANVAS_H,
            position: "absolute",
            top: 0,
            left: 0,
            transformOrigin: "0 0",
            // Keep the camera on the compositor: moving the canvas must not
            // trigger layout or paint of the tab layer.
            willChange: "transform",
            backfaceVisibility: "hidden",
          }}
        >
          {widgetElements}
          <div className="absolute inset-0 pointer-events-none" style={{ width: CANVAS_W, height: CANVAS_H, zIndex: 99999 }}>
            <RemoteCursors />
          </div>
        </div>
      </main>

      {marquee && (
        <div
          className="canvas-selection-box"
          aria-hidden="true"
          style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }}
        />
      )}

      {selectionMenu && selectedIds.size > 0 && (
        <div
          className="menu canvas-context-menu"
          role="menu"
          aria-label="Selection actions"
          style={{ left: selectionMenu.x, top: selectionMenu.y }}
          onContextMenu={(e) => e.preventDefault()}
        >
          <button type="button" role="menuitem" className="menu-item menu-item-danger" onClick={deleteSelection}>
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{selectedIds.size > 1 ? `Delete ${selectedIds.size} tabs` : "Delete tab"}</span>
          </button>
        </div>
      )}

      {!maximizedId && (
      <div
        className="group absolute bottom-4 left-1/2 -translate-x-1/2 z-30"
        onPointerEnter={revealZoomHud}
      >
        <div
          className={`flex items-center gap-0.5 bg-canvas border border-line rounded-sm px-1 py-0.5 shadow-sm transition-opacity duration-150 ${
            zoomHudVisible ? "opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
          }`}
        >
          <button
            type="button"
            onClick={() => zoomBy(-0.1)}
            className="btn-icon-sm"
            title="Zoom out ( [ )"
            aria-label="Zoom out"
          >
            [
          </button>
          <span ref={zoomLabelRef} className="text-mono text-fg-muted w-12 text-center tabular-nums">
            {Math.round(zoom * 100)}%
          </span>
          <input
            ref={zoomRangeRef}
            type="range"
            min={10}
            max={500}
            step={1}
            defaultValue={100}
            onChange={(e) => zoomTo(Number(e.target.value) / 100)}
            aria-label="Zoom"
            className="w-20 h-1.5 accent-accent"
          />
          <button
            type="button"
            onClick={() => zoomBy(0.1)}
            className="btn-icon-sm"
            title="Zoom in ( ] )"
            aria-label="Zoom in"
          >
            ]
          </button>
        </div>
      </div>
      )}



      {!localMode && !isHome && (chatOpen || (chatMode === "space" && Object.keys(recentChat).length > 0)) && (
        <div
          ref={chatRootRef}
          className={`${maximizedId ? "chat-dock invisible" : "chat-dock"}${chatOpen ? " chat-dock-open" : ""}`}
          onPointerDownCapture={() => { chatPointerInsideRef.current = true; }}
          onPointerUpCapture={() => { chatPointerInsideRef.current = false; }}
          onPointerCancel={() => { chatPointerInsideRef.current = false; }}
        >
          {chatOpen ? (
            <div className="chat-panel pointer-events-auto relative">
              <div className="chat-heading-row">
                <button
                  type="button"
                  className="chat-mode-switch tab-control"
                  aria-pressed={chatMode === "ai"}
                  title={chatMode === "ai" ? "Switch to space chat" : "Switch to AI chat"}
                  aria-label={chatMode === "ai" ? "Switch to space chat" : "Switch to AI chat"}
                  onClick={() => setChatMode((mode) => (mode === "ai" ? "space" : "ai"))}
                  onMouseDown={(e) => e.preventDefault()}
                >
                  {chatMode === "ai"
                    ? <Sparkles className="w-4 h-4" aria-hidden="true" />
                    : <MessageCircle className="w-4 h-4" aria-hidden="true" />}
                </button>
                <h2 className="chat-heading">{roomName || "Space"}</h2>
                {chatMode === "ai" && (
                  <div className="ml-auto flex items-center gap-1">
                    <button
                      type="button"
                      className="btn-icon-sm tab-control text-fg-muted"
                      title="New chat"
                      aria-label="New chat"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => { void newAiChat(); }}
                    >
                      <Plus className="w-4 h-4" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="btn-icon-sm tab-control text-fg-muted"
                      title="History"
                      aria-label="History"
                      aria-expanded={aiThreadsOpen}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => { setAiThreadsOpen((open) => !open); void refreshAiThreads(); }}
                    >
                      <History className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </div>
                )}
              </div>
              {chatMode === "ai" && aiThreadsOpen && (
                <div className="menu chat-history-menu absolute right-3 top-11 z-30 w-64 max-h-72 overflow-y-auto" role="menu" aria-label="AI chat history">
                  <p className="menu-label">History</p>
                  {aiThreads.length === 0 && <div className="menu-item" aria-disabled="true">No chat history yet</div>}
                  {aiThreads.map((thread) => (
                    <div key={thread.id} className="chat-history-row">
                      <button
                        type="button"
                        role="menuitem"
                        className={`menu-item chat-history-open text-left ${thread.id === aiThreadId ? "is-active" : ""}`}
                        onClick={() => { void loadAiThread(thread.id); setAiThreadsOpen(false); }}
                      >
                        <span className="truncate">{thread.title}</span>
                        <span className="chat-history-date text-caption text-fg-subtle">
                          {new Date(thread.updatedAt).toLocaleDateString()}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="chat-history-delete"
                        aria-label={`Delete ${thread.title}`}
                        title="Delete chat"
                        disabled={aiBusy && thread.id === aiThreadId}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={(e) => { e.stopPropagation(); void deleteAiThread(thread.id); }}
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div
                ref={chatListRef}
                className="chat-history"
                role="log"
                aria-label={chatMode === "ai" ? "AI messages" : "Space messages"}
                aria-live="polite"
              >
                {chatMode === "space" ? (
                  <>
                    {chatMessages.length === 0 && <div className="chat-status">No messages yet</div>}
                    {chatMessages.map((msg) => (
                      <ChatLine key={msg.id} msg={msg} isSelf={!!clerkUserId && msg.userId === clerkUserId} />
                    ))}
                  </>
                ) : (
                  <>
                    {aiThreadLoading && <div className="chat-status">Loading chat…</div>}
                    {!aiThreadLoading && aiMessages.length === 0 && (
                      <div className="chat-status">
                        {aiChoices.length > 0
                          ? "Ask your AI anything. Chats are saved to your account."
                          : "Configure a provider and models in Settings to start."}
                      </div>
                    )}
                    {aiMessages.map((message) => (
                      <AiChatLine
                        key={message.id}
                        id={message.id}
                        role={message.role}
                        content={message.content}
                        createdAt={message.createdAt}
                        userId={clerkUserId || "you"}
                        userName={userName || "You"}
                      />
                    ))}
                    {aiBusy && <div className="chat-status">Thinking…</div>}
                    {aiError && <div className="chat-status text-danger" role="alert">{aiError}</div>}
                  </>
                )}
              </div>
            </div>
          ) : (
            <div className="chat-panel chat-panel-idle chat-history" aria-label="Recent room messages">
              {chatMessages
                .filter((msg) => recentChat[msg.id])
                .map((msg) => (
                  <ChatLine key={msg.id} msg={msg} isSelf={!!clerkUserId && msg.userId === clerkUserId} fading={recentChat[msg.id] === "fading"} />
                ))}
            </div>
          )}
          {/* Always mounted so recent messages keep the same position closed as open;
              hidden (but still taking up its space) while closed. */}
          <form
            onSubmit={handleSendMessage}
            aria-hidden={!chatOpen}
            className={`chat-composer relative ${chatOpen ? "pointer-events-auto" : "invisible"}`}
          >
            <input
              ref={chatInputRef}
              value={newMessage}
              onChange={(e) => setNewMessage(e.target.value)}
              placeholder={chatMode === "ai" ? "Ask AI…" : "Message the space..."}
              maxLength={500}
              autoComplete="off"
              spellCheck={false}
              aria-label="Chat message"
              onBlur={(e) => {
                // Hiding the dock for a screenshot must never close the chat.
                if (capturingRef.current) return;
                // Clicking a non-focusable part of the chat panel blurs the input
                // with no relatedTarget; keep the chat open in that case.
                if (chatPointerInsideRef.current) return;
                // Focus moved away (canvas, a tab/iframe, another field): behave as closed.
                if (!e.currentTarget.form?.contains(e.relatedTarget as Node | null)) setChatOpen(false);
              }}
              className="chat-input"
            />
            <div className="chat-composer-bar">
              {chatMode === "ai" && (
                <button
                  type="button"
                  aria-label={aiAttachment ? "Remove captured tabs" : "Capture all tabs for AI"}
                  title={aiAttachment ? "Remove captured tabs" : "Capture all tabs"}
                  onMouseDown={(e) => e.preventDefault()}
                  disabled={captureBusy || aiBusy || (!aiTarget && !aiAttachment)}
                  className={`chat-attach${aiAttachment ? " is-armed" : ""}`}
                  aria-pressed={!!aiAttachment}
                  onClick={toggleCaptureForAi}
                >
                  <Camera className="w-4 h-4" />
                </button>
              )}
              {chatMode === "ai" ? (
                <div ref={aiMenuRef} className="relative flex-1 min-w-0" data-ai-model-menu>
                  <button
                    type="button"
                    className="chat-ai-select w-full flex items-center gap-1 text-left"
                    aria-label="AI model"
                    aria-haspopup="listbox"
                    aria-expanded={aiMenuOpen}
                    disabled={aiChoices.length === 0}
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={() => setAiMenuOpen((open) => !open)}
                  >
                    <span className="truncate flex-1">
                      {aiChoices.find((choice) => `${choice.connectionId}::${choice.model}` === aiTarget)?.modelName
                        || "No models configured"}
                    </span>
                    <ChevronDown className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  </button>
                </div>
              ) : (
                <div className="flex-1" />
              )}
              {chatMode === "ai" && (
                <div ref={chatMenuRef} className="relative" data-chat-menu>
                  <button
                    type="button"
                    className="chat-more"
                    aria-label="More options"
                    title="More options"
                    aria-haspopup="menu"
                    aria-expanded={chatMenuOpen}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => setChatMenuOpen((open) => !open)}
                  >
                    <MoreHorizontal className="w-4 h-4" />
                  </button>
                  {chatMenuOpen && (
                    <div className="menu absolute bottom-full right-0 mb-1 z-30 w-44" role="menu">
                      <button
                        type="button"
                        role="menuitem"
                        className="menu-item"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          setChatMenuOpen(false);
                          window.dispatchEvent(new CustomEvent("cubics:open-settings", { detail: { section: "ai" } }));
                        }}
                      >
                        <Sparkles className="w-4 h-4" aria-hidden="true" />
                        BYOK
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="menu-item"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => { setChatMenuOpen(false); void newAiChat(); }}
                      >
                        <MessageCircle className="w-4 h-4" aria-hidden="true" />
                        New chat
                      </button>
                    </div>
                  )}
                </div>
              )}
              {chatMode === "ai" && aiBusy ? (
                <button
                  type="button"
                  aria-label="Stop generating"
                  title="Stop generating"
                  onMouseDown={(e) => e.preventDefault()}
                  disabled={aiStopping}
                  className="chat-stop"
                  onClick={stopAiResponse}
                >
                  <Square className="w-3.5 h-3.5" fill="currentColor" />
                </button>
              ) : (
                <button
                  type="submit"
                  aria-label="Send message"
                  onMouseDown={(e) => e.preventDefault()}
                  disabled={(!newMessage.trim() && !(chatMode === "ai" && aiAttachment)) || (chatMode === "ai" && (aiBusy || !aiTarget))}
                  className={`chat-send ${(newMessage.trim() || (chatMode === "ai" && aiAttachment)) && (chatMode !== "ai" || (!!aiTarget && !aiBusy)) ? "chat-send-ready" : ""}`}
                >
                  <ArrowUp className="w-4 h-4" />
                </button>
              )}
            </div>
            {chatMode === "ai" && aiMenuOpen && aiChoices.length > 0 && (
              <div className="menu chat-model-menu" role="listbox" aria-label="AI model" data-ai-model-menu>
                {aiChoices.map((choice) => {
                  const value = `${choice.connectionId}::${choice.model}`;
                  return (
                    <button
                      key={value}
                      type="button"
                      role="option"
                      aria-selected={value === aiTarget}
                      className="menu-item chat-model-option"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => { setAiTarget(value); setAiMenuOpen(false); }}
                    >
                      <span className="min-w-0 flex-1 flex flex-col">
                        <span className="truncate text-small text-fg">{choice.modelName}</span>
                        <span className="truncate text-caption text-fg-subtle">{choice.providerName}</span>
                      </span>
                      {value === aiTarget && <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            )}
          </form>
        </div>
      )}
      </div>

      <AppHeader
        open={headerOpen}
        onClose={() => setHeaderOpen(false)}
        currentRoomId={roomId}
        currentRoomName={roomName}
        currentRoomAvatar={roomAvatar}
        isHome={isHome}
        onSearchNavigate={(url) => { void openInNewWidget(url); }}
        onSpaceChange={(id, patch) => {
          if (id !== roomId) return;
          if (patch.name !== undefined) setRoomName(patch.name);
          if (patch.avatar !== undefined) setRoomAvatar(patch.avatar);
        }}
      />
    </div>
  );
}

const ChatLine = memo(function ChatLine({ msg, isSelf, fading = false, markdown = false, plain = false }: {
  msg: ChatMessage; isSelf: boolean; fading?: boolean; markdown?: boolean; plain?: boolean;
}) {
  const time = msg.createdAt ? new Date(msg.createdAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
  if (msg.type === "system") {
    return (
      <div className="chat-msg chat-msg-system" title={time} style={{ opacity: fading ? 0 : 1 }}>
        <span className="chat-status">{msg.content}</span>
      </div>
    );
  }
  const name = msg.userName || "Guest";
  if (plain && !isSelf) {
    // AI replies are plain text only: no avatar/profile, no bubble, no meta.
    return (
      <div className="chat-msg chat-msg-plain" style={{ opacity: fading ? 0 : 1 }}>
        <div className="chat-plain-text chat-markdown">{renderMarkdown(msg.content)}</div>
      </div>
    );
  }
  return (
    <div className={`chat-msg ${isSelf ? "chat-msg-self" : ""}`} style={{ opacity: fading ? 0 : 1 }}>
      {msg.imageUrl ? (
        <img src={msg.imageUrl} alt="" className="chat-avatar" />
      ) : (
        <span className="chat-avatar chat-avatar-fallback" aria-hidden>
          {name.charAt(0).toUpperCase()}
        </span>
      )}
      <div className="chat-body">
        <div className="chat-meta">
          <span className="chat-meta-name">{isSelf ? "You" : name}</span>
          {time && <span className="chat-meta-time">{time}</span>}
        </div>
        <div className={`chat-bubble ${isSelf ? "chat-bubble-self" : ""}${markdown ? " chat-markdown" : ""}`}>
          {markdown ? renderMarkdown(msg.content) : msg.content}
        </div>
      </div>
    </div>
  );
});

const AiChatLine = memo(function AiChatLine({ id, role, content, createdAt, userId, userName }: {
  id: string; role: string; content: string; createdAt: string; userId: string; userName: string;
}) {
  return (
    <ChatLine
      msg={{
        id,
        type: role === "system" ? "system" : "user",
        userId: role === "user" ? userId : "ai",
        userName: role === "user" ? userName : "AI",
        content,
        createdAt,
      }}
      isSelf={role === "user"}
      plain={role === "assistant"}
    />
  );
});

interface WidgetRendererProps {
  widget: Widget;
  zoom: number;
  lodZoom: number;
  isDragging: boolean;
  zIndex: number;
  isTopmost: boolean;
  selected: boolean;
  roomId: string;
  localMode?: boolean;
  currentUserId?: string | null;
  currentUserName: string;
  onDelete: (id: string) => void;
  onDuplicate: (id: string) => void;
  onToggleMaximize: (id: string) => void;
  maximized: boolean;
  viewport: { width: number; height: number };
  onActivate: (id: string) => void;
  onGoLive: (id: string, url: string) => void;
  onUrlChange: (id: string, url: string) => void;
  setDraggingId: (id: string | null) => void;
  setZOrder: React.Dispatch<React.SetStateAction<string[]>>;
  setWidgets: React.Dispatch<React.SetStateAction<Widget[]>>;
  persistGeometry?: (widgetId: string, geometry: { x: number; y: number; w: number; h: number }) => boolean;
}

const WidgetRenderer = memo(function WidgetRenderer({ widget, zoom, lodZoom, isDragging, zIndex, isTopmost, selected, roomId, localMode, currentUserId, currentUserName, onDelete, onDuplicate, onToggleMaximize, maximized, viewport, onActivate, onGoLive, onUrlChange, setDraggingId, setZOrder, setWidgets, persistGeometry }: WidgetRendererProps) {
  const w = widget.w || DEFAULT_W;
  const h = widget.h || DEFAULT_H;
  const lastEmitRef = useRef(0);
  const widgetWorkHold = useRef({});
  // react-rnd reports drag and resize through the same handlers; keep them
  // distinct so resizing never hides the live guest behind a still.
  const [resizing, setResizing] = useState(false);
  useEffect(() => () => { canvasWork.release(widgetWorkHold.current); }, []);

  const onDragStop = useCallback((_: any, d: { x: number; y: number }) => {
    const newX = Number(Math.max(0, Math.min(CANVAS_W - w, d.x)).toFixed(1));
    const newY = Number(Math.max(0, Math.min(CANVAS_H - h, d.y)).toFixed(1));
    setWidgets(prev => prev.map(wgt => wgt.id === widget.id ? { ...wgt, x: newX, y: newY } : wgt));
    if (localMode) {
      patchLocalWidgets(roomId, [{ id: widget.id, x: newX, y: newY, w, h }]);
      return;
    }
    if (persistGeometry?.(widget.id, { x: newX, y: newY, w, h })) return;
    fetch(`/api/spaces/${roomId}/widgets`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify([{ id: widget.id, x: newX, y: newY, w, h }]) }).catch(console.error);
    (window as any).__CUBICS_SOCKET__?.emit("widget:update", { id: widget.id, x: newX, y: newY, w, h });
  }, [widget.id, w, h, roomId, setWidgets, localMode, persistGeometry]);

  const onResizeStop = useCallback((_: any, __: any, ref: HTMLElement, ___: any, pos: { x: number; y: number }) => {
    const newW = Number(Math.max(100, ref.offsetWidth).toFixed(1));
    const newH = Number(Math.max(100, ref.offsetHeight).toFixed(1));
    const newX = Number(Math.max(0, Math.min(CANVAS_W - newW, pos.x)).toFixed(1));
    const newY = Number(Math.max(0, Math.min(CANVAS_H - newH, pos.y)).toFixed(1));
    setWidgets(prev => prev.map(wgt => wgt.id === widget.id ? { ...wgt, x: newX, y: newY, w: newW, h: newH } : wgt));
    if (localMode) {
      patchLocalWidgets(roomId, [{ id: widget.id, x: newX, y: newY, w: newW, h: newH }]);
      return;
    }
    if (persistGeometry?.(widget.id, { x: newX, y: newY, w: newW, h: newH })) return;
    fetch(`/api/spaces/${roomId}/widgets`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify([{ id: widget.id, x: newX, y: newY, w: newW, h: newH }]) }).catch(console.error);
    (window as any).__CUBICS_SOCKET__?.emit("widget:update", { id: widget.id, x: newX, y: newY, w: newW, h: newH });
  }, [widget.id, roomId, setWidgets, localMode, persistGeometry]);

  const handleDragStart = useCallback(() => {
    canvasWork.hold(widgetWorkHold.current);
    setZOrder(prev => [...prev.filter(id => id !== widget.id), widget.id]);
    setDraggingId(widget.id);
    (window as any).__CUBICS_DRAGGING_ID__ = widget.id;
  }, [widget.id, setZOrder, setDraggingId]);

  const handleDragEnd = useCallback((_e: any, d: any) => {
    setDraggingId(null);
    canvasWork.release(widgetWorkHold.current);
    (window as any).__CUBICS_DRAGGING_ID__ = null;
    onDragStop(_e, d);
  }, [setDraggingId, onDragStop]);

  const handleResizeStart = useCallback(() => {
    setResizing(true);
    canvasWork.hold(widgetWorkHold.current);
    setZOrder(prev => [...prev.filter(id => id !== widget.id), widget.id]);
    setDraggingId(widget.id);
    (window as any).__CUBICS_DRAGGING_ID__ = widget.id;
  }, [widget.id, setZOrder, setDraggingId]);

  const handleResizeEnd = useCallback((_e: any, _dir: any, ref: HTMLElement, _delta: any, pos: { x: number; y: number }) => {
    setResizing(false);
    setDraggingId(null);
    canvasWork.release(widgetWorkHold.current);
    (window as any).__CUBICS_DRAGGING_ID__ = null;
    onResizeStop(_e, _dir, ref, _delta, pos);
  }, [setDraggingId, onResizeStop]);

  const handleDelete = useCallback(() => onDelete(widget.id), [onDelete, widget.id]);
  const handleDuplicate = useCallback(() => onDuplicate(widget.id), [onDuplicate, widget.id]);
  const handleToggleMaximize = useCallback(() => onToggleMaximize(widget.id), [onToggleMaximize, widget.id]);
  const handleActivate = useCallback(() => onActivate(widget.id), [onActivate, widget.id]);

  // Maximized: cover the whole canvas viewport at scale 1 with no resizing
  // handles, above every other tab.
  const size = maximized ? { width: Math.max(100, viewport.width), height: Math.max(100, viewport.height) } : { width: w, height: h };
  const position = maximized ? { x: 0, y: 0 } : { x: widget.x, y: widget.y };

  return (
    <Rnd
      scale={maximized ? 1 : zoom}
      className={`react-rnd ${isDragging && !resizing ? "dragging" : ""}${selected ? " widget-selected" : ""}`}
      size={size}
      position={position}
      bounds="parent"
       onDragStart={handleDragStart}
       onDrag={(_e: any, d: any) => {
         const now = Date.now();
         // throttle
         if (now - lastEmitRef.current < 33) return;
         lastEmitRef.current = now;
         const newX = Number(Math.max(0, Math.min(CANVAS_W - w, d.x)).toFixed(1));
         const newY = Number(Math.max(0, Math.min(CANVAS_H - h, d.y)).toFixed(1));
         (window as any).__CUBICS_SOCKET__?.volatile.emit("widget:update", { id: widget.id, x: newX, y: newY, w, h });
       }}
       onDragStop={handleDragEnd}
       onResizeStart={handleResizeStart}
       onResize={(_e: any, _dir: any, ref: HTMLElement, _delta: any, pos: { x: number; y: number }) => {
         const now = Date.now();
         if (now - lastEmitRef.current < 33) return;
         lastEmitRef.current = now;
         const newW = Number(Math.max(100, ref.offsetWidth).toFixed(1));
         const newH = Number(Math.max(100, ref.offsetHeight).toFixed(1));
         const newX = Number(Math.max(0, Math.min(CANVAS_W - newW, pos.x)).toFixed(1));
         const newY = Number(Math.max(0, Math.min(CANVAS_H - newH, pos.y)).toFixed(1));
         (window as any).__CUBICS_SOCKET__?.volatile.emit("widget:update", { id: widget.id, x: newX, y: newY, w: newW, h: newH });
       }}
       onResizeStop={handleResizeEnd}
      minWidth={100}
      minHeight={100}
      enableResizing={!maximized}
      disableDragging={maximized}
      dragHandleClassName="widget-drag-handle"
      cancel=".tab-control"
      style={{ zIndex: maximized ? 1_000_000 : zIndex }}
    >
      <div
        className="h-full w-full"
        data-widget-id={widget.id}
        onPointerDownCapture={handleActivate}
        onFocusCapture={handleActivate}
      >
      {widget.type === "tab-share" || widget.type === "shared-browser" ||
       (!localMode && widget.type === "iframe") ? (
        <div className="widget-card h-full flex items-center justify-center px-4 text-center" role="status">
          <span className="text-small text-fg-muted">
            {!localMode && widget.type === "iframe"
              ? "Private tabs were retired. Close this tab and create a streaming tab instead."
              : "This tab type was retired. Close it and create a streaming tab instead."}
          </span>
        </div>
      ) : widget.type === "live-tab" ? (
        <StreamedTabView
          widget={widget}
          currentUserId={currentUserId}
          currentUserName={currentUserName}
          onDelete={handleDelete}
          onDuplicate={handleDuplicate}
          onMaximize={handleToggleMaximize}
          maximized={maximized}
          isResizing={resizing}
          onUrlChange={onUrlChange}
          isDragging={isDragging}
          lodZoom={lodZoom}
          inactive={!isTopmost}
          onActivate={handleActivate}
        />
      ) : widget.createdBy !== currentUserId ? (
        <div className="widget-card h-full flex items-center justify-center px-4 text-center" role="status">
          <span className="text-small text-fg-muted">Private tab — only its owner can browse it</span>
        </div>
      ) : (
        <PersonalTabView
          widget={widget}
          userId={currentUserId}
          onDelete={handleDelete}
          onDuplicate={handleDuplicate}
          onMaximize={handleToggleMaximize}
          maximized={maximized}
          isDragging={isDragging}
          onGoLive={localMode ? undefined : (url) => onGoLive(widget.id, url)}
          inactive={!isTopmost}
          onActivate={handleActivate}
        />
      )}
      </div>
    </Rnd>
  );
});


