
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
const XMRIG = path.join(
  ROOT,
  "xmrig",
  process.platform === "win32" ? "xmrig.exe" : "xmrig"
);

let miner = null;
let startedAt = null;
let logs = [];
let lastExit = null;
let starting = false;
let stopping = false;

function loadOrCreateToken() {
  try {
    if (fs.existsSync(TOKEN_FILE)) {
      const existing = fs.readFileSync(TOKEN_FILE, "utf8").trim();
      if (/^[a-f0-9]{64}$/i.test(existing)) return existing;
    }

    const token = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(TOKEN_FILE, token + "\n", { mode: 0o600 });
    return token;
  } catch (error) {
    console.error("Token error:", error.message);
    process.exit(1);
  }
}

const TOKEN = loadOrCreateToken();

app.disable("x-powered-by");
app.use(express.json({ limit: "10kb" }));

function addLog(stream, message) {
  for (const line of String(message).split(/\r?\n/).filter(Boolean)) {
    logs.push({
      time: new Date().toISOString(),
      stream,
      message: line
    });
  }

  if (logs.length > 500) {
    logs = logs.slice(-500);
  }
}

function isRunning() {
  return Boolean(miner && miner.exitCode === null);
}

function allowedHost(req) {
  return /^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(
    req.headers.host || ""
  );
}

function corsAndHost(req, res) {
  if (!allowedHost(req)) {
    res.status(403).json({ error: "Local access only." });
    return false;
  }

  const origin = req.headers.origin;

  if (origin && origin !== ALLOWED_ORIGIN) {
    res.status(403).json({ error: "Unauthorized website origin." });
    return false;
  }

  if (origin === ALLOWED_ORIGIN) {
    res.setHeader("Access-Control-Allow-Origin", ALLOWED_ORIGIN);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Authorization, Content-Type"
    );
    res.setHeader("Access-Control-Allow-Private-Network", "true");
  }

  res.setHeader("Cache-Control", "no-store");
  return true;
}

// Local service discovery
app.get("/health", (req, res) => {
  if (!corsAndHost(req, res)) return;

  res.json({
    online: true,
    service: "xmrig-local-control"
  });
});

// Browser preflight
app.options(/^\/api\/.*$/, (req, res) => {
  if (!corsAndHost(req, res)) return;
  res.status(204).end();
});

// Authorization
app.use("/api", (req, res, next) => {
  if (!corsAndHost(req, res)) return;

  const supplied = String(
    req.headers.authorization || ""
  ).replace(/^Bearer\s+/i, "");

  const a = Buffer.from(supplied);
  const b = Buffer.from(TOKEN);

  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({
      error: "Invalid authorization token."
    });
  }

  next();
});

// Status
app.get("/api/status", (req, res) => {
  res.json({
    running: isRunning(),
    starting,
    stopping,
    pid: isRunning() ? miner.pid : null,
    startedAt,
    uptime: isRunning() && startedAt
      ? Math.floor(
          (Date.now() - new Date(startedAt).getTime()) / 1000
        )
      : 0,
    lastExit
  });
});

// Configuration
app.get("/api/config", (req, res) => {
  try {
    const cfg = JSON.parse(
      fs.readFileSync(CONFIG, "utf8")
    );

    const pool = (cfg.pools || []).find(
      p => p && p.enabled !== false
    ) || {};

    res.json({
      pool: pool.url || "Not configured",
      algorithm: pool.algo || cfg.algo || "Auto",
      coin: pool.coin || "Not specified",
      rig: pool["rig-id"] || "Not specified",
      tls: Boolean(pool.tls),
      cpu: cfg.cpu?.enabled === false ? "Disabled" : "Enabled"
    });
  } catch {
    res.status(400).json({
      error: "Could not read config.json."
    });
  }
});

// XMRig API summary
function readXmrigSummary() {
  return new Promise((resolve, reject) => {
    let cfg;

    try {
      cfg = JSON.parse(fs.readFileSync(CONFIG, "utf8"));
    } catch {
      return reject(new Error("Invalid config.json"));
    }

    const api = cfg.http || {};

    if (api.enabled !== true) {
      return reject(new Error("XMRig HTTP API is disabled"));
    }

    const port = Number(api.port || 18088);

    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return reject(new Error("Invalid API port"));
    }

    const headers = {};

    if (api["access-token"]) {
      headers.Authorization = `Bearer ${api["access-token"]}`;
    }

    const request = http.get({
      host: "127.0.0.1",
      port,
      path: "/2/summary",
      headers,
      timeout: 2500
    }, response => {
      let body = "";

      response.setEncoding("utf8");
      response.on("data", chunk => body += chunk);

      response.on("end", () => {
        if (response.statusCode !== 200) {
          return reject(
            new Error(`XMRig API HTTP ${response.statusCode}`)
          );
        }

        try {
          resolve(JSON.parse(body));
        } catch {
          reject(new Error("Invalid XMRig API response"));
        }
      });
    });

    request.on("timeout", () => {
      request.destroy(new Error("XMRig API timed out"));
    });

    request.on("error", reject);
  });
}

