# ADR-0024 — Copilot-style provider connections for BYOK

- **Status:** Accepted in source 2026-12-21
- **Supersedes in part:** ADR-0020/0022 (one stored entry per model) and the single generic form
- **Work:** M05.15

## Context

The first BYOK implementation stored one entry per model and rendered one
generic form. GitHub Copilot's Settings → Model providers instead models a
**provider connection** with many models, provider-specific forms, a searchable
add menu, connection status, test/refresh/edit/remove actions, and local
runtimes without API keys.

## Decision

> Model storage is refined by [ADR-0025](0025-discovered-vs-selected-models.md):
> connections keep a discovered catalog and a separate selected list.

1. **Connections own models.** Store v2: `{id,type,name,baseUrl,wireApi,
   authMode,models[],azureDeployment?,azureApiVersion?,keyEnc?,headersEnc?}`.
   v1 files migrate on read into one connection per legacy model; encrypted
   keys are preserved. Chat selects `{connectionId, model}`.
2. **Provider-specific configuration.** Custom endpoint, Anthropic, OpenAI,
   Azure OpenAI, Microsoft Foundry, Foundry Local and Ollama have dedicated
   forms and defaults. OpenAI/custom choose Chat Completions or Responses;
   Anthropic uses the Messages API; Azure uses deployment + API version;
   Foundry supports API key, Azure CLI or no auth.
3. **Explicit local policy.** Foundry Local and Ollama may use `http://` only on
   loopback hosts (`localhost`, `127.0.0.1`, `[::1]`). Remote/custom endpoints
   remain public HTTPS with private/loopback/metadata/DNS checks.
4. **Credentials stay main-only.** Keys and custom headers are encrypted with
   safeStorage; the renderer sees `hasKey`/`hasHeaders` and masked edit state,
   never values. Azure CLI tokens are acquired in main via `az account
   get-access-token` and cached until expiry.
5. **Connection lifecycle.** Add/edit/test/refresh models/remove; manual model
   ids; statuses: connected, configured, auth failed, unreachable, models
   unavailable. Saving never claims “connected” without a successful probe.
6. **Transport hardening.** DNS results are rechecked and pinned for HTTPS,
   redirects are refused, response bodies are read with byte caps, SSE buffers
   and events are capped, requests are abortable, and generation calls are
   never retried (avoids duplicate billed output). Model-list requests may be
   retried.

## Consequences

- Existing saved BYOK entries keep working through migration; users can edit
  them in the new UI and add discovered models.
- Azure CLI authentication depends on an installed, signed-in `az` binary;
  errors are surfaced rather than faked.
- Model discovery varies by provider; manual ids and per-connection models are
  first-class.
- Custom headers can carry secrets, so they are encrypted with the key.

## Rollback

Keep v2 reads and remove the new UI/actions; keys remain encrypted. A v1 writer
can be restored by mapping each connection to its first model.
