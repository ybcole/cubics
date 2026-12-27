# ADR-0027 — Cloud spaces are streaming-only; Home stays device-local

- **Status:** Accepted in source 2026-12-26
- **Work:** M05.18

## Context

Cloud spaces still offered a Private-tab option and a new-tab picker, while Home
(the single-person device-local canvas) showed a live control that has no
meaning there. The product now treats cloud spaces as streaming-only and Home
as local-only.

## Decision

1. **Cloud spaces create streaming tabs only.** The new-tab picker and Private
   option are removed; search/URL submission and the Tab key create a streaming
   tab directly. `addWidgetFromUrl` ignores any non-local type request in cloud
   mode and creates `live-tab`.
2. **Legacy cloud Private rows are retired in place.** Existing `iframe`
   widgets in cloud spaces render an inert “Private tabs were retired” notice so
   users can close them; no data is exposed or auto-converted.
3. **Home creates device-local tabs only and hides the live control.** The
   Safari header omits the live circle when `onGoLive` is absent, so Home tabs
   have no live affordance. Local tabs remain in device-local storage/vault.
4. The backend API still accepts legacy `iframe` rows for existing data and
   vault tests; no migration or cloud URL sync is introduced.

## Consequences

- One tab type in spaces (streaming), one in Home (local).
- No accidental private-tab creation in shared spaces.
- Existing cloud Private tabs become read-only retirement notices; owners close
  and recreate as streaming tabs.

## Rollback

Restore the picker/Private option and `kind = type ?? (localMode ? "iframe" :
"live-tab")`; the legacy retirement branch can be removed.
