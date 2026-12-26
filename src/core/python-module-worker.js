let pyodide = null;
let sequence = 0;
const pending = new Map();

function callCore(method, args = []) {
  sequence += 1;
  const id = "python-" + sequence;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    self.postMessage({ type: "request", id, method, args });
  });
}

function validateWorkerPath(path) {
  if (typeof path !== "string" || path.length === 0 || path.length > 240 ||
      path.startsWith("/") || path.includes("\\") || path.includes(":") || path.includes("\0")) {
    throw new Error("Invalid Python package path.");
  }
  const segments = path.split("/");
  if (segments.some(segment =>
    !segment ||
    segment === "." ||
    segment === ".." ||
    segment === "__pycache__" ||
    !/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(segment)
  )) {
    throw new Error("Invalid Python package path.");
  }
  return path;
}

async function initializePython(message) {
  importScripts(message.pyodideIndexURL + "pyodide.js");
  pyodide = await loadPyodide({ indexURL: message.pyodideIndexURL });
  pyodide.setStdout({
    batched: text => self.postMessage({ type: "console", stream: "stdout", text })
  });
  pyodide.setStderr({
    batched: text => self.postMessage({ type: "console", stream: "stderr", text })
  });
  const pythonPackages = message.pythonPackages ?? [];
  if (!Array.isArray(pythonPackages) || pythonPackages.some(name => name !== "pycryptodome")) {
    throw new Error("Unsupported Pyodide package request.");
  }
  if (pythonPackages.length) await pyodide.loadPackage(pythonPackages);

  const api = {
    device: {
      getInfo: () => callCore("device.getInfo"),
      getChip: () => callCore("device.getChip"),
      getSecurity: () => callCore("device.getSecurity")
    },
    da: {
      connect: directory => callCore("da.connect", [directory]),
      configure: () => callCore("da.configure")
    },
    storage: {
      read: options => callCore("storage.read", [options])
    },
    logger: {
      info: (text, context) => callCore("logger.info", [text, context]),
      warn: (text, context) => callCore("logger.warn", [text, context]),
      error: (text, context) => callCore("logger.error", [text, context])
    },
    progress: {
      update: value => callCore("progress.update", [value])
    }
  };
  pyodide.globals.set("mtk_api", api);

  await pyodide.runPythonAsync([
    "import asyncio",
    "import base64",
    "import builtins",
    "import logging",
    "import os",
    "import sys",
    "import types",
    "import inspect",
    "builtins.__mtkweb_api = None",
    "class _Device:",
    "    async def get_info(self):",
    "        return await mtk_api.device.getInfo()",
    "    async def get_chip(self):",
    "        return await mtk_api.device.getChip()",
    "    async def get_security(self):",
    "        return await mtk_api.device.getSecurity()",
    "class _Logger:",
    "    async def info(self, message, context=None):",
    "        return await mtk_api.logger.info(message, context)",
    "    async def warn(self, message, context=None):",
    "        return await mtk_api.logger.warn(message, context)",
    "    async def error(self, message, context=None):",
    "        return await mtk_api.logger.error(message, context)",
    "class _Progress:",
    "    async def update(self, percent, message=None):",
    "        payload = {\"percent\": percent}",
    "        if message is not None:",
    "            payload[\"message\"] = message",
    "        return await mtk_api.progress.update(payload)",
    "class _Da:",
    "    async def connect(self, directory=\".\"):",
    "        return await mtk_api.da.connect(directory)",
    "    async def configure(self):",
    "        return await mtk_api.da.configure()",
    "class _Storage:",
    "    async def read(self, start, sectors, parttype=\"user\"):",
    "        result = await mtk_api.storage.read({\"start\": start, \"sectors\": sectors, \"parttype\": parttype})",
    "        return base64.b64decode(result[\"data\"])",
    "class _Api:",
    "    device = _Device()",
    "    logger = _Logger()",
    "    progress = _Progress()",
    "    da = _Da()",
    "    storage = _Storage()",
    "mtk = _Api()",
    "builtins.__mtkweb_api = mtk",
    "def _mtkweb_package(name):",
    "    module = types.ModuleType(name)",
    "    module.__path__ = []",
    "    sys.modules[name] = module",
    "    if \".\" in name:",
    "        parent_name, child_name = name.rsplit(\".\", 1)",
    "        setattr(sys.modules[parent_name], child_name, module)",
    "    return module",
    "_mtkclient = _mtkweb_package(\"mtkclient\")",
    "_library = _mtkweb_package(\"mtkclient.Library\")",
    "_config_package = _mtkweb_package(\"mtkclient.config\")",
    "_da_package = _mtkweb_package(\"mtkclient.Library.DA\")",
    "class MtkConfig:",
    "    def __init__(self, loglevel=logging.INFO, gui=None, guiprogress=None, **kwargs):",
    "        self.loglevel = loglevel",
    "        self.gui = gui",
    "        self.guiprogress = guiprogress",
    "        self.loader = None",
    "        self.preloader_filename = None",
    "        self.preloader = None",
    "        for key, value in kwargs.items():",
    "            setattr(self, key, value)",
    "class Mtk:",
    "    def __init__(self, config=None, loglevel=logging.INFO, serialportname=None):",
    "        if serialportname is not None:",
    "            raise RuntimeError(\"Serial ports are not available through the MTKWeb Python adapter.\")",
    "        self.config = config or MtkConfig(loglevel=loglevel)",
    "        self.loglevel = loglevel",
    "        self.serialportname = None",
    "        self.api = builtins.__mtkweb_api",
    "class ErrorHandler:",
    "    def __init__(self, *args, **kwargs):",
    "        self.args = args",
    "        self.kwargs = kwargs",
    "    def error(self, message):",
    "        logging.error(message)",
    "    def warning(self, message):",
    "        logging.warning(message)",
    "class DaHandler:",
    "    def __init__(self, mtk, loglevel=logging.INFO):",
    "        self.mtk = mtk",
    "        self.loglevel = loglevel",
    "    async def connect(self, mtk, directory=\".\"):",
    "        await mtk.api.da.connect(directory)",
    "        return mtk",
    "    async def configure_da(self, mtk):",
    "        await mtk.api.da.configure()",
    "        return mtk",
    "    async def da_rs(self, start=0, sectors=1, filename=\"\", parttype=\"user\", display=False):",
    "        if not isinstance(start, int) or isinstance(start, bool) or start < 0:",
    "            raise ValueError(\"start must be a non-negative integer.\")",
    "        if not isinstance(sectors, int) or isinstance(sectors, bool) or sectors < 1 or sectors > 0x4000:",
    "            raise ValueError(\"sectors must be between 1 and 0x4000.\")",
    "        if parttype != \"user\":",
    "            raise ValueError(\"Only the user storage region is supported by this adapter.\")",
    "        output = bytearray()",
    "        offset = 0",
    "        while offset < sectors:",
    "            count = min(0x800, sectors - offset)",
    "            output.extend(await self.mtk.api.storage.read(start + offset, count, parttype))",
    "            offset += count",
    "        data = bytes(output)",
    "        if filename:",
    "            with open(filename, \"wb\") as output_file:",
    "                output_file.write(data)",
    "        if display:",
    "            print(\"Read \" + str(len(data)) + \" bytes from user storage.\")",
    "        return data",
    "_config_module = types.ModuleType(\"mtkclient.config.mtk_config\")",
    "_config_module.MtkConfig = MtkConfig",
    "sys.modules[_config_module.__name__] = _config_module",
    "_config_package.mtk_config = _config_module",
    "_error_module = types.ModuleType(\"mtkclient.Library.error\")",
    "_error_module.ErrorHandler = ErrorHandler",
    "sys.modules[_error_module.__name__] = _error_module",
    "_library.error = _error_module",
    "_mtk_module = types.ModuleType(\"mtkclient.Library.mtk_class\")",
    "_mtk_module.Mtk = Mtk",
    "sys.modules[_mtk_module.__name__] = _mtk_module",
    "_library.mtk_class = _mtk_module",
    "_da_module = types.ModuleType(\"mtkclient.Library.DA.mtk_da_handler\")",
    "_da_module.DaHandler = DaHandler",
    "sys.modules[_da_module.__name__] = _da_module",
    "_da_package.mtk_da_handler = _da_module",
    "_mtkclient.Mtk = Mtk",
    "_mtkclient.MtkConfig = MtkConfig"
  ].join("\n"));
}

