import { MtkPreloader } from "./mtk/preloader.js";
import { parseDaFile, formatHex } from "./da/da-parser.js";
import { decodeMtkError } from "./mtk/error-codes.js";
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
const sidebarDisconnect = document.querySelector("#sidebar-disconnect");
const previewButton = document.querySelector("#preview-button");
const exitPreviewButton = document.querySelector("#exit-preview-button");
const browserSupport = document.querySelector("#browser-support");
const deviceState = document.querySelector("#device-state");
const deviceSummary = document.querySelector("#device-summary");
const toast = document.querySelector("#toast");
const managerPanel = document.querySelector("#manager-panel");
const viewTitle = document.querySelector("#view-title");
const sidebarDeviceId = document.querySelector("#sidebar-device-id");
const managerStatus = document.querySelector("#manager-status");

let previewMode = false;
let activeDevice = null;
let activeInfo = null;
let activeSession = null;
let currentView = "overview";
let toastTimer = null;
let logLines = [];
let handshakeState = "Waiting for BROM connection.";
let selectedDaFile = null;
let daAnalysis = null;
let daAnalysisError = null;
let decodedError = null;
let decodedErrorInput = "";
let payloadLookup = null;

const NAV_VIEWS = Object.freeze({
  overview: "Overview",
  security: "Security",
  da: "DA Analyzer",
  errors: "Error Decoder",
  lock: "Lock / Unlock",
  logs: "Logs"
});

const SECURITY_FLAGS = [
  ["SBC", "sbc", "Secure Boot Check"],
  ["SLA", "sla", "Serial Link Authentication"],
  ["DAA", "daa", "Download Agent Authentication"],
  ["Root certificate", "cert", "Root certificate requirement"],
  ["Memory read", "memread", "Memory read authorization"],
  ["Memory write", "memwrite", "Memory write authorization"],
  ["SWJTAG", "swjtag", "JTAG security flag"],
  ["EPP", "epp", "External protection flag"],
  ["CMD C8", "cmdC8", "Command C8 security flag"]
];

function showToast(message) {
  toast.textContent = message;
  toast.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("visible"), 3200);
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
  if (logLines.length > 300) logLines = logLines.slice(-300);
}

function bytesLabel(value) {
  const size = Number(value);
  if (!Number.isFinite(size) || size < 0) return "Unknown";
  if (size < 1024) return size + " B";
  if (size < 1048576) return (size / 1024).toFixed(1) + " KiB";
  return (size / 1048576).toFixed(2) + " MiB";
}

function chipInfo() {
  return activeSession?.initialized?.chip || null;
}

async function checkPayloadFile(chip) {
  const filename = chip?.loader;
  if (!filename || !/^[a-zA-Z0-9._-]+$/.test(filename)) {
    return { hwCode: chip?.hwCode, status: "unregistered", filename: null };
  }

  const url = "https://raw.githubusercontent.com/FeaturedPr0ject/MTKWeb/webusb/Loader/payload/" +
    encodeURIComponent(filename);
  try {
    const response = await fetch(url, { method: "HEAD", cache: "no-store" });
    return {
      hwCode: chip.hwCode,
      filename,
      url,
      status: response.ok ? "found" : response.status === 404 ? "missing" : "unverified",
      httpStatus: response.status
    };
  } catch (error) {
    return { hwCode: chip.hwCode, filename, url, status: "unverified", error: error.message };
  }
}

function targetConfig() {
  return activeSession?.initialized?.targetConfig || null;
}

function statusValue(flag) {
  const config = targetConfig();
  if (!config || config.available !== true) return { label: "Unknown", kind: "unknown" };
  return config[flag]
    ? { label: "Enabled", kind: "enabled" }
    : { label: "Disabled", kind: "disabled" };
}

function flagBadge(flag) {
  const value = statusValue(flag);
  return '<span class="flag flag-' + value.kind + '">' + value.label + "</span>";
}

function infoPair(label, value) {
  return '<div class="info-pair"><span>' + escapeHTML(label) +
    "</span><strong>" + escapeHTML(value ?? "Unavailable") + "</strong></div>";
}

