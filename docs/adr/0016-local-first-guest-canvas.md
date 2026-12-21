# ADR-0016: Local-first guest canvas and optional sign-in

- Status: Implemented; native device acceptance pending.
- Date: 2026-11-22
- Owners: Cubics product and security
- Related: [ADR-0001](0001-desktop-cloud-trust-boundary.md), [ADR-0009](0009-in-app-guest-auth.md), [ADR-0013](0013-heavy-site-motion-isolation.md)
- Superseded in part by [ADR-0018](0018-free-first-tab-streaming-transport.md): collaborative Shared tabs are retired; only Personal and streaming tabs remain.

## Context

Cubics must open on Home for everyone, not on a login screen. Signed-out visitors must be able to use the canvas normally, with all of their data stored on the device. An account is optional: Settings offers sign-in or account creation only when the visitor is signed out, and signing in is what enables cloud sync and collaboration.

Clerk remains the cloud identity. Local mode must not create a shadow cloud account, must not upload local metadata, and must not weaken the existing Personal-tab isolation.

## Decision

- `/` is the landing route for everyone. A signed-in account still resolves to its cloud Home. A signed-out visitor renders `LocalHome`, the same canvas component in local mode, with the fixed device-local room `local-home`.
- Local spaces, widget titles/geometry, and camera state live in `localStorage` under `cubics:local:*`. They are never sent to an API, socket, or LiveKit.
- Local Personal browsing uses a device-local guest scope represented by the sentinel `"local"`. The Electron main process accepts that sentinel only from the trusted top-level renderer and only after the same native-caller check as cloud partitions. It issues `persist:cubics-personal-local` / `persist:cubics-tab-local-*` / temporary `cubics-shared-local-*` profiles through the existing issued-partition allowlist. Personal destinations continue to use the OS-encrypted `PersonalNavigationVault`; no destination is written to `localStorage`.
- Local vault reads/writes/export/import/forget use a local scope with `userId: "local"` and never call `/v1/identity`, the owner-only personal-vault API, or any cloud cleanup endpoint. Cloud cleanup is reported as unavailable.
- Cloud-only features remain behind an account: Live and Shared tabs, shared-space creation/join, chat/collaboration, cloud sync and account/profile settings. Attempting them signed out prompts for sign-in instead of silently creating cloud state.
- Settings always opens. Its Account section mounts the real account form only when signed in; signed out it shows "Sign in" and "Create account" links to `/sign-in` and `/sign-up`. Those pages keep the existing branded auth shell and Google flow.
- Signing in does not upload or delete local data. The cloud Home opens; local data remains on the device. Automatic local-to-cloud migration is not part of this decision.
- Signed-in `/spaces/[id]` remains the cloud canvas. A signed-out visit to a cloud space URL redirects to `/`; local mode is not addressable as a cloud room.

## Security and privacy

- `"local"` cannot collide with a Clerk user ID (`user_...`). The main process still verifies the caller with `isTrustedRenderer` and still tracks issued partitions before a guest can attach.
- A guest webview never receives the host preload or the ability to request partitions; only the trusted canvas renderer can.
- Local Personal URLs are encrypted by the OS-backed vault. Local widget/space metadata is unencrypted browser localStorage and is therefore device-local, not secret at rest beyond the OS account; no cloud copy exists.
- Clearing local browser data removes local profiles; Settings/Personal flows can clear the local vault. There is no historical cloud record to scrub for local mode.

## Consequences

- Signed-out users get Home instantly and keep their work across restarts on the same device, but local data is not backed up and does not follow them to another device.
- Local spaces are currently limited to the local Home; creating/joining shared spaces requires sign-in. Live, Shared and collaboration features require sign-in. This is an explicit product boundary, not a failure of local mode.
- If account features are later offered offline, they need a separate sync/migration design that preserves the privacy and authoritative-cloud invariants.

## Rollback

Remove the `cubics:local:*` keys, clear the `local` browser partitions through the existing local-data flow, and restore `/` to the sign-in redirect. No database schema, cloud data, or migration is involved. Revert the local-sentinel branches in the main-process partition and vault handlers with the same change.
