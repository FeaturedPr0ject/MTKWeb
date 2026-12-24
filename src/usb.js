export const MTK_VENDOR_ID = 0x0e8d;

export const MTK_PRODUCT_IDS = {
  0x0003: "BROM",
  0x6000: "Preloader",
  0x2000: "Preloader",
  0x2001: "Preloader",
  0x201d: "Preloader",
  0x20ff: "Preloader",
  0x3000: "Preloader"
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


export async function runBromHandshake(device, retries = 3) {
  if (!device || device.vendorId !== MTK_VENDOR_ID || device.productId !== 0x0003) {
    throw new Error("A MediaTek BROM device (VID 0x0E8D, PID 0x0003) is required.");
  }
  if (!device.opened) await device.open();
  if (!device.configuration) await device.selectConfiguration(device.configurations[0].configurationValue);

  const candidates = [];
  for (const iface of device.configuration.interfaces) {
    for (const alternate of iface.alternates) {
      const input = alternate.endpoints.find(endpoint => endpoint.direction === "in" && endpoint.type === "bulk");
      const output = alternate.endpoints.find(endpoint => endpoint.direction === "out" && endpoint.type === "bulk");
      if (input && output) candidates.push({ interfaceNumber: iface.interfaceNumber, alternateSetting: alternate.alternateSetting, input, output });
    }
  }
  if (!candidates.length) throw new Error("No bulk IN/OUT endpoint pair was found on the BROM interface.");

  let lastError;
  for (const pair of candidates) {
    try {
      await device.claimInterface(pair.interfaceNumber);
      if (pair.alternateSetting) await device.selectAlternateInterface(pair.interfaceNumber, pair.alternateSetting);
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
      for (let attempt = 0; attempt < retries; attempt++) {
        let success = true;
        for (const byte of [0xa0, 0x0a, 0x50, 0x05]) {
          const sent = await device.transferOut(pair.output.endpointNumber, new Uint8Array([byte]));
          if (sent.status !== "ok" || sent.bytesWritten !== 1) {
            throw new Error("BROM handshake write failed.");
          }
          const received = await device.transferIn(pair.input.endpointNumber, 1);
          if (received.status !== "ok" || !received.data || received.data.byteLength !== 1 ||
              received.data.getUint8(0) !== ((~byte) & 0xff)) {
            success = false;
            break;
          }
        }
        if (success) {
          const sendCommand = async (command, responseLength) => {
            const sent = await device.transferOut(pair.output.endpointNumber, new Uint8Array([command]));
            if (sent.status !== "ok" || sent.bytesWritten !== 1) throw new Error("BROM command write failed.");
            const echo = await device.transferIn(pair.input.endpointNumber, 1);
            if (echo.status !== "ok" || !echo.data || echo.data.byteLength !== 1 ||
                echo.data.getUint8(0) !== command) throw new Error("BROM command echo mismatch: 0x" + command.toString(16));
            if (!responseLength) return new Uint8Array();
            const response = await device.transferIn(pair.input.endpointNumber, responseLength);
            if (response.status !== "ok" || !response.data || response.data.byteLength !== responseLength) {
              throw new Error("Incomplete BROM response for command 0x" + command.toString(16));
            }
            return new Uint8Array(response.data.buffer, response.data.byteOffset, response.data.byteLength);
          };
          const hw = await sendCommand(0xfd, 4);
          const hwValue = new DataView(hw.buffer, hw.byteOffset, hw.byteLength).getUint32(0, false);
          const versions = await sendCommand(0xfc, 8);
          const versionView = new DataView(versions.buffer, versions.byteOffset, versions.byteLength);
          const chip = {
            hwCode: (hwValue >>> 16) & 0xffff,
            hwVersion: hwValue & 0xffff,
            hwSubCode: versionView.getUint16(0, false),
            reportedHwVersion: versionView.getUint16(2, false),
            swVersion: versionView.getUint16(4, false),
            versionReserved: versionView.getUint16(6, false)
          };

          const readCommand = async (command, length, echoed = true) => {
            const sent = await device.transferOut(pair.output.endpointNumber, new Uint8Array([command]));
            if (sent.status !== "ok" || sent.bytesWritten !== 1) {
              throw new Error("BROM command write failed: 0x" + command.toString(16));
            }
            const echo = await device.transferIn(pair.input.endpointNumber, 1);
            if (echo.status !== "ok" || !echo.data || echo.data.byteLength !== 1) {
              throw new Error("No response for BROM command 0x" + command.toString(16));
            }
            const echoValue = echo.data.getUint8(0);
            if (echoed && echoValue !== command) {
              throw new Error("BROM command echo mismatch: 0x" + command.toString(16));
            }
            if (!echoed && echoValue === 0) {
              throw new Error("BROM command returned an empty version response.");
            }
            const response = await device.transferIn(pair.input.endpointNumber, length);
            if (response.status !== "ok" || !response.data || response.data.byteLength !== length) {
              throw new Error("Incomplete BROM response for command 0x" + command.toString(16));
            }
            return new Uint8Array(response.data.buffer, response.data.byteOffset, response.data.byteLength);
          };

          let targetConfig = null;
          try {
            const targetBytes = await sendCommand(0xd8, 6);
            const targetView = new DataView(targetBytes.buffer, targetBytes.byteOffset, targetBytes.byteLength);
            const flags = targetView.getUint32(0, false);
            const status = targetView.getUint16(4, false);
            if (status > 0xff) throw new Error("GET_TARGET_CONFIG status 0x" + status.toString(16));
            targetConfig = {
              raw: flags,
              sbc: Boolean(flags & 0x01),
              sla: Boolean(flags & 0x02),
              daa: Boolean(flags & 0x04),
              swjtag: Boolean(flags & 0x08),
              epp: Boolean(flags & 0x10),
              cert: Boolean(flags & 0x20),
              memread: Boolean(flags & 0x40),
              memwrite: Boolean(flags & 0x80),
              cmdC8: Boolean(flags & 0x100)
            };
          } catch (error) {
            targetConfig = { error: error.message };
          }

          let bootloaderVersion = null;
          let bromVersion = null;
          try {
            const bl = await readCommand(0xfe, 0, false);
            bootloaderVersion = bl.length ? bl[0] : null;
          } catch (error) {
            targetConfig = { ...(targetConfig || {}), bootloaderVersionError: error.message };
          }
          try {
            const brom = await readCommand(0xff, 1, false);
            bromVersion = brom[0];
          } catch (error) {
            targetConfig = { ...(targetConfig || {}), bromVersionError: error.message };
          }

          chip.targetConfig = targetConfig;
          chip.bootloaderVersion = bootloaderVersion;
          chip.bromVersion = bromVersion;

          return {
            success: true,
            interfaceNumber: pair.interfaceNumber,
            endpointIn: pair.input.endpointNumber,
            endpointOut: pair.output.endpointNumber,
            protocol: "MediaTek BROM sync",
            chip
          };
        }
      }
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(lastError ? "BROM handshake failed: " + lastError.message : "BROM handshake did not return the expected byte echoes.");
}