function renderDevice(info) {
  deviceSummary.className = "device-details";
  deviceSummary.innerHTML = "";
  const rows = [
    ["USB device", info.productName || "MediaTek device"],
    ["Manufacturer", info.manufacturerName || "Unknown"],
    ["USB ID", String(info.vendorId) + " : " + String(info.productId)],
    ["Detected mode", info.mode || "Unknown"]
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

function connectionFlowMarkup() {
  const initialized = activeSession?.initialized;
  const targetConfig = initialized?.targetConfig;
  const chip = initialized?.chip;
  const payloadFilename = chip?.loader || null;
  const payloadPath = payloadFilename ? "Loader/payload/" + payloadFilename : null;
  const payloadCheck = payloadLookup?.hwCode === chip?.hwCode ? payloadLookup : null;
  const payloadDetail = !payloadPath
    ? "No chip-specific filename is registered for this HW Code."
    : payloadCheck?.status === "found"
      ? payloadPath + " · file exists in the webusb branch (HEAD check only)."
      : payloadCheck?.status === "missing"
        ? payloadPath + " · file was not found in the webusb branch."
        : payloadCheck?.status === "unverified"
          ? payloadPath + " · filename matched; file existence could not be verified."
          : payloadPath + " · matched by chip database; checking file existence.";
  const securityKnown = targetConfig?.available === true;
  const requiredFlags = securityKnown
    ? [
        targetConfig.sbc && "SBC",
        targetConfig.sla && "SLA",
        targetConfig.daa && "DAA",
        targetConfig.cert && "root certificate",
        targetConfig.memread && "memory-read authorization",
        targetConfig.memwrite && "memory-write authorization"
      ].filter(Boolean)
    : [];
  const authorizationRequired = requiredFlags.length > 0;
  const securityBlocked = !securityKnown || authorizationRequired;
  const payloadState = !securityKnown
    ? "Blocked · security configuration unknown"
    : authorizationRequired
      ? "Blocked · authorization required (" + requiredFlags.join(" / ") + ")"
      : "Not run · no verified authorized payload configured";
  const nextState = securityBlocked
    ? "Stopped at security gate"
    : "Waiting · no payload was executed";
  const stateRow = (label, detail, complete = false) => `
    <div class="security-row">
      <div><strong>${escapeHTML(label)}</strong><small>${escapeHTML(detail)}</small></div>
      <span class="flag flag-${complete ? "enabled" : "unknown"}">${complete ? "Completed" : "Not run"}</span>
    </div>`;

  return `
    <article class="info-card section-gap">
      <div class="card-heading">
        <div><h2>Connection pipeline</h2><p>Automatic status after USB connection</p></div>
        <span class="flag flag-${securityBlocked ? "unknown" : "enabled"}">${securityBlocked ? "Authorization gate" : "Inspection only"}</span>
      </div>
      <div class="security-list">
        ${stateRow("USB connection", activeDevice ? "Device opened and USB descriptors read." : "No device selected.", Boolean(activeDevice))}
        ${stateRow("BROM handshake", activeSession?.protocol ? "MediaTek sync completed on the selected USB interface." : "Handshake not completed.", Boolean(activeSession?.protocol))}
        ${stateRow("Chip and security query", initialized ? "Chip profile and GET_TARGET_CONFIG were queried read-only." : "Waiting for read-only identification.", Boolean(initialized))}
        ${stateRow("BROM payload candidate", payloadDetail + (chip ? " HW Code " + formatHex(chip.hwCode, 4) + "." : ""))}
        ${stateRow("BROM payload execution", payloadState)}
        ${stateRow("Preloader stage", nextState + " · no Preloader image has been loaded.")}
        ${stateRow("DA V5 · DA1 · DA2", nextState + " · no DA binary has been transferred or executed.")}
        ${stateRow("XFlash", "Not started · requires an authorized DA session.")}
      </div>
      <p class="notice notice-warning">This build performs USB/BROM identification only. It does not execute exploit payloads or bypass SBC, SLA, DAA, or certificate checks.</p>
    </article>`;
}

function overviewMarkup() {
  const chip = chipInfo();
  const protocol = activeSession?.protocol;
  const initialized = activeSession?.initialized;
  const capabilities = chip?.preloaderCapabilities;
  const rows = [
    ["Chip profile", chip?.name || "Not identified"],
    ["Chip database", chip ? chip.supported ? "Known profile" : "Unknown profile" : "Unavailable"],
    ["HW Code", chip ? formatHex(chip.hwCode, 4) : "Unavailable"],
    ["DA Code", chip ? formatHex(chip.dacode ?? chip.hwCode, 4) : "Unavailable"],
    ["HW SubCode", chip ? formatHex(chip.hwSubCode, 4) : "Unavailable"],
    ["HW Version", chip ? formatHex(chip.reportedHwVersion ?? chip.hwVersion, 4) : "Unavailable"],
    ["SW Version", chip ? formatHex(chip.swVersion, 4) : "Unavailable"],
    ["HW/SW version query", chip ? chip.hwSwVersionReadOk === false ? "Failed" : "Completed" : "Unavailable"],
    ["DA mode profile", chip?.effectiveDaMode || chip?.damode || "Unknown"],
    ["DA RAM payload address", chip?.daPayloadAddress != null ? formatHex(chip.daPayloadAddress) : "Unknown"],
    ["BROM RAM payload address", chip?.bromPayloadAddress != null ? formatHex(chip.bromPayloadAddress) : "Unknown"],
    ["Watchdog register profile", chip?.watchdog != null ? formatHex(chip.watchdog) : "Unknown"],
    ["Bootloader version", initialized?.bootloaderVersion != null ? formatHex(initialized.bootloaderVersion, 2) : "Unavailable"],
    ["BROM version", initialized?.bromVersion != null ? formatHex(initialized.bromVersion, 2) : "Unavailable"],
    ["Preloader XFlash capability", capabilities?.xflashSupport === true ? "Supported" : capabilities?.error ? "Unknown" : "Not advertised"]
  ];
  const deviceRows = [
    ["Product", activeInfo?.productName || "Unknown"],
    ["Manufacturer", activeInfo?.manufacturerName || "Unknown"],
    ["USB Vendor ID", activeInfo ? formatHex(activeInfo.vendorId, 4) : "Unknown"],
    ["USB Product ID", activeInfo ? formatHex(activeInfo.productId, 4) : "Unknown"],
    ["USB mode", activeInfo?.mode || "Unknown"],
    ["BROM handshake", handshakeState],
    ["USB interface", protocol?.interfaceNumber ?? "Unavailable"],
    ["Bulk IN endpoint", protocol?.endpointIn ?? "Unavailable"],
    ["Bulk OUT endpoint", protocol?.endpointOut ?? "Unavailable"]
  ];

  return `
    <div class="panel-grid">
      <article class="info-card">
        <h2>Chip information</h2>
        ${rows.map(([label, value]) => infoPair(label, value)).join("")}
      </article>
      <article class="info-card">
        <h2>USB session</h2>
        ${deviceRows.map(([label, value]) => infoPair(label, value)).join("")}
      </article>
    </div>
    ${connectionFlowMarkup()}
    <article class="info-card section-gap">
      <div class="card-heading">
        <div><h2>Session mode</h2><p>Read-only identification and metadata inspection</p></div>
        <span class="flag flag-enabled">No flash commands</span>
      </div>
      <p class="muted-copy">${initialized
        ? "Read-only MTK protocol queries completed. No BROM payload, Preloader image, or DA was transferred or executed."
        : "Connect a MediaTek device in BROM or supported Preloader mode to read chip and security information."}</p>
    </article>`;
}

function securityMarkup() {
  const config = targetConfig();
  const known = config?.available === true;
  const raw = known ? formatHex(config.raw, 8) : "Unknown";
  const rows = SECURITY_FLAGS.map(([label, key, description]) => `
    <div class="security-row">
      <div><strong>${escapeHTML(label)}</strong><small>${escapeHTML(description)}</small></div>
      ${flagBadge(key)}
    </div>`).join("");

  return `
    <article class="info-card">
      <div class="card-heading">
        <div><h2>Target security configuration</h2><p>Read from GET_TARGET_CONFIG (0xD8)</p></div>
        <span class="flag flag-${known ? "enabled" : "unknown"}">${known ? "Read successfully" : "Unknown"}</span>
      </div>
      ${infoPair("Raw flags", raw)}
      ${infoPair("Response status", known ? formatHex(config.status, 4) : "Unavailable")}
      ${infoPair("Query error", known ? "None" : (config?.error || "No response"))}
    </article>
    <article class="info-card section-gap">
      <h2>Security flags</h2>
      <div class="security-list">${rows}</div>
    </article>
    <p class="notice notice-warning">Unknown means the query did not complete. It does not mean protection is disabled. MTKWeb will not try to bypass or modify these protections.</p>`;
}

function entryCompatibility(entry, chip) {
  if (!chip) return "Connect a device to compare metadata.";
  const daCode = Number.isInteger(chip.dacode) ? chip.dacode : chip.hwCode;
  const hwVersion = Number(chip.reportedHwVersion ?? chip.hwVersion ?? 0);
  const swVersion = Number(chip.swVersion ?? 0);
  const subCode = Number(chip.hwSubCode ?? 0);

  if (entry.hwCode !== daCode) return "DA Code mismatch";
  if (entry.hwSubCode !== subCode && entry.hwSubCode !== 0 && subCode !== 0) return "HW SubCode mismatch";
  if (hwVersion !== 0 && entry.hwVersion > hwVersion) return "HW Version is newer than the device report";
  if (swVersion !== 0 && entry.swVersion > swVersion) return "SW Version is newer than the device report";
  return "Metadata match only";
}

function regionsMarkup(entry) {
  if (!entry.regions?.length) return '<p class="muted-copy">No regions were declared.</p>';
  return `
    <div class="table-wrap">
      <table class="data-table">
        <thead><tr><th>#</th><th>Role</th><th>File offset</th><th>Length</th><th>Load address</th><th>Start offset</th><th>Signature</th></tr></thead>
        <tbody>
          ${entry.regions.map((region, index) => {
            const role = index === 1 ? "DA1 · Stage 1" : index === 2 ? "DA2 · Stage 2" : "Region";
            return `
              <tr>
                <td>${index}</td>
                <td>${role}</td>
                <td>${formatHex(region.bufferOffset)}</td>
                <td>${formatHex(region.length)}</td>
                <td>${formatHex(region.startAddress)}</td>
                <td>${formatHex(region.startOffset)}</td>
                <td>${formatHex(region.signatureLength)}</td>
              </tr>`;
          }).join("")}
        </tbody>
      </table>
    </div>`;
}

function daResultsMarkup() {
  if (daAnalysisError) return '<div class="notice notice-error">' + escapeHTML(daAnalysisError) + "</div>";
  if (!daAnalysis) return '<div class="empty-panel">Choose a local DA file to inspect its header and region table. The file is parsed in your browser and is not sent to the device.</div>';

  const chip = chipInfo();
  const entryRows = daAnalysis.entries.map(entry => {
    const compatibility = entryCompatibility(entry, chip);
    return `
      <tr>
        <td>${entry.index}</td>
        <td>${formatHex(entry.hwCode, 4)}</td>
        <td>${formatHex(entry.hwSubCode, 4)}</td>
        <td>${formatHex(entry.hwVersion, 4)}</td>
        <td>${formatHex(entry.swVersion, 4)}</td>
        <td>${entry.regionCount}</td>
        <td>${escapeHTML(compatibility)}</td>
      </tr>
      <tr class="details-row"><td colspan="7"><details>
        <summary>View Entry ${entry.index} regions</summary>
        ${regionsMarkup(entry)}
      </details></td></tr>`;
  }).join("");

  return `
    <article class="info-card section-gap">
      <h2>File metadata</h2>
      ${infoPair("File", daAnalysis.name)}
      ${infoPair("File size", bytesLabel(daAnalysis.size))}
      ${infoPair("Header format", daAnalysis.format)}
      ${infoPair("DA version marker", daAnalysis.version)}
      ${infoPair("Entry count", daAnalysis.entryCount)}
      ${infoPair("Entry stride", formatHex(daAnalysis.stride))}
      ${infoPair("Table bytes supplied", bytesLabel(daAnalysis.suppliedBytes))}
    </article>
    <article class="info-card section-gap">
      <h2>DA entries</h2>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>#</th><th>HW Code</th><th>SubCode</th><th>HW Ver</th><th>SW Ver</th><th>Regions</th><th>Device comparison</th></tr></thead>
          <tbody>${entryRows}</tbody>
        </table>
      </div>
      <p class="muted-copy">A metadata match is not proof that a DA is authorized, compatible at runtime, or safe to execute. No DA was transferred or run.</p>
    </article>`;
}

function daAnalyzerMarkup() {
  const selectedName = selectedDaFile ? selectedDaFile.name : "No file selected";
  return `
    <article class="info-card">
      <h2>Local Download Agent analyzer</h2>
      <p class="muted-copy">Select a DA V5/V6 or legacy loader file. Only its structure and metadata are parsed locally.</p>
      <div class="file-row">
        <label class="file-label" for="da-file-input">Choose DA file</label>
        <input id="da-file-input" type="file" accept=".bin,.da,.img,application/octet-stream">
      </div>
      <div class="selected-file">${escapeHTML(selectedName)}</div>
      <div class="action-row">
        <button id="analyze-da-button" class="button button-primary" type="button" ${selectedDaFile ? "" : "disabled"}>Analyze DA</button>
        <button id="clear-da-button" class="button button-secondary" type="button" ${selectedDaFile || daAnalysis ? "" : "disabled"}>Clear</button>
      </div>
    </article>
    ${daResultsMarkup()}`;
}

function errorDecoderMarkup() {
  return `
    <article class="info-card">
      <h2>MTK status decoder</h2>
      <p class="muted-copy">Decode BROM, DA, XFlash and legacy DA status values using the MTKClient error tables.</p>
      <div class="decoder-row">
        <input id="error-code-input" class="text-input" value="${escapeHTML(decodedErrorInput || "0xC0020004")}" spellcheck="false" autocomplete="off" aria-label="Status code">
        <button id="decode-error-button" class="button button-primary" type="button">Decode</button>
      </div>
      ${decodedError ? `
        <div class="decode-result">
          <span class="flag flag-${decodedError.known ? "enabled" : "unknown"}">${escapeHTML(decodedError.category)}</span>
          <strong>${escapeHTML(decodedError.hex)}</strong>
          <p>${escapeHTML(decodedError.label)}</p>
        </div>` : '<div class="empty-panel">Enter a hexadecimal or decimal status code.</div>'}
    </article>`;
}

function lockUnlockMarkup() {
  const config = targetConfig();
  const secureState = config?.available === true
    ? "Security flags were read; seccfg lock state was not queried."
    : "Security and lock state are unknown.";
  return `
    <article class="info-card">
      <div class="card-heading">
        <div><h2>Lock / Unlock</h2><p>Device state controls</p></div>
        <span class="flag flag-unknown">Not executed</span>
      </div>
      ${infoPair("Lock state", "Not queried")}
      ${infoPair("Security report", secureState)}
      <p class="muted-copy">This screen is retained as requested. The current WebUSB build does not send lock-state or unlock commands. Use the manufacturer's supported bootloader procedure and authorization for state changes.</p>
    </article>
    <div class="lock-grid section-gap">
      <article class="info-card lock-card">
        <h2>Lock device</h2>
        <p>Locking can erase user data or affect boot state on some devices. This action is not implemented.</p>
        <button class="button button-secondary lock-action" type="button" data-lock-action="lock">Lock</button>
      </article>
      <article class="info-card lock-card">
        <h2>Unlock device</h2>
        <p>Unlocking can wipe data and requires a supported, authorized device procedure. This action is not implemented.</p>
        <button class="button button-secondary lock-action" type="button" data-lock-action="unlock">Unlock</button>
      </article>
    </div>
    <p class="notice notice-warning">The buttons above are interface-only. Clicking them will not send a command, write seccfg, erase data, or bypass SLA / DAA / SBC.</p>`;
}

function logsMarkup() {
  const descriptors = activeInfo?.configurations
    ? JSON.stringify(activeInfo.configurations, null, 2)
    : "No USB descriptor information.";
  return `
    <article class="info-card">
      <div class="card-heading"><div><h2>Session log</h2><p>Recent connection and analysis events</p></div>
        <button id="clear-logs-button" class="button button-secondary button-small" type="button">Clear log</button>
      </div>
      <pre class="log-output">${escapeHTML(logLines.join("\n") || "No log entries.")}</pre>
    </article>
    <article class="info-card section-gap">
      <h2>USB descriptors</h2>
      <pre class="log-output">${escapeHTML(descriptors)}</pre>
    </article>`;
}

function renderManager(view = "overview") {
  if (!activeInfo && !previewMode) return;
  currentView = NAV_VIEWS[view] ? view : "overview";
  viewTitle.textContent = NAV_VIEWS[currentView];
  managerStatus.textContent = handshakeState;
  const views = {
    overview: overviewMarkup,
    security: securityMarkup,
    da: daAnalyzerMarkup,
    errors: errorDecoderMarkup,
    lock: lockUnlockMarkup,
    logs: logsMarkup
  };
  managerPanel.innerHTML = views[currentView]();
  syncPreviewControls();

  document.querySelectorAll(".nav-button").forEach(button => {
    const active = button.dataset.view === currentView;
    button.classList.toggle("active", active);
    button.setAttribute("aria-current", active ? "page" : "false");
  });
}

async function initializeReadOnly(device) {
  activeSession = null;
  handshakeState = "Starting MediaTek BROM handshake…";
  addLog(handshakeState);
  renderManager("overview");

  let protocol = null;
  let preloader = null;
  try {
    protocol = await runBromHandshake(device);
    activeSession = { protocol, preloader: null, initialized: null };
    addLog(
      "BROM handshake successful on interface " + protocol.interfaceNumber +
      " · Bulk IN " + formatHex(protocol.endpointIn, 2) +
      " · Bulk OUT " + formatHex(protocol.endpointOut, 2) + "."
    );
    preloader = new MtkPreloader(protocol.transport, {
      readOnly: true,
      skipWatchdog: true,
      readMeid: false,
      readSocId: false,
      initializeIot: false,
      onProgress: message => {
        const displayMessage = message === "Preloader initialization completed."
          ? "Read-only MTK protocol queries completed (no Preloader image loaded)."
          : message;
        handshakeState = displayMessage;
        addLog(displayMessage);
        if (!managerView.hidden) renderManager(currentView);
      }
    });
    if (activeSession?.protocol === protocol) activeSession.preloader = preloader;

    const initialized = await preloader.initialize({
      skipWatchdog: true,
      readMeid: false,
      readSocId: false,
      initializeIot: false
    });
    activeSession = { protocol, preloader, initialized };
    const chip = initialized.chip;
    const targetConfig = initialized.targetConfig;
    const requiredFlags = targetConfig.available
      ? [
          targetConfig.sbc && "SBC",
          targetConfig.sla && "SLA",
          targetConfig.daa && "DAA",
          targetConfig.cert && "root certificate",
          targetConfig.memread && "memory-read authorization",
          targetConfig.memwrite && "memory-write authorization"
        ].filter(Boolean)
      : [];
    handshakeState = targetConfig.available
      ? requiredFlags.length
        ? "Security gate: valid vendor authorization required."
        : "Read-only MTK identification completed; payload and DA not started."
      : "Security gate: target security configuration is unknown.";
    addLog("Chip identified: " + (chip.name || "Unknown") + " · HW " + formatHex(chip.hwCode, 4));
    addLog("GET_TARGET_CONFIG: " + (targetConfig.available
      ? formatHex(targetConfig.raw, 8)
      : "unavailable"));
    const payloadFilename = chip.loader || null;
    addLog(payloadFilename
      ? "Chip database filename match: Loader/payload/" + payloadFilename + " (HW Code " + formatHex(chip.hwCode, 4) + ")."
      : "No chip-specific payload filename is registered for HW Code " + formatHex(chip.hwCode, 4) + ".");
    payloadLookup = await checkPayloadFile(chip);
    if (activeDevice !== device || !device.opened) {
      throw new Error("USB device disconnected during initialization.");
    }
    addLog(payloadLookup.status === "found"
      ? "Payload candidate file exists in repository (HTTP HEAD): " + payloadLookup.filename + "."
      : payloadLookup.status === "missing"
        ? "Payload candidate file not found in repository: " + payloadLookup.filename + "."
        : payloadLookup.status === "unverified"
          ? "Payload candidate file existence could not be verified: " + (payloadLookup.error || "HTTP " + payloadLookup.httpStatus) + "."
          : "No payload filename candidate is registered.");
    addLog("Payload lookup only: no binary contents were downloaded, transferred, or executed.");
    addLog("Preloader image and DA V5 were not transferred or executed.");
    if (!targetConfig.available) {
      addLog("DA stage stopped: target security configuration could not be verified.");
    } else if (requiredFlags.length) {
      addLog("DA stage stopped: authorization required for " + requiredFlags.join(" / ") + ".");
    } else {
      addLog("DA stage not started: an approved DA and authorized execution path are not configured.");
    }
    if (!managerView.hidden) renderManager(currentView);
    return true;
  } catch (error) {
    const status = describeSessionError(error);
    handshakeState = status.label + ": " + error.message;
    addLog(handshakeState);
    await teardownSession(error, device);
    handshakeState = status.label + ": " + error.message;
    setState(status.label, "error");
    return false;
  }
}

async function analyzeSelectedDa() {
  if (!selectedDaFile) {
    showToast("Choose a DA file first.");
    return;
  }
  if (!Number.isSafeInteger(selectedDaFile.size) ||
      selectedDaFile.size < 0x70 ||
      selectedDaFile.size > 128 * 1024 * 1024) {
    daAnalysisError = "DA file size must be between 112 bytes and 128 MiB.";
    renderManager("da");
    showToast(daAnalysisError);
    return;
  }
  const button = document.querySelector("#analyze-da-button");
  if (button) button.disabled = true;
  daAnalysis = null;
  daAnalysisError = null;
  try {
    const buffer = await selectedDaFile.arrayBuffer();
    daAnalysis = parseDaFile(buffer, selectedDaFile.name, selectedDaFile.size);
    addLog("DA metadata parsed locally: " + selectedDaFile.name +
      " · " + daAnalysis.entryCount + " entries · " + daAnalysis.version + ".");
    showToast("DA analysis completed. No device command was sent.");
  } catch (error) {
    daAnalysisError = error.message;
    addLog("DA analysis failed: " + error.message);
    showToast(error.message);
  }
  renderManager("da");
}

function decodeErrorFromInput() {
  const input = document.querySelector("#error-code-input");
  decodedErrorInput = input?.value?.trim() || "";
  try {
    decodedError = decodeMtkError(decodedErrorInput);
    addLog("Decoded status " + decodedError.hex + ": " + decodedError.label);
  } catch (error) {
    decodedError = {
      hex: "Invalid input",
      category: "Input error",
      label: error.message,
      known: false
    };
  }
  renderManager("errors");
}

function showLockGuard(action) {
  const label = action === "unlock" ? "Unlock" : "Lock";
  addLog(label + " selected in the interface. No device command was sent.");
  showToast(label + " is interface-only in this build. No command was sent.");
}

function syncPreviewControls() {
  managerPanel.querySelectorAll("button, input, select, textarea").forEach(control => {
    control.disabled = previewMode;
  });
  document.querySelectorAll(".nav-button").forEach(button => {
    button.disabled = false;
    button.removeAttribute("disabled");
  });
  exitPreviewButton.disabled = false;
}

function showManager(info) {
  previewMode = false;
  sidebarDisconnect.hidden = false;
  exitPreviewButton.hidden = true;
  connectView.hidden = true;
  managerView.hidden = false;
  sidebarDeviceId.textContent = formatHex(info.vendorId, 4) + " · " + formatHex(info.productId, 4);
  renderManager("overview");
}

function showManagerPreview() {
  previewMode = true;
  connectView.hidden = true;
  managerView.hidden = false;
  sidebarDeviceId.textContent = "Preview · no USB";
  sidebarDisconnect.hidden = true;
  exitPreviewButton.hidden = false;
  managerStatus.textContent = "Preview mode · no device connected";
  renderManager("overview");
}

function describeSessionError(error) {
  const message = String(error?.message || error || "Unknown error");
  if (/timed out|timeout/i.test(message)) return { label: "USB timeout" };
  if (/disconnected|device was disconnected|session is closed/i.test(message)) {
    return { label: "USB disconnected" };
  }
  if (/security gate|authorization|SBC|SLA|DAA|certificate/i.test(message)) {
    return { label: "Security gate" };
  }
  return { label: "Initialization failed" };
}

async function teardownSession(reason, device = activeDevice) {
  const session = activeDevice === device ? activeSession : null;
  if (session?.protocol?.transport) {
    try {
      await session.protocol.transport.close();
    } catch (error) {
      addLog("USB transport cleanup warning: " + error.message);
    }
  }
  if (device?.opened) {
    try {
      await closeDevice(device);
    } catch (error) {
      addLog("USB device cleanup warning: " + error.message);
    }
  }
  if (activeDevice === device) {
    activeDevice = null;
    activeSession = null;
    payloadLookup = null;
    resetView();
  }
  if (reason?.message) addLog("Session teardown: " + reason.message);
}

function resetView() {
  previewMode = false;
  sidebarDisconnect.hidden = false;
  exitPreviewButton.hidden = true;
  activeDevice = null;
  activeInfo = null;
  activeSession = null;
  payloadLookup = null;
  selectedDaFile = null;
  daAnalysis = null;
  daAnalysisError = null;
  decodedError = null;
  decodedErrorInput = "";
  handshakeState = "Waiting for BROM connection.";
  connectView.hidden = false;
  managerView.hidden = true;
  connectButton.disabled = false;
  setState("Not connected", "idle");
  deviceSummary.textContent = "No device selected.";
  deviceSummary.className = "empty-state";
}

async function disconnect() {
  const device = activeDevice;
  await teardownSession(new Error("User requested USB disconnect."), device);
  addLog("USB device disconnected.");
  showToast("Device disconnected.");
}

if (isWebUsbSupported()) {
  browserSupport.textContent = "WebUSB available · Chrome / Edge · HTTPS or localhost";
  browserSupport.classList.add("support-ok");
} else {
  browserSupport.textContent = "WebUSB is not supported in this browser or context.";
  browserSupport.classList.add("support-error");
  connectButton.disabled = true;
}

previewButton.addEventListener("click", showManagerPreview);
exitPreviewButton.addEventListener("click", () => {
  if (!previewMode) return;
  addLog("Manager preview closed. No USB session was changed.");
  resetView();
  showToast("Preview closed.");
});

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
    sidebarDeviceId.textContent = formatHex(info.vendorId, 4) + " · " + formatHex(info.productId, 4);
    addLog("USB device opened: " + formatHex(info.vendorId, 4) + " : " + formatHex(info.productId, 4));
    addLog("Detected USB mode: " + info.mode);
    setState(info.mode + " · USB connected", "connected");
    showManager(info);

    if (device.vendorId === 0x0e8d) {
      const initialized = await initializeReadOnly(device);
      if (!initialized) {
        showToast("MTK initialization failed. Reconnect and try again.");
        return;
      }
    } else {
      handshakeState = "The selected USB device is not a MediaTek device.";
      addLog(handshakeState);
      renderManager("overview");
    }
    showToast("USB device connected.");
  } catch (error) {
    addLog("Connection failed: " + error.message);
    showToast(error.message);
    resetView();
    setState("Connection failed", "error");
  } finally {
    connectButton.disabled = Boolean(activeDevice);
  }
});

