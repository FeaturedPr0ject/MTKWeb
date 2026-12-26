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
    importScripts(message.pyodideIndexURL + "pyodide.js");
    pyodide = await loadPyodide({ indexURL: message.pyodideIndexURL });
    const api = {
      device: {
        getInfo: () => callCore("device.getInfo"),
        getChip: () => callCore("device.getChip"),
        getSecurity: () => callCore("device.getSecurity")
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
    await pyodide.runPythonAsync(`
import asyncio
class _Device:
    async def get_info(self):
        return await mtk_api.device.getInfo()
    async def get_chip(self):
        return await mtk_api.device.getChip()
    async def get_security(self):
        return await mtk_api.device.getSecurity()
class _Logger:
    async def info(self, message, context=None):
        return await mtk_api.logger.info(message, context)
    async def warn(self, message, context=None):
        return await mtk_api.logger.warn(message, context)
    async def error(self, message, context=None):
        return await mtk_api.logger.error(message, context)
class _Progress:
    async def update(self, percent, message=None):
        return await mtk_api.progress.update({"percent": percent, "message": message})
class _Api:
    device = _Device()
    logger = _Logger()
    progress = _Progress()
mtk = _Api()
`);
    self.postMessage({ type: "ready" });
    await pyodide.runPythonAsync(message.source);
    self.postMessage({ type: "completed" });
  } catch (error) {
    self.postMessage({
      type: "runtime-error",
      code: error?.code || "PYTHON_RUNTIME_ERROR",
      message: String(error?.message || error).slice(0, 2000)
    });
  }
};
