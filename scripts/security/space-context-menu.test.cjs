"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const read = p => fs.readFileSync(path.resolve(__dirname, "../../", p), "utf8");

test("Right-clicking a space icon opens a five-item context menu", () => {
  const header = read("src/components/AppHeader.tsx");
  assert.match(header, /onContextMenu=\{\(e\) => \{/);
  assert.match(header, /setSpaceMenu\(\{ space, x: e\.clientX, y: e\.clientY \}\)/);
  assert.match(header, /const menuSpace = spaceMenu\?\.space \?\? null/);
  for (const label of ["Rename", "Members", "Settings", "Leave", "Delete"]) {
    assert.match(header, new RegExp(`>\\s*\\n?\\s*${label}\\s*\\n?\\s*<`));
  }
});

test("Owner-only actions are greyed out (still visible) for non-owner members", () => {
  const header = read("src/components/AppHeader.tsx");
  // Ownership is the Clerk user id for cloud spaces, the local user for device spaces.
  assert.match(header, /space\.ownerId === user\.id : space\.ownerId === LOCAL_USER_ID/);
  // Rename / Settings / Delete: owner only.
  assert.match(header, /disabled=\{!menuOwner\}\s*\n\s*onClick=\{\(\) => openSpaceDialog\("rename"/);
  assert.match(header, /disabled=\{!menuOwner\}\s*\n\s*onClick=\{\(\) => openSpaceDialog\("settings"/);
  assert.match(header, /disabled=\{!menuOwner\}\s*\n\s*onClick=\{\(\) => openSpaceDialog\("delete"/);
  // Owners cannot leave; signed-out local spaces have no membership UI.
  assert.match(header, /disabled=\{!signedIn \|\| menuOwner\}/);
  assert.match(header, /disabled=\{!signedIn\}\s*\n\s*onClick=\{\(\) => openSpaceDialog\("members"/);

  const css = read("src/app/globals.css");
  assert.match(css, /\.menu-item:disabled \{ cursor: default; opacity: 0\.45; \}/);
  assert.match(css, /\.menu-item:disabled:hover \{ background: transparent; \}/);
});

test("Space actions use the authoritative APIs and the local store fallback", () => {
  const header = read("src/components/AppHeader.tsx");
  // Rename / settings: owner-or-admin rename endpoint; delete: owner-only.
  assert.match(header, /fetch\(`\/api\/spaces\/\$\{space\.id\}`, \{\s*\n\s*method: "PATCH"/);
  assert.match(header, /fetch\(`\/api\/spaces\/\$\{space\.id\}`, \{ method: "DELETE" \}\)/);
  // Leave: self-removal through the members endpoint.
  assert.match(header, /fetch\(`\/api\/spaces\/\$\{space\.id\}\/members`, \{\s*\n\s*method: "DELETE"/s);
  // Members list is readable and removable by the owner.
  assert.match(header, /fetch\(`\/api\/spaces\/\$\{spaceId\}\/members`\)/);
  assert.match(header, /body: JSON\.stringify\(\{ userId: member\.userId \}\)/);
  // Only the owner sees Remove, resolved from the dialog's space (the menu
  // closes before the dialog opens).
  assert.match(header, /isSpaceOwner\(spaceDialog\.space\) && !member\.isOwner/);
  // Device-local spaces never hit the cloud.
  assert.match(header, /updateLocalSpace\(space\.id, \{ name, \.\.\./);
  assert.match(header, /deleteLocalSpace\(space\.id\)/);
  // Current-space title/icon update after a rename.
  assert.match(header, /onSpaceChange\?\.\(space\.id, \{ name, avatar: dialogAvatar \}\)/);
});