"use strict";

// Works outbound requests must look like the same standard Chrome browser.
// Electron and Node would otherwise send app tokens (Cubics/1.0.0,
// Electron/45.0.0) or "node", which Google's risk engine flags as unusual
// traffic. Keep the HTTP headers, client hints and navigator values aligned.
// Electron's session/CDP APIs take a bare language list and add their own q
// weights; passing "en-US,en;q=0.9" makes navigator.languages contain
// "en;q=0.9" and duplicates the weight in the HTTP header.
const ACCEPT_LANGUAGE = "en-US,en";
const ACCEPT_LANGUAGE_HEADER = "en-US,en;q=0.9";

function chromePlatformString(platform = process.platform, arch = process.arch) {
  if (platform === "darwin") return "Macintosh; Intel Mac OS X 10_15_7";
  if (platform === "win32") return "Windows NT 10.0; Win64; x64";
  return `X11; Linux ${arch === "arm64" ? "aarch64" : "x86_64"}`;
}

function chromeClientHintsPlatform(platform = process.platform) {
  if (platform === "darwin") return "macOS";
  if (platform === "win32") return "Windows";
  return "Linux";
}

function chromeVersionFrom(ua) {
  const full = /Chrome\/([\d.]+)/.exec(ua || "")?.[1] || String(process.versions.chrome || "142.0.0.0");
  return { full, major: full.split(".")[0] || "142" };
}

function canonicalChromeUserAgent(source) {
  const raw = typeof source === "string" ? source : "";
  const full = /Chrome\/([\d.]+)/.exec(raw)?.[1] || String(process.versions.chrome || "142.0.0.0");
  return `Mozilla/5.0 (${chromePlatformString()}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${full} Safari/537.36`;
}

function chromeRequestHeaders(userAgent) {
  const ua = canonicalChromeUserAgent(userAgent);
  const { full, major } = chromeVersionFrom(ua);
  return {
    "User-Agent": ua,
    "Accept-Language": ACCEPT_LANGUAGE_HEADER,
    "sec-ch-ua": `"Not:A-Brand";v="8", "Google Chrome";v="${major}", "Chromium";v="${major}"`,
    "sec-ch-ua-mobile": "?0",
    "sec-ch-ua-platform": `"${chromeClientHintsPlatform()}"`,
    "sec-ch-ua-full-version-list": `"Not:A-Brand";v="8.0.0.0", "Google Chrome";v="${full}", "Chromium";v="${full}"`,
  };
}

module.exports = {
  ACCEPT_LANGUAGE,
  ACCEPT_LANGUAGE_HEADER,
  canonicalChromeUserAgent,
  chromeClientHintsPlatform,
  chromePlatformString,
  chromeRequestHeaders,
  chromeVersionFrom,
};
