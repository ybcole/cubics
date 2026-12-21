# ADR-0022 — Multi-style BYOK providers and custom OpenAI/Anthropic endpoints

- **Status:** Accepted in source 2026-12-20
- **Work:** M05.13

## Context

The first BYOK implementation only spoke OpenAI Chat Completions and only to
fixed presets. Users need niche aggregators (e.g. Token Harbor-style gateways)
and the newer request shapes: OpenAI **Responses** and Anthropic **Messages**.
A custom base URL is the only practical way to cover long-tail providers, but
it introduces SSRF risk because the main process sends the user's key there.

## Decision

1. **Three request styles:** `chat` (`POST {base}/chat/completions`),
   `responses` (`POST {base}/responses`) and `anthropic`
   (`POST {base}/messages`, `x-api-key` + `anthropic-version`).
   Presets declare which styles they support; OpenAI offers chat/responses,
   Anthropic offers messages, gateways offer chat.
2. **Custom HTTPS endpoint:** users add provider `custom` with a base URL,
   model and key. The base URL is stored as non-secret config; the key remains
   OS-encrypted.
3. **SSRF guard before every request:** HTTPS only; no credentials, query or
   fragment; reject localhost/`.local`/`.internal`/metadata names; reject
   private, loopback, link-local, CGNAT, benchmark and multicast IPs including
   DNS results; refuse redirects; cap response size and time. Residual DNS
   rebinding risk is accepted for a desktop BYOK tool and documented.
4. **Same safety envelope:** 24→200 messages, 12k chars/message, 100k total,
   45s timeout, 200KB response, status-mapped errors with no request details.
5. **Keys never leave the device.** Custom endpoints do not change that: the
   renderer never sees a key, and Cubics servers are not in the media/text path.

## Consequences

- Token Harbor-style gateways work immediately if they expose one of these
  shapes at a public HTTPS base URL; providers with bespoke APIs need adapters.
- A user can deliberately point at their own infrastructure, but not at private
  networks or cloud metadata.
- Settings show provider, style, model and (for custom) the base URL so the key
  destination is visible.

## Rollback

Remove the custom provider option and extra styles; stored custom entries can
be removed in Settings or by deleting `ai-keys.json`. No schema change.
