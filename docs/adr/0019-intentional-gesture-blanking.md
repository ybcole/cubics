# ADR-0019 — Always-live camera motion; blank only the dragged tab

- **Status:** Accepted 2026-12-20
- **Supersedes (in part):** ADR-0012, ADR-0014 (snapshot substitution during motion)
- **Work:** M10.02, M11.04, M18.09

## Context

To keep camera motion smooth, earlier work captured local snapshots of browser
guests and substituted them while the canvas moved. That kept old or slightly
stale pictures on screen, required capture/encode work, and made drag/resize
behaviour hard to reason about (fresh vs stale vs live).

The product owner now wants pan, zoom and WASD to stay **always live**, with the
camera transform kept on the compositor. Blanking is reserved for the one case
where a native surface physically follows the pointer: dragging a tab, where it
replaces the old still. Resizing stays live so the page reflows with the box.

## Decision

1. **No snapshots.** Tabs never capture or display guest snapshots for motion.
   The preview substitution path is no longer used by tab chrome.
2. **Camera gestures stay live.** Pan, wheel/pinch zoom, the zoom slider and
   WASD navigation never hide guest surfaces. The world transform is
   compositor-only: `translate3d(...) scale(...)`, `transform-origin: 0 0`,
   `will-change: transform`, `backface-visibility: hidden`, and card shadows
   are suppressed while `data-camera-moving` is set. React zoom state stays
   deferred until input quiet.
3. **A tab drag blanks only that tab.** The `.dragging` class is applied to the
   one `react-rnd` being moved; its body becomes a plain surface. Other tabs
   keep their live content.
4. **Resize stays live.** Resizing never receives `.dragging`; the guest is
   told its measured layout width/height so the page reflows continuously.
5. **No input-path pixel reads.** Removing snapshot substitution also removes
   capturePage/encode work from gesture paths.

## Consequences

- Camera motion shows real content at every frame; no stale-image ambiguity.
- A dragged tab momentarily shows an empty surface. This is intentional.
- Heavy pages can still raster under scale; measure with the camera
  diagnostics rather than assuming. The drag blank is the only fallback.
- No pixels are captured, encoded, stored or synced for motion.
- The preview modules and their unit tests remain as an unused capability and
  rollback reference; tab chrome no longer imports them.

## Rollback

Restoring snapshot substitution would require re-adopting the `useTabPreview`
integration in `PersonalTabView`/`StreamedTabView` and the corresponding CSS
(`.camera-preview`), with a new ADR. Camera blanking would be a CSS-only change
but is explicitly not the current policy.
