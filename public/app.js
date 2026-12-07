const $ = id => document.getElementById(id);
const consoleBox = $("console");
let previousLogCount = 0;
let toastTimer;


function toast(message) {
  $("toast").textContent = message;
  $("toast").classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("toast").classList.remove("show"), 2800);
}

async function request(url, options = {}) {
  const response = await fetch(url, { ...options, headers: { "Content-Type": "application/json", ...(options.headers || {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}

async function loadConfig() {
  try {
    const c = await request("/api/config-summary");
    $("pool").textContent = c.pool;
    $("algorithm").textContent = c.algorithm;
    $("coin").textContent = c.coin;
    $("rig").textContent = c.rig;
    $("tls").textContent = c.tls ? "Enabled" : "Disabled";
    $("cpu").textContent = c.cpuEnabled ? "Enabled" : "Disabled";
  } catch (e) {
    $("pool").textContent = e.message;
  }
}

function renderLogs(items) {
  if (!items.length && !previousLogCount) return;
  if (items.length < previousLogCount) consoleBox.innerHTML = "";
  const fresh = items.slice(previousLogCount);
  if (!items.length) {
    consoleBox.innerHTML = '<div class="placeholder">Waiting for XMRig output…</div>';
  } else if (consoleBox.querySelector(".placeholder")) {
    consoleBox.innerHTML = "";
  }
  for (const item of fresh) {
    const line = document.createElement("div");
    line.className = `log ${item.stream}`;
    const time = document.createElement("span");
    time.className = "time";
    time.textContent = `[${new Date(item.time).toLocaleTimeString()}] `;
    const msg = document.createElement("span");
    msg.textContent = item.message;
    line.append(time, msg);
    consoleBox.appendChild(line);
  }
  previousLogCount = items.length;
  consoleBox.scrollTop = consoleBox.scrollHeight;
}

async function refresh() {
  try {
    const s = await request("/api/status");
    $("statusText").textContent = s.running ? "Running" : "Stopped";
    $("statusDot").className = `dot${s.running ? " running" : ""}`;
    $("pidText").textContent = s.pid ? `PID ${s.pid}` : "PID —";
    $("startBtn").disabled = s.running;
    $("stopBtn").disabled = !s.running;
    $("runtimeText").textContent = s.running && s.startedAt
      ? `Started ${new Date(s.startedAt).toLocaleString()}`
      : s.lastExit ? `Last process exited at ${new Date(s.lastExit.at).toLocaleTimeString()} (code ${s.lastExit.code ?? "—"}).`
      : "Miner is not running.";
    renderLogs(s.logs || []);
  } catch (e) {
    $("statusText").textContent = "Server unavailable";
    $("statusDot").className = "dot error";
    $("runtimeText").textContent = e.message;
  }
}

$("startBtn").addEventListener("click", async () => {
  $("startBtn").disabled = true;
  try {
    await request("/api/start", { method: "POST", body: "{}" });
    toast("Start request sent to XMRig.");
  } catch (e) {
    toast(e.message);
  }
  await refresh();
});

$("stopBtn").addEventListener("click", async () => {
  $("stopBtn").disabled = true;
  try {
    await request("/api/stop", { method: "POST", body: "{}" });
    toast("Stop signal sent.");
  } catch (e) {
    toast(e.message);
  }
  await refresh();
});

$("clearBtn").addEventListener("click", () => {
  consoleBox.innerHTML = '<div class="placeholder">Console view cleared. New output will appear here.</div>';
  previousLogCount = 0;
});

loadConfig();
refresh();
setInterval(refresh, 1800);
