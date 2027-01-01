# Cubics Brand: Master Sheet

**This file is the single source of truth for Cubics UI.** Every screen, component, and future feature must be built from what is defined here. If something you need is missing, add it here first, then to the tokens, then use it.

| Layer | File | Role |
|-------|------|------|
| Rules (this file) | `docs/BRAND.md` | What the brand is and why |
| Tokens | `src/app/globals.css` (`:root`) and `tailwind.config.ts` | CSS variables and Tailwind names |
| Components (CSS) | `src/app/globals.css` (`@layer components`) | `.btn-*`, `.input-base`, `.card`, `.menu`, `.modal*` |
| Components (React) | `src/components/ui/` | `Modal` (more are added here) |
| Enforcement | `npm run brand:check` (`scripts/check-brand.js`) | Fails on off-brand classes |
| Agent rules | `AGENTS.md` | Tells AI tools and contributors to read this file first |

---

## 1. Philosophy

**Minimal. Functional. Quiet.** The interface disappears so the canvas is the focus.

- **Monochrome.** The accent is black. Everything else is neutral grey. Colour stays restrained: `danger` for errors and `success` for live dots. Chat is monochrome too, including avatars and sent bubbles.
- Borders over shadows. Flat over decorated (the sidebar rail is the one documented exception).
- Small, dense, legible. Nothing animates for more than 200ms.

## 2. Colour

Tailwind's default palette is **disabled**. Only these names exist.

| Token (Tailwind) | CSS variable | Hex | Use |
|------------------|--------------|-----|-----|
| `canvas` | `--color-canvas` | `#ffffff` | Page, card, modal, input background |
| `surface` | `--color-surface` | `#fafafa` | Widget headers, empty states |
| `backdrop` | `--color-backdrop` | `#fafafa` | Canvas background behind tabs (`.canvas-backdrop`) |
| `hover` | `--color-hover` | `#f4f4f4` | Hover fill, chat bubbles, badges |
| `line` | `--color-line` | `#e5e5e5` | **Every** border and divider |
| `line-strong` | `--color-line-strong` | `#d4d4d4` | Card hover border, scrollbar thumb |
| `fg` | `--color-fg` | `#171717` | Primary text, headings |
| `fg-strong` | `--color-fg-strong` | `#000000` | Emphasised text |
| `fg-muted` | `--color-fg-muted` | `#6b6b6b` | Descriptions, secondary info, default icon colour |
| `fg-subtle` | `--color-fg-subtle` | `#a3a3a3` | Placeholders, timestamps, decorative icons |
| `accent` | `--color-accent` | `#000000` | Primary fills, highlights |
| `accent-hover` | `--color-accent-hover` | `#262626` | Hover on accent |
| `accent-soft` | `--color-accent-soft` | `#f0f0f0` | Selected/active fill, text selection |
| `accent-ink` | `--color-accent-ink` | `#000000` | Accent text, links, active labels |
| `accent-ring` | `--color-accent-ring` | `#000000` | Focus ring only |
| `danger` | `--color-danger` | `#dc2626` | Destructive actions and errors only |
| `danger-soft` / `danger-line` | same pattern | `#fef2f2` / `#fecaca` | Error fill / border, danger hover fill |
| `success` | `--color-success` | `#059669` | Presence/live dots and "copied" check only |

Rules
- Body text is `fg`; secondary `fg-muted`. `fg-subtle` is never used for text a person must read to complete a task.
- Filled buttons use `accent` (black) with white (`canvas`) text. Text links and active labels use `accent-ink` (black); focus rings use `accent-ring` (black).
- No colour on card backgrounds. No gradients.
- **Exceptions:** per-user collaboration cursor colours (assigned at runtime), the Google logo SVG, and `bg-black` behind video.

## 3. Typography

**Inter** (`next/font/google`, `--font-inter`), fallback `system-ui, -apple-system, sans-serif`. Mono: JetBrains Mono (URLs, IDs, zoom %).
Antialiased everywhere. Max weight **700**. Tight tracking on headings, normal on body, slightly open on captions.

