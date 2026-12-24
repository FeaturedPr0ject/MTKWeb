# Preloader payloads

Place user-provided MediaTek preloader files in this directory when testing automatic EMI extraction.

Supported input should be a complete preloader/firmware payload that MTKWeb can inspect. Small loader metadata fragments are not necessarily complete preloaders and must not be treated as EMI data.

## Safety

- Do not flash or write these files to the device.
- Match the preloader to the exact device/firmware where possible.
- Keep original files unchanged.
- MTKWeb must validate the payload and extract EMI only when the format is recognized.
- No proprietary preloader binaries are included in this repository.

Accepted file extensions may include .bin and .img.
