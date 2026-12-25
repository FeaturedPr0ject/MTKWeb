import { parseDaFile } from "./da-parser.js?v=20261225-03";

export const DA_FILES = [
  "MTK_AllInOne_DA_2625.bin",
  "MTK_AllInOne_DA_7687.bin",
  "MTK_AllInOne_DA_iot.bin",
  "MTK_AllInOne_DA_mt6590.bin",
  "MTK_DA_V5.bin",
  "MTK_DA_V6.bin"
];

const BASE_URL = new URL("../../loaders/", import.meta.url);
const daCache = new Map();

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

async function fetchFullDa(url, name, minimumSize = 0) {
  const fullUrl = new URL(url.href);
  fullUrl.searchParams.set("_mtk_full", String(Date.now()));
  const response = await fetch(fullUrl, { cache: "no-store" });
  if (!response.ok) throw new Error("Full DA download failed: HTTP " + response.status);
  const bytes = await response.arrayBuffer();
  if (!bytes.byteLength || bytes.byteLength < minimumSize) {
    throw new Error("Full DA response is incomplete: received " + bytes.byteLength +
      " bytes; expected at least " + minimumSize + ".");
  }
  const metadata = parseDaFile(bytes, name, bytes.byteLength);
  return { name, bytes, metadata, headerOnly: false };
}

function getRangeTotalSize(response) {
  const contentRange = response.headers.get("content-range") || "";
  const match = contentRange.match(/^bytes\s+\d+-\d+\/(\d+)$/i);
  return match ? Number(match[1]) : 0;
}

export async function downloadDaFile(name) {
  if (!DA_FILES.includes(name)) throw new Error("Unknown bundled DA file.");
  if (daCache.has(name) && daCache.get(name).bytes) return daCache.get(name);
  const url = new URL(name, BASE_URL);
  const result = await fetchFullDa(url, name);
  daCache.set(name, result);
  return result;
}

async function inspectDaHeader(name) {
  if (daCache.has(name)) return daCache.get(name);
  const url = new URL(name, BASE_URL);
  const head = await fetch(url, { method: "HEAD", cache: "no-store" });
  if (!head.ok) throw new Error("HEAD request failed: HTTP " + head.status);
  const headSize = Number(head.headers.get("content-length") || 0);
  const range = await fetch(url, {
    headers: { Range: "bytes=0-65535" },
    cache: "no-store"
  });
  if (!range.ok) throw new Error("Range request failed: HTTP " + range.status);
  const bytes = await range.arrayBuffer();
  const rangeTotal = getRangeTotalSize(range);
  const totalSize = rangeTotal || headSize;

  if (range.status === 206 && !totalSize) {
    const result = await fetchFullDa(url, name, bytes.byteLength + 1);
    daCache.set(name, result);
    return result;
  }

  try {
    const metadata = parseDaFile(bytes, name, totalSize || bytes.byteLength);
    if (range.status === 206) {
      const result = { name, bytes: null, metadata, headerOnly: true };
      daCache.set(name, result);
      return result;
    }
    if (bytes.byteLength < totalSize) {
      const result = await fetchFullDa(url, name, totalSize);
      daCache.set(name, result);
      return result;
    }
    const result = { name, bytes, metadata, headerOnly: false };
    daCache.set(name, result);
    return result;
  } catch (headerError) {
    const result = await fetchFullDa(url, name, totalSize || bytes.byteLength + 1);
    daCache.set(name, result);
    return result;
  }
}

export async function findCompatibleDa(chip, onProgress = () => {}, options = {}) {
  if (!chip || !Number.isInteger(chip.hwCode)) throw new Error("Chip identifiers are missing.");
  const includeBinary = options.includeBinary === true;
  const effectiveHwVersion = chip.reportedHwVersion ?? chip.hwVersion;
  const daHwCode = Number.isInteger(chip.dacode) ? chip.dacode : chip.hwCode;
  const failures = [];
  let completed = 0;
  onProgress("Checking DA headers (up to 64 KB per file)…");
  const results = await Promise.all(DA_FILES.map(async name => {
    try {
      const loader = await inspectDaHeader(name);
      completed++;
      onProgress("Checked " + completed + "/" + DA_FILES.length + " DA headers…");
      return loader;
    } catch (error) {
      completed++;
      failures.push(name + ": " + error.message);
      onProgress("Checked " + completed + "/" + DA_FILES.length + " DA headers…");
      return null;
    }
  }));
  const parsed = results.filter(Boolean);
  const candidates = [];
  for (const loader of parsed) {
    for (const entry of loader.metadata.entries) {
      if (entry.hwCode !== daHwCode) continue;
      if (entry.hwSubCode !== chip.hwSubCode && entry.hwSubCode !== 0 && chip.hwSubCode !== 0) continue;
      if (entry.hwVersion > effectiveHwVersion && effectiveHwVersion !== 0) continue;
      if (entry.swVersion > chip.swVersion && chip.swVersion !== 0) continue;
      candidates.push({ loader, entry });
    }
  }
  candidates.sort((a, b) =>
    Number(b.entry.hwSubCode === chip.hwSubCode) - Number(a.entry.hwSubCode === chip.hwSubCode) ||
    Number(a.loader.metadata.version === "V6") - Number(b.loader.metadata.version === "V6") ||
    b.entry.hwVersion - a.entry.hwVersion ||
    b.entry.swVersion - a.entry.swVersion
  );
  if (!candidates.length) {
    const detail = failures.length ? " File errors: " + failures.join(" | ") : "";
    throw new Error("No exact compatible DA entry found for DA Code " + hex(daHwCode) +
      " (HW " + hex(chip.hwCode) + "), SubCode " + hex(chip.hwSubCode) +
      ", HWVer " + hex(effectiveHwVersion) + ", SWVer " + hex(chip.swVersion) + "." + detail);
  }
  const best = candidates[0];
  let selectedLoader = best.loader;
  if (includeBinary) {
    onProgress("Metadata match found. Downloading the selected DA file because includeBinary was explicitly enabled…");
    selectedLoader = await downloadDaFile(best.loader.name);
  } else {
    onProgress("Metadata match found. The DA binary was not downloaded or executed.");
  }
  return {
    loader: selectedLoader,
    entry: best.entry,
    candidateCount: candidates.length,
    scannedFiles: parsed.length,
    metadataOnly: !includeBinary
  };
}

function hex(value) {
  return "0x" + Number(value).toString(16).toUpperCase().padStart(4, "0");
}
