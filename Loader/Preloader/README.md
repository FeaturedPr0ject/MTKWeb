# Preloader and EMI payloads

This directory contains bundled MediaTek preloader-related payloads used for inspection and automatic EMI extraction.

## Supported inputs

- Full preloader or firmware images, when their format is recognized.
- MTKClient `MTK_BLOADER_INFO_v*` metadata files containing an `MTK_BIN` section. For this format, EMI extraction starts at the marker offset plus `0x0C`, following MTKClient's extraction logic.
- XFlash preloader containers with a recognized EMI header and validated length fields.

MTKWeb maintains a filename catalog in `src/mtk/preloader-catalog.js`. During XFlash Stage 2 initialization it searches for files whose four-digit filename prefix exactly matches the device HW Code, downloads only those candidates, validates their EMI sections, and stops if multiple candidates contain different EMI data.

**Important:** a filename/HW Code match identifies a chipset family, not necessarily the exact board, DRAM vendor, or firmware build. For stronger matching, select the exact device firmware's Preloader folder; MTKWeb can use eMMC CID matching for full preloader images. If no safe match can be established, initialization stops instead of guessing.

## Safety

- These files are for parsing and RAM initialization research only.
- Do not flash or write these files to a device.
- Prefer payloads from the exact device and firmware version.
- Keep original files unchanged and reject malformed or out-of-bounds sections.
- Finding an EMI section does not prove DA Stage 1 or Stage 2 compatibility.
- Binary redistribution may have separate copyright or licensing restrictions; only include files that may legally be redistributed.

Accepted extensions may include `.bin` and `.img`.
