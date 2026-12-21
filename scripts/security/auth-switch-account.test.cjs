"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const read = p => fs.readFileSync(path.resolve(__dirname, "../../", p), "utf8");

test("Google sign-in uses Clerk's supported redirect flow and never continues a stale attempt", () => {
  const signIn = read("src/app/sign-in/[[...rest]]/page.tsx");
  const signUp = read("src/app/sign-up/[[...rest]]/page.tsx");

  // The client's own helper keeps the sign-in/db-jwt handling correct; building
  // the authorize URL by hand produced a malformed request.
  assert.match(signIn, /signIn\.authenticateWithRedirect\(\{/);
  assert.match(signIn, /continueSignIn: false/);
  assert.doesNotMatch(signIn, /signIn\.create\(\{\s*strategy: "oauth_google"/);
  assert.doesNotMatch(signIn, /buildUrlWithAuth/);
  // A lingering active session is cleared before OAuth starts.
  assert.match(signIn, /if \(user\) \{\s*await clerk\.signOut\(\{ redirectUrl: "\/sign-in" \}\);/s);
  assert.match(signIn, /clerk\.signOut\(\{ redirectUrl: "\/sign-in" \}\)/);

  assert.match(signUp, /signUp\.authenticateWithRedirect\(\{/);
  assert.match(signUp, /continueSignUp: false/);
});

test("Desktop backstop appends prompt=select_account without re-encoding the OAuth query", () => {
  const main = read("electron/main.js");
  assert.match(main, /function googleAccountChooserUrl/);
  assert.match(main, /url\.hostname !== "accounts\.google\.com"/);
  assert.match(main, /url\.pathname\.startsWith\("\/o\/oauth2\/"\)/);
  // Raw-text append preserves state/nonce/redirect_uri encoding byte-for-byte.
  assert.match(main, /return candidate \+ \(candidate\.includes\("\?"\) \? "&" : "\?"\) \+ "prompt=select_account"/);
  assert.doesNotMatch(main, /searchParams\.set\("prompt"/);
  assert.doesNotMatch(main, /url\.toString\(\)/);
  assert.match(main, /mainWindow\.webContents\.on\("will-navigate", forceGoogleAccountChooser\)/);
  assert.match(main, /mainWindow\.webContents\.on\("will-redirect", forceGoogleAccountChooser\)/);
});

test("Switch account ends the current session when there is no other session", () => {
  const header = read("src/components/AppHeader.tsx");
  assert.match(header, /const next = otherSessions\[0\]/);
  assert.match(header, /setActive\(\{ session: next\.id \}\)/);
  assert.match(header, /clerk\.signOut\(\{ redirectUrl: "\/sign-in" \}\)/);
});