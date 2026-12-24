# Preloader and EMI lookup

MTKWeb searches the live public Preloader directory maintained by the upstream MTKClient project:

- Repository: https://github.com/bkerler/mtkclient
- Directory: mtkclient/Loader/Preloader

## Automatic lookup

1. Read the target MediaTek HW Code from BROM.
2. Query the GitHub directory and find filenames with the exact four-digit HW Code prefix.
3. Download only matching candidates and extract/validate their EMI payloads.
4. If no direct HW Code candidate is available, XFlash Stage 2 reads the eMMC CID and searches full Preloader images in the GitHub catalog for a CID match.
5. If GitHub is unavailable, MTKWeb falls back to its own small catalog.

The user does not need to select or upload a local firmware Preloader folder.

**Important:** a filename/HW Code match identifies a chipset family, not necessarily the exact board, DRAM vendor, or firmware build. The CID fallback is stronger when a full Preloader image contains the device CID, but neither method guarantees successful DRAM initialization. If multiple different EMI payloads match, MTKWeb stops instead of guessing.

## Safety

- These files are used for EMI extraction and RAM initialization research only.
- Do not flash or write Preloader files to a device.
- Finding an EMI section does not prove DA Stage 1 or Stage 2 compatibility.
- Binary redistribution may have separate copyright or licensing restrictions; MTKWeb downloads upstream files at runtime instead of mirroring the upstream catalog.
- If the online catalog cannot establish a safe match, initialization stops with an error. No local folder is required.

Accepted extensions include .bin and .img.
