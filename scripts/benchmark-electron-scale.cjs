"use strict";
// M09/M11/M21 native Electron baseline: 10/25/100 webview tabs under a moving
// camera transform, measuring rAF intervals, startup, memory and guest identity.
// Run with Electron: env -u ELECTRON_RUN_AS_NODE ./node_modules/.bin/electron scripts/benchmark-electron-scale.cjs
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");
const { app, BrowserWindow } = require("electron");

const COUNTS = [10, 25, 100];
const FRAMES = 120;
if (!app.requestSingleInstanceLock || !process.versions.electron) {
  console.error("Run this benchmark with Electron, not Node.");
  process.exit(1);
}
app.setPath("userData", fs.mkdtempSync(path.join(os.tmpdir(), "cubics-bench-")));
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-background-timer-throttling");

function serve() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      if (req.url.startsWith("/tab")) {
        res.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-store" });
        res.end('<!doctype html><html><body style="margin:0;background:#f4f5f6;font:12px sans-serif">' +
          '<div id="probe" style="padding:8px">Tab</div><canvas width="300" height="180" style="width:100%;height:100%"></canvas>' +
          '<script>window.identity=Math.random().toString(36);const c=document.querySelector("canvas"),x=c.getContext("2d");' +
          'let t=0;function draw(){x.fillStyle=t++%2?"#d7dde5":"#e9edf2";x.fillRect(0,0,300,180);requestAnimationFrame(draw)}draw();</script>' +
          '</body></html>');
        return;
      }
      if (req.url.startsWith("/bench")) {
        res.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-store" });
        res.end('<!doctype html><html><body style="margin:0;overflow:hidden;background:#dfe3e8">' +
          '<div id="world" style="position:relative;width:4000px;height:3000px;transform-origin:0 0"></div>' +
          '<script>' +
          'window.build = async (count, origin) => {' +
          '  const world = document.getElementById("world"); world.innerHTML = "";' +
          '  const ready = []; const started = performance.now();' +
          '  for (let i = 0; i < count; i++) {' +
          '    const card = document.createElement("div");' +
          '    card.style.cssText = `position:absolute;left:${(i%10)*380}px;top:${Math.floor(i/10)*240}px;width:340px;height:200px;border:1px solid #bbb;border-radius:8px;overflow:hidden;background:#fff`;' +
          '    const wv = document.createElement("webview"); wv.dataset.id = "tab-" + i;' +
          '    wv.setAttribute("partition", "persist:cubics-bench-" + i);' +
          '    wv.style.cssText = "display:inline-flex;width:340px;height:200px";' +
          '    wv.src = origin + "/tab?id=" + i;' +
          '    ready.push(new Promise(resolve => wv.addEventListener("dom-ready", resolve, {once:true})));' +
          '    card.appendChild(wv); world.appendChild(card);' +
          '  }' +
          '  await Promise.all(ready); return Math.round(performance.now() - started);' +
          '};' +
          'window.measure = async (count, frames) => {' +
          '  const world = document.getElementById("world"); const intervals = []; let previous = 0;' +
          '  await new Promise(resolve => requestAnimationFrame(resolve));' +
          '  for (let frame = 0; frame < frames; frame++) await new Promise(resolve => requestAnimationFrame(time => {' +
          '    if (previous) intervals.push(time - previous); previous = time;' +
          '    world.style.transform = `translate(${-(frame % 30) * 5}px,${-(frame % 20) * 4}px) scale(${0.72 + (frame % 12) * 0.02})`;' +
          '    resolve();' +
          '  }));' +
          '  intervals.sort((a,b)=>a-b);' +
          '  return { medianMs: +intervals[Math.floor(intervals.length/2)].toFixed(2), p95Ms: +intervals[Math.floor(intervals.length*0.95)].toFixed(2),' +
          '    fps: +(1000 / intervals[Math.floor(intervals.length/2)]).toFixed(1) };' +
          '};' +
          '</script></body></html>');
        return;
      }
      res.writeHead(404); res.end();
    });
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

async function run() {
  const server = await serve();
  const origin = "http://127.0.0.1:" + server.address().port;
  const win = new BrowserWindow({
    show: true, width: 1280, height: 800, backgroundColor: "#dfe3e8",
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: true, backgroundThrottling: false },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  await win.loadURL(origin + "/bench");
  const rows = [];
  for (const count of COUNTS) {
    const startupMs = await win.webContents.executeJavaScript(`window.build(${count}, ${JSON.stringify(origin)})`);
    // Confirm the first guest executes JavaScript and keeps its identity.
    const before = await win.webContents.executeJavaScript(`(async () => {
      const wv = document.querySelector('webview'); const guest = wv.getWebContentsId();
      const info = await wv.executeJavaScript('({identity: window.identity})');
      return { guest, identity: info.identity };
    })()`);
    const timings = await win.webContents.executeJavaScript(`window.measure(${count}, ${FRAMES})`);
    const after = await win.webContents.executeJavaScript(`(async () => {
      const wv = document.querySelector('webview'); const guest = wv.getWebContentsId();
      const info = await wv.executeJavaScript('({identity: window.identity})');
      return { guest, identity: info.identity, count: document.querySelectorAll('webview').length };
    })()`);
    const memory = process.memoryUsage();
    rows.push({
      tabs: count, startupMs, guestCount: after.count,
      guestIdentityPreserved: before.guest === after.guest && before.identity === after.identity,
      frameInterval: timings,
      mainRssMB: +(memory.rss / 1024 / 1024).toFixed(1),
    });
  }
  win.destroy();
  server.close();
  const gates = {
    allGuestsMounted: rows.every((row) => row.guestCount === row.tabs),
    noGuestReload: rows.every((row) => row.guestIdentityPreserved),
    p95Under34msAt100: rows.find((row) => row.tabs === 100).frameInterval.p95Ms < 34,
  };
  const report = {
    date: new Date().toISOString(), electron: process.versions.electron, chrome: process.versions.chrome,
    platform: process.platform, arch: process.arch, kind: "electron-lightweight-webviews",
    note: "Synthetic lightweight webview grid, not full Cubics app/streaming/audio; M21 still requires real app reference-device runs.",
    rows, gates, passed: Object.values(gates).every(Boolean),
  };
  console.log("CUBICS_ELECTRON_BENCHMARK:" + JSON.stringify(report));
  app.exit(report.passed ? 0 : 1);
}
app.whenReady().then(run).catch((error) => {
  console.error("CUBICS_ELECTRON_BENCHMARK_FAIL:", error?.stack || String(error));
  app.exit(1);
});
