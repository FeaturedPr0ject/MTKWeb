# MTKWeb

MTKWeb is a browser-based MediaTek USB inspection tool built with HTML, CSS and JavaScript modules. It uses WebUSB from Chrome or Edge and adapts selected protocol and metadata logic from [bkerler/mtkclient](https://github.com/bkerler/mtkclient).

This branch currently focuses on **read-only device identification, security reporting, Download Agent metadata analysis and status-code decoding**. It is not a replacement for MTKClient and has not been validated against every physical MediaTek device.

## Current interface

- **Overview** — USB identity, BROM/Preloader handshake and chip metadata.
- **Security** — read-only GET_TARGET_CONFIG flags: SBC, SLA, DAA, certificate requirement, memory-read and memory-write protection, plus other reported flags.
- **DA Analyzer** — parses a locally selected DA file in the browser. Shows legacy/modern format, V5/V6 marker, HW/SW identity and each EntryRegion's file offset, length, load address, start offset and signature length.
- **Error Decoder** — maps BROM/DA, XFlash and Legacy DA status codes using the MTKClient error tables.
- **Lock / Unlock** — retained as a status/interface page. The Lock and Unlock buttons are intentionally non-operational in this build and send no device command.
- **Logs** — connection, query and local analysis messages, together with USB descriptors.

## Read-only safety behavior

- BROM / Preloader detection and identification queries are performed only after the user grants WebUSB access.
- Watchdog initialization, IoT register initialization, MEID/SoC ID reads, AUTH/CERT uploads, DA upload and DA execution are not started by the current interface.
- The Preloader module has a read-only session mode that rejects register writes, reset operations, AUTH/CERT uploads, DA transfer and DA execution.
- The current interface does not expose XFlash storage read, write, erase or format commands.
- DA files selected in DA Analyzer stay in browser memory and are not sent to the connected device.
- A security query failure is displayed as **Unknown**, never interpreted as protection being disabled.
- No SLA/DAA/SBC bypass, exploit payload, signature patch, credential generation or lock-state modification is implemented.

## DA parser notes

The DA parser follows the public MTKClient DAconfig / DA / EntryRegion layout:

- Header length: 0x68 bytes.
- Entry count: little-endian 32-bit value at offset 0x68.
- First entry: offset 0x6C.
- Entry stride: 0xDC for the modern format or 0xD8 for the legacy format, identified using the legacy 0xDADA marker.
- Each EntryRegion record is 20 bytes and contains five little-endian 32-bit values.

The parser validates table boundaries, region count against the entry capacity, region file ranges and signature length. A metadata match does not prove that a DA is authorized, compatible at runtime, or safe to execute.

Reference implementation: [MTKClient daconfig.py](https://github.com/bkerler/mtkclient/blob/main/mtkclient/Library/DA/daconfig.py).

## Run

Open the GitHub Pages site:

- https://featuredpr0ject.github.io/MTKWeb/

Use Chrome or Edge over HTTPS. WebUSB requires the user to grant device access. On Windows, the selected MediaTek USB interface must use a WebUSB-compatible driver such as WinUSB. Changing a driver can affect desktop tools that expect another driver.

For local development, serve the repository from localhost:

    npx serve .

Do not open index.html directly using a file:// URL.

## Tests

The GitHub Actions workflow runs:

- npm test — binary helper, DA parser and status decoder regression tests.
- node --check on JavaScript files under src/.

Passing automated tests verifies parsing and syntax only; it does not prove protocol behavior or hardware compatibility.

## Upstream reference and licensing

MTKWeb adapts selected logic from [bkerler/mtkclient](https://github.com/bkerler/mtkclient), licensed under GNU GPL-3.0. MTKWeb is licensed under **GNU GPL version 3.0**; see [LICENSE](LICENSE).

Preserve upstream copyright and license notices when modifying or redistributing adapted code. Mark modified versions and provide corresponding source as required by GPL-3.0. DA loader binaries and vendor-supplied AUTH/CERT files may have separate terms; the repository license does not automatically grant rights to redistribute them. Do not commit private credentials or customer-specific authentication material.
