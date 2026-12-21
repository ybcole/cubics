# ADR-0021 — Account-scoped AI chat history with rolling 200-message threads

- **Status:** Accepted in source 2026-12-20; migration not applied (staging/review pending)
- **Supersedes in part:** ADR-0020 (AI thread kept in memory only)
- **Work:** M05.11, M05.12

## Context

BYOK AI chat shipped with an in-memory, device-local thread. The product owner
now wants saved chats tied to the signed-in account: new chats are always
saved, and each chat keeps only its newest 200 messages. Keys must remain
device-local and must never reach Cubics servers.

## Decision

1. **Cloud text only.** Two tables: `AiThread(id,userId,title,createdAt,updatedAt)`
   and `AiMessage(id,threadId,role,content,createdAt)` with cascade deletes and
   indexes `(userId,updatedAt)` / `(threadId,createdAt)`. No keys, provider
   headers, token streams, attachments or model parameters are stored.
2. **Rolling 200-message window.** After each completed turn the API inserts the
   user message and (when available) the assistant reply in one transaction,
   then deletes rows beyond the newest 200 for that thread. One prune per turn,
   never per token.
3. **Bounded accounts.** 100 threads per user; creating a new chat at the cap
   retires the least recently updated thread (messages cascade). Titles are
   derived from the first user message and can be renamed.
4. **Authorization.** Every route uses Clerk `auth()` and scopes queries by
   `userId`; thread ownership is re-checked for reads, renames, deletes and
   appends. Table owner (Prisma) writes; RLS is enabled with zero policies as
   defense-in-depth for the Data API, matching the existing core-table policy.
5. **UI.** The chat switch keeps space chat separate. In AI mode the header adds
   new-chat and saved-chats controls; selecting a chat loads it, and the newest
   chat opens by default. The composer's BYOK dropdown is unchanged.
6. **Provider calls remain direct.** The Electron main process still calls the
   user's provider with the OS-encrypted key; the server only stores the text
   pair returned to the renderer.

## Consequences

- Prompts and replies now leave the device. The UI, privacy docs and retention
  policy must say so; users need deletion (route exists) and should be told that
  database backups may retain rows until expiry.
- Storage is negligible: 200 messages ≈ 150–200 KB per chat; 100 chats per
  user. The real obligations are privacy, moderation/abuse and backup expiry,
  not compute or egress.
- No offline history and no cross-device conflict resolution; the server is the
  single source of truth while signed in.
- BYOK keys remain local; losing a device still requires re-adding keys, but
  history follows the account.

## Rollback

Stop writing history and drop `AiMessage`/`AiThread` (migration rollback). The
UI reverts to an empty chat; BYOK keys and provider calls are unaffected.