managerPanel.addEventListener("click", event => {
  const button = event.target?.closest?.("button");
  if (!button || previewMode) return;

  if (button.id === "analyze-da-button") analyzeSelectedDa();
  else if (button.id === "clear-da-button") {
    selectedDaFile = null;
    daAnalysis = null;
    daAnalysisError = null;
    renderManager("da");
  } else if (button.id === "decode-error-button") decodeErrorFromInput();
  else if (button.id === "clear-logs-button") {
    logLines = [];
    renderManager("logs");
  } else if (button.dataset.lockAction) showLockGuard(button.dataset.lockAction);
});

managerPanel.addEventListener("change", event => {
  if (previewMode || event.target?.id !== "da-file-input") return;
  selectedDaFile = event.target.files?.[0] || null;
  daAnalysis = null;
  daAnalysisError = null;
  renderManager("da");
});

managerPanel.addEventListener("keydown", event => {
  if (previewMode) return;
  if (event.target?.id === "error-code-input" && event.key === "Enter") {
    event.preventDefault();
    decodeErrorFromInput();
  }
});

sidebarDisconnect.addEventListener("click", disconnect);

if (navigator.usb) {
  navigator.usb.addEventListener("disconnect", event => {
    if (event.device !== activeDevice) return;
    const disconnectedDevice = activeDevice;
    addLog("Physical USB disconnect detected.");
    teardownSession(new Error("USB device disconnected."), disconnectedDevice)
      .finally(() => {
        handshakeState = "USB device disconnected.";
        setState("Device disconnected", "error");
        showToast("USB device disconnected.");
      });
  });
}

document.querySelectorAll(".nav-button").forEach(button => {
  button.addEventListener("click", () => {
    const view = button.dataset.view;
    if (!NAV_VIEWS[view]) return;
    renderManager(view);
  });
});
