# MTKWeb

A browser-based MediaTek USB toolkit. The goal is to port the relevant `mtkclient` transport and BROM protocol logic from Python to JavaScript, using WebUSB for direct communication.

## GitHub Pages

MTKWeb is designed as a static website. No Node.js server, Python runtime, or local bridge is required after deployment.

To publish it:

1. Open the repository **Settings**.
2. Select **Pages** in the sidebar.
3. Under **Build and deployment**, choose **Deploy from a branch**.
4. Select branch `webusb-js-port` and folder `/ (root)`.
5. Save and wait for GitHub Pages to finish publishing.

The published address will normally be:

`https://featuredpr0ject.github.io/MTKWeb/`

If the repository owner or repository name changes, the Pages address may change too.

For local testing, serve the folder from localhost (for example, `npx serve .`). Open it in Chrome or Edge. WebUSB requires HTTPS or localhost and explicit USB permission.

## Current preview

- Pure HTML, CSS and JavaScript modules.
- Requests permission for a MediaTek USB device (VID `0x0E8D`).
- Opens the selected USB device and displays its USB configurations, interfaces and endpoints.
- Identifies the common MediaTek BROM product ID `0x0003`.
- No Python runtime or local bridge.
- No BROM commands, DA upload, partition read/write, erase or format operations yet.

## Porting roadmap

1. WebUSB device discovery and descriptor inspection.
2. USB transport abstraction (bulk IN/OUT and control transfers).
3. BROM handshake with explicit timeouts and retry handling.
4. Read-only chip identification and protocol response parsing.
5. Read-only partition metadata and backup features after protocol validation.

The first preview intentionally stops after descriptor inspection. USB descriptors differ across devices and drivers; do not assume a fixed interface or endpoint number. WebUSB support also depends on the browser and operating-system USB driver.

## Upstream reference and licensing

MTKWeb references [bkerler/mtkclient](https://github.com/bkerler/mtkclient), which is licensed under GPL-3.0. The project is licensed under **GNU GPL version 3.0**. When incorporating or adapting upstream code, preserve its copyright and license notices, identify modified files, and provide the corresponding source as required by GPL-3.0.

This repository's initial WebUSB UI and descriptor-inspection code was written for MTKWeb. Ported or adapted upstream components must retain their original attribution and notices.

See [LICENSE](LICENSE) for the full license text.
