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

export async function downloadDaFile(name) {
  if (!DA_FILES.includes(name)) throw new Error("Unknown bundled DA file.");
  if (daCache.has(name) && daCache.get(name).bytes) return daCache.get(name);
  const url = new URL(name, BASE_URL);
  const response = await fetch(url, { cache: "force-cache" });
  if (!response.ok) throw new Error("Bundled DA download failed: HTTP " + response.status);
  const bytes = await response.arrayBuffer();
  if (!bytes.byteLength) throw new Error("DA file is empty.");
  const metadata = parseDaFile(bytes, name);
  const result = { name, bytes, metadata };
  daCache.set(name, result);
  return result;
}


async function inspectDaHeader(name) {
  if (daCache.has(name)) return daCache.get(name);
  const url = new URL(name, BASE_URL);
  const head = await fetch(url, { method: "HEAD", cache: "force-cache" });
  if (!head.ok) throw new Error("HTTP " + head.status);
  const totalSize = Number(head.headers.get("content-length") || 0);
  const range = await fetch(url, {
    headers: { Range: "bytes=0-65535" },
    cache: "force-cache"
  });
  if (!range.ok) throw new Error("HTTP " + range.status);
  const bytes = await range.arrayBuffer();
  let metadata;
  try {
    metadata = parseDaFile(bytes, name, totalSize || bytes.byteLength);
  } catch (headerError) {
    if (range.status !== 206) throw headerError;
    const full = await fetch(url, { cache: "force-cache" });
    if (!full.ok) throw new Error("DA header was incomplete and full download failed: HTTP " + full.status);
    const fullBytes = await full.arrayBuffer();
    metadata = parseDaFile(fullBytes, name);
    const result = { name, bytes: fullBytes, metadata, headerOnly: false };
    daCache.set(name, result);
    return result;
  }
  const result = { name, bytes: range.status === 206 ? null : bytes, metadata, headerOnly: range.status === 206 };
  daCache.set(name, result);
  return result;
}

export async function findCompatibleDa(chip, onProgress = () => {}) {
  if (!chip || !Number.isInteger(chip.hwCode)) throw new Error("Chip identifiers are missing.");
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
  onProgress("Compatible entry found. Downloading selected DA file…");
  const fullLoader = await downloadDaFile(best.loader.name);
  return {
    loader: fullLoader,
    entry: best.entry,
    candidateCount: candidates.length,
    scannedFiles: parsed.length
  };
}

function hex(value) {
  return "0x" + Number(value).toString(16).toUpperCase().padStart(4, "0");
}
