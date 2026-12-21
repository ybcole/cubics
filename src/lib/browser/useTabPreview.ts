"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { canvasWork } from "@/lib/canvas/deferred-work";
import { observeStreamVisibility } from "@/lib/canvas/visibility";
import { createPreviewCoordinator, type PreparedPreview } from "@/lib/canvas/preview-cache";

interface NativePreviewImage {
  isEmpty(): boolean;
  getSize(): { width: number; height: number };
  resize(options: { width: number; height: number; quality: "good" }): NativePreviewImage;
  toDataURL(): string;
}
export interface PreviewGuest extends HTMLElement {
  capturePage(): Promise<NativePreviewImage>;
  isLoading?(): boolean;
}
const previews = createPreviewCoordinator(canvasWork, {
  now: () => performance.now(), every: (callback, ms) => window.setInterval(callback, ms), stop: id => window.clearInterval(id),
});
const INSTANT_MAX_PIXELS = 1_000_000;
const INSTANT_BUDGET_MS = 120;
const instantHandlers = new Map<HTMLElement, (signal: AbortSignal) => Promise<boolean>>();
let activeInstantBatch: Promise<void> | null = null;
let activeInstantController: AbortController | null = null;

/** Remove temporary "use the live tab for this motion" markers. */
export function releaseInstantSnapshots() {
  for (const element of instantHandlers.keys()) element.removeAttribute("data-preview-live");
}

/** Abort in-flight exact captures (used when a different, short motion such as
 * WASD must not compete with native readback/encode work). */
export function cancelExactSnapshots() {
  activeInstantController?.abort();
  activeInstantController = null;
  activeInstantBatch = null;
}

/** Capture visible tabs at the instant movement begins, before any transform.
 * Waits at most `budgetMs`; tabs that miss it keep the live surface for this
 * motion (see data-preview-live) instead of showing an older frame. */
export function captureVisibleSnapshots(budgetMs = INSTANT_BUDGET_MS): Promise<void> {
  if (activeInstantBatch) return activeInstantBatch;
  if (!instantHandlers.size) return Promise.resolve();
  releaseInstantSnapshots();
  const controller = new AbortController();
  activeInstantController = controller;
  const jobs = [...instantHandlers.values()].map(run => run(controller.signal).catch(() => false));
  let timer = 0;
  const deadline = new Promise<void>(resolve => {
    timer = window.setTimeout(() => { controller.abort(); resolve(); }, budgetMs);
  });
  let batch: Promise<void>;
  batch = Promise.race([Promise.all(jobs).then(() => {}), deadline]).finally(() => {
    window.clearTimeout(timer);
    if (activeInstantController === controller) activeInstantController = null;
    if (activeInstantBatch === batch) activeInstantBatch = null;
  });
  activeInstantBatch = batch;
  return batch;
}
const CAPTURE_TIMEOUT_MS = 1500;
/** Pointerdown -> drag can take a few frames; allow a fresh drag still to land
 * mid-gesture. If it cannot, the tab stays live instead of freezing an old frame. */
const DRAG_REFRESH_BUDGET_MS = 1200;
/** PREVIEW_FRESH_MS: a snapshot older than this is never shown as a frozen drag
 * still; the live guest is used instead (frozen-but-wrong is worse than live). */
const PREVIEW_FRESH_MS = 2000;
const previewAges = new WeakMap<Element, number>();
const CAPTURE_BACKOFF_MS = 4000;
const ASPECT_TOLERANCE = 0.05;
/** Bound main-thread PNG encode cost while staying much sharper than 1x. */
const MAX_PREVIEW_PIXELS = 3_000_000;
/** A timed-out native readback may still be running; pause new captures so they
 * cannot overlap and compound renderer/compositor contention. */
let captureBackoffUntil = 0;

/** A guest hidden mid-readback can leave capturePage pending forever. Bound it
 * so one stalled native readback cannot stall every later snapshot. */
