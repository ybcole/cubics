# ADR-0023 — BYOK validation, model discovery, streaming and retries

- **Status:** Accepted in source 2026-12-20
- **Work:** M05.14

## Context

BYOK chat previously saved any syntactically valid key, used hard-coded model
hints and waited for complete replies. That is below the standard users expect
from AI clients.

## Decision

> Superseded in part by [ADR-0024](0024-copilot-style-provider-connections.md):
> validation, model discovery and streaming remain, but generation calls are
> no longer retried and connections own multiple models.

1. **Validate on add.** Before persisting, the main process reads
   `GET {base}/models` with the draft key. If that endpoint is restricted
   (401/403/404/405), a **one-token completion** probes authentication before
   rejecting; a rejected probe reports "provider rejected this API key", while
   an authenticated probe is saved as **unverified**. Custom providers may
   choose their auth header (Bearer, `x-api-key`, `api-key`) and users can opt
   to save without testing when a gateway rejects all probes.
2. **Model discovery.** Settings exposes “Load models” using the draft key and
   fills the model datalist; a successful add also returns the model list. The
   model field remains editable because gateways vary.
3. **Streaming replies.** Main streams SSE from Chat Completions
   (`choices[].delta.content`), Responses (`response.output_text.delta`) and
   Anthropic Messages (`content_block_delta`/`text_delta`) over an IPC channel
   keyed by request id. Gateways that ignore `stream=true` and return JSON are
   handled; the renderer updates the assistant bubble as tokens arrive.
4. **Retries.** 429/500/502/503/504 retry up to three times with exponential
   backoff and jitter, honoring `Retry-After` (capped at 4s). Redirects remain
   refused; auth failures are never retried.
5. **Keys stay main-only.** Validation and streaming use the same decrypted
   key path; the renderer still never receives key material.

## Consequences

- Adding a key now needs network access and takes a provider round trip; a
  provider outage surfaces instead of storing an unusable key.
- Model lists can be large or absent; the UI caps and falls back to manual
  entry.
- Streaming errors may leave a partial bubble; partial text is not treated as
  a completed saved reply unless the stream finished successfully.
- Provider-specific betas/headers beyond Anthropic version remain future work.

## Rollback

Stop calling validation/streaming and return to the single non-streaming call;
the stored key format is unchanged.
