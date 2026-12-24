import { extractEmiFromPreloader } from "./xflash.js?v=20261224-04";

const UPSTREAM_API = "https://api.github.com/repos/bkerler/mtkclient/contents/mtkclient/Loader/Preloader?ref=main";
const UPSTREAM_RAW = "https://raw.githubusercontent.com/bkerler/mtkclient/main/mtkclient/Loader/Preloader/";
const LOCAL_RAW = "https://raw.githubusercontent.com/FeaturedPr0ject/MTKWeb/webusb/Loader/Preloader/";
const LOCAL_FILES = [
  "0699_preloader_c767_8111h_xxa1_39_o1_7D734924C1.bin",
  "0699_preloader_dura_BFE22C5E88.bin",
  "0717_preloader_k61v1_64_bsp_37D5FA1A49.bin",
  "0766_preloader_cereus_3C2D76D046.bin",
  "0766_preloader_k62v1_64_bsp_45762BFACF.bin",
  "0766_preloader_k65v1_64_bsp_titan_rat_DD91307C1E.bin",
  "0766_preloader_oppo6762_18540_98711A09AB.bin",
  "0766_preloader_oppo6765_19451_94B0482E99.bin",
  "0766_preloader_s96116ca1_B430EEA477.bin",
  "0813_preloader_begonia_1547BE956A.bin",
  "A15s_preloader_oppo6765.bin",
  "A7x_preloader_oppo6771_18011.bin",
  "Coolpad_Cool_X_Preloader.bin",
  "F11_PRO_preloader_oppo6771_18531.bin",
  "OPPO_A3_preloader_oppo6771_17331.bin",
  "OPPO_A91_preloader_oppo6771_19350.bin",
  "alcatel_OT-5028A_preloader.bin",
  "preloader.bin",
  "preloader_1501_m02.bin",
  "preloader_1603_A03.bin",
  "preloader_8681_A01.bin",
  "preloader_A022F_U1.bin",
  "preloader_A158_mpan1721.bin",
  "preloader_A158_mpan1723.bin",
  "preloader_A32F_itel.bin",
  "preloader_A45.bin",
  "preloader_A7L6_b1-770.bin",
  "preloader_A8_b1-850.bin",
  "preloader_AC156OXYGEN.bin",
  "preloader_a02_if9031.bin",
  "preloader_a04br3.bin",
  "preloader_a05ba.img",
  "preloader_a05bd.img",
  "preloader_a1-810_emea_fr.bin",
  "preloader_a1-810_pa_ca.bin",
  "preloader_a153_d.bin",
  "preloader_a155_d.bin",
  "preloader_a1841_ww_gen1.bin",
  "preloader_a3a64g.bin",
  "preloader_a3s_k61_bsp.bin",
  "preloader_a3x_k61_bsp.bin",
  "preloader_a510f.bin",
  "preloader_a798_cq_8121c_61_p0.bin",
  "preloader_a798_cq_8123c_62_p0.bin",
  "preloader_aaron_row_wifi.bin",
  "preloader_ac101hello.bin",
  "preloader_achilles6_row_wifi.bin",
  "preloader_advan8735m_9013.bin",
  "preloader_aeon6737m_35g_d_n_avvp450.bin",
  "preloader_aeon6737m_65_d_n_Just5C110.bin",
  "preloader_aeon6737m_65_d_n_ht37p.bin",
  "preloader_aeon6737m_65_d_n_ht50.bin",
  "preloader_aeon6737m_65_n_P5047.bin",
  "preloader_aeon6737m_65_n_pelWe.bin",
  "preloader_aeon6737t_66_d_n_Fs518.bin",
  "preloader_aeon6737t_66_d_n_Ray550.bin",
  "preloader_aeon6737t_66_d_n_panI7.bin",
  "preloader_aeon6750_65_n_blaS8.bin",
  "preloader_aeon6750_65_n_leaS8.bin",
  "preloader_aeon6750_66_c_n_phX598.bin",
  "preloader_aeon6750_66_n_azuA550.bin",
  "preloader_aeon6750_66_n_epro3.bin",
  "preloader_aeon6750_66_n_phS329.bin",
  "preloader_ah1_ifo.bin",
  "preloader_aio_row.bin",
  "preloader_akita_row_wifi.bin",
  "preloader_al732row.bin",
  "preloader_al910_ap.bin"
];
const fileCache = new Map();
let directoryPromise = null;

function hex4(value) {
  return Number(value).toString(16).toUpperCase().padStart(4, "0");
}

async function listPreloaders() {
  if (directoryPromise) return directoryPromise;
  directoryPromise = (async () => {
    try {
      const response = await fetch(UPSTREAM_API + "&per_page=1000", {
        cache: "no-store",
        headers: { Accept: "application/vnd.github+json" }
      });
      if (!response.ok) throw new Error("GitHub API HTTP " + response.status);
      const entries = await response.json();
      if (!Array.isArray(entries)) throw new Error("GitHub returned an invalid Preloader directory.");
      const files = entries
        .filter(item => item.type === "file" && /\.(bin|img)$/i.test(item.name || ""))
        .filter(item => Number(item.size) > 0 && Number(item.size) <= 64 * 1024 * 1024)
        .map(item => ({
          name: item.name,
          size: Number(item.size),
          url: item.download_url || UPSTREAM_RAW + encodeURIComponent(item.name),
          source: "bkerler/mtkclient"
        }));
      if (!files.length) throw new Error("GitHub Preloader directory is empty.");
      return files;
    } catch (error) {
      return LOCAL_FILES.map(name => ({
        name,
        size: 0,
        url: LOCAL_RAW + encodeURIComponent(name),
        source: "MTKWeb bundled fallback"
      }));
    }
  })();
  return directoryPromise;
}

