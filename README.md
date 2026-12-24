# MTKWeb

A browser-based MediaTek USB toolkit. The long-term goal is to port the relevant `mtkclient` Python transport and BROM protocol code to JavaScript and use WebUSB for direct device communication.

## Current preview

- Pure HTML, CSS and JavaScript modules.
- Requests permission for a MediaTek USB device (VID `0x0E8D`).
- Opens the selected USB device and displays its USB configurations, interfaces and endpoints.
- Identifies the common MediaTek BROM product ID `0x0003`.
- No Python runtime or local bridge.
- No BROM commands, DA upload, partition read/write, erase or format operations yet.

## Run locally

Serve this folder from localhost. For example, with Node.js installed:

```powershell
npx serve .
```

Open the localhost URL in Chrome or Edge and select **Connect device**. WebUSB requires a secure context (HTTPS or localhost) and user permission.

## Porting roadmap

1. WebUSB device discovery and descriptor inspection.
2. USB transport abstraction (bulk IN/OUT and control transfers).
3. BROM handshake with explicit timeouts and retry handling.
4. Read-only chip identification and protocol response parsing.
5. Read-only partition metadata and backup features after protocol validation.

The first preview intentionally stops after descriptor inspection. USB descriptors differ across devices and drivers; do not assume a fixed interface or endpoint number.

## Upstream reference and licensing

The protocol reference is [bkerler/mtkclient](https://github.com/bkerler/mtkclient), which is licensed under GPL-3.0. This initial preview is an original WebUSB UI/descriptor inspector and does not copy its Python implementation. Before porting source-derived protocol code, keep the required GPL-3.0 notices and make the licensing of the combined project compatible.
