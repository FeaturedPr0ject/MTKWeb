# Preloader and EMI payloads

This directory stores MediaTek preloader-related payloads used by MTKWeb for inspection and automatic EMI extraction.

## Supported inputs

- Full preloader or firmware images, when their format is recognized.
- MTKClient `MTK_BLOADER_INFO_v*` metadata files that contain an `MTK_BIN` section. For this format, the EMI payload starts at the marker offset plus `0x0C`, following MTKClient's extraction logic.

A small file is not automatically invalid: validate its header, marker, lengths, and extracted EMI bytes before using it.

## Safety

- These files are for parsing and RAM initialization research only.
- Do not flash or write these files to a device.
- Prefer payloads from the exact device and firmware version.
- Keep original files unchanged and reject malformed or out-of-bounds sections.
- Do not assume that finding an EMI section proves DA Stage 1 or Stage 2 is compatible.
- Binary redistribution may have separate copyright or licensing restrictions; only include files that may legally be redistributed.

Accepted extensions may include `.bin` and `.img`.
