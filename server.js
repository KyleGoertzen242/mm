
const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");

const app = express();

const HOST = "127.0.0.1";
const PORT = 3000;

// Your GitHub Pages website
const ALLOWED_ORIGIN =
  "https://kylegoertzen242.github.io";

// Local project paths
const ROOT = __dirname;
const CONFIG = path.join(ROOT, "config.json");

const XMRIG = path.join(
  ROOT,
  "xmrig",
  process.platform === "win32" ? "xmrig.exe" : "xmrig"
);

// Random token generated every time the server starts
const TOKEN = crypto.randomBytes(32).toString("hex");

// Miner state
let miner = null;
let startedAt = null;
let logs = [];
let lastExit = null;

app.use(express.json({ limit: "10kb" }));

// ----------------------------------
// LOGGING
// ----------------------------------

function addLog(stream, message) {
  const lines = String(message)
    .split(/\r?\n/)
    .filter(Boolean);

  for (const line of lines) {
    logs.push({
      time: new Date().toISOString(),
      stream,
      message: line
    });
  }

  if (logs.length > 250) {
    logs = logs.slice(-250);
  }
}

// ----------------------------------
// MINER STATUS
// ----------------------------------

function isRunning() {
  return Boolean(
    miner &&
    miner.exitCode === null &&
    !miner.killed
  );
}

// ----------------------------------
// CORS AND AUTHORIZATION
// ----------------------------------

app.use("/api", (req, res, next) => {

  const origin = req.headers.origin;
  const host = req.headers.host || "";

  // Only accept the designated GitHub Pages origin.
  if (origin !== ALLOWED_ORIGIN) {
    return res.status(403).json({
      error: "Website origin not authorized."
    });
  }

  // Only listen to local requests.
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host)) {
    return res.status(403).json({
      error: "Local access only."
    });
  }

  res.setHeader(
    "Access-Control-Allow-Origin",
    ALLOWED_ORIGIN
  );

  res.setHeader("Vary", "Origin");

  res.setHeader(
    "Access-Control-Allow-Methods",
    "GET, POST, OPTIONS"
  );

  res.setHeader(
    "Access-Control-Allow-Headers",
    "Authorization, Content-Type"
  );

  res.setHeader(
    "Access-Control-Allow-Private-Network",
    "true"
  );

  // Browser preflight
  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }

  // Check authorization token
  const authorization = req.headers.authorization;

  if (authorization !== `Bearer ${TOKEN}`) {
    return res.status(401).json({
      error: "Invalid authorization token."
    });
  }

  next();
});

// ----------------------------------
// STATUS API
// ----------------------------------

app.get("/api/status", (req, res) => {

  res.json({
    running: isRunning(),

    pid: isRunning()
      ? miner.pid
      : null,

    startedAt,

    uptime: isRunning() && startedAt
      ? Math.floor(
          (Date.now() - new Date(startedAt).getTime()) / 1000
        )
      : 0,

    lastExit
  });

});

// ----------------------------------
// CONFIGURATION API
// ----------------------------------

app.get("/api/config", (req, res) => {

  try {

    const cfg = JSON.parse(
      fs.readFileSync(CONFIG, "utf8")
    );

    const pool =
      (cfg.pools || []).find(
        p => p && p.enabled !== false
      ) || {};

    res.json({

      pool: pool.url || "Not configured",

      algorithm: pool.algo || cfg.algo || "Auto",

      coin: pool.coin || "Not specified",

      rig: pool["rig-id"] || "Not specified",

      tls: Boolean(pool.tls),

      cpu: cfg.cpu?.enabled === false
        ? "Disabled"
        : "Enabled"

    });

  } catch (error) {

    res.status(400).json({
      error: "Could not read config.json."
    });

  }

});

// ----------------------------------
// LOGS API
// ----------------------------------

app.get("/api/logs", (req, res) => {

  res.json({
    logs
  });

});

// ----------------------------------
// START XMRIG
// ----------------------------------

app.post("/api/start", (req, res) => {

  if (isRunning()) {
    return res.status(409).json({
      error: "XMRig is already running."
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

    config = JSON.parse(
      fs.readFileSync(CONFIG, "utf8")
    );

  } catch {

    return res.status(400).json({
      error: "config.json is not valid JSON."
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
      error: "No enabled mining pool with a URL and wallet/user was found."
    });
  }

  logs = [];
  lastExit = null;

  try {

    addLog("system", "Starting XMRig...");

    miner = spawn(
      XMRIG,
      ["-c", CONFIG],
      {
        cwd: ROOT,
        windowsHide: true,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"]
      }
    );

    startedAt = new Date().toISOString();

    miner.stdout.on("data", chunk => {
      addLog("stdout", chunk);
    });

    miner.stderr.on("data", chunk => {
      addLog("stderr", chunk);
    });

    miner.on("error", error => {

      addLog(
        "system",
        `XMRig launch error: ${error.message}`
      );

      lastExit = {
        code: null,
        signal: null,
        error: error.message,
        at: new Date().toISOString()
      };

      miner = null;
      startedAt = null;

    });

    miner.on("close", (code, signal) => {

      addLog(
        "system",
        `XMRig stopped. Exit code: ${code}`
      );

      lastExit = {
        code,
        signal,
        at: new Date().toISOString()
      };

      miner = null;
      startedAt = null;

    });

    return res.json({
      success: true,
      pid: miner.pid,
      message: "XMRig start requested."
    });

  } catch (error) {

    miner = null;
    startedAt = null;

    return res.status(500).json({
      error: error.message
    });

  }

});

// ----------------------------------
// STOP XMRIG
// ----------------------------------

app.post("/api/stop", (req, res) => {

  if (!isRunning()) {
    return res.status(409).json({
      error: "XMRig is not running."
    });
  }

  miner.kill();

  addLog("system", "Stop signal sent to XMRig.");

  res.json({
    success: true,
    message: "Stop signal sent."
  });

});

// ----------------------------------
// START SERVER
// ----------------------------------

const server = app.listen(PORT, HOST, () => {

  console.log("");
  console.log("=================================");
  console.log("       XMRig Local Control");
  console.log("=================================");
  console.log("");

  console.log(
    `Local server: http://${HOST}:${PORT}`
  );

  console.log(
    `Authorized website: ${ALLOWED_ORIGIN}`
  );

  console.log("");
  console.log("YOUR DASHBOARD AUTHORIZATION TOKEN:");
  console.log("");
  console.log(TOKEN);
  console.log("");

  console.log("Paste this token into your GitHub dashboard.");
  console.log("Keep this terminal open while using XMRig.");
  console.log("");

});

// ----------------------------------
// SAFE SHUTDOWN
// ----------------------------------

function shutdown() {

  console.log("Shutting down local server...");

  if (isRunning()) {
    miner.kill();
  }

  server.close(() => {
    process.exit(0);
  });

  setTimeout(() => {
    process.exit(1);
  }, 3000).unref();

}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
