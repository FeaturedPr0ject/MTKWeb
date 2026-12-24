const DA_FILES = [
  { name: "MTK_AllInOne_DA_2625.bin", family: "AllInOne" },
  { name: "MTK_AllInOne_DA_7687.bin", family: "AllInOne" },
  { name: "MTK_AllInOne_DA_iot.bin", family: "IoT" },
  { name: "MTK_AllInOne_DA_mt6590.bin", family: "MT6590" },
  { name: "MTK_DA_V5.bin", family: "V5" },
  { name: "MTK_DA_V6.bin", family: "V6" }
];

export async function scanBundledDaFiles() {
  return Promise.all(DA_FILES.map(async entry => {
    const url = new URL("../../loaders/" + entry.name, import.meta.url);
    try {
      const response = await fetch(url, { method: "HEAD", cache: "no-store" });
      const size = Number(response.headers.get("content-length") || 0);
      return {
        ...entry,
        available: response.ok,
        size,
        sizeLabel: size ? (size / 1048576).toFixed(2) + " MiB" : "size unknown",
        url: url.href
      };
    } catch (error) {
      return {
        ...entry,
        available: false,
        size: 0,
        sizeLabel: "unavailable",
        error: error.message,
        url: url.href
      };
    }
  }));
}
