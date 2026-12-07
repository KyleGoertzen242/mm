
"use strict";

const $ = (id) => document.getElementById(id);

// IMPORTANT: This must point to your Windows PC's local backend,
// NOT your GitHub Pages website.
const API = "http://127.0.0.1:3000/api";

const consoleBox = $("console");

let connected = false;
let refreshing = false;
let previousLogCount = 0;
let toastTimer = null;
let refreshTimer = null;

// --------------------------------------------------
// AUTHORIZATION
// --------------------------------------------------

function getHeaders() {
  const token = $("apiToken")?.value?.trim();

  if (!token) {
    throw new Error("Enter your local authorization token first.");
  }

  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json"
  };
}

// --------------------------------------------------
// NOTIFICATIONS
// --------------------------------------------------

function toast(message) {
  const element = $("toast");

  if (!element) return;

  element.textContent = message;
  element.classList.add("show");

  clearTimeout(toastTimer);

  toastTimer = setTimeout(() => {
    element.classList.remove("show");
  }, 2800);
}

// --------------------------------------------------
// API REQUESTS
// --------------------------------------------------

async function request(endpoint, options = {}) {
  const url = `${API}${endpoint}`;

  let response;

  try {
    response = await fetch(url, {
      ...options,
      mode: "cors",
      cache: "no-store",
      headers: {
        ...getHeaders(),
        ...(options.headers || {})
      }
    });
  } catch (error) {
    throw new Error(
      "Cannot reach your local backend. Make sure your Node.js server is running at http://127.0.0.1:3000 and allow the browser's local-network access request."
    );
  }

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(
      data.error || `Backend returned HTTP ${response.status}.`
    );
  }

  return data;
}

// --------------------------------------------------
// CONNECTION
// --------------------------------------------------

async function connect() {
  const connectBtn = $("connectBtn");

  if (connectBtn) connectBtn.disabled = true;

  try {
    await request("/status");

    connected = true;

    toast("Connected to your local PC.");

    await loadConfig();
    await refresh();

    if (refreshTimer) clearInterval(refreshTimer);

    refreshTimer = setInterval(refresh, 2000);

  } catch (error) {
    connected = false;

    $("statusText").textContent = "Disconnected";
    $("statusDot").className = "dot error";
    $("runtimeText").textContent = error.message;

    $("startBtn").disabled = true;
    $("stopBtn").disabled = true;

    toast("Connection failed: " + error.message);

  } finally {
    if (connectBtn) connectBtn.disabled = false;
  }
}

// --------------------------------------------------
// MINING CONFIGURATION
// --------------------------------------------------

async function loadConfig() {
  try {
    const config = await request("/config");

    $("pool").textContent = config.pool ?? "Unknown";
    $("algorithm").textContent = config.algorithm ?? "Unknown";
    $("coin").textContent = config.coin ?? "Unknown";
    $("rig").textContent = config.rig ?? "Not configured";

    $("tls").textContent =
      config.tls === true || String(config.tls) === "true"
        ? "Enabled"
        : "Disabled";

    $("cpu").textContent = config.cpu ?? "Unknown";

  } catch (error) {
    $("pool").textContent = "Unavailable";
    console.error("Configuration error:", error);
  }
}

// --------------------------------------------------
// MINER LOGS
// --------------------------------------------------

function renderLogs(items) {
  if (!Array.isArray(items)) return;

  if (!consoleBox) return;

  // Backend restarted or log history was cleared.
  if (items.length < previousLogCount) {
    consoleBox.replaceChildren();
    previousLogCount = 0;
  }

  if (items.length === 0) {
    consoleBox.innerHTML =
      '<div class="placeholder">Waiting for XMRig output…</div>';

    previousLogCount = 0;
    return;
  }

  if (consoleBox.querySelector(".placeholder")) {
    consoleBox.replaceChildren();
  }

  const fresh = items.slice(previousLogCount);

  for (const item of fresh) {
    const line = document.createElement("div");
    line.className = "log";

    const time = document.createElement("span");
    time.className = "time";

    const timestamp = item.time
      ? new Date(item.time)
      : new Date();

    time.textContent =
      `[${timestamp.toLocaleTimeString()}] `;

    const message = document.createElement("span");
    message.textContent = item.message ?? String(item);

    line.append(time, message);
    consoleBox.appendChild(line);
  }

  previousLogCount = items.length;

  consoleBox.scrollTop = consoleBox.scrollHeight;
}

// --------------------------------------------------
// STATUS REFRESH
// --------------------------------------------------

async function refresh() {
  if (!connected || refreshing) return;

  refreshing = true;

  try {
    const status = await request("/status");

    $("statusText").textContent =
      status.running ? "Running" : "Stopped";

    $("statusDot").className =
      status.running ? "dot running" : "dot";

    $("pidText").textContent =
      status.pid ? `PID ${status.pid}` : "PID —";

    $("startBtn").disabled = !!status.running;
    $("stopBtn").disabled = !status.running;

    $("runtimeText").textContent =
      status.running
        ? `Running for ${status.uptime ?? 0} seconds`
        : "Miner is not running.";

    const logData = await request("/logs");

    renderLogs(logData.logs ?? []);

  } catch (error) {
    connected = false;

    $("statusText").textContent = "Server unavailable";
    $("statusDot").className = "dot error";
    $("runtimeText").textContent = error.message;

    $("startBtn").disabled = true;
    $("stopBtn").disabled = true;

    if (refreshTimer) {
      clearInterval(refreshTimer);
      refreshTimer = null;
    }

    console.error("Refresh error:", error);

  } finally {
    refreshing = false;
  }
}

// --------------------------------------------------
// START XMRIG
// --------------------------------------------------

async function startMiner() {
  if (!connected) {
    toast("Connect to your local PC first.");
    return;
  }

  $("startBtn").disabled = true;

  try {
    await request("/start", {
      method: "POST",
      body: JSON.stringify({})
    });

    toast("XMRig start request sent.");

  } catch (error) {
    toast("Start failed: " + error.message);

  } finally {
    await refresh();
  }
}

// --------------------------------------------------
// STOP XMRIG
// --------------------------------------------------

async function stopMiner() {
  if (!connected) {
    toast("Connect to your local PC first.");
    return;
  }

  $("stopBtn").disabled = true;

  try {
    await request("/stop", {
      method: "POST",
      body: JSON.stringify({})
    });

    toast("XMRig stop request sent.");

  } catch (error) {
    toast("Stop failed: " + error.message);

  } finally {
    await refresh();
  }
}

// --------------------------------------------------
// CLEAR CONSOLE
// --------------------------------------------------

function clearConsole() {
  if (!consoleBox) return;

  consoleBox.innerHTML =
    '<div class="placeholder">Console view cleared.</div>';

  previousLogCount = 0;
}

// --------------------------------------------------
// EVENT LISTENERS
// --------------------------------------------------

$("connectBtn")?.addEventListener("click", connect);

$("startBtn")?.addEventListener("click", startMiner);

$("stopBtn")?.addEventListener("click", stopMiner);

$("clearBtn")?.addEventListener("click", clearConsole);

// Allow Enter in the token field to connect.
$("apiToken")?.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    connect();
  }
});

// --------------------------------------------------
// INITIAL STATE
// --------------------------------------------------

$("statusText").textContent = "Awaiting connection";

$("runtimeText").textContent =
  "Enter your local authorization token and connect.";

$("startBtn").disabled = true;
$("stopBtn").disabled = true;

// Do not automatically connect with an empty token.
if ($("apiToken")?.value?.trim()) {
  connect();
}
