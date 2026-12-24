import {
  closeDevice,
  isWebUsbSupported,
  openAndInspect,
  requestMtkDevice
} from "./usb.js";

const connectButton = document.querySelector("#connect-button");
const disconnectButton = document.querySelector("#disconnect-button");
const browserSupport = document.querySelector("#browser-support");
const deviceState = document.querySelector("#device-state");
const deviceSummary = document.querySelector("#device-summary");
const descriptorOutput = document.querySelector("#descriptor-output");
const toast = document.querySelector("#toast");

let activeDevice = null;
let toastTimer = null;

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

function renderDevice(info) {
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

  descriptorOutput.textContent = JSON.stringify(info.configurations, null, 2);
}

function resetView() {
  activeDevice = null;
  connectButton.disabled = false;
  disconnectButton.disabled = true;
  setState("Not connected", "idle");
  deviceSummary.textContent = "No device selected yet.";
  deviceSummary.className = "empty-state";
  descriptorOutput.textContent = "Waiting for a device…";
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
    renderDevice(info);
    deviceSummary.className = "device-details";
    disconnectButton.disabled = false;

    const isBrom = info.mode === "BROM";
    setState(isBrom ? "BROM device detected" : info.mode + " detected", "connected");
    showToast("USB device opened. Descriptor inspection completed.");
  } catch (error) {
    resetView();
    setState("Connection failed", "error");
    descriptorOutput.textContent = error.message;
    showToast(error.message);
  } finally {
    connectButton.disabled = Boolean(activeDevice);
  }
});

disconnectButton.addEventListener("click", async () => {
  try {
    await closeDevice(activeDevice);
    showToast("USB device disconnected.");
  } catch (error) {
    showToast("Disconnect warning: " + error.message);
  } finally {
    resetView();
  }
});

navigator.usb?.addEventListener("disconnect", event => {
  if (activeDevice && event.device === activeDevice) {
    resetView();
    showToast("The USB device was unplugged.");
  }
});