function captureWithTimeout(guest: PreviewGuest, signal: AbortSignal): Promise<NativePreviewImage> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error: Error | null, image?: NativePreviewImage) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      if (error) reject(error); else resolve(image!);
    };
    const onAbort = () => finish(new Error("Preview canceled"));
    const timer = setTimeout(() => {
      captureBackoffUntil = performance.now() + CAPTURE_BACKOFF_MS;
      finish(new Error("Preview capture timed out"));
    }, CAPTURE_TIMEOUT_MS);
    if (signal.aborted) { finish(new Error("Preview canceled")); return; }
    signal.addEventListener("abort", onAbort, { once: true });
    guest.capturePage().then(image => finish(null, image), error => finish(error));
  });
}

export async function prepareGuestPreview(guest: PreviewGuest, signal: AbortSignal, maxPixels = MAX_PREVIEW_PIXELS, immediate = false): Promise<PreparedPreview> {
  if (signal.aborted || !guest.isConnected) throw new Error("Guest not ready");
  // A drag-initiated exact capture must still be attempted after an earlier
  // background readback timed out; the caller aborts it within its own budget.
  if (!immediate && performance.now() < captureBackoffUntil) throw new Error("Preview backoff");
  const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
  if (Number.isFinite(guest.clientWidth) && Number.isFinite(guest.clientHeight) &&
      (guest.clientWidth <= 0 || guest.clientHeight <= 0 || guest.clientWidth * guest.clientHeight * dpr * dpr > 16_000_000)) {
    throw new Error("Guest too large for preview");
  }
  const layout = guest.parentElement;
  const startWidth = layout?.clientWidth ?? guest.clientWidth;
  const startHeight = layout?.clientHeight ?? guest.clientHeight;
  // An instant capture may deliberately straddle the pointerdown -> drag
  // transition: it starts while the guest is still live and finishes after
  // CSS has hidden it. Only captures that START during a drag are rejected.
  const startedDuringDrag = !!guest.closest?.('[data-preview-dragging="true"]');
  const initialWidth = guest.clientWidth, initialHeight = guest.clientHeight;
  const inputEpoch = canvasWork.epoch;
  const image = await captureWithTimeout(guest, signal);
  if (signal.aborted || !guest.isConnected) throw new Error("Preview canceled");
  const nativeSize = image.getSize();
  // A drag-initiated capture may finish after CSS hid the guest (clientWidth 0);
  // keep the geometry measured when the capture started.
  const elementWidth = guest.clientWidth > 0 ? guest.clientWidth : initialWidth;
  const elementHeight = guest.clientHeight > 0 ? guest.clientHeight : initialHeight;
  const body = guest.parentElement;
  const containerWidth = body?.clientWidth ?? elementWidth;
  const containerHeight = body?.clientHeight ?? elementHeight;
  if (immediate) {
    // Exact captures deliberately run while the camera is already moving; the
    // tab stays live (data-preview-live) until this image lands. Only a layout
    // change (resize/reflow) invalidates the pixels, not the camera transform.
    if (Number.isFinite(elementWidth) && elementWidth <= 0) throw new Error("Preview guest hidden");
    if (startWidth !== (layout?.clientWidth ?? initialWidth) ||
        startHeight !== (layout?.clientHeight ?? initialHeight) ||
        startedDuringDrag) throw new Error("Preview geometry changed");
  } else if (canvasWork.epoch !== inputEpoch ||
             guest.closest?.('[data-camera-moving="true"], [data-preview-dragging="true"]')) {
    // Motion can start while a background readback is in flight; the guest is
    // then hidden or transformed, so stale/scaled pixels must not publish.
    throw new Error("Preview canceled");
  }
  // A transformed or clipped readback can come back at a different aspect.
  // Never publish it: the last good snapshot stays instead of a distorted one.
  if (Number.isFinite(elementWidth) && Number.isFinite(elementHeight) && elementWidth > 0 && elementHeight > 0 &&
      Math.abs(nativeSize.width / nativeSize.height - elementWidth / elementHeight) > ASPECT_TOLERANCE * (elementWidth / elementHeight)) {
    throw new Error("Preview aspect changed");
  }
  // Native readback may finish after movement restarts. Encoding and decoding
  // are a separate cancellable idle stage, not an eager promise continuation.
  return new Promise((resolve, reject) => {
    const stage = {};
    let url: string | null = null, warm: HTMLImageElement | null = null, released = false;
    const release = () => {
      if (released) return;
      released = true; warm?.removeAttribute("src"); if (url) URL.revokeObjectURL(url);
    };
    const abort = () => { signal.removeEventListener("abort", abort); canvasWork.cancel(stage); release(); reject(new Error("Preview canceled")); };
    signal.addEventListener("abort", abort, { once: true });
    const encode = () => {
      // New input since readback means the captured pixels are no longer the
      // frame the user is looking at; never spend encode time on them.
      if (signal.aborted || !guest.isConnected || (!immediate && canvasWork.epoch !== inputEpoch)) { abort(); return; }
      try {
        if (image.isEmpty()) throw new Error("Empty preview");
        const original = nativeSize;
        if (!original.width || !original.height) throw new Error("Invalid preview size");
        // Keep the native (DPR-scaled) capture so the snapshot is pixel-sharp
        // at its displayed size; only shrink under the per-tab memory budget.
        const budget = Math.min(maxPixels, MAX_PREVIEW_PIXELS);
        const ratio = Math.min(1, Math.sqrt(Math.max(1, budget) / (original.width * original.height)));
        const width = Math.max(1, Math.floor(original.width * ratio)), height = Math.max(1, Math.floor(original.height * ratio));
        // toJPEG returns a Node Buffer, which Electron cannot construct in a
        // sandboxed page world. toDataURL returns a sandbox-safe PNG string.
        // Skip resampling when the native capture already fits the budget, so
        // a sharp snapshot is not blurred by a no-op resize pass.
        const scaled = width === original.width && height === original.height
          ? image : image.resize({ width, height, quality: "good" });
        const data = scaled.toDataURL();
        const prefix = "data:image/png;base64,";
        if (!data.startsWith(prefix)) throw new Error("Invalid native preview encoding");
        const binary = atob(data.slice(prefix.length));
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
        const blob = new Blob([bytes.buffer], { type: "image/png" });
        url = URL.createObjectURL(blob); warm = new Image(); warm.src = url;
        void warm.decode().then(() => {
          signal.removeEventListener("abort", abort);
          if (signal.aborted) { release(); reject(new Error("Preview canceled")); return; }
          resolve({ url: url!, bytes: blob.size, pixels: width * height,
            containerWidth: Number.isFinite(containerWidth) ? containerWidth : 0,
            containerHeight: Number.isFinite(containerHeight) ? containerHeight : 0, release });
        }).catch(error => { signal.removeEventListener("abort", abort); release(); reject(error); });
      } catch (error) { signal.removeEventListener("abort", abort); release(); reject(error); }
    };
    if (immediate) encode(); else canvasWork.enqueue(stage, encode, -0.5);
  });
}

