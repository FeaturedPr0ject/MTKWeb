# Python modules and MTKClient compatibility

MTKWeb runs Python modules inside Pyodide in a Web Worker. Python packages are delivered as UTF-8 source files and installed into a bounded in-memory filesystem before the entry file is executed.

## Multi-file package format

A Python package provider returns:

```js
{
  manifest: {
    id: "example-python",
    name: "Example Python",
    version: "1.0.0",
    runtime: "python",
    entry: "main.py",
    apiVersion: 1,
    permissions: ["logger"],
    pythonPackages: ["pycryptodome"],
    integrity: "sha256:<package-integrity>"
  },
  source: "print('hello')",
  files: {
    "helpers/__init__.py": "",
    "helpers/text.py": "message = 'hello from a package'"
  }
}
```

The `source` field must exactly match the contents of `files[manifest.entry]`; the loader inserts it when the entry is not repeated in `files`. For multi-file packages, calculate `integrity` with `calculatePythonPackageIntegrity(normalized.files)`. The integrity input is a deterministic JSON encoding of sorted path/content pairs. Existing single-file Python modules continue to use the previous source-only SHA-256 format. The only optional Pyodide package currently allowlisted is `pycryptodome`; declare it in `pythonPackages` to load it before the entry script runs.

Package limits default to 256 files, 1 MiB per file, and 2 MiB total. Paths must be relative POSIX paths and cannot contain parent traversal, hidden cache folders, drive prefixes, or backslashes. Each `trustedModules` pin must lock `id`, `version`, `runtime`, `entry`, `apiVersion`, `permissions`, `pythonPackages`, and `integrity`; a manifest that changes its requested permissions or package list is rejected.

The entry file is executed with the package root on `sys.path`. If it defines a top-level `main` function, the runtime calls it; coroutine results are awaited. This lets modules expose an asynchronous `main` without trying to block the browser event loop. Python stdout and stderr are forwarded through the loader's `onPythonConsole` callback.

## MTKClient compatibility facade

The runtime preloads these import paths:

- `mtkclient.Library.DA.mtk_da_handler.DaHandler`
- `mtkclient.Library.error.ErrorHandler`
- `mtkclient.Library.mtk_class.Mtk`
- `mtkclient.config.mtk_config.MtkConfig`

This is a browser compatibility facade, not a vendored copy of the desktop MTKClient project. It supports configuration, logging, metadata access, and asynchronous DA/read calls through the MTKWeb host bridge. It does not implement PyUSB, PySerial, Qt, arbitrary native extensions, BROM exploit paths, DA authentication bypasses, storage writes, or erase commands.

Browser device APIs are asynchronous. Scripts using the facade must therefore use `async def` and `await` for DA and storage operations. The synchronous desktop script form cannot block a Web Worker waiting for WebUSB promises.

Example adapted from the desktop script:

```python
import logging

from mtkclient.Library.DA.mtk_da_handler import DaHandler
from mtkclient.Library.error import ErrorHandler
from mtkclient.Library.mtk_class import Mtk
from mtkclient.config.mtk_config import MtkConfig


def init(preloader=None, loader=None, serialport=None):
    config = MtkConfig(loglevel=logging.INFO, gui=None, guiprogress=None)
    config.loader = loader
    if preloader is not None:
        config.preloader_filename = preloader
        with open(preloader, "rb") as stream:
            config.preloader = stream.read()
    return Mtk(config=config, loglevel=logging.INFO, serialportname=serialport)


async def connect(mtk, directory="."):
    da_handler = DaHandler(mtk, logging.INFO)
    mtk = await da_handler.connect(mtk, directory)
    if mtk is None:
        return None, None
    mtk = await da_handler.configure_da(mtk)
    return mtk, da_handler


async def main():
    mtk = init(preloader=None, loader=None)
    mtk, da_handler = await connect(mtk)
    if da_handler is None:
        raise RuntimeError("The authenticated DA session could not be established.")
    data = await da_handler.da_rs(
        start=0,
        sectors=0x4000,
        filename="",
        parttype="user",
        display=False
    )
    print(data.hex())
```

## Host bridge contract

A trusted host integration must inject these providers into `ModuleApiBridge`:

- `providers.da.connect(directory)`
- `providers.da.configure()`
- `providers.storage.read({start, sectors, parttype})`

The DA provider must use the device's supported, official authentication and signed DA flow. The bridge does not implement or bypass authentication. A module must declare `device.da.session` before using the DA methods and `storage.read` before reading user storage.

Each storage request is restricted to the `user` region and at most 2048 sectors (1 MiB) of 512 bytes each. The storage provider must return `{data: "<base64>"}` with exactly the requested byte count. The Python facade divides larger reads into bounded requests and caps one `da_rs` call at 0x4000 sectors. No write, erase, arbitrary DA command, or authentication-bypass API is exposed.

The repository's current automated tests exercise the package loader and mocked bridge providers. A real browser/Pyodide test and a host DA provider integration are still required before claiming that the supplied hardware script works end to end.

## Running scripts in the MTKWeb UI

Open the **Python** tab after opening the Manager, choose a project folder, confirm the entry path (normally `main.py`), and press **Run Python**. The editor contents replace the selected entry file before execution. The console forwards Python stdout and stderr, and **Stop** terminates the Worker.

The UI runner uses Pyodide 0.27.7 with the allowlisted `pycryptodome` package. Project files are UTF-8 text only and are limited to 256 files, 1 MiB per file, and 2 MiB total. A project folder is mounted into the Pyodide in-memory filesystem; imports between local `.py` files work through `sys.path`.

The local runner grants only `device.info`, `device.security.read`, `logger`, and `progress`. Device metadata is exposed through read-only providers. It deliberately does not grant `device.da.session` or `storage.read`; the current main app has no authenticated DA provider wired into the Python tab. Therefore the sample's DA connection and storage read calls are blocked until an official, authenticated host provider is implemented. Do not interpret a successful Python import as proof that the device DA session works.

The Worker is an execution boundary for responsiveness, not a hardened security sandbox. Only run Python projects you trust. Arbitrary Python running in Pyodide may use capabilities available in its browser Worker environment; the module permission bridge protects MTKWeb's exposed host APIs, not every possible browser API.
