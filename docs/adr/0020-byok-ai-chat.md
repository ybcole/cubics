# ADR-0020 — BYOK AI chat (local keys, direct provider calls)

- **Status:** Accepted in source 2026-12-20
- **Work:** M05.09, M05.10

## Context

Spaces need an optional AI assistant alongside the human chat. Cubics has no
model credentials of its own and must not become a proxy for user prompts or
keys: that would create a new data controller, a billing surface and a secret
custodian. The product owner selected **BYOK only** for the first version.

The AI thread must be separate from space chat (never broadcast), and the chat
header should show the space name with a switch control rather than a generic
"Room chat" label.

## Decision

> Superseded in part by [ADR-0024](0024-copilot-style-provider-connections.md):
> provider connections now own many models and use provider-specific forms.

1. **Keys live in the Electron main process only.**
   - `electron/ai-byok.cjs` stores provider keys encrypted with
     `safeStorage` in `userData/ai-keys.json` (`0600` file, `0700` directory).
   - The renderer receives metadata (`provider`, `label`, `model`) and can add
     or remove entries; it can never read a key back. Keys are never emitted to
     the socket, Supabase, logs or Cubics servers.
   - If OS encryption is unavailable, adding keys is refused.
2. **Direct, allowlisted provider calls.**
   - Only OpenAI-compatible presets are supported (OpenAI, Groq, Mistral,
     OpenRouter, Together, DeepSeek, xAI), with a fixed HTTPS base URL per
     provider and a user-chosen model name.
   - Requests are made from the main process (no CORS workaround in the
     renderer), bounded to 24 messages / 8k chars each / 32k total, a 45s
     timeout, and a 200KB response cap. Errors are mapped to short messages
     that never include request bodies, headers or the key.
3. **AI chat is a separate thread.**
   - The chat header shows the space name with an icon-only switch before it;
     clicking toggles space chat ↔ AI chat.
   - AI messages are never sent over the realtime service. Space chat is
     unchanged. Persistence is account-scoped in Postgres per ADR-0021
     (text only; keys never leave the device).
   - The composer shows a model dropdown (the user's configured BYOK entries)
     and an "Add key" action that opens Settings → AI keys.
4. **Settings owns key management.** A dedicated AI section lists configured
   entries and lets the user add a provider/model/label/key or remove an entry.

## Consequences

- No Cubics billing, key custody or AI prompt storage. Prompts go only to the
  provider the user chose.
- AI chat requires the desktop app (secure key storage and unrestricted
  outbound calls); web-only builds show an explanatory empty state.
- Keys are not backed up or synced; switching devices requires re-adding them.
  Rotating a key means remove + add.
- Thread persistence is defined by ADR-0021 (account-scoped cloud text with a
  rolling 200-message window).

## Rollback

Remove the AI section, chat switch and IPC handlers; the encrypted key file
remains device-local and can be deleted. No schema or cloud migration exists.
