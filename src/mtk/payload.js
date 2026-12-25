const DEFAULT_API =
  "https://api.github.com/repos/FeaturedPr0ject/MTKWeb/contents/Loader/payload?ref=webusb";

const DEFAULT_MANIFEST =
  "https://raw.githubusercontent.com/FeaturedPr0ject/MTKWeb/webusb/Loader/payload/manifest.json";

const CHIP_ALIASES = new Map([
  [0x0717, ["MT6761", "MT6762", "MT3369", "MT8766B", "MT8761", "AC8259", "AC8257"]]
]);

function normalizeHex(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value >>> 0;
  }

  if (typeof value === "string") {
    const parsed = Number(value.trim().toLowerCase().replace(/^0x/, ""));
    return Number.isFinite(parsed) ? parsed >>> 0 : null;
  }

  return null;
}

export function identifyChipset(chip = {}) {
  const hwCode = normalizeHex(chip.hwCode ?? chip.hw_code);
  const known = hwCode === null ? null : CHIP_ALIASES.get(hwCode);

  return {
    hwCode,
    hwCodeHex: hwCode === null ? null : "0x" + hwCode.toString(16).toUpperCase(),
    names: known || (chip.name ? [chip.name] : []),
    primaryName: known?.[0] || chip.name || "Unknown MediaTek chipset",
    known: Boolean(known)
  };
}

async function sha256(buffer) {
  if (!globalThis.crypto?.subtle) {
    throw new Error("Web Crypto is unavailable. Use HTTPS in a supported browser.");
  }

  const digest = await globalThis.crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest), byte =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}

async function fetchJson(url) {
  const response = await fetch(url, {
    headers: { Accept: "application/vnd.github+json" },
    cache: "no-store"
  });

  if (!response.ok) {
    throw new Error("HTTP " + response.status + " while reading " + url);
  }

  return response.json();
}

async function fetchBytes(url) {
  const response = await fetch(url, { cache: "no-store" });

  if (!response.ok) {
    throw new Error("HTTP " + response.status + " while downloading payload");
  }

  return response.arrayBuffer();
}

function inferChipHint(filename) {
  const match = filename.match(/(?:^|_)mt(\d+)_payload\.bin$/i);
  return match ? "MT" + match[1] : null;
}

function getManifestEntry(manifest, filename) {
  if (!manifest || !Array.isArray(manifest.payloads)) return null;
  return manifest.payloads.find(entry => entry.file === filename) || null;
}

function assessCompatibility(entry, chipset) {
  if (!entry || !Array.isArray(entry.hwCodes)) {
    return {
      compatible: null,
      status: "UNVERIFIED",
      reason: "No trusted compatibility metadata is available."
    };
  }

  const supported = entry.hwCodes
    .map(normalizeHex)
    .filter(value => value !== null);

  if (chipset.hwCode === null) {
    return {
      compatible: null,
      status: "UNVERIFIED",
      reason: "The connected chipset HW code is unknown."
    };
  }

  if (!supported.includes(chipset.hwCode)) {
    return {
      compatible: false,
      status: "UNSUPPORTED",
      reason: "The manifest does not list this HW code."
    };
  }

  return {
    compatible: true,
    status: "COMPATIBLE",
    reason: "The manifest lists this HW code; this does not authorize execution."
  };
}

export function checkTargetSecurity(security = {}) {
  const known = security.configurationKnown === true;
  const protectedTarget =
    security.sbc === true ||
    security.sla === true ||
    security.daa === true ||
    security.certificateRequired === true;

  if (!known) {
    return {
      allowed: false,
      status: "UNKNOWN",
      reason: "Security configuration is unknown. Stop and use the OEM authorization flow."
    };
  }

  if (protectedTarget) {
    return {
      allowed: false,
      status: "PROTECTED",
      reason: "SBC/SLA/DAA/CERT protection is enabled. Payload execution is not offered."
    };
  }

  return {
    allowed: true,
    status: "UNPROTECTED",
    reason: "No listed protection flag was reported. This is not proof that a payload is safe."
  };
}

export async function scanPayloadDirectory({
  apiUrl = DEFAULT_API,
  manifestUrl = DEFAULT_MANIFEST,
  chip = {},
  onProgress = () => {}
} = {}) {
  const chipset = identifyChipset(chip);
  let manifest = null;
  let manifestError = null;

  try {
    manifest = await fetchJson(manifestUrl);
  } catch (error) {
    manifestError = error.message;
  }

  const files = await fetchJson(apiUrl);
  if (!Array.isArray(files)) {
    throw new Error("Payload directory response is not a file list.");
  }

  const payloadFiles = files.filter(file =>
    file.type === "file" &&
    file.name.toLowerCase().endsWith(".bin") &&
    typeof file.download_url === "string"
  );

  const results = [];

  for (let index = 0; index < payloadFiles.length; index += 1) {
    const file = payloadFiles[index];
    onProgress({
      current: index + 1,
      total: payloadFiles.length,
      filename: file.name
    });

    const manifestEntry = getManifestEntry(manifest, file.name);
    const compatibility = assessCompatibility(manifestEntry, chipset);
    const chipHint = inferChipHint(file.name);

    try {
      const bytes = await fetchBytes(file.download_url);
      const actualSha256 = await sha256(bytes);
      const expectedSha256 = manifestEntry?.sha256?.toLowerCase() || null;
      const hashMatches = expectedSha256
        ? actualSha256 === expectedSha256
        : null;

      let status = compatibility.status;
      let reason = compatibility.reason;

      if (compatibility.status === "UNSUPPORTED") {
        status = "UNSUPPORTED";
      } else if (!expectedSha256) {
        status = "UNVERIFIED";
        reason = manifestError
          ? "Manifest unavailable; SHA-256 calculated but has no trusted reference."
          : "No expected SHA-256 is recorded in the manifest.";
      } else if (!hashMatches) {
        status = "HASH_MISMATCH";
        reason = "SHA-256 does not match the manifest. Do not use this file.";
      } else if (compatibility.compatible === true) {
        status = "VERIFIED";
        reason = "SHA-256 and declared HW code match the manifest.";
      }

      results.push({
        filename: file.name,
        size: bytes.byteLength,
        sha256: actualSha256,
        expectedSha256,
        hashMatches,
        chipHint,
        compatible: compatibility.compatible,
        status,
        reason,
        executable: false
      });
    } catch (error) {
      results.push({
        filename: file.name,
        size: file.size ?? null,
        sha256: null,
        expectedSha256: manifestEntry?.sha256 || null,
        hashMatches: null,
        chipHint,
        compatible: compatibility.compatible,
        status: "READ_ERROR",
        reason: error.message,
        executable: false
      });
    }
  }

  return {
    chipset,
    manifestLoaded: Boolean(manifest),
    manifestError,
    scanned: results.length,
    results
  };
}
