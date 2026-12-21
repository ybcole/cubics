"use client";

/**
 * One socket per client for every streaming tab.
 *
 * Previously each tab opened its own socket.io connection and joined the room,
 * so every cursor move / widget update was delivered N times (once per tab).
 * Tabs now register here and share the page's single socket.
 */
import { create } from "zustand";
import type { Socket } from "socket.io-client";

export interface TabHostState {
  widgetId: string;
  hostId: string | null;
  hostName: string;
  kind: "live" | "shared" | null;
}

export interface HostInfo {
  kind: "live" | "shared";
  ownerId?: string | null;
  hostName: string;
}

interface HubState {
  socketId: string | null;
  snapshotLoaded: boolean;
  hostStates: Record<string, TabHostState>;
  viewerCounts: Record<string, number>;
}

export const useHub = create<HubState>(() => ({
  socketId: null,
  snapshotLoaded: false,
  hostStates: {},
  viewerCounts: {},
}));

let socket: Socket | null = null;
let teardown: (() => void) | null = null;
const watching = new Map<string, number>();
const rtcHandlers = new Map<string, Set<(payload: any) => void>>();

function dispatchRtc(kind: string, payload: any) {
  const handlers = rtcHandlers.get(kind);
  if (!handlers) return;
  for (const handler of handlers) {
    try { handler(payload); } catch {}
  }
}
const hosting = new Map<string, HostInfo>();

export function attachSocket(next: Socket) {
  detachSocket();
  socket = next;
  // A different page/room starts from a clean snapshot; reconnects do not.
  useHub.setState({ socketId: next.id ?? null, snapshotLoaded: false, hostStates: {}, viewerCounts: {} });

  const onConnect = () => {
    // A reconnect keeps the last known host states: flashing every streaming
    // tab back to "loading" for a routine token/server reconnect is worse than
    // briefly showing the last state until the fresh snapshot arrives.
    useHub.setState({ socketId: next.id ?? null });
  };
  const onRoomJoined = () => {
    // A socket is not authorized to send tab messages until the async room
    // membership check has completed on the server.
    if (!next.connected) return;
    for (const widgetId of watching.keys()) next.emit("tab:join", { widgetId });
    for (const [widgetId, info] of hosting) next.emit("tab:host", { widgetId, ...info });
  };
  const onDisconnect = () => useHub.setState({ socketId: null });
  const onSnapshot = (states: TabHostState[]) => {
    const hostStates: Record<string, TabHostState> = {};
    for (const s of Array.isArray(states) ? states : []) hostStates[s.widgetId] = s;
    useHub.setState({ hostStates, snapshotLoaded: true });
  };
  const onHostState = (s: TabHostState) => {
    if (!s?.widgetId) return;
    useHub.setState((st) => ({ hostStates: { ...st.hostStates, [s.widgetId]: s } }));
  };
  const onViewers = ({ widgetId, count }: { widgetId: string; count: number }) => {
    if (!widgetId) return;
    useHub.setState((st) =>
      st.viewerCounts[widgetId] === count
        ? st
        : { viewerCounts: { ...st.viewerCounts, [widgetId]: count } }
    );
  };
  next.on("connect", onConnect);
  next.on("room:joined", onRoomJoined);
  next.on("disconnect", onDisconnect);
  const onRtcPeer = (p: any) => dispatchRtc("peer", p);
  const onRtcSignal = (p: any) => dispatchRtc("signal", p);
  const onRtcUnavailable = (p: any) => dispatchRtc("unavailable", p);
  const onRtcLeft = (p: any) => dispatchRtc("peer-left", p);
  next.on("rtc:peer", onRtcPeer);
  next.on("rtc:signal", onRtcSignal);
  next.on("rtc:unavailable", onRtcUnavailable);
  next.on("rtc:peer-left", onRtcLeft);
  next.on("tab:host-states", onSnapshot);
  next.on("tab:host-state", onHostState);
  next.on("tab:viewers", onViewers);
  if (next.connected) onConnect();

  teardown = () => {
    next.off("connect", onConnect);
    next.off("room:joined", onRoomJoined);
    next.off("disconnect", onDisconnect);
    next.off("tab:host-states", onSnapshot);
    next.off("tab:host-state", onHostState);
    next.off("tab:viewers", onViewers);
    next.off("rtc:peer", onRtcPeer);
    next.off("rtc:signal", onRtcSignal);
    next.off("rtc:unavailable", onRtcUnavailable);
    next.off("rtc:peer-left", onRtcLeft);
  };
}

export function detachSocket() {
  teardown?.();
  teardown = null;
  socket = null;
  useHub.setState({ socketId: null, snapshotLoaded: false, hostStates: {}, viewerCounts: {} });
}

/** Count this tab as "being watched" (only call while actually streaming). */
export function watchTab(widgetId: string): () => void {
  const n = (watching.get(widgetId) ?? 0) + 1;
  watching.set(widgetId, n);
  if (n === 1) socket?.emit("tab:join", { widgetId });
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (watching.get(widgetId) ?? 1) - 1;
    if (left <= 0) {
      watching.delete(widgetId);
      socket?.emit("tab:leave", { widgetId });
    } else {
      watching.set(widgetId, left);
    }
  };
}

export function hostTab(widgetId: string, info: HostInfo) {
  hosting.set(widgetId, info);
  socket?.emit("tab:host", { widgetId, ...info });
}

export function unhostTab(widgetId: string) {
  if (!hosting.delete(widgetId)) return;
  socket?.emit("tab:unhost", { widgetId });
}

export function onRtc(
  kind: "peer" | "signal" | "unavailable" | "peer-left",
  handler: (payload: any) => void
): () => void {
  let handlers = rtcHandlers.get(kind);
  if (!handlers) { handlers = new Set(); rtcHandlers.set(kind, handlers); }
  handlers.add(handler);
  return () => {
    const set = rtcHandlers.get(kind);
    if (!set) return;
    set.delete(handler);
    if (set.size === 0) rtcHandlers.delete(kind);
  };
}

/** Viewer: ask the current stream host for a direct connection. */
export function requestDirect(widgetId: string) {
  socket?.emit("rtc:request", { widgetId });
}

/** Relay one SDP/ICE message through the authorized realtime service. */
export function sendDirectSignal(widgetId: string, target: string, signal: Record<string, unknown>) {
  socket?.emit("rtc:signal", { widgetId, target, signal });
}

export function leaveDirect(widgetId: string) {
  socket?.emit("rtc:leave", { widgetId });
}