async function runPythonEntry(message) {
  if (!message.files || typeof message.files !== "object" || Array.isArray(message.files)) {
    await pyodide.runPythonAsync(message.source);
    return;
  }
  if (typeof message.entry !== "string" || !Object.hasOwn(message.files, message.entry)) {
    throw new Error("Python package entry file is missing.");
  }
  const names = Object.keys(message.files);
  if (names.length === 0 || names.length > 256) {
    throw new Error("Python package file count is invalid.");
  }
  const root = "/mtkweb/module";
  pyodide.FS.mkdirTree(root);
  for (const name of names) {
    validateWorkerPath(name);
    const content = message.files[name];
    if (typeof content !== "string") throw new Error("Python package files must contain text.");
    const fullPath = root + "/" + name;
    const slash = fullPath.lastIndexOf("/");
    pyodide.FS.mkdirTree(fullPath.slice(0, slash));
    pyodide.FS.writeFile(fullPath, content, { encoding: "utf8" });
  }
  pyodide.globals.set("__mtkweb_entry_path", root + "/" + message.entry);
  pyodide.globals.set("__mtkweb_module_root", root);
  await pyodide.runPythonAsync([
    "import inspect",
    "import runpy",
    "import sys",
    "if __mtkweb_module_root not in sys.path:",
    "    sys.path.insert(0, __mtkweb_module_root)",
    "_mtkweb_namespace = runpy.run_path(__mtkweb_entry_path, run_name=\"__mtkweb_module__\")",
    "_mtkweb_main = _mtkweb_namespace.get(\"main\")",
    "if callable(_mtkweb_main):",
    "    _mtkweb_result = _mtkweb_main()",
    "    if inspect.isawaitable(_mtkweb_result):",
    "        await _mtkweb_result"
  ].join("\n"));
}

self.onmessage = async event => {
  const message = event.data;
  if (message?.type === "response" && typeof message.id === "string") {
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.ok) request.resolve(message.result);
    else {
      const error = new Error(message.error?.message || "Core API request failed.");
      error.code = message.error?.code || "MODULE_API_ERROR";
      request.reject(error);
    }
    return;
  }

  if (message?.type !== "initialize" || pyodide) return;
  try {
    await initializePython(message);
    self.postMessage({ type: "ready" });
    await runPythonEntry(message);
    self.postMessage({ type: "completed" });
  } catch (error) {
    self.postMessage({
      type: "runtime-error",
      code: error?.code || "PYTHON_RUNTIME_ERROR",
      message: String(error?.message || error).slice(0, 2000)
    });
  }
};
