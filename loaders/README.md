# MediaTek DA loader references

This directory documents upstream loader references. The current web interface does not automatically download, send or execute a DA.

Use the **DA Analyzer** screen to select a DA file from the local computer. Parsing happens in browser memory and only reads the file's metadata and EntryRegion table. The file is not sent to the connected phone.

The optional catalog module in src/da/da-catalog.js can inspect the metadata of catalogued files, but its default behavior is metadata-only. Full binary download requires an explicit includeBinary: true option and is not used by the current interface.

Upstream reference:
https://github.com/bkerler/mtkclient/tree/main/mtkclient/Loader

Respect the upstream project's license and any separate terms applying to vendor binary files. A DA metadata match is not proof of authorization or runtime compatibility.