| Tailwind class | Size | Weight | Line height | Tracking | Use |
|----------------|------|--------|-------------|----------|-----|
| `text-display` | 36px | 700 | 1.2 | -0.02em | Signed-out hero, auth wordmark |
| `text-h1` | 24px | 700 | 1.3 | -0.01em | Page heading (one per page) |
| `text-h2` | 18px | 600 | 1.4 | 0 | Section heading, modal title |
| `text-body` | 14px | 400 | 1.6 | 0 | Default text, buttons, inputs |
| `text-small` | 13px | 400 | 1.5 | 0 | Secondary text, dense UI, toolbars |
| `text-caption` | 12px | 500 | 1.4 | 0.01em | Labels, metadata, timestamps |
| `text-mono` | 12px | 400 | 1.6 | 0 | With `font-mono`: code, IDs, URLs |

- Smallest allowed size is 12px. `text-xs`, `text-sm` and `text-[Npx]` do not exist.
- Wordmark: `.wordmark` (14px / 600).
- Labels are sentence case, not uppercase.

## 4. Spacing and layout

4px base unit; prefer the 8px grid.

| Value | Use |
|-------|-----|
| 4px | Icon-button padding (`p-1`) |
| 8px | Gap between related items |
| 12px | Standard internal padding |
| 16px | Card and section padding |
| 24px | Page horizontal padding (`px-6`) |
| 32px | Major section spacing (`py-8`) |
| 48px+ | Hero / landing |

- **Header:** `.app-header` + `.app-header-inner`: solid white, 56px high, `px-6`, `border-b border-line`. Identical on every page including the room canvas. No blur, no transparency.
- **Page content:** `max-w-4xl` for lists, `max-w-6xl` for grids, centred, `px-6 py-8`.
- **Page heading:** one `text-h1` per page, inside `<main>`.

## 5. Shape, borders, shadow, motion

| Token | Value | Use |
|-------|-------|-----|
| `rounded-sm` | 6px | Buttons, inputs, menu items, alerts |
| `rounded-md` | 8px | Cards, widgets, dropdowns, chat bubbles |
| `rounded-lg` | 12px | Modals, auth panel |
| `rounded-full` | n/a | Avatars, status dots, badges, spinner. Nothing else |

- Nothing larger than 12px.
- Borders are **always** `1px solid line`. Exceptions: the spinner ring (2px) and the translucent-white border of glass UI surfaces.
- Shadows: `shadow-sm` (rest), `shadow-md` (in-flow cards/panels), and the single soft `0 4px 12px rgba(0,0,0,0.08)` shadow on floating surfaces (search bar, menus, tooltips, chat, modal shells). No glow, no colour, no heavier, none on page-level elements.
- Motion: colour/border transitions at **150ms** (`--duration`). Modals: fade + 8px slide-up. Spinner and skeleton pulse are the only looping animations.
- Focus: 2px `accent-ring`, 2px offset on every interactive element (global `:focus-visible`). Inputs: 3px ring, 1px offset, transparent border.
- The canvas has no grid. Its backdrop (`.canvas-backdrop`, token `backdrop` `#fafafa`) is a flat neutral light grey, matching `surface`, so white tabs (`.widget-card`, `shadow-sm`) separate from it by their border and shadow. No gradients anywhere.

## 6. Components

Always use the class or component. Never re-assemble the styles by hand.

### Buttons
Base `.btn` (14px / 500, `px-4 py-2`, `rounded-sm`) plus one variant. Add `.btn-sm` (13px, `px-3 py-1.5`) in toolbars, cards and modal footers.

| Class | Look | Use |
|-------|------|-----|
| `btn btn-primary` | black fill, white text | The main action in a view |
| `btn btn-secondary` | transparent, `line` border | Alternative actions |
| `btn btn-ghost` | transparent, muted text | Cancel, tertiary |
| `btn btn-danger` | transparent, red text, red-50 hover | Destructive with a label |
| `btn-icon` / `btn-icon-sm` | 6px / 4px padding, muted icon | Icon-only (always add `aria-label`) |
| `btn-icon-danger` | icon-only, red on hover | Delete icons |
| `.is-active` on `btn-icon` | `accent-soft` fill, `accent-ink` icon | Toggled state (grid/list) |

One `btn-primary` per view region. Icons in buttons are `w-3.5` to `w-4`.

### Inputs
`.input-base` (`px-3 py-2`, `rounded-sm`, 14px). `.input-sm` for toolbars and dense areas. Labels: `.field-label` above the field. Helper text: `.field-hint`. Errors: `.alert-danger` above the form.

