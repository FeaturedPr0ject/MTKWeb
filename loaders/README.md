# Upstream MediaTek DA loaders

MTKWeb fetches DA binaries directly from the public MTKClient repository at runtime:

https://github.com/bkerler/mtkclient/tree/main/mtkclient/Loader

The DA binaries are intentionally not duplicated in this repository. The browser checks upstream availability and downloads only the loader selected by the user into memory.

The current implementation does not yet parse DA headers, automatically select a compatible DA, upload the DA to a phone, or execute it. Those steps require a tested JavaScript port of MTKClient's DA configuration and USB transport logic.

Respect the upstream project's license and the terms applying to bundled binary files.
