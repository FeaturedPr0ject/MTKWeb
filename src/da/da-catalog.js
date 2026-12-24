import { parseDaFile } from "./da-parser.js";

export const DA_FILES = [
  "MTK_AllInOne_DA_2625.bin",
  "MTK_AllInOne_DA_7687.bin",
  "MTK_AllInOne_DA_iot.bin",
  "MTK_AllInOne_DA_mt6590.bin",
  "MTK_DA_V5.bin",
  "MTK_DA_V6.bin"
];

const BASE_URL = new URL("../../loaders/", import.meta.url);

export async function scanBundledDaFiles() {
  const results = await Promise.all(DA_FILES.map(async name => {
    const url = new URL(name, BASE_URL);
    try {
      const response = await fetch(url, { method: "HEAD", cache: "no-store" });
      const size = Number(response.headers.get("content-length") || 0);
      return { name, available: response.ok, size,
        sizeLabel: size ? (size / 1048576).toFixed(2) + " MiB" : "size unknown", url: url.href };
    } catch (error) {
      return { name, available: false, size: 0, sizeLabel: "unavailable",
        error: error.message, url: url.href };
    }
  }));
  return results;
}

export async function downloadDaFile(name) {
  if (!DA_FILES.includes(name)) throw new Error("Unknown bundled DA file.");
  const url = new URL(name, BASE_URL);
  const response = await fetch(url, { cache: "force-cache" });
  if (!response.ok) throw new Error("Bundled DA download failed: HTTP " + response.status);
  const bytes = await response.arrayBuffer();
  if (!bytes.byteLength) throw new Error("DA file is empty.");
  const metadata = parseDaFile(bytes, name);
  return { name, bytes, metadata };
}


export async function findCompatibleDa(chip) {
  if (!chip || !Number.isInteger(chip.hwCode)) throw new Error("Chip identifiers are missing.");
  const files = await scanBundledDaFiles();
  const available = files.filter(file => file.available);
  if (!available.length) throw new Error("No bundled DA files were found in loaders/.");

  const effectiveHwVersion = chip.reportedHwVersion ?? chip.hwVersion;
  const parsed = [];
  const failures = [];
  for (const file of available) {
    try {
      parsed.push(await downloadDaFile(file.name));
    } catch (error) {
      failures.push(file.name + ": " + error.message);
    }
  }

  const candidates = [];
  for (const loader of parsed) {
    for (const entry of loader.metadata.entries) {
      if (entry.hwCode !== chip.hwCode) continue;
      if (entry.hwVersion > effectiveHwVersion && effectiveHwVersion !== 0) continue;
      if (entry.swVersion > chip.swVersion && chip.swVersion !== 0) continue;
      candidates.push({ loader, entry });
    }
  }
  candidates.sort((a, b) =>
    b.entry.hwVersion - a.entry.hwVersion ||
    b.entry.swVersion - a.entry.swVersion ||
    Number(b.entry.hwSubCode === chip.hwSubCode) - Number(a.entry.hwSubCode === chip.hwSubCode)
  );
  if (!candidates.length) {
    const detail = failures.length ? " Parse errors: " + failures.join(" | ") : "";
    throw new Error("No compatible DA entry found for HW " + hex(chip.hwCode) +
      ", HWVer " + hex(chip.hwVersion) + ", SWVer " + hex(chip.swVersion) + "." + detail);
  }
  return { ...candidates[0], candidateCount: candidates.length, scannedFiles: parsed.length };
}

function hex(value) {
  return "0x" + Number(value).toString(16).toUpperCase().padStart(4, "0");
}
