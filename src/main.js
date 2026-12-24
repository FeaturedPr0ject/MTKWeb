import { MtkPreloader } from "./mtk/preloader.js";
import { findCompatibleDa } from "./da/da-catalog.js";
import {
  closeDevice,
  isWebUsbSupported,
  openAndInspect,
  requestMtkDevice,
  runBromHandshake
} from "./usb.js";

const connectView = document.querySelector("#connect-view");
const managerView = document.querySelector("#manager-view");
const connectButton = document.querySelector("#connect-button");
const disconnectButton = document.querySelector("#disconnect-button");
const sidebarDisconnect = document.querySelector("#sidebar-disconnect");
const browserSupport = document.querySelector("#browser-support");
const deviceState = document.querySelector("#device-state");
const deviceSummary = document.querySelector("#device-summary");
const toast = document.querySelector("#toast");
const managerPanel = document.querySelector("#manager-panel");
const viewTitle = document.querySelector("#view-title");
const sidebarDeviceId = document.querySelector("#sidebar-device-id");

let activeDevice = null;
let activeInfo = null;
let toastTimer = null;
let currentView = "overview";
let logLines = [];
let autoDaState = "Waiting for BROM connection.";
let autoDaResult = null;

function showToast(message) {
  toast.textContent = message;
  toast.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("visible"), 2800);
}

function setState(label, kind) {
  deviceState.textContent = label;
  deviceState.className = "state state-" + kind;
}

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[character]);
}

function addLog(message) {
  const time = new Date().toLocaleTimeString();
  logLines.push("[" + time + "] " + message);
  if (logLines.length > 250) logLines = logLines.slice(-250);
}

function renderDevice(info) {
  deviceSummary.className = "device-details";
  deviceSummary.innerHTML = "";
  const rows = [
    ["Device", info.productName],
    ["Manufacturer", info.manufacturerName],
    ["USB ID", info.vendorId + " : " + info.productId],
    ["Detected mode", info.mode],
    ["Serial", info.serialNumber]
  ];

  for (const [label, value] of rows) {
    const row = document.createElement("div");
    row.className = "detail-row";
    const key = document.createElement("span");
    key.className = "detail-key";
    key.textContent = label;
    const val = document.createElement("strong");
    val.textContent = value;
    row.append(key, val);
    deviceSummary.append(row);
  }
}

function overviewMarkup() {
  const info = activeInfo;
  return `
    <div class="overview-grid">
      <article class="info-card">
        <h2>Device information</h2>
        <div class="info-pair"><span>Product</span><strong>${escapeHTML(info.productName)}</strong></div>
        <div class="info-pair"><span>Manufacturer</span><strong>${escapeHTML(info.manufacturerName)}</strong></div>
        <div class="info-pair"><span>USB Vendor ID</span><strong>${escapeHTML(info.vendorId)}</strong></div>
        <div class="info-pair"><span>USB Product ID</span><strong>${escapeHTML(info.productId)}</strong></div>
        <div class="info-pair"><span>Serial</span><strong>${escapeHTML(info.serialNumber)}</strong></div>
      </article>
      <article class="info-card">
        <h2>Connection</h2>
        <div class="info-pair"><span>USB mode</span><strong>${escapeHTML(info.mode)}</strong></div>
        <div class="info-pair"><span>USB interface</span><strong>${info.configurations.length} configuration(s)</strong></div>
        <div class="info-pair"><span>BROM handshake</span><strong>${escapeHTML(autoDaResult ? "Successful" : autoDaState)}</strong></div>
        <div class="info-pair"><span>DA status</span><strong>${escapeHTML(autoDaResult ? "Compatible entry selected · not executed" : "Not started")}</strong></div>
      </article>
    </div>
    <div class="placeholder-card" style="margin-top:16px">
      <h2>Device is visible over USB</h2>
      <p>The browser recognized a MediaTek USB device. USB identification does not confirm that the BROM protocol handshake has completed.</p>
    </div>`;
}

