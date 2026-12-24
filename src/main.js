import { scanBundledDaFiles, downloadDaFile } from "./da/da-catalog.js";
import { formatDaEntry } from "./da/da-parser.js";

import {
  closeDevice,
  isWebUsbSupported,
  openAndInspect,
  requestMtkDevice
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
        <div class="info-pair"><span>BROM handshake</span><strong>Pending implementation</strong></div>
        <div class="info-pair"><span>DA status</span><strong>Not uploaded</strong></div>
      </article>
    </div>
    <div class="placeholder-card" style="margin-top:16px">
      <h2>Device is visible over USB</h2>
      <p>The browser recognized a MediaTek USB device. USB identification does not confirm that the BROM protocol handshake has completed.</p>
    </div>`;
}

function executeDaMarkup() {
  return `
    <article class="info-card" style="margin-top:16px">
      <h2>Universal MediaTek DA</h2>
      <p>Load the six DA binaries bundled in this MTKWeb repository. The browser reads each file from the loaders directory and parses its chipset metadata.</p>
      <div class="action-row">
        <button id="scan-da-button" class="button button-primary" type="button">Scan bundled DA files</button>
        <select id="da-loader-select" aria-label="Select DA loader" disabled>
          <option value="">Check files first</option>
        </select>
        <button id="download-da-button" class="button button-secondary" type="button" disabled>Load &amp; parse DA</button>
        <button id="execute-da-button" class="button button-secondary" type="button" disabled>Execute DA</button>
      </div>
      <div id="da-file-status" class="safety-note" aria-live="polite">Bundled DA files have not been scanned yet.</div>
      <pre id="da-metadata-output" class="descriptor-output" aria-live="polite">No DA metadata loaded.</pre>
      <p class="safety-note">This stage only downloads and parses DA metadata in browser memory. Automatic chip matching requires a real BROM handshake; DA upload and execution are not implemented yet.</p>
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
  if (view === "tools") return keepBromMarkup() + executeDaMarkup() + `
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


let keepBromEnabled = false;
let bromMonitorStatus = "Not monitoring";

function updateBromMonitorStatus(message, kind = "idle") {
  bromMonitorStatus = message;
  const status = document.querySelector("#brom-monitor-status");
  if (status) {
    status.textContent = message;
    status.className = "state state-" + kind;
  }
}

function keepBromMarkup() {
  return `
    <article class="info-card">
      <h2>Keep BROM session</h2>
      <p class="tool-card p">Monitor the BROM USB connection and reopen it if the same BROM device disconnects and appears again. This does not force the phone to remain in BROM mode.</p>
      <div class="info-pair"><span>Monitor</span><strong id="brom-monitor-status" class="state state-idle">${escapeHTML(bromMonitorStatus)}</strong></div>
      <div class="action-row">
        <button id="brom-monitor-toggle" class="button ${keepBromEnabled ? "button-secondary" : "button-primary"}" type="button">${keepBromEnabled ? "Stop monitoring" : "Start monitoring"}</button>
      </div>
      <p class="safety-note">Safe mode: no BROM commands, DA upload, flash read/write, erase or reset are sent. A device that changes to Preloader will not be forced back into BROM.</p>
    </article>
  `;
}

async function startBromMonitor() {
  keepBromEnabled = true;
  updateBromMonitorStatus("Monitoring BROM connection", "connected");
  addLog("Keep BROM monitor enabled.");

  if (activeDevice?.vendorId === 0x0e8d && activeDevice?.productId === 0x0003) {
    updateBromMonitorStatus("BROM connected · monitoring", "connected");
    return;
  }

  try {
    const devices = await navigator.usb.getDevices();
    const brom = devices.find(device => device.vendorId === 0x0e8d && device.productId === 0x0003);
    if (brom) {
      if (!brom.opened) await brom.open();
      activeDevice = brom;
      activeInfo = describeDeviceForManager(brom);
      addLog("Keep BROM monitor attached to an already-authorized BROM device.");
      updateBromMonitorStatus("BROM connected · monitoring", "connected");
      renderDevice(activeInfo);
    } else {
      updateBromMonitorStatus("Waiting for BROM device", "working");
    }
  } catch (error) {
    updateBromMonitorStatus("Monitor error: " + error.message, "error");
    addLog("Keep BROM monitor error: " + error.message);
  }
}

function describeDeviceForManager(device) {
  return {
    vendorId: "0x" + device.vendorId.toString(16).toUpperCase().padStart(4, "0"),
    productId: "0x" + device.productId.toString(16).toUpperCase().padStart(4, "0"),
    productName: device.productName || "Unknown USB device",
    manufacturerName: device.manufacturerName || "Unknown manufacturer",
    serialNumber: device.serialNumber || "Not provided",
    mode: device.productId === 0x0003 ? "BROM" : "Preloader",
    configurations: device.configurations.map(configuration => ({
      configurationValue: configuration.configurationValue,
      interfaces: configuration.interfaces.map(iface => ({
        interfaceNumber: iface.interfaceNumber,
        alternates: iface.alternates.map(alternate => ({
          alternateSetting: alternate.alternateSetting,
          interfaceClass: "0x" + alternate.interfaceClass.toString(16).toUpperCase().padStart(2, "0"),
          interfaceSubclass: "0x" + alternate.interfaceSubclass.toString(16).toUpperCase().padStart(2, "0"),
          interfaceProtocol: "0x" + alternate.interfaceProtocol.toString(16).toUpperCase().padStart(2, "0"),
          endpoints: alternate.endpoints.map(endpoint => ({
            endpointNumber: endpoint.endpointNumber,
            direction: endpoint.direction,
            type: endpoint.type,
            packetSize: endpoint.packetSize
          }))
        }))
      }))
    }))
  };
}

async function handleBromReconnect(device) {
  if (!keepBromEnabled || device.vendorId !== 0x0e8d || device.productId !== 0x0003) return;
  try {
    updateBromMonitorStatus("BROM detected · reopening USB", "working");
    if (!device.opened) await device.open();
    activeDevice = device;
    activeInfo = describeDeviceForManager(device);
    renderDevice(activeInfo);
    sidebarDeviceId.textContent = activeInfo.vendorId + " · " + activeInfo.productId;
    setState("BROM · USB connected", "connected");
    updateBromMonitorStatus("BROM reconnected · monitoring", "connected");
    addLog("BROM device reappeared and USB session reopened.");
    if (!managerView.hidden) renderManager(currentView);
  } catch (error) {
    updateBromMonitorStatus("Reconnect failed: " + error.message, "error");
    addLog("BROM reconnect failed: " + error.message);
  }
}

function stopBromMonitor() {
  keepBromEnabled = false;
  updateBromMonitorStatus("Monitoring stopped", "idle");
  addLog("Keep BROM monitor disabled.");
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

  const scanDaButton = document.querySelector("#scan-da-button");
  const daFileStatus = document.querySelector("#da-file-status");
  const daLoaderSelect = document.querySelector("#da-loader-select");
  const downloadDaButton = document.querySelector("#download-da-button");
  const daMetadataOutput = document.querySelector("#da-metadata-output");
  let loadedDa = null;

  if (scanDaButton && daFileStatus && daLoaderSelect && downloadDaButton && daMetadataOutput) {
    scanDaButton.addEventListener("click", async () => {
      scanDaButton.disabled = true;
      daLoaderSelect.disabled = true;
      downloadDaButton.disabled = true;
      daFileStatus.textContent = "Scanning files in ./loaders/…";
      daMetadataOutput.textContent = "Scanning…";
      try {
        const results = await scanBundledDaFiles();
        const available = results.filter(item => item.available);
        daLoaderSelect.replaceChildren(new Option("Choose a DA loader", ""));
        for (const item of available) daLoaderSelect.add(new Option(item.name + " · " + item.sizeLabel, item.name));
        daLoaderSelect.disabled = available.length === 0;
        daFileStatus.textContent = available.length + " of " + results.length + " bundled DA files found."; 
        daMetadataOutput.textContent = available.map(item => item.name + " · " + item.sizeLabel).join("\n") || "No DA files found.";
        addLog("Bundled DA scan: " + available.length + "/" + results.length + " files found.");
      } catch (error) {
        daFileStatus.textContent = "DA scan failed: " + error.message;
        daMetadataOutput.textContent = error.stack || error.message;
        addLog("Bundled DA scan failed: " + error.message);
      } finally { scanDaButton.disabled = false; }
    });

    daLoaderSelect.addEventListener("change", () => {
      loadedDa = null;
      downloadDaButton.disabled = !daLoaderSelect.value;
      daMetadataOutput.textContent = daLoaderSelect.value ? "Selected " + daLoaderSelect.value + ". Load it to parse the DA header." : "No DA selected.";
      daFileStatus.textContent = daLoaderSelect.value ? "Ready to load selected DA." : "Choose a DA loader.";
    });

    downloadDaButton.addEventListener("click", async () => {
      if (!daLoaderSelect.value) return;
      downloadDaButton.disabled = true;
      daFileStatus.textContent = "Loading " + daLoaderSelect.value + " from ./loaders/…";
      daMetadataOutput.textContent = "Downloading and parsing…";
      try {
        loadedDa = await downloadDaFile(daLoaderSelect.value);
        const lines = ["File: " + loadedDa.name, "Size: " + loadedDa.metadata.size.toLocaleString() + " bytes", "Format: " + loadedDa.metadata.format, "DA family: " + loadedDa.metadata.version, "Entries: " + loadedDa.metadata.entries.length, ""];
        for (const entry of loadedDa.metadata.entries) {
          lines.push("#" + entry.index + "  " + formatDaEntry(entry));
          for (let i = 0; i < entry.regions.length; i++) {
            const region = entry.regions[i];
            lines.push("  Region " + i + ": file+0x" + region.bufferOffset.toString(16) + ", len=0x" + region.length.toString(16) + ", addr=0x" + region.startAddress.toString(16) + ", sig=0x" + region.signatureLength.toString(16));
          }
        }
        daMetadataOutput.textContent = lines.join("\n");
        daFileStatus.textContent = "Parsed " + loadedDa.metadata.entries.length + " DA entries. Binary is in browser memory; nothing was sent to the phone.";
        addLog("Parsed bundled DA: " + loadedDa.name + " (" + loadedDa.bytes.byteLength + " bytes, " + loadedDa.metadata.entries.length + " entries).");
      } catch (error) {
        loadedDa = null;
        daFileStatus.textContent = "DA load/parse failed: " + error.message;
        daMetadataOutput.textContent = error.stack || error.message;
        addLog("Bundled DA load/parse failed: " + error.message);
      } finally { downloadDaButton.disabled = false; }
    });
  }
  const monitorButton = document.querySelector("#brom-monitor-toggle");
  if (monitorButton) {
    monitorButton.addEventListener("click", async () => {
      if (keepBromEnabled) stopBromMonitor();
      else await startBromMonitor();
      renderManager("tools");
    });
  }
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
  if (keepBromEnabled) stopBromMonitor();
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
      showToast("MediaTek USB device connected. BROM handshake is still pending.");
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

if (navigator.usb) {
  navigator.usb.addEventListener("disconnect", event => {
    if (activeDevice && event.device === activeDevice) {
      addLog("USB device unplugged.");
      activeDevice = null;
      if (keepBromEnabled) {
        setState("BROM disconnected · waiting", "working");
        updateBromMonitorStatus("BROM disconnected · waiting to reconnect", "working");
        showToast("BROM disconnected. Waiting for it to reappear.");
      } else {
        resetView();
        showToast("The USB device was unplugged.");
      }
    }
  });

  navigator.usb.addEventListener("connect", event => {
    if (keepBromEnabled) handleBromReconnect(event.device);
  });
}