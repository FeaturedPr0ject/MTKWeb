import { MtkPreloader } from "./mtk/preloader.js";
import { readAuthorizedFile, formatFingerprint } from "./mtk/auth.js";
import { MtkCrasher } from "./mtk/crasher.js";
import { MtkXFlash } from "./mtk/xflash.js?v=20261224-04";
import { findBundledEmiForChip, findBundledEmiByCid } from "./mtk/preloader-catalog.js?v=20261224-03";
import { findCompatibleDa } from "./da/da-catalog.js?v=20261224-02";
import {
  closeDevice,
  isWebUsbSupported,
  openAndInspect,
  requestMtkDevice,
  runBromHandshake,
  waitForMtkReconnect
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
        <div class="info-pair"><span>SoC profile</span><strong>${escapeHTML(chip.name || "Unknown MediaTek SoC")}</strong></div>
        <div class="info-pair"><span>SoC family</span><strong>${escapeHTML(chip.description || "Not in chip database")}</strong></div>
        <div class="info-pair"><span>HW Code</span><strong>0x${chip.hwCode.toString(16).toUpperCase()}</strong></div>
        <div class="info-pair"><span>DA Code</span><strong>0x${Number(chip.dacode ?? chip.hwCode).toString(16).toUpperCase()}</strong></div>
        <div class="info-pair"><span>HW Version</span><strong>0x${chip.hwVersion.toString(16).toUpperCase()}</strong></div>
        <div class="info-pair"><span>HW SubCode</span><strong>0x${chip.hwSubCode.toString(16).toUpperCase()}</strong></div>
        <div class="info-pair"><span>SW Version</span><strong>0x${chip.swVersion.toString(16).toUpperCase()}</strong></div>
        <div class="info-pair"><span>HW/SW version query</span><strong>${chip.hwSwVersionReadOk === false ? "Failed" : "Completed"}</strong></div>
        ${chip.hwSwVersionReadError ? `<p class="safety-note">HW/SW version query: ${escapeHTML(chip.hwSwVersionReadError)}</p>` : ""}
        <div class="info-pair"><span>DA mode</span><strong>${escapeHTML(chip.effectiveDaMode || chip.damode || "Unknown")}</strong></div>
        <div class="info-pair"><span>Preloader XFlash capability</span><strong>${chip.preloaderCapabilities?.xflashSupport ? "Supported" : chip.preloaderCapabilities?.error ? "Unknown" : "Not advertised"}</strong></div>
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
      ${chip?.security?.daa || chip?.security?.certificateRequired ? `
        <div class="info-card" style="margin-top:14px">
          <h3>Authorized authentication</h3>
          <p>Only use signed authorization and certificate files supplied for this device. MTKWeb does not generate or bypass these credentials.</p>
          ${chip.security.daa && !chip.security.daaAuthenticated ? `
            <label for="mtk-auth-file">DA authorization file</label>
            <input id="mtk-auth-file" type="file">
          ` : ""}
          ${chip.security.certificateRequired && !chip.security.certificateAccepted ? `
            <label for="mtk-cert-file">Root certificate file</label>
            <input id="mtk-cert-file" type="file">
          ` : ""}
          ${chip.security.sla ? `<p class="safety-note">SLA challenge handling is not ported. DA execution will remain blocked while SLA is required.</p>` : ""}
          <button id="mtk-auth-button" class="button button-secondary" type="button">Send authorization files</button>
        </div>
      ` : ""}
      ${chip?.security?.sla && !chip.security.daa && !chip.security.certificateRequired ? `<p class="safety-note">SLA challenge handling is not yet ported. DA transfer remains blocked on this target.</p>` : ""}
      ${chip && (!chip.isBrom || !chip.meid) ? `
        <button id="crash-to-brom-button" class="button button-primary" type="button">Try MTKClient crash modes</button>
        <button id="reselect-mtk-device-button" class="button button-secondary" type="button">Select reconnected device</button>
      ` : ""}
      ${chip?.isBrom ? `<p class="safety-note">BROM mode confirmed by GET_BL_VER.</p>` : ""}
      ${(chip?.effectiveDaMode === "XFLASH" || chip?.damode === "XFLASH") && selected ? `
        <div class="info-card" style="margin-top:14px">
          <h3>XFlash DA loader</h3>
          ${selected.loader.metadata.version === "V6" ? `
            <p class="safety-note">The selected DA is V6/XML. XML Stage 1/Stage 2 is not ported yet, so this loader cannot be executed by the XFlash engine.</p>
          ` : `
            <p>MTKWeb searches the live MTKClient GitHub Preloader catalog by HW Code first. If that is not conclusive, it reads the eMMC CID and searches full Preloader images online. No local firmware folder is needed.</p>
          `}
          ${autoDaResult?.xflash?.stage1Ready ? `<div class="info-pair"><span>Stage 1</span><strong>Running</strong></div>` : ""}
          ${autoDaResult?.xflash?.stage2Ready ? `
            <div class="info-pair"><span>Stage 2</span><strong>Ready</strong></div>
            <div class="info-pair"><span>Storage</span><strong>${escapeHTML(autoDaResult.xflash.storage.flashType.toUpperCase())}</strong></div>
            <div class="info-pair"><span>Capacity</span><strong>${(autoDaResult.xflash.storage.flashSize / 1073741824).toFixed(2)} GiB</strong></div>
            <div class="info-pair"><span>Write packet</span><strong>${autoDaResult.xflash.packetLength.write} bytes</strong></div>
            <div class="info-pair"><span>Read packet</span><strong>${autoDaResult.xflash.packetLength.read} bytes</strong></div>
            <div class="info-pair"><span>GPT partitions</span><strong>${autoDaResult.xflash.storage.gpt?.partitions.length ?? "Unavailable"}</strong></div>
            ${autoDaResult.xflash.storage.gptError ? `<p class="safety-note">${escapeHTML(autoDaResult.xflash.storage.gptError)}</p>` : ""}
          ` : ""}
          ${selected.loader.metadata.version !== "V6" && !autoDaResult?.xflash?.stage2Ready ? `
            <button id="xflash-load-da-button" class="button button-primary" type="button">${autoDaResult?.xflash?.stage1Ready ? "Continue to DA Stage 2" : "Send DA Stage 1 and start Stage 2"}</button>
          ` : autoDaResult?.xflash?.stage2Ready ? `<p class="safety-note">DA Stage 2 is active. Use Read flash, Write flash, or Erase from the navigation.</p>` : ""}
        </div>
      ` : ""}
      <p class="safety-note">Flash operations are available only after a verified XFlash Stage 2 session. Legacy and XML DA modes are handled separately.</p>
    </article>
  `;
}

function xflashOperationMarkup(view) {
  const xflash = autoDaResult?.xflash;
  const selectedVersion = autoDaResult?.selection?.loader?.metadata?.version;
  const daMode = autoDaResult?.chip?.effectiveDaMode || autoDaResult?.chip?.damode || "Unknown";

  if (selectedVersion === "V6" || daMode === "XML") {
    return `
      <div class="placeholder-card">
        <h2>XML DA mode is not ported yet</h2>
        <p>The selected loader uses the MTK XML/V6 protocol. The current flash engine only implements XFlash and will not send XML commands.</p>
      </div>`;
  }

  if (daMode !== "XFLASH") {
    return `
      <div class="placeholder-card">
        <h2>${escapeHTML(daMode)} DA mode is not ported yet</h2>
        <p>Read, write and erase are currently connected only to the XFlash DA engine. Legacy DA support has not been implemented yet.</p>
      </div>`;
  }

  if (!xflash?.stage2Ready) {
    return `
      <div class="placeholder-card">
        <h2>XFlash DA Stage 2 required</h2>
        <p>Initialize the matching XFlash DA in Tools, then return here to use raw-range and GPT-aware flash operations.</p>
      </div>`;
  }

  const partitions = xflash.storage.flashType === "emmc"
    ? ["user", "boot1", "boot2", "gp1", "gp2", "gp3", "gp4", "rpmb"]
    : xflash.storage.flashType === "ufs"
      ? ["user", "boot1", "boot2", "rpmb", "lu0", "lu1", "lu2", "lu3"]
      : ["user"];
  const partitionOptions = partitions.map(name =>
    `<option value="${name}">${name.toUpperCase()}</option>`
  ).join("");
  const gptOptions = xflash.storage.gpt?.partitions?.map((partition, index) =>
    `<option value="${index}" data-start="${partition.startBytes}" data-size="${partition.sizeBytes}">${escapeHTML(partition.name)}</option>`
  ).join("") || "";
  const gptSelect = gptOptions
    ? `<label for="xflash-gpt-partition">GPT partition (optional)</label><select id="xflash-gpt-partition"><option value="raw">Raw range</option>${gptOptions}</select>`
    : "";
  const partitionSelect = `
    <label for="xflash-partition">Storage area</label>
    <select id="xflash-partition">${partitionOptions}</select>
    ${gptSelect}`;
  const addressInput = `
    <label for="xflash-address">Start address (bytes)</label>
    <input id="xflash-address" type="number" min="0" step="512" value="0">`;

  if (view === "read") {
    return `
      <article class="info-card">
        <h2>Read flash</h2>
        <p>Read a raw range from the selected storage area. The result is downloaded as a BIN file.</p>
        ${partitionSelect}
        ${addressInput}
        <label for="xflash-read-length">Length (bytes)</label>
        <input id="xflash-read-length" type="number" min="512" step="512" value="1048576">
        <button id="xflash-read-button" class="button button-primary" type="button">Read range</button>
      </article>`;
  }

  if (view === "write") {
    return `
      <article class="info-card">
        <h2>Write flash</h2>
        <p>Writes the selected BIN file at the chosen byte address. The file is padded to a 512-byte boundary when needed.</p>
        ${partitionSelect}
        ${addressInput}
        <label for="xflash-write-file">Image file</label>
        <input id="xflash-write-file" type="file">
        <label class="check-row"><input id="xflash-write-confirm" type="checkbox"> I have selected the correct storage area and image.</label>
        <button id="xflash-write-button" class="button button-primary" type="button">Write image</button>
      </article>`;
  }

  return `
    <article class="info-card">
      <h2>Erase / Format</h2>
      <p>Erasing permanently destroys the selected byte range. Use a range whose start and length are aligned to 512 bytes.</p>
      ${partitionSelect}
      ${addressInput}
      <label for="xflash-erase-length">Length (bytes)</label>
      <input id="xflash-erase-length" type="number" min="512" step="512" value="1048576">
      <label class="check-row"><input id="xflash-erase-confirm" type="checkbox"> I understand this permanently erases the selected range.</label>
      <button id="xflash-erase-button" class="button button-primary" type="button">Erase range</button>
    </article>`;
}

function featureMarkup(view) {
  if (["read", "write", "erase"].includes(view)) return xflashOperationMarkup(view);
  const sections = {
    read: {
      title: "Read flash",
      intro: "Read raw ranges from supported storage devices.",
      cards: []
    },
    write: {
      title: "Write flash",
      intro: "Write raw ranges to supported storage devices.",
      cards: []
    },
    erase: {
      title: "Erase",
      intro: "Erase raw ranges from supported storage devices.",
      cards: []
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

    autoDaResult = { chip, selection: null, preloader, initialized };
    const selection = await findCompatibleDa(chip, message => {
      autoDaState = message;
      addLog(message);
      if (!managerView.hidden) renderManager("tools");
    });
    autoDaResult.selection = selection;
    autoDaState = "Chip profile and security data loaded. Compatible DA selected; DA Stage 1 has not been sent.";
    addLog(autoDaState);
  } catch (error) {
    autoDaState = preloader?.initialized
      ? "DA scan failed: " + error.message
      : "MTK initialization failed: " + error.message;
    addLog(autoDaState);
  }
  const security = autoDaResult?.chip?.security;
  const confirmedUnprotected = security?.configurationKnown === true &&
    security.sbc === false &&
    security.sla === false &&
    security.daa === false &&
    security.certificateRequired === false;

  if (autoDaResult?.selection && confirmedUnprotected) {
    autoDaState = "No SBC/SLA/DAA/CERT protection detected. Automatically starting compatible XFlash DA…";
    addLog(autoDaState);
    renderManager("tools");
    await runXflashDa();
  } else if (autoDaResult?.selection) {
    const reason = security?.configurationKnown !== true
      ? "Security configuration is unknown; automatic DA transfer is blocked."
      : "Device security requires authorization; automatic DA transfer is blocked.";
    autoDaState = reason;
    addLog(reason);
  }

  if (!managerView.hidden) renderManager(currentView);
}

async function runMtkCrasher() {
  const button = document.querySelector("#crash-to-brom-button");
  if (button) button.disabled = true;
  const initial = autoDaResult?.preloader;
  if (!initial) {
    showToast("Preloader is not initialized.");
    return;
  }

  autoDaState = "Starting MTKClient crash sequence…";
  addLog(autoDaState);
  renderManager("tools");

  try {
    const crasher = new MtkCrasher(initial, {
      onProgress: message => {
        autoDaState = message;
        addLog(message);
        if (!managerView.hidden) renderManager("tools");
      }
    });

    const result = await crasher.run(async ({ mode }) => {
      autoDaState = "Waiting for BROM USB device after crash mode " + mode + "…";
      addLog(autoDaState);
      const device = await waitForMtkReconnect({
        previousDevice: activeDevice,
        productIds: [0x0003, 0xf200, 0xd1e9, 0xd1e2, 0xd1ec, 0xd1dd],
        timeoutMs: 9000
      });
      if (!device) {
        addLog("No authorized BROM re-enumeration was detected for crash mode " + mode + ".");
        return null;
      }

      activeDevice = device;
      activeInfo = await openAndInspect(device);
      renderDevice(activeInfo);
      sidebarDeviceId.textContent = activeInfo.vendorId + " · " + activeInfo.productId;
      addLog("Reconnected as " + activeInfo.vendorId + " : " + activeInfo.productId + ".");
      const protocol = await runBromHandshake(device);
      const next = new MtkPreloader(protocol.transport, {
        onProgress: message => {
          autoDaState = message;
          addLog(message);
          if (!managerView.hidden) renderManager("tools");
        }
      });
      const initialized = await next.initialize();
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
      autoDaResult = { ...autoDaResult, chip, preloader: next, initialized };
      if (initialized.isBrom) {
        const selection = await findCompatibleDa(chip, message => {
          autoDaState = message;
          addLog(message);
        });
        autoDaResult.selection = selection;
      }
      autoDaResult.xflash = null;
      return next;
    });

    if (result.success) {
      autoDaResult.preloader = result.preloader;
      autoDaState = "BROM mode confirmed. Crash attempts: " + result.attempts.length + ".";
      addLog(autoDaState);
      showToast("BROM mode detected.");
    } else {
      autoDaState = "BROM was not confirmed. Attempted modes: " +
        result.attempts.map(item => item.mode).join(", ") + ".";
      addLog(autoDaState);
      showToast("BROM transition was not confirmed.");
    }
  } catch (error) {
    autoDaState = "MTK crasher failed: " + error.message;
    addLog(autoDaState);
    showToast(error.message);
  }
  if (!managerView.hidden) renderManager("tools");
}

async function reselectMtkDevice() {
  let selectionPromise;
  try {
    selectionPromise = requestMtkDevice();
    const device = await selectionPromise;
    if (autoDaResult?.preloader?.transport) {
      try { await autoDaResult.preloader.transport.close(); } catch {}
    }
    if (activeDevice && activeDevice !== device) {
      try { await closeDevice(activeDevice); } catch {}
    }
    activeDevice = device;
    activeInfo = await openAndInspect(device);
    renderDevice(activeInfo);
    disconnectButton.disabled = false;
    sidebarDeviceId.textContent = activeInfo.vendorId + " · " + activeInfo.productId;
    setState(activeInfo.mode + " · USB connected", "connected");
    addLog("User selected reconnected MediaTek device: " + activeInfo.vendorId + " : " + activeInfo.productId);
    showManager(activeInfo);
    await autoInitializeBrom(device);
    showToast("MediaTek device reconnected.");
  } catch (error) {
    addLog("Device reselection failed: " + error.message);
    showToast(error.message);
  }
}

async function runXflashDa() {
  const button = document.querySelector("#xflash-load-da-button");
  if (button) button.disabled = true;
  try {
    if (!autoDaResult?.preloader || !autoDaResult?.selection) {
      throw new Error("Preloader initialization and a compatible DA selection are required.");
    }
    let xflash = autoDaResult.xflash;
    if (xflash?.stage2Ready) {
      showToast("XFlash DA Stage 2 is already active.");
      return;
    }
    if (!xflash || xflash.transport !== autoDaResult.preloader.transport) {
      xflash = new MtkXFlash(autoDaResult.preloader.transport, {
        chip: autoDaResult.chip,
        onProgress: message => {
          autoDaState = message;
          addLog(message);
        }
      });
      autoDaResult.xflash = xflash;
    }

    let bundledEmi = null;
    try {
      bundledEmi = await findBundledEmiForChip(autoDaResult.chip, message => {
        autoDaState = message;
        addLog(message);
      });
    } catch (error) {
      addLog("HW Code lookup was not conclusive; Stage 2 will try online eMMC CID matching: " + error.message);
    }
    if (bundledEmi) {
      addLog("Using GitHub EMI candidate " + bundledEmi.name +
        " (v" + bundledEmi.version + "). Match basis: HW Code only; exact board/DRAM identity is not proven.");
    } else {
      addLog("No direct HW Code EMI match. Automatic eMMC CID lookup will run during Stage 2.");
    }

    if (!xflash.stage1Ready) {
      autoDaState = "Transferring DA Stage 1…";
      addLog(autoDaState);
      await xflash.uploadStage1(autoDaResult.preloader, autoDaResult.selection);
    }

    autoDaState = "Initializing DA Stage 2…";
    addLog(autoDaState);
    const result = await xflash.bootStage2({
      emiData: bundledEmi?.data || null,
      resolveEmi: ({ cid }) => findBundledEmiByCid(cid, message => {
        autoDaState = message;
        addLog(message);
      })
    });
    autoDaResult.xflash = xflash;
    autoDaState = "DA Stage 2 ready. Storage: " + result.storage.flashType.toUpperCase() +
      ", capacity " + (result.storage.flashSize / 1073741824).toFixed(2) + " GiB.";
    addLog(autoDaState);
    showToast("XFlash DA Stage 2 is ready.");
  } catch (error) {
    autoDaState = "XFlash initialization: " + error.message;
    addLog(autoDaState);
    showToast(error.message);
  }
  if (!managerView.hidden) renderManager("tools");
}

function getXflashSession() {
  const xflash = autoDaResult?.xflash;
  if (!xflash?.stage2Ready) throw new Error("XFlash DA Stage 2 is not ready.");
  return xflash;
}

function getXflashPartitionAndAddress() {
  let partition = document.querySelector("#xflash-partition")?.value || "user";
  let address = Number(document.querySelector("#xflash-address")?.value ?? 0);
  let gptSize = null;
  let gptName = null;
  const gptSelect = document.querySelector("#xflash-gpt-partition");
  const selected = gptSelect?.selectedOptions?.[0];
  if (selected && selected.value !== "raw") {
    partition = "user";
    address = Number(selected.dataset.start);
    gptSize = Number(selected.dataset.size);
    gptName = selected.textContent;
  }
  if (!Number.isSafeInteger(address) || address < 0) {
    throw new Error("Enter a valid non-negative byte address.");
  }
  if (gptSize !== null && (!Number.isSafeInteger(gptSize) || gptSize <= 0)) {
    throw new Error("The selected GPT partition has an invalid size.");
  }
  return { partition, address, gptSize, gptName };
}

async function runXflashRead() {
  const button = document.querySelector("#xflash-read-button");
  if (button) button.disabled = true;
  try {
    const xflash = getXflashSession();
    const { partition, address, gptSize, gptName } = getXflashPartitionAndAddress();
    const length = Number(document.querySelector("#xflash-read-length")?.value);
    if (!Number.isSafeInteger(length) || length <= 0) throw new Error("Enter a valid read length.");
    if (gptSize !== null && length > gptSize) throw new Error("Read length exceeds GPT partition " + gptName + ".");
    addLog("Reading " + length + " bytes from " + partition + " at 0x" + address.toString(16) + ".");
    const data = await xflash.readFlash({ partition, address, length });
    const blob = new Blob([data], { type: "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "mtk-" + partition + "-0x" + address.toString(16) + ".bin";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    addLog("Read completed: " + data.byteLength + " bytes.");
    showToast("Flash read completed.");
  } catch (error) {
    addLog("Read failed: " + error.message);
    showToast(error.message);
  }
  if (!managerView.hidden) renderManager("read");
}

async function runXflashWrite() {
  const button = document.querySelector("#xflash-write-button");
  if (button) button.disabled = true;
  try {
    const xflash = getXflashSession();
    const { partition, address, gptSize, gptName } = getXflashPartitionAndAddress();
    const confirmed = document.querySelector("#xflash-write-confirm")?.checked === true;
    const file = document.querySelector("#xflash-write-file")?.files?.[0];
    if (!file) throw new Error("Choose an image file first.");
    if (!confirmed) throw new Error("Confirm that the selected image and storage area are correct.");
    const data = new Uint8Array(await file.arrayBuffer());
    if (gptSize !== null && data.byteLength > gptSize) throw new Error("Image is larger than GPT partition " + gptName + ".");
    addLog("Writing " + data.byteLength + " bytes from " + file.name + " to " + (gptName || partition) + ".");
    const result = await xflash.writeFlash({ partition, address, data, confirmed: true });
    addLog("Write completed: " + result.bytesWritten + " bytes.");
    showToast("Flash write completed.");
  } catch (error) {
    addLog("Write failed: " + error.message);
    showToast(error.message);
  }
  if (!managerView.hidden) renderManager("write");
}

async function runXflashErase() {
  const button = document.querySelector("#xflash-erase-button");
  if (button) button.disabled = true;
  try {
    const xflash = getXflashSession();
    const { partition, address, gptSize, gptName } = getXflashPartitionAndAddress();
    const length = Number(document.querySelector("#xflash-erase-length")?.value);
    const confirmed = document.querySelector("#xflash-erase-confirm")?.checked === true;
    if (!confirmed) throw new Error("Confirm that you understand the selected range will be erased.");
    if (gptSize !== null && length > gptSize) throw new Error("Erase length exceeds GPT partition " + gptName + ".");
    addLog("Erasing " + length + " bytes from " + (gptName || partition) + " at 0x" + address.toString(16) + ".");
    const result = await xflash.eraseFlash({ partition, address, length, confirmed: true });
    addLog("Erase completed: " + result.bytesErased + " bytes.");
    showToast("Flash erase completed.");
  } catch (error) {
    addLog("Erase failed: " + error.message);
    showToast(error.message);
  }
  if (!managerView.hidden) renderManager("erase");
}

async function runMtkAuthorization() {
  const button = document.querySelector("#mtk-auth-button");
  if (button) button.disabled = true;
  try {
    const preloader = autoDaResult?.preloader;
    if (!preloader?.initialized || !preloader.info?.security) {
      throw new Error("Preloader is not initialized.");
    }
    const authFile = document.querySelector("#mtk-auth-file")?.files?.[0];
    const certFile = document.querySelector("#mtk-cert-file")?.files?.[0];

    if (preloader.info.security.daa && !preloader.info.security.daaAuthenticated) {
      if (!authFile) throw new Error("Choose the authorized DA authentication file.");
      const authMaterial = await readAuthorizedFile(authFile, "DA AUTH");
      await preloader.sendAuth(authMaterial.data);
      addLog("DA AUTH file SHA-256: " + formatFingerprint(authMaterial.sha256));
      preloader.info.security.daaAuthenticated = true;
      addLog("Authorized DA authentication data accepted.");
    }
    if (preloader.info.security.certificateRequired && !preloader.info.security.certificateAccepted) {
      if (!certFile) throw new Error("Choose the matching root certificate file.");
      const certMaterial = await readAuthorizedFile(certFile, "root certificate");
      await preloader.sendRootCert(certMaterial.data);
      addLog("Root certificate SHA-256: " + formatFingerprint(certMaterial.sha256));
      preloader.info.security.certificateAccepted = true;
      addLog("Root certificate accepted.");
    }
    autoDaResult.chip.security = preloader.info.security;
    autoDaState = "Supplied authorization material was accepted by the boot ROM.";
    addLog(autoDaState);
    showToast("Authorization accepted.");
  } catch (error) {
    addLog("Authorization failed: " + error.message);
    showToast(error.message);
  }
  if (!managerView.hidden) renderManager("tools");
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
  autoDaResult = null;
  autoDaState = "Waiting for BROM connection.";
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
    if (autoDaResult?.preloader?.transport) {
      try { await autoDaResult.preloader.transport.close(); } catch {}
    }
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


managerPanel.addEventListener("click", event => {
  const button = event.target?.closest?.("button");
  if (!button) return;
  if (button.id === "crash-to-brom-button") runMtkCrasher();
  else if (button.id === "reselect-mtk-device-button") reselectMtkDevice();
  else if (button.id === "mtk-auth-button") runMtkAuthorization();
  else if (button.id === "xflash-load-da-button") runXflashDa();
  else if (button.id === "xflash-read-button") runXflashRead();
  else if (button.id === "xflash-write-button") runXflashWrite();
  else if (button.id === "xflash-erase-button") runXflashErase();
});

managerPanel.addEventListener("change", event => {
  if (event.target?.id !== "xflash-gpt-partition") return;
  const option = event.target.selectedOptions?.[0];
  if (!option || option.value === "raw") return;
  const address = Number(option.dataset.start);
  const size = Number(option.dataset.size);
  const addressInput = document.querySelector("#xflash-address");
  const readLength = document.querySelector("#xflash-read-length");
  const eraseLength = document.querySelector("#xflash-erase-length");
  const partition = document.querySelector("#xflash-partition");
  if (partition) partition.value = "user";
  if (addressInput) addressInput.value = String(address);
  if (readLength) readLength.value = String(Math.min(size, 1048576));
  if (eraseLength) eraseLength.value = String(Math.min(size, 1048576));
});

disconnectButton.addEventListener("click", disconnect);
sidebarDisconnect.addEventListener("click", disconnect);

document.querySelectorAll(".nav-button").forEach(button => {
  button.addEventListener("click", () => renderManager(button.dataset.view));
});

