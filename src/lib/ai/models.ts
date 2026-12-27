import type { AiConnection, AiModelEntry } from "@/types";

/** Normalize provider model lists from old/new bridge shapes. v1/v2 bridges
 * returned `models: string[]`; v3 returns discovered/selected entry arrays. */
export function normalizeModelEntries(
  value: unknown,
  fallbackSource?: "discovered" | "manual",
): AiModelEntry[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: AiModelEntry[] = [];
  for (const item of value) {
    const id = typeof item === "string" ? item
      : item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string"
        ? (item as { id: string }).id : "";
    const trimmed = id.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    const name = item && typeof item === "object" && typeof (item as { name?: unknown }).name === "string"
      ? (item as { name: string }).name.trim() || trimmed : trimmed;
    const source = item && typeof item === "object" &&
      (item as { source?: unknown }).source === "manual" ? "manual" : fallbackSource || "discovered";
    seen.add(trimmed);
    result.push({ id: trimmed, name, source });
  }
  return result;
}

/** Tolerate an older Electron main process (or a partially migrated store) that
 * still returns a flat `models` array. Existing models stay selected so old
 * workflows keep working. */
export function normalizeConnection(
  value: Partial<AiConnection> & { models?: unknown; model?: unknown; label?: unknown },
): AiConnection {
  const legacyModels = value.models ?? (typeof value.model === "string" ? [value.model] : undefined);
  const discovered = normalizeModelEntries(value.discoveredModels ?? legacyModels);
  const selected = value.selectedModels !== undefined
    ? normalizeModelEntries(value.selectedModels, "discovered")
    : discovered.map((model) => ({ ...model, source: "discovered" as const }));
  return {
    ...(value as AiConnection),
    name: value.name || (typeof value.label === "string" ? value.label : "Provider"),
    discoveredModels: discovered,
    selectedModels: selected,
  };
}
