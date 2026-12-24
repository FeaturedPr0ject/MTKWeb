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
