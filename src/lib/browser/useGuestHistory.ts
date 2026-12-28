"use client";

import { useCallback, useRef, useState, type RefObject } from "react";
import {
  cancelGuestHistoryMove, createGuestNavigationState, guestHistoryAvailability,
  recordGuestNavigation, seedGuestNavigation, startGuestHistoryMove,
} from "./navigation-history";

export interface HistoryGuestElement {
  executeJavaScript?(code: string): Promise<unknown>;
  goBack?(): void;
  goForward?(): void;
  getURL?(): string;
}

export function useGuestHistory<T extends HistoryGuestElement>(frameRef: RefObject<T | null>) {
  const stateRef = useRef(createGuestNavigationState());
  const [history, setHistory] = useState({ back: false, forward: false });
  const sync = useCallback(() => {
    const next = guestHistoryAvailability(stateRef.current);
    setHistory(prev => (prev.back === next.back && prev.forward === next.forward ? prev : next));
  }, []);
  const reset = useCallback(() => {
    stateRef.current = createGuestNavigationState();
    sync();
  }, [sync]);
  const seed = useCallback((url: string) => {
    const next = seedGuestNavigation(stateRef.current, url);
    if (next !== stateRef.current) { stateRef.current = next; sync(); }
  }, [sync]);
  const record = useCallback((url: string) => {
    const next = recordGuestNavigation(stateRef.current, url);
    if (next !== stateRef.current) { stateRef.current = next; sync(); }
  }, [sync]);
  const move = useCallback((direction: "back" | "forward") => {
    const started = startGuestHistoryMove(stateRef.current, direction);
    if (!started) return;
    stateRef.current = started.state;
    sync();
    const frame = frameRef.current;
    if (!frame) { stateRef.current = cancelGuestHistoryMove(stateRef.current); sync(); return; }
    const fallback = () => {
      stateRef.current = cancelGuestHistoryMove(stateRef.current);
      sync();
      try {
        if (direction === "back") frame.goBack?.(); else frame.goForward?.();
      } catch {}
    };
    try {
      if (typeof frame.executeJavaScript === "function") {
        Promise.resolve(frame.executeJavaScript(started.method)).catch(fallback);
      } else fallback();
    } catch { fallback(); }
  }, [frameRef, sync]);
  return { history, seed, record, move, reset };
}
