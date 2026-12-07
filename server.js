const express = require("express");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");


const app = express();
const HOST = "127.0.0.1";
const PORT = Number(process.env.PORT || 3000);
const ROOT = __dirname;
const PUBLIC = path.join(ROOT, "public");
const CONFIG = path.join(ROOT, "config.json");
const XMRIG = path.join(ROOT, process.platform === "win32" ? "xmrig.exe" : "xmrig");

let miner = null;
let startedAt = null;
let logs = [];
let lastExit = null;

function addLog(stream, chunk) {
  const lines = String(chunk).split(/\r?\n/).filter(Boolean);
  for (const line of lines) {
    logs.push({ time: new Date().toISOString(), stream, message: line });
  }
  if (logs.length > 250) logs = logs.slice(-250);
}

app.use(express.json({ limit: "10kb" }));
app.use(express.static(PUBLIC));

function requireLocalRequest(req, res, next) {
  const host = req.headers.host || "";
  const origin = req.headers.origin;
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host)) {
    return res.status(403).json({ error: "Local access only." });
  }
  if (origin) {
    try {
      const parsed = new URL(origin);
      if (!["127.0.0.1", "localhost"].includes(parsed.hostname)) {
        return res.status(403).json({ error: "Cross-origin requests are not allowed." });
      }
    } catch {
      return res.status(403).json({ error: "Invalid origin." });
    }
  }
  next();
}

app.use("/api", requireLocalRequest);

app.get("/api/status", (req, res) => {
  res.json({
    running: Boolean(miner && miner.exitCode === null && !miner.killed),
    pid: miner && miner.exitCode === null ? miner.pid : null,
    startedAt,
    lastExit,
    logs
  });
});

app.post("/api/start", (req, res) => {
  if (miner && miner.exitCode === null && !miner.killed) {
    return res.status(409).json({ error: "XMRig is already running." });
  }
  if (!fs.existsSync(XMRIG)) {
    return res.status(400).json({ error: `XMRig executable not found: ${path.basename(XMRIG)}. Put it beside server.js.` });
  }
  if (!fs.existsSync(CONFIG)) {
    return res.status(400).json({ error: "config.json not found. Put it beside server.js." });
  }

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(CONFIG, "utf8"));
  } catch {
    return res.status(400).json({ error: "config.json is not valid JSON." });
  }
  if (!parsed || !Array.isArray(parsed.pools) || !parsed.pools.some(p => p && p.enabled !== false && p.url && p.user)) {
    return res.status(400).json({ error: "config.json does not contain an enabled pool with a URL and wallet/user." });
  }

  logs = [];
  lastExit = null;
  try {
    // Fixed executable and fixed arguments: no shell and no user-supplied command.
    miner = spawn(XMRIG, ["-c", CONFIG], {
      cwd: ROOT,
      windowsHide: true,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"]
    });
    startedAt = new Date().toISOString();
    miner.stdout.on("data", chunk => addLog("stdout", chunk));
    miner.stderr.on("data", chunk => addLog("stderr", chunk));
    miner.on("error", err => {
      addLog("system", `Could not start XMRig: ${err.message}`);
      lastExit = { code: null, signal: null, error: err.message, at: new Date().toISOString() };
      miner = null;
    });
    miner.on("close", (code, signal) => {
      lastExit = { code, signal, at: new Date().toISOString() };
      addLog("system", `XMRig stopped (code ${code === null ? "null" : code}${signal ? `, signal ${signal}` : ""}).`);
      miner = null;
    });
    return res.json({ ok: true, pid: miner.pid });
  } catch (err) {
    miner = null;
    return res.status(500).json({ error: err.message });
  }
});

app.post("/api/stop", (req, res) => {
  if (!miner || miner.exitCode !== null || miner.killed) {
    return res.status(409).json({ error: "XMRig is not running." });
  }
  // On Windows this sends a termination signal to the XMRig process.
  miner.kill();
  res.json({ ok: true, message: "Stop signal sent." });
});

app.get("/api/config-summary", (req, res) => {
  try {
    const cfg = JSON.parse(fs.readFileSync(CONFIG, "utf8"));
    const pool = (cfg.pools || []).find(p => p && p.enabled !== false) || {};
    res.json({
      pool: pool.url || "Not configured",
      algorithm: pool.algo || "Auto",
      coin: pool.coin || "Not specified",
      rig: pool["rig-id"] || "Not specified",
      tls: Boolean(pool.tls),
      cpuEnabled: Boolean(cfg.cpu && cfg.cpu.enabled)
    });
  } catch {
    res.status(400).json({ error: "Could not read config.json." });
  }
});

app.listen(PORT, HOST, () => {
  console.log(`XMRig dashboard running at http://${HOST}:${PORT}`);
  console.log("This server is bound to localhost and is not exposed to your network.");
});

function shutdown() {
  if (miner && miner.exitCode === null && !miner.killed) miner.kill();
  setTimeout(() => process.exit(0), 500);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
