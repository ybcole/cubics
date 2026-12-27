"use strict";
// Two-process native crash/restart drill: seed durable data in process A,
// then launch process B against the same isolated userData profile.
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const net = require("node:net");
const path = require("node:path");
const electron = require("electron");
const profile = "restart-drill-" + process.pid.toString(36) + "-" + crypto.randomBytes(4).toString("hex");
async function port() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const value = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return value;
}
function run(script, marker, failure) {
  return new Promise((resolve, reject) => {
    const child = spawn(electron, [path.resolve(__dirname, script)], {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, CUBICS_TEST_PROFILE: profile, CUBICS_TEST_PORT: String(testPort) },
    });
    let output = "";
    const timer = setTimeout(() => finish(new Error(`${script} timed out`)), 90000);
    function finish(error) {
      clearTimeout(timer);
      try { child.kill("SIGKILL"); } catch {}
      if (error) reject(error); else resolve();
    }
    const inspect = (data) => {
      output = (output + String(data)).slice(-40000);
      if (output.includes(failure)) finish(new Error(`${script} failed: ${output.slice(-4000)}`));
      else if (output.includes(marker)) finish(null);
    };
    child.stdout.on("data", inspect);
    child.stderr.on("data", inspect);
    child.on("error", finish);
    child.on("exit", (code) => { if (!output.includes(marker)) finish(new Error(`${script} exited ${code}`)); });
  });
}
let testPort;
(async () => {
  testPort = await port();
  await run("electron-restart-seed.cjs", "M05_RESTART_SEED_PASS:", "M05_RESTART_SEED_FAIL:");
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await run("electron-profile-restart-e2e.cjs", "M05_RESTART_E2E_PASS:", "M05_RESTART_E2E_FAIL:");
  console.log("M05_RESTART_DRILL_PASS: two native processes verified profile persistence, ephemeral non-persistence and account isolation");
})().catch((error) => {
  console.error("M05_RESTART_DRILL_FAIL:", error?.stack || String(error));
  process.exitCode = 1;
});
