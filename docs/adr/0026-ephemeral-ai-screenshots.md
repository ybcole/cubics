# ADR-0026 — Ephemeral canvas screenshots for AI

- **Status:** Accepted in source 2026-12-21
- **Work:** M05.17

## Context

Users want to ask AI about what is on the canvas. Screenshots can contain
sensitive tabs, URLs and messages, and storing image blobs in PostgreSQL or
object storage would make the database heavy and increase privacy/retention
obligations.

## Decision

1. **Explicit, user-initiated capture.** A camera icon in the AI composer
   captures only the visible **tab content**.
2. **Contact sheet of every tab.** The renderer groups all
   `[data-capture-content]` elements by `data-capture-tab`: webviews via
   `capturePage()`, live stream `<video>` frames, and posters. Off-screen Home
   webviews are force-mounted for the capture (`cubics:capture-start` /
   `cubics:capture-end`), off-screen cards are forced to render
   (`content-visibility: visible`), and guests are awaited until their URL has
   loaded (up to 4s) before capturePage runs. Captures are laid out in a compact
   grid (1 tab: one cell; 2–8: two columns; 9+: three columns) whose longest
   edge is capped at 3072px, then encoded as JPEG (~0.82). Browser headers,
   placeholders, empty tabs, HUD, chat, remote cursors and the Next.js dev badge
   are never part of the image. If no tab has content, capture reports “No tab
   content to capture.”
3. **Ephemeral, never stored.** The image exists in renderer memory as an armed
   capture, is recaptured immediately before sending so the latest tab content
   is used, is sent with exactly one AI request from the main process, and is
   discarded. It is never written to PostgreSQL, Supabase Storage, disk or
   logs. Chat history stores only the user text (or the word “Screenshot” when
   no text was typed); no schema change is required.
4. **Provider vision adapters.** The outbound user turn carries:
   - Chat Completions: `image_url` with a data URL.
   - Responses: `input_image`.
   - Anthropic Messages: base64 `image` source block.
   `parseImageInput` accepts only PNG/JPEG/WebP data URLs, checks magic bytes
   and caps decoded size at 4 MB (6 MB base64).
5. **Privacy.** Screenshots are sent only to the user's configured provider
   with their BYOK key; Cubics servers never receive them. Capture is never
   automatic and the preview can be removed before sending.

## Consequences

- No database growth, no new schema, no image retention.
- Screenshots are not restored from history and cannot be re-sent later; the
  conversation text remains.
- Vision depends on the selected model. A provider 400/422 caused by image
  content is mapped to “This model doesn't support image capture. Choose a
  vision-capable model or remove the screenshot.” and the attachment is
  restored so the user can retry with another model.
- Capture depends on each guest's `capturePage()`; a guest that cannot be read
  is skipped. Empty/placeholder tabs are intentionally excluded. The outbound
  prompt never mentions screenshots or contact sheets; it treats the image as
  the visible tab content and uses a natural fallback question when the user
  typed nothing.

## Rollback

Remove the composer camera, capture IPC and image content parts. Existing text
chat/history and credentials are unaffected.
