# ADR-0025 — Separate discovered models from user-selected models

- **Status:** Accepted in source 2026-12-21
- **Supersedes in part:** ADR-0024 (one flat model list per connection)
- **Work:** M05.16

## Context

Provider connections exposed every model returned by `/models` directly in the
Cubics picker. Niche gateways can return hundreds of models, and discovery is
not activation. The product owner wants a KiloCode/Copilot-style workflow:
discover everything, let the user choose, and only expose selected models.

## Decision

1. **Two model collections per connection.**
   - `discoveredModels: [{id,name}]` is the provider catalog.
   - `selectedModels: [{id,name,source:"discovered"|"manual"}]` is what Cubics
     exposes.
   - Discovery never changes `selectedModels`.
2. **Setup flow.** Add provider → validate/store → discover → show **Select
   models**. The provider is saved even when discovery fails; manual model IDs
   remain available. Saving a selection is explicit.
3. **Selection view.** Provider name/status, discovered count, search by name or
   exact ID, checklist, selected count, select all (additive), clear
   (keeps explicit manual registrations), manual add (ID + optional name),
   pagination for large catalogs, and Save selection.
4. **Refresh semantics.** Refreshing discovery replaces `discoveredModels` only.
   Existing selections are preserved; newly discovered models start
   unselected. A selected model missing from the new catalog stays selected and
   is flagged as no longer present until the user removes it.
5. **Manual models.** Exact provider IDs are preserved; duplicates within a
   connection are rejected; manual entries persist with `source: "manual"` and
   survive discovery refreshes.
6. **Persistence/migration.** Store v3. v1 entries and v2 `models` arrays migrate
   to discovered + selected (previously active models remain active) so existing
   workflows do not break. API keys remain encrypted and separate from model
   metadata.
7. **Picker.** Only `selectedModels` from all connections are shown, labelled by
   provider and model name. Empty providers do not appear.

## Consequences

- Large catalogs no longer flood the chat picker.
- Discovery and refresh cannot accidentally activate models.
- Manual-only providers work without a model-list endpoint.
- Users can revisit any provider to change its selection.

## Rollback

Read the new arrays as `models` (selected union discovered) and restore the
automatic selection behavior. No credential format change.