function executeDaMarkup() {
  const chip = autoDaResult?.chip;
  const selected = autoDaResult?.selection;
  return `
    <article class="info-card" style="margin-top:16px">
      <h2>Automatic Download Agent</h2>
      <p>MTKWeb starts BROM synchronization and DA compatibility analysis automatically when a BROM device is connected.</p>
      <div id="auto-da-status" class="safety-note" aria-live="polite">${escapeHTML(autoDaState)}</div>
      ${chip ? `
        <div class="info-pair"><span>HW Code</span><strong>0x${chip.hwCode.toString(16).toUpperCase()}</strong></div>
        <div class="info-pair"><span>HW Version</span><strong>0x${chip.hwVersion.toString(16).toUpperCase()}</strong></div>
        <div class="info-pair"><span>HW SubCode</span><strong>0x${chip.hwSubCode.toString(16).toUpperCase()}</strong></div>
        <div class="info-pair"><span>SW Version</span><strong>0x${chip.swVersion.toString(16).toUpperCase()}</strong></div>
      ` : ""}
      ${chip?.targetConfig ? `
        <div class="info-pair"><span>Bootloader version</span><strong>${chip.bootloaderVersion ?? "Unavailable"}</strong></div>
        <div class="info-pair"><span>BROM version</span><strong>${chip.bromVersion ?? "Unavailable"}</strong></div>
        <div class="info-pair"><span>SBC</span><strong>${chip.targetConfig.sbc === undefined ? "Unknown" : chip.targetConfig.sbc ? "Enabled" : "Disabled"}</strong></div>
        <div class="info-pair"><span>SLA</span><strong>${chip.targetConfig.sla === undefined ? "Unknown" : chip.targetConfig.sla ? "Enabled" : "Disabled"}</strong></div>
        <div class="info-pair"><span>DAA</span><strong>${chip.targetConfig.daa === undefined ? "Unknown" : chip.targetConfig.daa ? "Enabled" : "Disabled"}</strong></div>
        <div class="info-pair"><span>Memory read / write</span><strong>${chip.targetConfig.memread === undefined ? "Unknown" : (chip.targetConfig.memread ? "Read " : "No read ") + (chip.targetConfig.memwrite ? "/ Write" : "/ No write")}</strong></div>
      ` : ""}
      ${selected ? `
        <div class="info-pair"><span>Selected DA</span><strong>${escapeHTML(selected.loader.name)}</strong></div>
        <div class="info-pair"><span>DA entry</span><strong>#${selected.entry.index}</strong></div>
        <div class="info-pair"><span>Matching entries</span><strong>${selected.candidateCount}</strong></div>
      ` : ""}
      <p class="safety-note">BROM sync, basic chip identifiers, target security flags and DA selection are implemented as a partial port. DA upload, jump, flash read/write and erase are not yet connected.</p>
    </article>
  `;
}

function featureMarkup(view) {
  const sections = {
    read: {
      title: "Read flash",
      intro: "MTK GUI-style read tools. Partition discovery and DA communication are not connected yet.",
      cards: [
        ["Read selected partitions", "Choose GPT partitions and export their contents."],
        ["Read full flash", "Dump the user storage area to a local file."],
        ["Read boot regions", "Read Boot1, Boot2 or RPMB where supported."]
      ]
    },
    write: {
      title: "Write flash",
      intro: "Write operations can overwrite device data. They stay disabled until the transport, DA and storage layers are validated.",
      cards: [
        ["Write selected partitions", "Choose image files for individual GPT partitions."],
        ["Write full flash", "Write a complete storage image."],
        ["Write boot regions", "Write Boot1 or Boot2 images."]
      ]
    },
    erase: {
      title: "Erase",
      intro: "Erase is destructive. No erase command is sent by this preview.",
      cards: [
        ["Erase selected partitions", "Select GPT partitions to erase."],
        ["Erase Boot1 / Boot2", "Erase supported boot storage regions."],
        ["Erase RPMB", "RPMB operations require additional device-specific handling."]
      ]
    },
    tools: {
      title: "Tools",
      intro: "Utility actions from the desktop MTK GUI are shown here as a future interface.",
      cards: [
        ["DA loader", "Select a compatible Download Agent file."],
        ["Preloader", "Load a matching preloader file."],
        ["Lock / unlock", "Security operations require verified protocol support."],
        ["Generate keys", "Key generation requires the corresponding MTK security implementation."]
      ]
    }
  };
  const section = sections[view];
  if (view === "tools") return executeDaMarkup() + `
    <div class="placeholder-card" style="margin-top:16px">
      <h2>Other tools</h2>
      <p>These utilities remain unavailable until their protocols are implemented and tested.</p>
    </div>
    <div class="feature-grid" style="margin-top:16px">
      ${section.cards.map(([title, description]) => `
        <article class="tool-card">
          <h2>${title}</h2>
          <p>${description}</p>
          <button class="button button-secondary" type="button" disabled>Not available yet</button>
        </article>`).join("")}
    </div>`;
  return `
    <div class="placeholder-card">
      <h2>${section.title}</h2>
      <p>${section.intro}</p>
    </div>
    <div class="feature-grid" style="margin-top:16px">
      ${section.cards.map(([title, description]) => `
        <article class="tool-card">
          <h2>${title}</h2>
          <p>${description}</p>
          <button class="button button-secondary" type="button" disabled>Not available yet</button>
        </article>`).join("")}
    </div>`;
}


function logsMarkup() {
  const usbDump = activeInfo ? JSON.stringify(activeInfo.configurations, null, 2) : "";
  return `
    <article class="info-card">
      <h2>Connection log</h2>
      <pre class="log-output">${escapeHTML(logLines.join("\n") || "No log entries.")}</pre>
    </article>
    <article class="info-card" style="margin-top:16px">
      <h2>USB descriptors</h2>
      <pre class="descriptor-output">${escapeHTML(usbDump)}</pre>
    </article>`;
}

