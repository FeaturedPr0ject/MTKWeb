import { MtkUsbTransport } from "./mtk/usb-transport.js";

export const MTK_VENDOR_ID = 0x0e8d;

export const MTK_PRODUCT_IDS = {
  0x0003: "BROM",
  0x6000: "Preloader",
  0x2000: "Preloader",
  0x2001: "Preloader",
  0x201d: "Preloader",
  0x20ff: "Preloader",
  0x3000: "Preloader",
  0xf200: "BROM",
  0xd1e9: "BROM",
  0xd1e2: "BROM",
  0xd1ec: "BROM",
  0xd1dd: "BROM"
};

export function isWebUsbSupported() {
  return typeof navigator !== "undefined" && "usb" in navigator;
}

function hex(value, width = 4) {
  return "0x" + Number(value).toString(16).toUpperCase().padStart(width, "0");
}

export function describeDevice(device) {
  const configurations = device.configurations.map(configuration => ({
    configurationValue: configuration.configurationValue,
    interfaces: configuration.interfaces.map(iface => ({
      interfaceNumber: iface.interfaceNumber,
      alternates: iface.alternates.map(alternate => ({
        alternateSetting: alternate.alternateSetting,
        interfaceClass: hex(alternate.interfaceClass, 2),
        interfaceSubclass: hex(alternate.interfaceSubclass, 2),
        interfaceProtocol: hex(alternate.interfaceProtocol, 2),
        endpoints: alternate.endpoints.map(endpoint => ({
          endpointNumber: endpoint.endpointNumber,
          direction: endpoint.direction,
          type: endpoint.type,
          packetSize: endpoint.packetSize
        }))
      }))
    }))
  }));

  return {
    vendorId: hex(device.vendorId),
    productId: hex(device.productId),
    productName: device.productName || "Unknown USB device",
    manufacturerName: device.manufacturerName || "Unknown manufacturer",
    serialNumber: device.serialNumber || "Not provided",
    mode: MTK_PRODUCT_IDS[device.productId] || "Unclassified MediaTek USB device",
    configurations
  };
}

export async function requestMtkDevice() {
  if (!isWebUsbSupported()) {
    throw new Error("WebUSB is unavailable. Open this page in Chrome or Edge using HTTPS or localhost.");
  }

  return navigator.usb.requestDevice({
    filters: [{ vendorId: MTK_VENDOR_ID }]
  });
}

export async function openAndInspect(device) {
  if (!device.opened) {
    await device.open();
  }

  return describeDevice(device);
}

export async function closeDevice(device) {
  if (device?.opened) {
    await device.close();
  }
}


export async function runBromHandshake(device, retries = 5) {
  if (!device || device.vendorId !== MTK_VENDOR_ID || !MTK_PRODUCT_IDS[device.productId]) {
    throw new Error("A recognized MediaTek BROM or Preloader USB device is required.");
  }
  if (!device.opened) await device.open();
  if (!device.configuration) {
    const configuration = device.configurations[0];
    if (!configuration) throw new Error("The MediaTek device has no USB configuration.");
    await device.selectConfiguration(configuration.configurationValue);
  }

  const candidates = [];
  for (const iface of device.configuration.interfaces) {
    for (const alternate of iface.alternates) {
      const input = alternate.endpoints.find(endpoint => endpoint.direction === "in" && endpoint.type === "bulk");
      const output = alternate.endpoints.find(endpoint => endpoint.direction === "out" && endpoint.type === "bulk");
      if (input && output) {
        candidates.push({
          interfaceNumber: iface.interfaceNumber,
          alternateSetting: alternate.alternateSetting,
          input,
          output
        });
      }
    }
  }
  if (!candidates.length) throw new Error("No bulk IN/OUT endpoint pair was found.");

  const bromPids = new Set([0x0003, 0xf200, 0xd1e9, 0xd1e2, 0xd1ec, 0xd1dd]);
  let lastError = null;
  for (const pair of candidates) {
    let claimed = false;
    try {
      await device.claimInterface(pair.interfaceNumber);
      claimed = true;
      if (pair.alternateSetting) {
        await device.selectAlternateInterface(pair.interfaceNumber, pair.alternateSetting);
      }
      try {
        const baud = 921600;
        const lineCoding = new Uint8Array([
          baud & 0xff, (baud >>> 8) & 0xff, (baud >>> 16) & 0xff,
          (baud >>> 24) & 0xff, 0, 0, 8
        ]);
        await device.controlTransferOut({
          requestType: "class",
          recipient: "interface",
          request: 0x20,
          value: 0,
          index: pair.interfaceNumber
        }, lineCoding);
        await device.controlTransferOut({
          requestType: "class",
          recipient: "interface",
          request: 0x22,
          value: 0x02,
          index: pair.interfaceNumber
        });
      } catch {}

      const transport = new MtkUsbTransport(device, pair);
      for (let attempt = 0; attempt < retries; attempt++) {
        try {
          if (!bromPids.has(device.productId)) {
            await transport.write(new Uint8Array([0xa0]));
          }
          const sync = new Uint8Array([0xa0, 0x0a, 0x50, 0x05]);
          for (const byte of sync) {
            await transport.write(new Uint8Array([byte]));
            const echo = await transport.readExact(1);
            if (echo[0] !== ((~byte) & 0xff)) {
              throw new Error("Handshake echo mismatch: received 0x" + echo[0].toString(16));
            }
          }
          return {
            success: true,
            interfaceNumber: pair.interfaceNumber,
            endpointIn: pair.input.endpointNumber,
            endpointOut: pair.output.endpointNumber,
            protocol: "MediaTek BROM/Preloader sync",
            deviceMode: MTK_PRODUCT_IDS[device.productId],
            transport
          };
        } catch (error) {
          lastError = error;
          try {
            await transport.readExact(0);
          } catch {}
        }
      }
    } catch (error) {
      lastError = error;
    }
    if (claimed) {
      try {
        await device.releaseInterface(pair.interfaceNumber);
      } catch {}
    }
  }
  throw new Error(lastError ? "MediaTek handshake failed: " + lastError.message : "MediaTek handshake failed.");
}

export async function waitForMtkReconnect(options = {}) {
  if (!isWebUsbSupported()) throw new Error("WebUSB is unavailable.");
  const productIds = new Set(options.productIds || [options.productId ?? 0x0003]);
  const timeoutMs = options.timeoutMs ?? 15000;
  const previous = options.previousDevice ?? null;
  const usb = navigator.usb;

  const isTarget = device =>
    device.vendorId === MTK_VENDOR_ID &&
    productIds.has(device.productId) &&
    device !== previous;

  const existing = await usb.getDevices();
  const ready = existing.find(isTarget);
  if (ready) return ready;

  return new Promise(resolve => {
    let finished = false;
    let pollId = null;
    let timeoutId = null;

    const cleanup = () => {
      if (pollId !== null) clearInterval(pollId);
      if (timeoutId !== null) clearTimeout(timeoutId);
      usb.removeEventListener("connect", handleConnect);
    };

    const finish = device => {
      if (finished) return;
      finished = true;
      cleanup();
      resolve(device || null);
    };

    const handleConnect = event => {
      if (isTarget(event.device)) finish(event.device);
    };

    usb.addEventListener("connect", handleConnect);
    pollId = setInterval(async () => {
      try {
        const devices = await usb.getDevices();
        const device = devices.find(isTarget);
        if (device) finish(device);
      } catch {}
    }, 300);
    timeoutId = setTimeout(() => finish(null), timeoutMs);
  });
}
