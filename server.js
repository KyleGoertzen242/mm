"use strict";

const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const http = require("http");
const { spawn } = require("child_process");

const app = express();
const HOST = "127.0.0.1";
const PORT = 3000;
const ALLOWED_ORIGIN = "https://kylegoertzen242.github.io";

const ROOT = __dirname;
const CONFIG = path.join(ROOT, "config.json");
const TOKEN_FILE = path.join(ROOT, ".dashboard-token");
const XMRIG = path.join(ROOT, "xmrig", process.platform === "win32" ? "xmrig.exe" : "xmrig");

function loadOrCreateToken() {
  try {
    if (fs.existsSync(TOKEN_FILE)) {
      const existing = fs.readFileSync(TOKEN_FILE, "utf8").trim();
      if (/^[a-f0-9]{64}$/i.test(existing)) return existing;
    }
    const token = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(TOKEN_FILE, token + "\n", { mode: 0o600, flag: "w" });
    return token;
  } catch (error) {
    console.error("Could not create/read .dashboard-token:", error.message);
    process.exit(1);
  }
}

const TOKEN = loadOrCreateToken();
let miner = null;
let startedAt = null;
let logs = [];
let lastExit = null;

app.disable("x-powered-by");
app.use(express.json({ limit: "10kb" }));

function addLog(stream, message) {
  for (const line of String(message).split(/\r?\n/).filter(Boolean)) {
    logs.push({ time: new Date().toISOString(), stream, message: line });
  }
  if (logs.length > 250) logs = logs.slice(-250);
}

function isRunning() {
  return Boolean(miner && miner.exitCode === null && !miner.killed);
}

function allowedHost(req) {
  return /^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(req.headers.host || "");
}

function corsAndHost(req, res) {
  if (!allowedHost(req)) {
    res.status(403).json({ error: "Local access only." });
    return false;
  }
  const origin = req.headers.origin;
  if (origin && origin !== ALLOWED_ORIGIN) {
    res.status(403).json({ error: "Website origin not authorized." });
    return false;
  }
  if (origin === ALLOWED_ORIGIN) {
    res.setHeader("Access-Control-Allow-Origin", ALLOWED_ORIGIN);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    res.setHeader("Access-Control-Allow-Private-Network", "true");
  }
  res.setHeader("Cache-Control", "no-store");
  return true;
}

// Unauthenticated discovery endpoint: reveals only that this local service exists.
app.get("/health", (req, res) => {
  if (!corsAndHost(req, res)) return;
  res.json({ online: true, service: "xmrig-local-control" });
});

// Handle browser preflight before authorization.
app.options(/^\/api\/.*$/, (req, res) => {
  if (!corsAndHost(req, res)) return;
  res.status(204).end();
});

app.use("/api", (req, res, next) => {
  if (!corsAndHost(req, res)) return;
  const supplied = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const a = Buffer.from(supplied);
  const b = Buffer.from(TOKEN);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({ error: "Invalid authorization token." });
  }
  next();
});

app.get("/api/status", (req, res) => {
  res.json({
    running: isRunning(),
    pid: isRunning() ? miner.pid : null,
    startedAt,
    uptime: isRunning() && startedAt ? Math.floor((Date.now() - new Date(startedAt).getTime()) / 1000) : 0,
    lastExit
  });
});

app.get("/api/config", (req, res) => {
  try {
    const cfg = JSON.parse(fs.readFileSync(CONFIG, "utf8"));
    const pool = (cfg.pools || []).find(p => p && p.enabled !== false) || {};
    res.json({
      pool: pool.url || "Not configured",
      algorithm: pool.algo || cfg.algo || "Auto",
      coin: pool.coin || "Not specified",
      rig: pool["rig-id"] || "Not specified",
      tls: Boolean(pool.tls),
      cpu: cfg.cpu?.enabled === false ? "Disabled" : "Enabled"
    });
  } catch {
    res.status(400).json({ error: "Could not read config.json." });
  }
});