function renderManager(view = "overview") {
  if (!activeInfo) return;
  currentView = view;
  const titles = {
    overview: "Overview",
    read: "Read flash",
    write: "Write flash",
    erase: "Erase",
    tools: "Tools",
    logs: "Logs"
  };
  viewTitle.textContent = titles[view] || "Overview";
  managerPanel.innerHTML = view === "overview"
    ? overviewMarkup()
    : view === "logs"
      ? logsMarkup()
      : featureMarkup(view);

  document.querySelectorAll(".nav-button").forEach(button => {
    button.classList.toggle("active", button.dataset.view === view);
    button.setAttribute("aria-current", button.dataset.view === view ? "page" : "false");
  });


}

async function autoInitializeBrom(device) {
  autoDaResult = null;
  autoDaState = "MediaTek device detected. Starting protocol handshake…";
  addLog(autoDaState);
  renderManager("tools");
  let preloader = null;
  try {
    const protocol = await runBromHandshake(device);
    addLog("MediaTek handshake successful on interface " + protocol.interfaceNumber + ".");
    preloader = new MtkPreloader(protocol.transport, {
      onProgress: message => {
        autoDaState = message;
        addLog(message);
        if (!managerView.hidden) renderManager("tools");
      }
    });
    const initialized = await preloader.initialize();
    const chip = {
      ...initialized.chip,
      targetConfig: initialized.targetConfig,
      bootloaderVersion: initialized.bootloaderVersion,
      bromVersion: initialized.bromVersion,
      isBrom: initialized.isBrom,
      meid: initialized.meid,
      socid: initialized.socid,
      security: initialized.security
    };
    addLog("Preloader.init completed for HW 0x" + chip.hwCode.toString(16).toUpperCase() +
      " (" + chip.name + ").");
    autoDaState = initialized.isBrom
      ? "BROM initialized. Checking compatible Download Agent…"
      : "Preloader initialized. BROM transition is the next step.";
    renderManager("tools");

    const selection = await findCompatibleDa(chip, message => {
      autoDaState = message;
      addLog(message);
      if (!managerView.hidden) renderManager("tools");
    });
    autoDaResult = { chip, selection, preloader, initialized };
    autoDaState = "Chip profile and security data loaded. Compatible DA selected; DA Stage 1 has not been sent.";
    addLog(autoDaState);
  } catch (error) {
    autoDaState = "MTK initialization failed: " + error.message;
    addLog(autoDaState);
  }
  if (!managerView.hidden) renderManager(currentView);
}

function showManager(info) {
  connectView.hidden = true;
  managerView.hidden = false;
  sidebarDeviceId.textContent = info.vendorId + " · " + info.productId;
  renderManager("overview");
}

function resetView() {
  activeDevice = null;
  activeInfo = null;
  connectView.hidden = false;
  managerView.hidden = true;
  connectButton.disabled = false;
  disconnectButton.disabled = true;
  setState("Not connected", "idle");
  deviceSummary.textContent = "No device selected.";
  deviceSummary.className = "empty-state";
}

async function disconnect() {
  const device = activeDevice;
  try {
    await closeDevice(device);
    addLog("USB device disconnected.");
    showToast("Device disconnected.");
  } catch (error) {
    showToast("Disconnect warning: " + error.message);
  } finally {
    resetView();
  }
}

if (isWebUsbSupported()) {
  browserSupport.textContent = "WebUSB available · Chrome / Edge · HTTPS or localhost";
  browserSupport.classList.add("support-ok");
} else {
  browserSupport.textContent = "WebUSB is not supported in this browser or context.";
  browserSupport.classList.add("support-error");
  connectButton.disabled = true;
}

connectButton.addEventListener("click", async () => {
  connectButton.disabled = true;
  setState("Waiting for permission", "working");

  try {
    const device = await requestMtkDevice();
    activeDevice = device;
    setState("Opening USB device", "working");

    const info = await openAndInspect(device);
    activeInfo = info;
    renderDevice(info);
    disconnectButton.disabled = false;
    addLog("USB device opened: " + info.vendorId + " : " + info.productId);
    addLog("Detected USB mode: " + info.mode);

    if (device.vendorId === 0x0e8d) {
      setState(info.mode + " · USB connected", "connected");
      showManager(info);
      await autoInitializeBrom(device);
      showToast("MediaTek USB device connected.");
    } else {
      setState(info.mode + " detected", "connected");
      showToast("USB device opened.");
    }
  } catch (error) {
    resetView();
    setState("Connection failed", "error");
    addLog("Connection failed: " + error.message);
    showToast(error.message);
  } finally {
    connectButton.disabled = Boolean(activeDevice);
  }
});

disconnectButton.addEventListener("click", disconnect);
sidebarDisconnect.addEventListener("click", disconnect);

document.querySelectorAll(".nav-button").forEach(button => {
  button.addEventListener("click", () => renderManager(button.dataset.view));
});

