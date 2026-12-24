import { extractEmiFromPreloader } from "./xflash.js?v=20261224-02";

const REPOSITORY = "FeaturedPr0ject/MTKWeb";
const BRANCH = "webusb";
const DIRECTORY = "Loader/Preloader";
const RAW_BASE = "https://raw.githubusercontent.com/" + REPOSITORY + "/" + BRANCH + "/" + DIRECTORY + "/";
const PRELOADER_FILES = [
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
const cache = new Map();

function hex4(value) {
  return Number(value).toString(16).toUpperCase().padStart(4, "0");
}

async function fetchPreloader(name) {
  if (cache.has(name)) return cache.get(name);
  const promise = (async () => {
    const response = await fetch(RAW_BASE + encodeURIComponent(name), { cache: "force-cache" });
    if (!response.ok) throw new Error(name + ": HTTP " + response.status);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!bytes.byteLength || bytes.byteLength > 64 * 1024 * 1024) {
      throw new Error(name + ": invalid file size.");
    }
    return bytes;
  })();
  cache.set(name, promise);
  try {
    return await promise;
  } catch (error) {
    cache.delete(name);
    throw error;
  }
}

export function listBundledPreloaders() {
  return PRELOADER_FILES.slice();
}

export async function findBundledEmiForChip(chip, onProgress = () => {}) {
  if (!chip || !Number.isInteger(Number(chip.hwCode))) {
    throw new Error("A valid MediaTek HW Code is required for bundled EMI lookup.");
  }

  const prefix = hex4(chip.hwCode) + "_";
  const matches = PRELOADER_FILES.filter(name => name.toUpperCase().startsWith(prefix));
  if (!matches.length) {
    onProgress("No bundled preloader filename matches HW Code 0x" + hex4(chip.hwCode) + ".");
    return null;
  }

  onProgress("Scanning " + matches.length + " bundled preloader candidate(s) for HW Code 0x" + hex4(chip.hwCode) + "…");
  const extracted = [];
  const failures = [];

  for (const name of matches) {
    try {
      const bytes = await fetchPreloader(name);
      const result = extractEmiFromPreloader(bytes, "XFLASH");
      if (!result?.data?.byteLength) throw new Error("Extracted EMI is empty.");
      extracted.push({ name, version: result.version, data: result.data });
      onProgress("Validated EMI metadata: " + name + " (" + result.data.byteLength + " bytes).");
    } catch (error) {
      failures.push(name + ": " + error.message);
    }
  }

  if (!extracted.length) {
    throw new Error("HW Code matched bundled file(s), but none contained a valid EMI payload. " + failures.join(" | "));
  }

  const first = extracted[0];
  const identical = extracted.every(candidate =>
    candidate.data.byteLength === first.data.byteLength &&
    candidate.data.every((value, index) => value === first.data[index])
  );
  if (!identical) {
    throw new Error("Multiple different EMI payloads match HW Code 0x" + hex4(chip.hwCode) +
      ". Automatic selection was stopped to avoid choosing the wrong DRAM configuration.");
  }

  return {
    name: first.name,
    version: first.version,
    data: first.data,
    matchedBy: "HW Code filename prefix",
    confidence: "chipset-only"
  };
}
