"use strict";

const $ = (id) => document.getElementById(id);
const API = "http://127.0.0.1:3000/api";
const HEALTH_URL = "http://127.0.0.1:3000/health";
const TOKEN_KEY = "xmrig_dashboard_local_token";

const consoleBox = $("console");
let connected = false;
let refreshing = false;
let detecting = false;
let previousLogCount = 0;
let toastTimer = null;
let refreshTimer = null;
let detectionTimer = null;

function savedToken() {
  try { return localStorage.getItem(TOKEN_KEY) || ""; }
  catch { return ""; }
}

function setConnectionMessage(message) {
  const el = $("connectionStatus");
  if (el) el.textContent = message;
}

function setConnectionState(state, message) {
  const dot = $("connectionDot");
  const text = $("connectionText");
  if (dot) dot.className = `dot ${state || ""}`.trim();
  if (text) text.textContent = message;
}

function setControlsEnabled(enabled) {
  if ($("startBtn")) $("startBtn").disabled = !enabled;
  if ($("stopBtn")) $("stopBtn").disabled = !enabled;
}

function getHeaders(extra = {}) {
  const token = savedToken() || $("apiToken")?.value?.trim();
  if (!token) throw new Error("Enter your authorization token once to pair this browser.");
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    ...extra
  };
}

function toast(message) {
  const element = $("toast");
  if (!element) return;
  element.textContent = message;
  element.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => element.classList.remove("show"), 3000);
}

