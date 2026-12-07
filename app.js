
const $ = id => document.getElementById(id);

const API = "http://127.0.0.1:3000/api";

const consoleBox = $("console");

let previousLogCount = 0;
let toastTimer;
let connected = false;

// Read the local authorization token from the dashboard.
function getHeaders() {
  const token = $("apiToken")?.value?.trim();

  if (!token) {
    throw new Error("Enter your local authorization token first.");
  }

  return {
    "Authorization": `Bearer ${token}`,
    "Content-Type": "application/json"
  };
}

// Notifications
function toast(message) {
  $("toast").textContent = message;
  $("toast").classList.add("show");

  clearTimeout(toastTimer);

  toastTimer = setTimeout(() => {
    $("toast").classList.remove("show");
  }, 2800);
}

// Local backend request
async function request(endpoint, options = {}) {
  const response = await fetch(API + endpoint, {
    ...options,
    mode: "cors",
    cache: "no-store",
    headers: {
      ...getHeaders(),
      ...(options.headers || {})
    }
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(
      data.error || `Request failed (${response.status})`
    );
  }

  return data;
}

// Connect to your Windows PC
async function connect() {
  try {
    await request("/status");

    connected = true;

    toast("Connected to your local PC.");

    await loadConfig();
    await refresh();

  } catch (error) {
    connected = false;

    $("statusText").textContent = "Disconnected";
    $("statusDot").className = "dot error";

    toast("Connection failed: " + error.message);
  }
}

// Load mining configuration
async function loadConfig() {
  try {
    const c = await request("/config");

    if (c.error) {
      throw new Error(c.error);
    }

    $("pool").textContent = c.pool ?? "Unknown";
    $("algorithm").textContent = c.algorithm ?? "Unknown";
    $("coin").textContent = c.coin ?? "Unknown";
    $("rig").textContent = c.rig ?? "Not configured";

    $("tls").textContent =
      String(c.tls) === "true" ? "Enabled" : "Disabled";

    $("cpu").textContent = c.cpu ?? "Unknown";

  } catch (error) {
    $("pool").textContent = error.message;
  }
}

// Display miner console output
function renderLogs(items) {
  if (!items.length && !previousLogCount) return;

  if (items.length < previousLogCount) {
    consoleBox.replaceChildren();
  }

  const fresh = items.slice(previousLogCount);

  if (!items.length) {
    consoleBox.innerHTML =
      '<div class="placeholder">Waiting for XMRig output…</div>';
  } else if (consoleBox.querySelector(".placeholder")) {
    consoleBox.replaceChildren();
  }

  for (const item of fresh) {
    const line = document.createElement("div");

    line.className = "log";

    const time = document.createElement("span");
    time.className = "time";

    time.textContent =
      `[${new Date(item.time).toLocaleTimeString()}] `;

    const msg = document.createElement("span");
    msg.textContent = item.message;

    line.append(time, msg);
    consoleBox.appendChild(line);
  }

  previousLogCount = items.length;

  consoleBox.scrollTop = consoleBox.scrollHeight;
}

// Refresh miner status and logs
async function refresh() {
  if (!connected) return;

  try {
    const s = await request("/status");

    $("statusText").textContent =
      s.running ? "Running" : "Stopped";

    $("statusDot").className =
      `dot${s.running ? " running" : ""}`;

    $("pidText").textContent =
      s.pid ? `PID ${s.pid}` : "PID —";

    $("startBtn").disabled = s.running;
    $("stopBtn").disabled = !s.running;

    $("runtimeText").textContent =
      s.running
        ? `Running for ${s.uptime || 0} seconds`
        : "Miner is not running.";

    // Retrieve recent console output
    const logData = await request("/logs");

    renderLogs(logData.logs || []);

  } catch (error) {
    connected = false;

    $("statusText").textContent = "Server unavailable";
    $("statusDot").className = "dot error";

    $("runtimeText").textContent = error.message;

    $("startBtn").disabled = true;
    $("stopBtn").disabled = true;
  }
}

// Start XMRig
$("startBtn").addEventListener("click", async () => {
  $("startBtn").disabled = true;

  try {
    await request("/start", {
      method: "POST",
      body: "{}"
    });

    toast("XMRig start request sent.");

  } catch (error) {
    toast(error.message);
  }

  await refresh();
});

// Stop XMRig
$("stopBtn").addEventListener("click", async () => {
  $("stopBtn").disabled = true;

  try {
    await request("/stop", {
      method: "POST",
      body: "{}"
    });

    toast("XMRig stop request sent.");

  } catch (error) {
    toast(error.message);
  }

  await refresh();
});

// Clear console display
$("clearBtn").addEventListener("click", () => {
  consoleBox.innerHTML =
    '<div class="placeholder">Console view cleared.</div>';

  previousLogCount = 0;
});

// Connect button
$("connectBtn")?.addEventListener("click", connect);

// Automatically connect if a token was already entered.
// Otherwise wait for the user to click Connect.
if ($("apiToken")?.value?.trim()) {
  connect();
} else {
  $("statusText").textContent = "Awaiting connection";
  $("runtimeText").textContent =
    "Enter your local authorization token and connect.";
}

// Refresh every two seconds
setInterval(refresh, 2000);