function readXmrigSummary(callback) {
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(CONFIG, "utf8")); }
  catch { return callback(new Error("Invalid or missing config.json")); }

  const apiConfig = cfg.http || {};
  if (apiConfig.enabled !== true) return callback(null, null);

  const port = Number(apiConfig.port || 18088);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return callback(new Error("Invalid XMRig HTTP API port"));
  }

  const headers = {};
  if (apiConfig["access-token"]) headers.Authorization = `Bearer ${apiConfig["access-token"]}`;

  const request = http.get({ host: "127.0.0.1", port, path: "/2/summary", headers, timeout: 1800 }, response => {
    let body = "";
    response.setEncoding("utf8");
    response.on("data", chunk => body += chunk);
    response.on("end", () => {
      if (response.statusCode !== 200) return callback(new Error(`XMRig API returned HTTP ${response.statusCode}`));
      try { callback(null, JSON.parse(body)); }
      catch { callback(new Error("XMRig API returned invalid JSON")); }
    });
  });
  request.on("timeout", () => request.destroy(new Error("XMRig API timed out")));
  request.on("error", error => callback(error));
}

app.get("/api/stats", (req, res) => {
  if (!isRunning()) return res.json({ available: false });
  readXmrigSummary((error, summary) => {
    if (error || !summary) return res.json({ available: false, reason: error?.message || "XMRig HTTP API is disabled" });
    const total = summary.hashrate?.total;
    const hashrate = Array.isArray(total) ? total[0] : total;
    res.json({
      available: true,
      hashrate: Number.isFinite(hashrate) ? `${hashrate.toFixed(2)} H/s` : "—",
      accepted: summary.results?. shares_good ?? "—",
      rejected: summary.results?. shares_total != null && summary.results?.shares_good != null
        ? Math.max(0, summary.results.shares_total - summary.results.shares_good)
        : "—"
    });
  });
});

app.get("/api/logs", (req, res) => res.json({ logs }));

app.post("/api/start", (req, res) => {
  if (isRunning()) return res.status(409).json({ error: "XMRig is already running." });
  if (!fs.existsSync(XMRIG)) return res.status(400).json({ error: `XMRig executable not found: ${XMRIG}` });
  if (!fs.existsSync(CONFIG)) return res.status(400).json({ error: "config.json not found." });

  let config;
  try { config = JSON.parse(fs.readFileSync(CONFIG, "utf8")); }
  catch { return res.status(400).json({ error: "config.json is not valid JSON." }); }

  const validPool = Array.isArray(config.pools) && config.pools.some(pool =>
    pool && pool.enabled !== false && pool.url && pool.user
  );
  if (!validPool) return res.status(400).json({ error: "No enabled mining pool with a URL and wallet/user was found." });

  logs = [];
  lastExit = null;
  try {
    addLog("system", "Starting XMRig...");
    miner = spawn(XMRIG, ["-c", CONFIG], {
      cwd: ROOT, windowsHide: true, shell: false, stdio: ["ignore", "pipe", "pipe"]
    });
    startedAt = new Date().toISOString();
    miner.stdout.on("data", chunk => addLog("stdout", chunk));
    miner.stderr.on("data", chunk => addLog("stderr", chunk));
    miner.on("error", error => {
      addLog("system", `XMRig launch error: ${error.message}`);
      lastExit = { code: null, signal: null, error: error.message, at: new Date().toISOString() };
      miner = null; startedAt = null;
    });
    miner.on("close", (code, signal) => {
      addLog("system", `XMRig stopped. Exit code: ${code}`);
      lastExit = { code, signal, at: new Date().toISOString() };
      miner = null; startedAt = null;
    });
    res.json({ success: true, pid: miner.pid, message: "XMRig start requested." });
  } catch (error) {
    miner = null; startedAt = null;
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/stop", (req, res) => {
  if (!isRunning()) return res.status(409).json({ error: "XMRig is not running." });
  miner.kill();
  addLog("system", "Stop signal sent to XMRig.");
  res.json({ success: true, message: "Stop signal sent." });
});

const server = app.listen(PORT, HOST, () => {
  console.log("\n=================================");
  console.log("       XMRig Local Control");
  console.log("=================================\n");
  console.log(`Local server: http://${HOST}:${PORT}`);
  console.log(`Authorized website: ${ALLOWED_ORIGIN}`);
  console.log("\nBROWSER PAIRING TOKEN (keep private):\n");
  console.log(TOKEN);
  console.log("\nThis token is saved in .dashboard-token and stays the same after restarts.");
  console.log("Enter it once in your dashboard browser. Keep this terminal open.\n");
});

function shutdown() {
  console.log("Shutting down local server...");
  if (isRunning()) miner.kill();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 3000).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
