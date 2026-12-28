/** M06/M10: guest browser history that includes same-document entries
 * (history.pushState / hash changes) which Electron's deprecated webview
 * canGoBack/canGoForward and NavigationHistory flags miss inside SPA pages. */
export interface GuestNavigationState {
  entries: string[];
  index: number;
  pending: { targetIndex: number; url: string } | null;
}

export function createGuestNavigationState(): GuestNavigationState {
  return { entries: [], index: -1, pending: null };
}

export function guestHistoryAvailability(state: GuestNavigationState) {
  return {
    back: state.index > 0,
    forward: state.index >= 0 && state.index < state.entries.length - 1,
  };
}

function valid(url: string): boolean {
  return typeof url === "string" && url.length > 0 && url !== "about:blank";
}

/** Seed the first observed URL for a freshly mounted guest. */
export function seedGuestNavigation(state: GuestNavigationState, url: string): GuestNavigationState {
  if (!valid(url) || state.entries.length > 0) return state;
  return { entries: [url], index: 0, pending: null };
}

/** Record a main-frame navigation while preserving forward entries only when
 * the navigation was an in-page back/forward that matches an adjacent entry. */
export function recordGuestNavigation(state: GuestNavigationState, url: string): GuestNavigationState {
  if (!valid(url)) return state;
  const pending = state.pending;
  if (pending) {
    if (state.entries[pending.targetIndex] === url || pending.url === url) {
      return { entries: state.entries, index: pending.targetIndex, pending: null };
    }
    // A redirect after history.back(): resolve as a normal navigation.
    return recordGuestNavigation({ entries: state.entries, index: state.index, pending: null }, url);
  }
  if (state.index >= 0 && state.entries[state.index] === url) return state;
  if (state.index > 0 && state.entries[state.index - 1] === url) {
    return { entries: state.entries, index: state.index - 1, pending: null };
  }
  if (state.index >= 0 && state.entries[state.index + 1] === url) {
    return { entries: state.entries, index: state.index + 1, pending: null };
  }
  const entries = [...state.entries.slice(0, state.index + 1), url];
  return { entries, index: entries.length - 1, pending: null };
}

/** Begin a user-requested back/forward move. Returns the guest script that
 * uses the page's native History API so SPA state/video playback is preserved. */
export function startGuestHistoryMove(state: GuestNavigationState, direction: "back" | "forward") {
  const targetIndex = direction === "back" ? state.index - 1 : state.index + 1;
  if (targetIndex < 0 || targetIndex >= state.entries.length) return null;
  const url = state.entries[targetIndex];
  return {
    state: { ...state, pending: { targetIndex, url } },
    method: direction === "back" ? "history.back()" : "history.forward()",
  };
}

export function cancelGuestHistoryMove(state: GuestNavigationState): GuestNavigationState {
  return state.pending ? { ...state, pending: null } : state;
}
