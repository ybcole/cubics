# ADR-0002: Native tab lifetime independent of React

- **Status:** Accepted as target (**NOT implemented or release-verified**)
- **Decision version:** 1.0.0
- **Date recorded:** 2026-11-08
- **Owner:** Cubics engineering; **product-owner scope approval:** pending
- **Related milestones:** M06, M07, M08, M09, M11
- **Supersedes:** None

## Context
React-owned webviews can be destroyed by renderer state/route changes. Offscreen keep-alive alone cannot preserve sessions across all component lifecycles.

## Decision
Main-process BrowserSessionManager owns stable tab ID/profile/lifecycle; React only requests presentation and navigation. Prototype WebContentsView compositor; migrate after camera/z-order/parity tests, with temporary legacy adapter.

## Considered alternatives
Always-mounted React webviews forever (rejected long-term: view lifetime still coupled); virtualize and recreate guests offscreen (rejected: state loss); immediate native rewrite (rejected: stacking/capture risk).

## Consequences, migration and rollback
Native bounds compositor, IPC, resource budgeting and recovery. Additional native complexity, explicit cleanup, performance tests; no promise of arbitrary crash-persistent DOM.

## Verification / transition to Implemented and Verified
Twitch navigation state survives repeated pan/zoom/sidebar/space views; native focus/clipping/capture parity on macOS/Windows; no unintended destroy events.

**Status gate:** Do not change this ADR's status to Implemented until code is merged and integration tested; Verified additionally requires release-grade evidence and named review. A future incompatible decision must supersede this ADR explicitly.

## Implementation progress — 2026-12-27
- Added the main-process lifecycle contract module [`electron/browser-session-manager.cjs`](../../electron/browser-session-manager.cjs) and unit coverage [`browser-session-manager.test.cjs`](../../scripts/security/browser-session-manager.test.cjs). It owns stable tab IDs, profile/workspace scope, generations, explicit states (`uninitialized → warming → active/background/suspended/crashed/closed`), view detach without session destruction, stale-generation/stale-webContents rejection, authorization hooks and bounded metadata.
- **Native binding wired 2026-12-27:** `cubics:register-browser-session` validates the trusted renderer, verified/local account, issued partition, approved guest and host ownership before binding a stable widget ID to the manager; `cubics:close-browser-session` closes only the owner's session on explicit tab delete. Streamed/Personal views report guests after `dom-ready`; native navigation/title/loading/audio/focus/crash/destroyed events update the manager. Revocation closes all bound sessions without erasing cookies.
- **Still legacy adapter:** React still mounts `<webview>` for the running browser surface. The manager records and guards lifecycle but does not yet mount/reattach native guests itself; recovery checkpoints (M08), resource tiers (M09), and `WebContentsView` compositor (M07) remain open. Status stays **Accepted as target**, not Implemented.

## M07 compositor prototype — 2026-12-27
- Added pure [`electron/browser-surface-compositor.cjs`](../../electron/browser-surface-compositor.cjs) and tests for world→DIP/device bounds, sidebar/zoom mapping, viewport clipping, offscreen hiding, single maximized surface, deterministic z-order, overlap diagnostics and hit testing.
- **Native spike verified 2026-12-27:** [`electron-webcontentsview-fixture.cjs`](../../scripts/security/electron-webcontentsview-fixture.cjs) creates real sandboxed `WebContentsView` children and applies compositor layouts — DIP bounds, viewport clipping, offscreen `setVisible(false)`, pan-in bounds and maximized z-order — with `M07_WEBVIEW_VIEW_PASS`.
- **Not wired:** production still uses the legacy `<webview>` adapter; main↔renderer bounds/camera IPC, hit-test routing, input/focus parity and rollback tests remain before migration.

- **M08 recovery skeleton (2026-12-27):** manager exports bounded non-secret metadata (personal URLs omitted; other URLs reduced to origin; no cookies/tokens) and restores entries as `crashed` with `app-restart` reason and a fresh generation. Main writes atomic `browser-sessions.json` under userData (0600) on debounced lifecycle updates/before quit and restores it at startup; native surfaces remain honestly unloaded until reattached.