async function fetchJson(url, options = {}) {
  let response;
  try {
    response = await fetch(url, {
      ...options,
      mode: "cors",
      cache: "no-store",
      credentials: "omit"
    });
  } catch {
    throw new Error("Cannot reach 127.0.0.1:3000. Start your Windows Node.js server and allow local-network access in your browser.");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

async function request(endpoint, options = {}) {
  return fetchJson(`${API}${endpoint}`, {
    ...options,
    headers: getHeaders(options.headers || {})
  });
}

async function checkHealth() {
  return fetchJson(HEALTH_URL);
}

function saveToken(token) {
  try {
    localStorage.setItem(TOKEN_KEY, token);
    if ($("apiToken")) $("apiToken").value = "";
  } catch {
    throw new Error("Your browser blocked local storage. Enable site storage to remember the token.");
  }
}

async function pairWithSavedToken() {
  const token = savedToken();
  if (!token) {
    connected = false;
    setConnectionState("warning", "Server detected — pairing required");
    setConnectionMessage("Your local server is running. Enter its token once to pair this browser.");
    setControlsEnabled(false);
    return false;
  }

  try {
    await request("/status");
    connected = true;
    setConnectionState("running", "Connected to your PC");
    setConnectionMessage("Secure connection established. This browser will reconnect automatically.");
    await loadConfig();
    await refresh();
    startRefreshLoop();
    return true;
  } catch (error) {
    connected = false;
    setControlsEnabled(false);
    if (/Invalid authorization token/i.test(error.message)) {
      try { localStorage.removeItem(TOKEN_KEY); } catch {}
      setConnectionState("warning", "Token needs updating");
      setConnectionMessage("The saved token is no longer valid. Enter the new token printed by your Windows server.");
    } else {
      setConnectionState("error", "Server detected, authentication failed");
      setConnectionMessage(error.message);
    }
    stopRefreshLoop();
    return false;
  }
}

async function connect() {
  const token = $("apiToken")?.value?.trim();
  if (!token) {
    toast("Paste the token printed by your Windows server.");
    $("apiToken")?.focus();
    return;
  }

  const button = $("connectBtn");
  if (button) button.disabled = true;

  try {
    await checkHealth();
    // Test the token before saving it.
    await fetchJson(`${API}/status`, {
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json"
      }
    });
    saveToken(token);
    connected = true;
    setConnectionState("running", "Connected to your PC");
    setConnectionMessage("Token saved in this browser. Automatic reconnection is enabled.");
    toast("Browser paired successfully.");
    await loadConfig();
    await refresh();
    startRefreshLoop();
  } catch (error) {
    connected = false;
    setControlsEnabled(false);
    setConnectionState("error", "Connection failed");
    setConnectionMessage(error.message);
    toast(error.message);
  } finally {
    if (button) button.disabled = false;
  }
}

async function detectServer() {
  if (detecting) return;
  detecting = true;
  try {
    await checkHealth();
    if (!connected) {
      setConnectionState("running", "Local server detected");
      if (savedToken()) {
        setConnectionMessage("Server found. Signing in with your saved browser token…");
        await pairWithSavedToken();
      } else {
        setConnectionMessage("Server found. Enter your token once to pair this browser.");
        setControlsEnabled(false);
      }
    }
  } catch {
    connected = false;
    setConnectionState("error", "Local server not detected");
    setConnectionMessage("Waiting for your Windows Node.js server at 127.0.0.1:3000…");
    $("statusText").textContent = "Backend offline";
    $("statusDot").className = "dot error";
    $("runtimeText").textContent = "Start server.js on your Windows PC. This page will detect it automatically.";
    setControlsEnabled(false);
    stopRefreshLoop();
  } finally {
    detecting = false;
  }
}

async function loadConfig() {
  try {
    const config = await request("/config");
    $("pool").textContent = config.pool ?? "Unknown";
    $("algorithm").textContent = config.algorithm ?? "Unknown";
    $("coin").textContent = config.coin ?? "Unknown";
    $("rig").textContent = config.rig ?? "Not configured";
    $("tls").textContent = config.tls ? "Enabled" : "Disabled";
    $("cpu").textContent = config.cpu ?? "Unknown";
  } catch (error) {
    console.error("Configuration error:", error);
    $("pool").textContent = "Unavailable";
  }
}

function renderLogs(items) {
  if (!Array.isArray(items) || !consoleBox) return;
  if (items.length < previousLogCount) {
    consoleBox.replaceChildren();
    previousLogCount = 0;
  }
  if (!items.length) {
    consoleBox.innerHTML = '<div class="placeholder">Waiting for XMRig output…</div>';
    previousLogCount = 0;
    return;
  }
  if (consoleBox.querySelector(".placeholder")) consoleBox.replaceChildren();
  for (const item of items.slice(previousLogCount)) {
    const line = document.createElement("div");
    line.className = "log";
    const time = document.createElement("span");
    time.className = "time";
    const timestamp = item.time ? new Date(item.time) : new Date();
    time.textContent = `[${timestamp.toLocaleTimeString()}] `;
    const message = document.createElement("span");
    message.textContent = item.message ?? String(item);
    line.append(time, message);
    consoleBox.appendChild(line);
  }
  previousLogCount = items.length;
  consoleBox.scrollTop = consoleBox.scrollHeight;
}

async function refresh() {
  if (!connected || refreshing) return;
  refreshing = true;
  try {
    const status = await request("/status");
    $("statusText").textContent = status.running ? "Running" : "Stopped";
    $("statusDot").className = status.running ? "dot running" : "dot";
    $("pidText").textContent = status.pid ? `PID ${status.pid}` : "PID —";
    $("startBtn").disabled = !!status.running;
    $("stopBtn").disabled = !status.running;
    $("runtimeText").textContent = status.running
      ? `Running for ${status.uptime ?? 0} seconds`
      : "Miner is not running.";

    const stats = await request("/stats");
    $("hashrateText").textContent = stats.available
      ? (stats.hashrate || "Waiting for hashrate")
      : "XMRig API not enabled";
    $("acceptedText").textContent = stats.available ? (stats.accepted ?? "—") : "—";
    $("rejectedText").textContent = stats.available ? (stats.rejected ?? "—") : "—";

    const logData = await request("/logs");
    renderLogs(logData.logs ?? []);
  } catch (error) {
    connected = false;
    setConnectionState("error", "Connection lost");
    setConnectionMessage(error.message);
    $("statusText").textContent = "Server unavailable";
    $("statusDot").className = "dot error";
    $("runtimeText").textContent = error.message;
    setControlsEnabled(false);
    stopRefreshLoop();
    console.error("Refresh error:", error);
  } finally {
    refreshing = false;
  }
}

function startRefreshLoop() {
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = setInterval(refresh, 2000);
}
function stopRefreshLoop() {
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = null;
}

async function startMiner() {
  if (!connected) return toast("Your PC is not connected.");
  $("startBtn").disabled = true;
  try {
    await request("/start", { method: "POST", body: JSON.stringify({}) });
    toast("XMRig start request sent.");
  } catch (error) { toast(`Start failed: ${error.message}`); }
  await refresh();
}

async function stopMiner() {
  if (!connected) return toast("Your PC is not connected.");
  $("stopBtn").disabled = true;
  try {
    await request("/stop", { method: "POST", body: JSON.stringify({}) });
    toast("XMRig stop request sent.");
  } catch (error) { toast(`Stop failed: ${error.message}`); }
  await refresh();
}

function clearConsole() {
  if (!consoleBox) return;
  consoleBox.innerHTML = '<div class="placeholder">Console view cleared.</div>';
  previousLogCount = 0;
}

$("connectBtn")?.addEventListener("click", connect);
$("startBtn")?.addEventListener("click", startMiner);
$("stopBtn")?.addEventListener("click", stopMiner);
$("clearBtn")?.addEventListener("click", clearConsole);
$("apiToken")?.addEventListener("keydown", event => {
  if (event.key === "Enter") connect();
});

$("statusText").textContent = "Checking local server…";
$("runtimeText").textContent = "Looking for your Windows Node.js backend…";
setControlsEnabled(false);
detectServer();
detectionTimer = setInterval(detectServer, 5000);