// Mining statistics
app.get("/api/stats", async (req, res) => {
  if (!isRunning()) {
    return res.json({ available: false });
  }

  try {
    const summary = await readXmrigSummary();

    const total = summary.hashrate?.total;
    const hashrate = Array.isArray(total) ? total[0] : total;

    const good = summary.results?.shares_good;
    const totalShares = summary.results?.shares_total;

    res.json({
      available: true,
      hashrate: Number.isFinite(hashrate)
        ? `${hashrate.toFixed(2)} H/s`
        : "—",
      accepted: good ?? "—",
      rejected:
        Number.isFinite(totalShares) && Number.isFinite(good)
          ? Math.max(0, totalShares - good)
          : "—"
    });

  } catch (error) {
    res.json({
      available: false,
      reason: error.message
    });
  }
});

// Console logs
app.get("/api/logs", (req, res) => {
  res.json({
    logs,
    running: isRunning()
  });
});

// Start miner
app.post("/api/start", (req, res) => {
  if (starting || isRunning()) {
    return res.status(409).json({
      error: "XMRig is already running or starting."
    });
  }

  if (stopping) {
    return res.status(409).json({
      error: "Wait for XMRig to finish stopping."
    });
  }

  if (!fs.existsSync(XMRIG)) {
    return res.status(400).json({
      error: `XMRig executable not found: ${XMRIG}`
    });
  }

  if (!fs.existsSync(CONFIG)) {
    return res.status(400).json({
      error: "config.json not found."
    });
  }

  let config;

  try {
    config = JSON.parse(fs.readFileSync(CONFIG, "utf8"));
  } catch {
    return res.status(400).json({
      error: "Invalid config.json."
    });
  }

  const validPool = Array.isArray(config.pools) &&
    config.pools.some(pool =>
      pool &&
      pool.enabled !== false &&
      pool.url &&
      pool.user
    );

  if (!validPool) {
    return res.status(400).json({
      error: "No valid enabled mining pool found."
    });
  }

  starting = true;
  logs = [];
  lastExit = null;

  addLog("system", "Starting XMRig...");

  try {
    const child = spawn(
      XMRIG,
      ["-c", CONFIG],
      {
        cwd: ROOT,
        windowsHide: true,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"]
      }
    );

    miner = child;

    child.stdout.on("data", chunk => {
      addLog("stdout", chunk);
    });

    child.stderr.on("data", chunk => {
      addLog("stderr", chunk);
    });

    child.on("spawn", () => {
      starting = false;
      startedAt = new Date().toISOString();

      addLog(
        "system",
        `XMRig process started. PID: ${child.pid}`
      );
    });

    child.on("error", error => {
      starting = false;

      addLog(
        "system",
        `XMRig process error: ${error.message}`
      );

      lastExit = {
        code: null,
        signal: null,
        error: error.message,
        at: new Date().toISOString()
      };

      if (miner === child) {
        miner = null;
        startedAt = null;
      }
    });

    child.on("close", (code, signal) => {
      starting = false;
      stopping = false;

      addLog(
        "system",
        `XMRig exited. Code: ${code}, Signal: ${signal}`
      );

      lastExit = {
        code,
        signal,
        at: new Date().toISOString()
      };

      if (miner === child) {
        miner = null;
        startedAt = null;
      }
    });

    res.json({
      success: true,
      pid: child.pid,
      message: "XMRig launch requested."
    });

  } catch (error) {
    starting = false;
    miner = null;
    startedAt = null;

    res.status(500).json({
      error: error.message
    });
  }
});

// Stop miner
app.post("/api/stop", (req, res) => {
  if (!isRunning()) {
    return res.status(409).json({
      error: "XMRig is not running."
    });
  }

  stopping = true;

  try {
    miner.kill();

    addLog(
      "system",
      "Stop signal sent by dashboard."
    );

    res.json({
      success: true,
      message: "Stop signal sent."
    });

  } catch (error) {
    stopping = false;

    res.status(500).json({
      error: error.message
    });
  }
});

// Start server
const server = app.listen(PORT, HOST, () => {
  console.log("\n=================================");
  console.log("       XMRig Local Control");
  console.log("=================================\n");

  console.log(`Local server: http://${HOST}:${PORT}`);
  console.log(`Website: ${ALLOWED_ORIGIN}`);

  console.log("\nBROWSER PAIRING TOKEN (KEEP PRIVATE):\n");
  console.log(TOKEN);

  console.log("\nToken saved in .dashboard-token.");
  console.log("Keep this terminal open while mining.\n");
});

// Shutdown
function shutdown() {
  console.log("Shutting down local server...");

  if (isRunning()) {
    miner.kill();
  }

  server.close(() => process.exit(0));

  setTimeout(() => process.exit(1), 3000).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
