/** Server-side AI chat bounds (ADR-0021). Keys never enter these rows. */
export const AI_MAX_THREADS = 100;
export const AI_MAX_MESSAGES = 200;
export const AI_MAX_TITLE = 80;
export const AI_MAX_USER_CHARS = 12000;
export const AI_MAX_ASSISTANT_CHARS = 20000;

export function cleanTitle(value: unknown, fallback = "New chat"): string {
  if (typeof value !== "string") return fallback;
  const title = value.trim().replace(/\s+/g, " ").slice(0, AI_MAX_TITLE);
  return title || fallback;
}