### Cards
`.card` = white, 1px `line`, `rounded-md`, padding `p-4` (`p-3` in dense lists). Clickable: add `.card-interactive` (border becomes `line-strong`, no shadow change). `.card-surface` for inset or secondary blocks.

### Menus and dropdowns
`.menu` container — the glass floating surface (translucent white, backdrop blur and the standard soft shadow), `.menu-item` rows (+ `.menu-item-danger`), `.menu-label` for group headings. `.menu` is also the address-autosuggestion panel, so suggestions use glass too.
- Floating menus use the standard 13px menu text and compact rows, including workspace `…` and account menus. Never reuse `.rail-card` or `.rail-item`: their 300px minimum width and 48px navigation rows belong to the sidebar itself. Workspace action menus are 176px wide (clamped to the viewport); their icons are 16px.

### Modals
Use `<Modal>` from `@/components/ui/Modal`. Never hand-roll a backdrop.
- Props: `open`, `onClose`, `title`, `size` (`sm` 360, `md` 480, `lg` 640, `settings` 880, `wide` 960), `footer`, `flush`, `presentation` (`dialog` by default; `search` for canvas search).
- `lg` (640px) is the maximum for ordinary forms and lists. `settings` is a dedicated 880px-wide, 640px-tall shell for the two-pane settings workspace, capped by the viewport. `wide` is only for embedded-content previews.
- Footer is right-aligned: cancel = `btn btn-ghost btn-sm`, confirm = `btn btn-primary btn-sm`.
- Modal shells use **glassmorphism** (translucent white, backdrop blur, 12px radius, soft shadow) over the transparent backdrop; in-flow content inside remains readable. Settings uses the same glass workspace.
- Backdrop is **transparent** — no dim, no blur; the modal floats directly over the canvas on its glass shell, and clicking outside still closes it. Canvas search uses `presentation="search"`: also transparent, horizontally centered, top-aligned at `clamp(48px, 20dvh, 160px)`. Suggestions grow downward without moving the input; the panel height is capped to the remaining viewport.

### Top HUD (app header)
`AppHeader` (`src/components/AppHeader.tsx`) is a **frameless floating HUD** on every canvas, replacing the sidebar rail. It is **hidden until the canvas `Enter` shortcut opens it** and is dismissed by `Escape` or a click on the canvas. There is **no background bar or border**: only individual elements, `position: absolute` over the canvas.
- **Top-left:** a single icon showing **the space you're currently in** (`.hud-space-btn`; a `SpaceTile` with its normal tile appearance, or a **default grid icon** when at Home; the button itself has no surface). **Hovering** it (or clicking) reveals **space icons only** — no inline names, and **no panel/frame behind them**; the icons keep their own look (brand drop shadow). Hovering a space icon shows its **name as a tooltip** (`.app-tooltip`, opens right). Space icons are **30px tiles inside 40px hit targets, separated by 8px** (vertically and horizontally).
- **Right-clicking a space icon** opens a glass context menu at the pointer (`.menu`, `.menu-item`): **Rename · Members · Settings · Leave · Delete**. Rename, Settings and Delete are **owner-only**; they stay visible but disabled (45% opacity, no hover fill) for other members. The owner cannot Leave (disabled) and signed-out device spaces have no Members/Leave. Members/Settings/Delete of the current space return Home when it disappears. Each action uses the standard `<Modal>` shell.
- **Center:** a **slim search bar** (shared `AddressField` in its `header` variant — type a URL or query to open a Personal tab/web search), `inputId="cubics-global-search"`, `.input-base .input-sm`. It has no placeholder text and keeps its glass border/shadow instead of the input focus ring when focused (`.hud-search`).
- **Top-right:** the Cubics logo mark (`.app-logo`, masked `/logo.png`, 24px), bare (`.hud-logo-btn`). **Click** goes Home; **hover** opens the **account menu** (`.menu`), grouped top to bottom:
  1. **Account** — avatar + name; opens Settings on the Account section. (Signed out: **Sign in**.)
  2. **New space** and **Join space** (the only place these two live — they are not in the space list).
  3. **Switch account** (switches to another signed-in session, or goes to sign-in to add one) and **Log out** (danger). Both hidden when signed out.
  The logo stays the Cubics logo, never a house icon.

