# MTKWeb

MTKWeb is a browser-based MediaTek USB toolkit. It ports selected `mtkclient` protocol logic from Python to JavaScript and uses WebUSB for direct communication from Chrome or Edge.

The project is still under active porting. It is **not yet a complete replacement for MTKClient** and has not been validated on a physical phone.

## Current implementation

- Pure HTML, CSS and JavaScript modules. No Python runtime, local service, or backend.
- WebUSB discovery for MediaTek VID `0x0E8D`.
- BROM and supported Preloader USB handshake flows, including CDC 921600 8N1 configuration, RTS, and byte-echo synchronization.
- Expanded chip database with 89 MediaTek hardware profiles extracted from MTKClient's `brom_config.py`. HW Code and DA Code are treated separately.
- Preloader initialization: HW Code, HW/SW version, Target Config security flags, Bootloader/BROM versions, Preloader capabilities, MEID, SoC ID, watchdog initialization, and IoT fallback handling.
- Preloader register access helpers, `SEND_DA`, `JUMP_DA`, USBDL reset-to-BROM flag setup, and MTKClient crash mode sequencing.
- Bundled DA header parsing and matching, with a fallback to full download if a partial HTTP Range response does not contain the full DA table.
- XFlash DA Stage 1 and Stage 2 path, including storage capability queries.
- XFlash eMMC, UFS, NAND and NOR storage information parsing.
- XFlash raw-range read, write and erase/format commands.
- GPT header and partition table parsing with CRC validation.

## Current support boundaries

| Area | Status |
|---|---|
| BROM / Preloader transport | Initial WebUSB port |
| Chip identification | 89 hardware profiles; unknown chips are reported as unknown |
| Preloader initialization | Main BROM/Preloader identification flow ported; some chip-specific branches remain incomplete |
| `SEND_DA` / `JUMP_DA` | Implemented as protocol functions |
| MTKClient crash modes 0–3 | Implemented as a reconnect coordinator; browser permission and hardware behavior vary |
| XFlash DA Stage 1 / Stage 2 | Initial port; physical-device validation pending |
| XFlash read / write / erase | Implemented for the XFlash path; physical-device validation pending |
| GPT | GPT parser and XFlash discovery |
| Legacy DA mode | Not ported yet |
| XML / DA V6 mode | Not ported yet |
| Full SLA challenge handling | Not ported |
| Device-specific DA patching and advanced security workflows | Not ported |
| META, RPMB-specific commands, key generation and other MTKClient utilities | Not ported |

A V6/XML DA is identified and deliberately not sent through the XFlash engine. Legacy and XML DA modes need their own protocol implementations; XFlash commands must not be reused for those modes.

## Run

Open the GitHub Pages site:

- https://featuredpr0ject.github.io/MTKWeb/

Use Chrome or Edge on HTTPS. WebUSB requires the user to grant USB access. On Windows, the selected MediaTek USB interface must be bound to a WebUSB-compatible driver such as WinUSB. A driver change can affect desktop MTK tools that expect a different driver.

For local development, serve the repository from localhost, for example:

```powershell
npx serve .
```

Do not open `index.html` directly from a `file://` URL.

## Important safety notes

- DA execution, read, write and erase have **not** been tested on a physical device in this development session. Mock transport tests only validate selected framing and parsing logic.
- A successful USB handshake does not prove that a DA is compatible with the device.
- Use a DA and matching Preloader from the device's exact firmware. For a BROM connection, XFlash Stage 2 may require the matching EMI data extracted from that Preloader.
- Write and erase permanently change storage. Confirm the selected storage, partition, address and image before proceeding. Keep a verified backup.
- If Target Config security flags cannot be read, XFlash read/write/erase operations are blocked.
- MTKWeb does not generate authentication credentials or bypass SLA/DAA. Supply only valid authorization or certificate files issued for the device.
- A browser may not automatically regain access when a device re-enumerates under a different USB product ID. Use the reselect-device action if the browser no longer exposes it.

## Upstream reference and licensing

MTKWeb references and adapts protocol logic from [bkerler/mtkclient](https://github.com/bkerler/mtkclient), licensed under GNU GPL-3.0. MTKWeb is licensed under **GNU GPL version 3.0**; see [LICENSE](LICENSE).

Preserve upstream copyright and license notices when modifying or redistributing adapted code. Mark modified versions and provide the corresponding source as required by GPL-3.0. DA loader binaries may have separate redistribution terms; the repository license does not automatically grant rights to redistribute every binary loader.
