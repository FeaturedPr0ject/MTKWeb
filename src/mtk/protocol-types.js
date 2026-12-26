export const DA_MODE_CODE = Object.freeze({
  LEGACY: 3,
  XFLASH: 5,
  XML: 6
});

export function normalizeDaMode(mode) {
  if (mode === 3 || (typeof mode === "string" && mode.trim().toUpperCase() === "LEGACY")) {
    return "LEGACY";
  }
  if (mode === 5 || (typeof mode === "string" && mode.trim().toUpperCase() === "XFLASH")) {
    return "XFLASH";
  }
  if (mode === 6 || (typeof mode === "string" && mode.trim().toUpperCase() === "XML")) {
    return "XML";
  }
  return "UNKNOWN";
}

export function daModeToCode(mode) {
  const normalized = normalizeDaMode(mode);
  return normalized === "UNKNOWN" ? null : DA_MODE_CODE[normalized];
}

export function daModeToLabel(mode) {
  return normalizeDaMode(mode);
}