async function fetchPreloader(candidate) {
  const key = candidate.url;
  if (fileCache.has(key)) return fileCache.get(key);
  const promise = (async () => {
    const response = await fetch(candidate.url, { cache: "force-cache" });
    if (!response.ok) throw new Error(candidate.name + ": HTTP " + response.status);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!bytes.byteLength || bytes.byteLength > 64 * 1024 * 1024) {
      throw new Error(candidate.name + ": invalid file size.");
    }
    if (candidate.size && bytes.byteLength !== candidate.size) {
      throw new Error(candidate.name + ": downloaded size does not match GitHub metadata.");
    }
    return bytes;
  })();
  fileCache.set(key, promise);
  try {
    return await promise;
  } catch (error) {
    fileCache.delete(key);
    throw error;
  }
}

function sameBytes(a, b) {
  return a.byteLength === b.byteLength && a.every((value, index) => value === b[index]);
}

function containsBytes(data, needle) {
  if (!needle?.byteLength || data.byteLength < needle.byteLength) return false;
  outer: for (let i = 0; i <= data.byteLength - needle.byteLength; i++) {
    for (let j = 0; j < needle.byteLength; j++) {
      if (data[i + j] !== needle[j]) continue outer;
    }
    return true;
  }
  return false;
}

function toBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return new Uint8Array(value || []);
}

async function extractCandidates(candidates, onProgress, confidence) {
  const extracted = [];
  const failures = [];
  for (const candidate of candidates) {
    try {
      onProgress("Downloading GitHub candidate: " + candidate.name + "…");
      const bytes = await fetchPreloader(candidate);
      const result = extractEmiFromPreloader(bytes, "XFLASH");
      if (!result?.data?.byteLength) throw new Error("Extracted EMI is empty.");
      extracted.push({ name: candidate.name, version: result.version, data: result.data, source: candidate.source });
      onProgress("Validated EMI: " + candidate.name + " (" + result.data.byteLength + " bytes).");
    } catch (error) {
      failures.push(candidate.name + ": " + error.message);
    }
  }
  if (!extracted.length) {
    if (failures.length) onProgress("GitHub candidates were not usable: " + failures.join(" | "));
    return null;
  }
  const first = extracted[0];
  if (!extracted.every(item => sameBytes(item.data, first.data))) {
    throw new Error("GitHub returned multiple different EMI payloads for this match. Automatic selection stopped for safety.");
  }
  return { ...first, matchedBy: confidence, confidence };
}

export async function listBundledPreloaders() {
  return (await listPreloaders()).map(item => item.name);
}

export async function findBundledEmiForChip(chip, onProgress = () => {}) {
  if (!chip || !Number.isInteger(Number(chip.hwCode))) {
    throw new Error("A valid MediaTek HW Code is required for GitHub Preloader lookup.");
  }
  const code = hex4(chip.hwCode);
  const files = await listPreloaders();
  const matches = files.filter(item => item.name.toUpperCase().startsWith(code + "_"));
  if (!matches.length) {
    onProgress("No GitHub filename match for HW Code 0x" + code + "; eMMC CID matching will be tried after DA Stage 1.");
    return null;
  }
  onProgress("GitHub directory scan found " + matches.length + " candidate(s) for HW Code 0x" + code + ".");
  const result = await extractCandidates(matches, onProgress, "HW Code filename match only");
  if (!result) {
    throw new Error("GitHub has HW Code candidate(s), but no valid EMI could be extracted. MTKWeb will not guess another DRAM configuration.");
  }
  return result;
}

export async function findBundledEmiByCid(cidValue, onProgress = () => {}) {
  const cid = toBytes(cidValue);
  if (cid.byteLength < 8) throw new Error("eMMC CID is too short for Preloader matching.");
  const cidPrefix = cid.subarray(0, 8);
  const files = await listPreloaders();
  const candidates = files.filter(item => item.size > 8192 || item.size === 0);
  if (!candidates.length) throw new Error("No full Preloader images are available in the GitHub catalog for eMMC CID matching.");
  onProgress("Scanning " + candidates.length + " full GitHub Preloader image(s) for eMMC CID…");
  const matches = [];
  for (const candidate of candidates) {
    try {
      const bytes = await fetchPreloader(candidate);
      if (containsBytes(bytes, cidPrefix)) matches.push({ ...candidate, bytes });
    } catch (error) {
      onProgress("Skipped " + candidate.name + ": " + error.message);
    }
  }
  if (!matches.length) return null;
  const extracted = [];
  for (const candidate of matches) {
    const result = extractEmiFromPreloader(candidate.bytes, "XFLASH");
    if (result?.data?.byteLength) extracted.push({
      name: candidate.name, version: result.version, data: result.data, source: candidate.source
    });
  }
  if (!extracted.length) return null;
  const first = extracted[0];
  if (!extracted.every(item => sameBytes(item.data, first.data))) {
    throw new Error("Multiple GitHub Preloaders contain this eMMC CID but have different EMI data. Stopped for safety.");
  }
  onProgress("eMMC CID matched GitHub Preloader: " + first.name + ".");
  return { ...first, matchedBy: "eMMC CID", confidence: "CID match" };
}