/** True when this element's last published snapshot is recent enough to stand in
 * for the live guest during a drag. */
export function isPreviewFresh(element: Element | null, maxAgeMs = PREVIEW_FRESH_MS): boolean {
  if (!element) return false;
  const at = previewAges.get(element);
  return typeof at === "number" && performance.now() - at <= maxAgeMs;
}

/** Refresh one tab's snapshot at drag start (before CSS hides the live guest),
 * bounded so a slow readback is abandoned and the prepared snapshot stays. */
export function captureInstantSnapshot(element: Element, budgetMs = DRAG_REFRESH_BUDGET_MS): Promise<boolean> {
  const run = instantHandlers.get(element as HTMLElement);
  if (!run) return Promise.resolve(false);
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), budgetMs);
  return run(controller.signal).catch(() => false).finally(() => window.clearTimeout(timer));
}

/** Private, in-memory previews exist only for an authorized, mounted guest. */
export function useTabPreview(container: RefObject<HTMLDivElement | null>, guest: RefObject<PreviewGuest | null>,
  scope: string | null, ready: boolean): string | null {
  const [preview, setPreview] = useState<{ scope: string; url: string | null } | null>(null);
  const capturedSize = useRef<{ width: number; height: number } | null>(null);
  useEffect(() => {
    const element = container.current, frame = guest.current;
    if (process.env.NEXT_PUBLIC_CUBICS_MOTION_PREVIEWS === "0" || !scope || !ready || !element || !frame || typeof frame.capturePage !== "function") return;
    capturedSize.current = null;
    element.removeAttribute("data-preview-stale");
    // A snapshot only describes the geometry it was captured at. If the tab
    // was resized (or is mid-resize), never stretch/crop it into the new box:
    // the live guest is used until a capture at the current size arrives.
    const sizeTarget = frame.parentElement ?? element;
    const syncStale = () => {
      const meta = capturedSize.current;
      const width = sizeTarget.clientWidth, height = sizeTarget.clientHeight;
      const changed = !!meta && meta.width > 0 && meta.height > 0 && width > 0 && height > 0 &&
        (Math.abs(width - meta.width) > Math.max(2, meta.width * 0.02) ||
         Math.abs(height - meta.height) > Math.max(2, meta.height * 0.02));
      if (changed) element.setAttribute("data-preview-stale", "true");
      else element.removeAttribute("data-preview-stale");
    };
    const record = previews.register((signal, maxPixels, immediate) => prepareGuestPreview(frame, signal, maxPixels, immediate), image => {
      if (image) {
        previewAges.set(element, performance.now());
        // A fresh frame landed: the live-guest fallback can end.
        element.removeAttribute("data-preview-live");
      } else previewAges.delete(element);
      capturedSize.current = image && image.containerWidth > 0 && image.containerHeight > 0
        ? { width: image.containerWidth, height: image.containerHeight } : null;
      const next = image ? { scope, url: image.url } : null;
      setPreview(next);
      if (image) element.removeAttribute("data-preview-live");
      syncStale();
    });
    const stopVisibility = observeStreamVisibility(element, visible => record.visible(visible));
    const instant = (signal: AbortSignal) => {
      // Read the live screen rect: IntersectionObserver delivery is deferred
      // until after camera input, too late for an exact pre-motion capture.
      if (element.hasAttribute("data-preview-dragging")) return Promise.resolve(false);
      const rect = element.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0 || rect.bottom <= 0 || rect.right <= 0 ||
          rect.top >= window.innerHeight || rect.left >= window.innerWidth) return Promise.resolve(false);
      element.setAttribute("data-preview-live", "true");
      return record.instant(signal, INSTANT_MAX_PIXELS).then(ok => {
        element.removeAttribute("data-preview-live");
        return ok;
      }, error => {
        element.removeAttribute("data-preview-live");
        throw error;
      });
    };
    instantHandlers.set(element, instant);
    const invalidate = () => record.invalidate();
    const refresh = () => record.refresh();
    // Only a committed main-frame navigation discards pixels for privacy.
    // Subresource activity and same-document (SPA) navigation keep the last
    // snapshot and replace it on the next idle capture, so dynamic tabs no
    // longer flap to a grey placeholder while still trusted to the same tab.
    frame.addEventListener("did-navigate", invalidate);
    frame.addEventListener("did-navigate-in-page", refresh);
    frame.addEventListener("did-stop-loading", refresh);
    // Mark the snapshot unusable the instant the geometry changes, then
    // recapture after the layout settles.
    let resizeTimer: number | null = null;
    const resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
      syncStale();
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => { resizeTimer = null; syncStale(); record.refresh(); }, 250);
    });
    resizeObserver?.observe(sizeTarget);
    return () => {
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      resizeObserver?.disconnect();
      element.removeAttribute("data-preview-stale");
      element.removeAttribute("data-preview-live");
      instantHandlers.delete(element);
      stopVisibility(); record.dispose();
      frame.removeEventListener("did-navigate", invalidate);
      frame.removeEventListener("did-navigate-in-page", refresh);
      frame.removeEventListener("did-stop-loading", refresh);
    };
  }, [scope, ready, container, guest]);
  return process.env.NEXT_PUBLIC_CUBICS_MOTION_PREVIEWS !== "0" && ready && preview?.scope === scope ? preview.url : null;
}