`Home` is always the device-local canvas; signed-in spaces come from the account. Settings is intentionally **not** in the HUD (placement TBD).

**Glassmorphism applies across UI surfaces.** The HUD search bar (`.hud-glass`), address suggestions (`.menu.search-suggestions`), menus (`.menu`), tooltips (`.app-tooltip`), cards (`.card`/`.card-surface`), modal shells (`.modal`/`.modal-settings`), settings sidebar/rows, chat dock/panel/composer/bubbles, and the app header use translucent white (`rgba(255,255,255,0.6)`), `backdrop-filter: blur(18px) saturate(160%)`, a translucent-white border, soft shadow and subtle inner top highlight. Tab/webpage content surfaces (`.widget-card`) stay opaque so pages remain readable. Suggestions show up to 10 returned items (fewer if fewer arrive) with no scrollbar; they list every result. Under `prefers-reduced-transparency: reduce` glass surfaces fall back to a solid `canvas` fill. Floating surfaces use an 8px radius; modal shells keep 12px. The **current-space icon** (`.hud-space-btn`), the **Cubics/Home icon** (`.hud-logo-btn`), and the **space list** are **bare**; space icons keep only their own tile appearance. The closed/idle chat keeps its surface dropped (`.chat-panel-idle`).

### Sidebar rail (legacy — no longer rendered)
`SpaceRail` (`src/components/SpaceRail.tsx`), icons in `src/components/RailIcons.tsx`, styles in the `.rail-*` classes in `globals.css`, tokens `--rail-*`. **Removed from the app shell on 2026-12-16; `AppHeader` replaces it.** `RailIcons` (e.g. `SpaceTile`, `HomeIcon`) are still used by `AppHeader`. The detailed spec that follows is retained for historical reference only.
- **Deliberate exception:** the rail follows its own visual spec (white panel, monochrome selection, greyscale gradient space tiles, 17px / 500 labels, 12px row radius). The eye icon sits inside the standard 40px `.rail-toggle` header control, centered with a 16px right inset. Do not use these values outside the rail.
- Three states. **Expanded**: 300px panel. **Collapsed**: 72px strip (the expanded rail minus its text: same 12px gutter around **square 48 x 48 rows**, so the highlight's left edge and the icons sit at the same x, rows and dividers at the same y, so nothing shifts), all icons still visible (nav, spaces, settings) with hover tooltips; clicking an icon runs its action, clicking empty space on the strip expands it. **Hidden**: clicking the eye icon animates the rail width to 0 using the same `--duration` width transition as normal collapse. The rail is clipped while sliding, then visually hidden and made inert. **No logo, panel, border, or visible trigger remains**. While hidden, a stationary mouse pointer in the leftmost **12px** for **550ms** restores the **collapsed 72px rail**, with the normal slide-out/in transition. Crossing the edge briefly or dragging must not trigger it. The reveal listener must not overlay or intercept canvas pointer interactions.
- The eye icon enters hidden state. The hidden state persists across client-side navigation. A global `pointermove` listener is active **only while hidden**; it starts a cancellable dwell timer at the far-left edge and cancels it on exit, while dragging, or when the window loses focus. A keyboard-only, visually hidden `Show sidebar` action becomes visible on focus for accessibility; it is not a persistent UI element. The full rail must remain mounted for animation.
- State lives in `SpaceRail` and a module-level `railState`, so it survives navigation between spaces.
- Header: 64px. **Expanded**: the `cubics` wordmark only (no logo mark), black, with the eye icon on the right that hides the entire rail.
- Signed-out landing is the same Home canvas with device-local data. Settings → Account shows Sign in / Create account only while signed out; cloud collaboration (streaming tabs, shared-space join, chat) requires an account.
- Auth pages use `.auth-brand`: the 32px logo mark beside the lowercase `cubics` wordmark in the same 24px / 700 Geist treatment as the expanded rail header. Sign-in carries no subtitle. **Collapsed**: the logo mark (32px) in a 48 x 48 square button, aligned with the rows; on hover or keyboard focus it gets the row hover fill and the logo swaps to the expand icon (`PanelLeftOpen`), and clicking it expands the rail. The Cubics logo is **never displayed** in hidden mode; edge dwell restores the collapsed rail.
- Rows: 48px tall, 8px gap, 12px radius, 1px transparent border, 12px left padding, 22px line icons (1.5px stroke), 10px icon/label gap, 17px / 500 label.
- Active row: `--rail-accent-soft` fill, `--rail-accent-line` border, `--rail-accent` text, semibold (600) label. **No accent bar**: the grey pill and bolder label carry the active state. Hover: `--rail-hover`.
- Spaces section: a full row like Home and Inbox: `LayoutGrid` icon + "Spaces" label (collapses the list), with a `+` button (creates a space) and the chevron (collapses, rotates -90deg) on the right. In the collapsed rail the row is just the `LayoutGrid` icon with a "Spaces" hover tooltip; clicking it expands the rail and opens the Spaces list. Children hang off a 1px guide line; tiles are 24px. "Join space" is the last child row and uses a plain outline log-in icon (`LogIn`, 1.5px stroke), never a tile.
- Space tile: flat 24 x 24, 8px radius (`rounded-md`), `hover` grey fill, dark grey (`#4b4b4b`) initial or glyph, hairline inner `line` border. No gradients or drop shadows. Uploaded avatars replace the fill.
- A compact white tooltip (28px tall, 8px radius, 13px text, 10px horizontal padding) sits 8px right of the panel for hovered or keyboard-focused rows. Its width follows the label up to 240px and the available viewport width; long labels truncate with an ellipsis. Tooltips never inherit navigation-row sizing or accept pointer events.
- Footer: Settings row opens `SettingsModal` with the dedicated `settings` size. A 208px left navigation groups Profile, Notifications and Security under Workspace, and Account, Emails and Schedules under General. Account is the default working section; the others are selectable, explicitly labelled coming-soon placeholders with no fake controls.
- The settings workspace uses `.settings-*` layout classes: a quiet `surface` sidebar, 36px navigation rows with 16px icons and a monochrome active marker; a white right pane with 32px inset, section heading/description, subtle row dividers, and a pinned action footer. Account retains photo upload, validated username, read-only email and member-since information. Photo is a 64px rounded square. Buttons use the standard `btn` classes. Switching sections preserves the account draft while the dialog stays open.
- On narrow viewports (640px and below), settings navigation becomes a horizontally scrollable top strip. The right pane scrolls independently and its action footer remains reachable. The shared `Modal` supplies backdrop/Escape dismissal; the settings shell supplies its labelled close control and restores focus to its opener.

### Canvas camera
- The canvas is a viewport, not a scroll container: `<main>` is `overflow: clip`, content lives in one world layer moved with `transform`, and the grid is painted on the viewport and moved with it. Wheel, trackpad scroll, space and focus can never move it.
- Drag-pan changes the view; the wheel, pinch and ctrl/cmd+wheel zoom at the pointer (once per frame); so do the zoom controls. When the rail resizes the camera shifts by the same amount so nothing moves on screen.

- Canvas programmatic focus is an input-routing detail, not whole-canvas selection: `.canvas-backdrop:focus` has no outline or box shadow. Interactive controls retain their normal focus indicators.
- **Directional tab navigation (M10.02/M10.03/M12.06):** unmodified WASD or arrow keys, one step per press, only while the canvas/body has focus. Choose from the viewport center, considering every tab center in the requested half-plane, with a continuous distance/alignment score; no distance limit. Keep zoom and center the chosen tab. While a transition is running, subsequent presses choose from its intended destination, immediately retargeting from the current rendered camera position. No candidate means no movement. Camera transitions use a single 180ms ease-out animation frame loop; reduced-motion centers immediately. Pan, zoom, resize, widget interaction, focus loss and room changes cancel the transition. Inputs, sidebar controls, browser guests, dialogs, IME, modifiers, held-key repeats and active drags never trigger navigation. No browser reload, automatic page focus, URL/history change, remote control grant or shared camera message accompanies a move.

- **Camera performance (M10.02/M11.04):** pointer movement is coalesced to one camera write per animation frame. An active canvas drag holds deferred work even while the pointer is stationary. Cold browser guests start one at a time after 300ms of camera quiet and a browser idle slot, nearest first; guests already mounted remain mounted. Stream visibility updates are batched after motion settles. Widget bodies use layout/style/paint containment and automatic offscreen content skipping while retaining DOM/browser identity. Pages stay mounted and no pause/mute or permission changes accompany a camera move. Pan, zoom and WASD keep live content (no snapshots); only a dragged tab blanks in place of the old still (ADR-0019).

- **Combined zoom/pan (M10.01–M10.03):** pan, wheel/pinch and zoom controls compose in input order into one pending camera pose, painted once per frame. Pointer-anchored zoom preserves the point under the cursor, including while dragging the canvas. The HUD updates directly; React tab-scale/stream-quality metadata commits after 300ms of camera quiet and a browser idle slot. Before widget interaction, pending input is flushed and the actual scale is synchronously committed so drag/resize coordinates stay correct. Zoom is held constant during widget drag/resize. Cold-start, privacy and keep-alive behavior stays unchanged.

- **Always-live camera (ADR-0019, 2026-12-20):** pan, wheel/pinch zoom, the zoom slider and WASD never hide tab content and never substitute snapshots; the camera transform stays compositor-only (`translate3d`, `will-change: transform`) and card shadows are dropped during motion. Dragging a tab deliberately blanks **only that tab** (the `.dragging` class is per card), replacing the old still; other tabs keep their content. Resizing is always live: it never receives `.dragging`, and the guest is given its measured layout width/height so the page reflows with the box.

### Chat
- Bottom-right of the canvas, 320px wide, inset 16px and clamped to the available viewport. `.chat-dock` owns positioning; it never offsets with the left sidebar.
- Open chat is **one glass card** (translucent white, backdrop blur, 1px translucent-white border, 8px radius, 12px inner padding, a single outer shadow). Its children are transparent, so top and bottom corners round identically; there are **no shadows on any element inside the chat** (composer, menus, history). The history fills the remaining space and always scrolls to the newest message. Closed notifications keep the same footprint but are transparent (`.chat-panel-idle`) so the canvas shows through and never intercepts gestures.
- Chat header: icon-only mode switch (`.chat-mode-switch`, 24px target, message icon for space chat / sparkle for AI chat) followed by the space name, never a generic “Room chat” label. In AI mode the right side adds New chat and **History** (formerly Saved chats) icon buttons. History opens a lighter translucent 256px glass popover inside the chat dock (so it blends with the dock instead of stacking another opaque white panel); hovering a row reveals a delete button at the right, which removes the chat after server confirmation. Active chat rows are highlighted.
- Message: 28px avatar (`.chat-avatar`, photo or a neutral grey initial) + caption row (`.chat-meta`: name and time in `fg-muted`, 12px) + bubble (`.chat-bubble`, 12px radius, 13px text, standard `line` border). Names truncate; long messages and unbroken URLs wrap; line breaks are preserved. Own messages use `.chat-msg-self` (avatar on the right, caption/bubble right-aligned) with a near-white `hover` bubble and `fg` text; other messages align left. System messages are centered muted pills (`.chat-status`).
- Composer (`.chat-composer`): inset inside the dock with a 12px margin, own 1px `line` border, 8px radius and canvas fill, **no inner inset shadow**. `.chat-input` sits on its own line with zero horizontal padding (`min-height: 34px`), so text aligns with the composer bar; placeholder is “Message the space...” / “Ask AI…”. `.chat-composer-bar` holds capture (AI only, bottom-left), the borderless model selector, a three-dots button (`.chat-more`, menu with **BYOK** and **New chat**) and the round send/stop button at bottom-right. Round send/stop is a chat-only radius exception.
- **AI model picker:** only the user's selected models appear. The menu opens upward at the composer's full width, uses the glass `.menu` surface with no shadow, and is tall enough for long lists (`min(360px, calc(100dvh - 180px))`). Each option shows the **model name first** in standard text and the **provider/connection name below** in smaller `fg-subtle` text, with no bullet separator; the active model shows a check.
- **AI chat (BYOK, ADR-0020/0021):** the switch before the space name toggles a separate thread. In AI mode the header adds New chat and History controls; the History menu lists the signed-in account's chats and the newest opens by default; deleting the active chat clears the panel. The three-dots menu opens Settings → Model providers (BYOK) and starts a new chat. A camera icon (`.chat-attach`) captures every tab with content into one contact-sheet image (webviews, stream frames, posters; no headers/placeholders/Cubics UI); there is no attachment preview chip — clicking again removes the capture, sending with it armed recaptures the latest tabs, and the image is never stored in history or the database. While generating, send becomes a round stop button (`.chat-stop`) that aborts the stream and keeps partial text. The AI prompt never mentions screenshots; a natural fallback question is used when no text was typed. Settings → **Model providers** follows the Copilot interaction model: restrained provider cards (icon, name, type, status, models) with Test, Refresh models, Edit and Remove; **+ Add provider** opens a searchable glass menu of Custom endpoint, Anthropic, Azure OpenAI, Microsoft Foundry, Foundry Local, Ollama (local), and OpenAI, each with a provider-specific form. Local providers may use loopback HTTP; remote endpoints stay public HTTPS; keys and custom headers stay main-only. Adding a provider opens **Select models** (search, checklist, select all/clear, manual ID/name, Save selection); discovery never auto-activates models, refreshes preserve selections, and only selected models appear in chat. AI replies stream into the panel and render as safe markdown (bold, italic, strikethrough, inline/fenced code, headings, lists, quotes, tables and http(s)/mailto links; raw HTML is text); AI replies are plain text only — no avatar, bubble, name, or time meta. AI chat is never broadcast; text is saved to the account, newest 200 messages per chat, and no keys are stored server-side.
- The history scrollbar is transparent (still scrolls).
- Closed: each new message from someone else or yourself appears for 5s, then fades out (500ms), individually. Several can be visible at once; opening or closing the chat never cuts a message's timer short.
- `/` opens the composer (focused) and shows the whole history, scrollable. `Enter` sends and hides everything again; `Esc`, a click on the canvas, or the input losing focus closes it; while it is closed new messages show for 5s and fade, in the same spot as the open history (the composer stays mounted but invisible so nothing shifts).

### Tabs
- Browser tab chrome is deliberately minimal, in a single Safari-like row: **Close (X)** on the far left, **Back and Forward**, a centered URL field, and a **circular live toggle** on the far right. **Reload** is inside the rightmost end of the URL field. There is no maximize button, trash button, second address toolbar, grip icon, title label, clear-cache/export/backup button, or other profile-management action inside the tab header. The header background remains the drag handle, but the pointer over it is a **normal arrow** (no grab/hand cursor).
- **Close (X)** deletes the tab; it uses the danger icon-hover treatment and never sits beside the other controls as a separate footer action.
- **Duplicate** is the rightmost icon button in the tab header (copy icon, standard icon-button treatment). It creates a new tab with the same destination and slightly offset geometry; Personal tabs read the latest destination from the encrypted vault and Live tabs read the current guest URL.

- **New tab size**: a newly created tab adopts the current viewport's width and height (the same dimensions it would have maximized), centered on the canvas at normal geometry — it looks like the fullscreen layout but is not maximized.
- **Maximize**: **double-click the header background** (never the URL field or a control) to put the Cubics window into OS fullscreen and lay that tab out to fill the whole screen at scale 1 (the canvas camera transform is suspended while maximized); double-click again or leave fullscreen to restore its position, size and camera. The tab is **not** scaled: it renders at the display's natural resolution with the normal, unscaled tab header, so every tab looks identical fullscreen regardless of canvas zoom. The zoom HUD and room chat are hidden while maximized. Restoring a tab exits the tab's fullscreen view only; in the desktop app the Cubics window stays in OS fullscreen. It is a local, per-device view only — it never resizes the shared canvas geometry or broadcasts to other members.
- **Live (dot-only toggle, immediately outside the URL field)**: grey dot when off, green dot when live; no outer ring. It sits beside the right edge of the tab search bar. **Personal and streaming are one tab, not two types**. In a cloud space a newly created tab is a **streaming tab** and starts streaming immediately; device-local Home tabs stay Personal and never sync. Clicking the circle **pauses** streaming in place — the tab (and the owner's page) stays open, only the broadcast stops, and other members see **“<name> paused sharing this tab”**. Clicking again resumes. The circle is disabled while someone else hosts. Cloud spaces create **streaming tabs only** — there is no Private-tab option or picker; legacy cloud Private tabs render an inert “Private tabs were retired” notice. Device-local Home creates local tabs only and has no live control (the header circle is hidden). Collaborative Shared tabs and viewer remote control are retired. Clicking anywhere on a tab (header, body or guest page) raises it to the front.
- **Back/Forward** track the guest page's full session history, including same-document entries from sites (SPA video/page changes). Back and Forward call the page's own History API so internal state and playback are preserved; navigating somewhere new clears Forward like Chrome.
- The URL field normally shows only the safe hostname, e.g. `google.com` or `figma.com`, centered. On click/keyboard focus it shows the entire permitted URL, aligns text to the left, and selects all for instant replacement. Enter navigates, Escape cancels. Do not submit a truncated hostname when a full URL is available. Viewers never receive or reveal another member's private Personal/Live URL; the server-owned redaction rules remain authoritative.
- Typing in the URL field shows a suggestion list after a 200ms debounce: matching open tabs (globe icon), local in-memory history (history icon), then remote search phrases (search icon) in a standard `.menu`. Arrow keys move, Enter accepts, Escape dismisses. Tab/history rows navigate; search rows open Google results. Remote suggestions are fetched by Electron main only (Google first, silent DuckDuckGo failover), never from the renderer, and URL-shaped input is never sent to a provider. Selecting search text with Enter also searches when the text is not a valid URL.
- This single toolbar is shared by Personal and streaming browser widgets. Its background remains a drag handle, while interactive controls are excluded from canvas dragging. Streaming start/stop is the circular icon-only control at the right of this toolbar (grey off, red live); never add a floating label, status text or second toolbar in the page body. The default transport is direct peer-to-peer (ADR-0018), so streaming needs no media server. Advanced browser privacy/recovery actions belong in a separate settings surface (M05.06), never crowded into tab controls.
- `Enter` on the canvas focuses the persistent top app-header search bar (`AppHeader`'s `AddressField` in its `header` variant, `inputId="cubics-global-search"`) instead of opening a floating modal. Suggestions appear inline below the field using standard menu rows. Enter submits a search or URL directly: a streaming tab in cloud spaces, or a device-local tab in Home. The Tab key does the same with no picker. Shortcuts ignore editable controls, buttons, open dialogs, modifier chords, repeats and IME composition.

### Widgets (canvas)
`.widget-card` > `.widget-card-header` (surface fill, grip icon, `text-small font-medium` title, `btn-icon-sm` actions) + `.widget-card-body`. Hover border becomes `line-strong`.

- **Personal tab keep-alive:** Mount Electron `<webview>` lazily when the tab first approaches the viewport (600px margin), then leave it mounted as the canvas pans or zooms away. Do not replace a live guest with a placeholder on off-screen changes: that destroys the current page (e.g. Twitch), playback, scroll position and navigation history and falls back to the original URL. Chromium may throttle its background work, but Cubics must preserve the guest until widget deletion or leaving the room. Streaming viewers can pause their subscription off-screen without destroying the host's page.

### Feedback
`.spinner`, `.skeleton`, `.alert-danger`, `.status-dot`, `.badge`, `.divider` (labelled rule, e.g. "or").

### Auth
`AuthShell`, `AuthField`, `AuthError`, `AuthDivider`, `GoogleButton`: centred `text-display` wordmark, `.card rounded-lg p-8` panel (no shadow), full-width default-size buttons.

## 7. Content and iconography

- Icons: the sidebar rail uses the custom 1.5px line icons in `RailIcons.tsx` (22px); use **Material Design** (`react-icons/md`) or **lucide-react** elsewhere. Sized `w-3.5`/`w-4` inline and `w-5` in empty states. No emoji anywhere. Use an icon component (`MdClose`), not a character (`×`).
- Copy: short, plain, **sentence case** everywhere: "New room", "Join room", "Widget library".
- Use "..." for in-progress states ("Creating...").

## 8. Do not

- Use colour utilities outside the token table (`text-zinc-*`, `bg-blue-*`, hex in `className`)
- Use radius over 12px, shadows heavier than `md`, gradients, or borders thicker than 1px
- Use `text-xs`, `text-sm`, `text-[Npx]`, or weight 800/900
- Animate longer than 200ms
- Hand-build modals, dropdowns, buttons or inputs
- Use emoji

## 9. Adding to the system

1. Need a new colour, size or component? Edit **this file** first.
2. Add the token in `globals.css` + `tailwind.config.ts`; add the class under `@layer components` or a React component in `src/components/ui/`.
3. Run `npm run brand:check` and `npm run typecheck`.

## 10. Not yet defined

Dark mode (`next-themes` is installed but there are no dark tokens), mobile/responsive app shell, data-visualisation colours. Define them here before building.
