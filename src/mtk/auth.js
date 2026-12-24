const MAX_AUTH_FILE_SIZE = 16 * 1024 * 1024;

export async function readAuthorizedFile(file, kind) {
  if (!file || typeof file.arrayBuffer !== "function") {
    throw new Error("Choose an OEM-provided " + kind + " file.");
  }
  if (!Number.isSafeInteger(file.size) || file.size < 1 || file.size > MAX_AUTH_FILE_SIZE) {
    throw new Error(kind + " file must be between 1 byte and 16 MiB.");
  }
  const data = new Uint8Array(await file.arrayBuffer());
  if (data.byteLength !== file.size || data.byteLength < 1) {
    throw new Error(kind + " file could not be read completely.");
  }
  if (!globalThis.crypto?.subtle) {
    throw new Error("Web Crypto is unavailable; cannot calculate the file fingerprint.");
  }
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", data));
  const sha256 = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
  return { data, size: data.byteLength, sha256, name: file.name || kind };
}

export function formatFingerprint(value) {
  return String(value || "").match(/.{1,4}/g)?.join(":") || "";
}
