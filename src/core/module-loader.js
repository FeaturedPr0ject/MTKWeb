import {
  validateModuleManifest,
  validatePythonPackages
} from "./module-manifest.js";
import { validateModulePermissions } from "./module-permissions.js";
import { JavaScriptModuleRuntime } from "./module-runtime.js";
import { PythonModuleRuntime } from "./python-module-runtime.js";
import {
  calculatePythonPackageIntegrity,
  normalizePythonPackage
} from "./python-package.js";

const MODULE_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const INTEGRITY_PATTERN = /^sha256:[a-f0-9]{64}$/;
const DEFAULT_MAX_SOURCE_BYTES = 2 * 1024 * 1024;

function loaderError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function toSourceBytes(source) {
  if (typeof source !== "string" || source.length === 0) {
    throw loaderError("Module source must be a non-empty string.", "MODULE_SOURCE_INVALID");
  }
  return new TextEncoder().encode(source);
}

function toHex(bytes) {
  return [...new Uint8Array(bytes)]
    .map(value => value.toString(16).padStart(2, "0"))
    .join("");
}

export async function calculateModuleIntegrity(source, subtle = globalThis.crypto?.subtle) {
  if (!subtle || typeof subtle.digest !== "function") {
    throw loaderError("Web Crypto SHA-256 is unavailable.", "MODULE_CRYPTO_UNAVAILABLE");
  }
  const bytes = toSourceBytes(source);
  const digest = await subtle.digest("SHA-256", bytes);
  return "sha256:" + toHex(digest);
}

function normalizeTrustedModules(trustedModules) {
  if (!Array.isArray(trustedModules) || trustedModules.length === 0) {
    throw new TypeError("At least one pinned trusted module is required.");
  }
  const pins = new Map();
  for (const pin of trustedModules) {
    if (!pin || typeof pin.id !== "string" || !MODULE_ID_PATTERN.test(pin.id) ||
        typeof pin.version !== "string" || !INTEGRITY_PATTERN.test(pin.integrity) ||
        (pin.runtime !== "javascript" && pin.runtime !== "python") ||
        typeof pin.entry !== "string" ||
        !Number.isSafeInteger(pin.apiVersion) || pin.apiVersion < 1) {
      throw new TypeError("Each trusted module pin requires id, version, runtime, entry, apiVersion, permissions, pythonPackages, and SHA-256 integrity.");
    }
    if (pins.has(pin.id)) {
      throw new TypeError("Trusted module pins must have unique ids.");
    }
    const permissions = validateModulePermissions(pin.permissions);
    const pythonPackages = validatePythonPackages(pin.pythonPackages ?? []);
    pins.set(pin.id, Object.freeze({
      id: pin.id,
      version: pin.version,
      runtime: pin.runtime,
      entry: pin.entry,
      apiVersion: pin.apiVersion,
      permissions: Object.freeze([...permissions].sort()),
      pythonPackages,
      integrity: pin.integrity
    }));
  }
  return pins;
}

export class ModuleLoader {
  #manager;
  #fetchModule;
  #workerFactory;
  #pythonWorkerFactory;
  #pyodideIndexURL;
  #bridgeFactory;
  #subtle;
  #pins;
  #apiVersion;
  #maxSourceBytes;
  #onPythonConsole;
  #loaded = new Map();
  #loading = new Set();

  constructor({
    moduleManager,
    fetchModule,
    workerFactory,
    pythonWorkerFactory = options => new Worker(new URL("./python-module-worker.js", import.meta.url)),
    pyodideIndexURL = "https://cdn.jsdelivr.net/pyodide/v0.27.7/full/",
    bridgeFactory,
    trustedModules,
    subtle = globalThis.crypto?.subtle,
    apiVersion = 1,
    maxSourceBytes = DEFAULT_MAX_SOURCE_BYTES,
    onPythonConsole = () => {}
  } = {}) {
    if (!moduleManager || typeof moduleManager.register !== "function" ||
        typeof moduleManager.markLoaded !== "function" ||
        typeof moduleManager.enable !== "function" ||
        typeof moduleManager.disable !== "function" ||
        typeof moduleManager.unregister !== "function" ||
        typeof moduleManager.get !== "function") {
      throw new TypeError("A compatible ModuleManager is required.");
    }
    if (typeof fetchModule !== "function") {
      throw new TypeError("A trusted module source provider is required.");
    }
    if (typeof workerFactory !== "function") {
      throw new TypeError("A JavaScript Worker factory is required.");
    }
    if (typeof pythonWorkerFactory !== "function") {
      throw new TypeError("A Python Worker factory is required.");
    }
    if (typeof pyodideIndexURL !== "string" || !/^https:\/\//.test(pyodideIndexURL)) {
      throw new TypeError("Pyodide index URL must use HTTPS.");
    }
    if (typeof bridgeFactory !== "function") {
      throw new TypeError("A Core API bridge factory is required.");
    }
    if (!subtle || typeof subtle.digest !== "function") {
      throw loaderError("Web Crypto SHA-256 is unavailable.", "MODULE_CRYPTO_UNAVAILABLE");
    }
    if (!Number.isSafeInteger(apiVersion) || apiVersion < 1) {
      throw new RangeError("apiVersion must be a positive integer.");
    }
    if (!Number.isSafeInteger(maxSourceBytes) || maxSourceBytes < 1 ||
        maxSourceBytes > 16 * 1024 * 1024) {
      throw new RangeError("maxSourceBytes must be between 1 byte and 16 MiB.");
    }
    if (typeof onPythonConsole !== "function") {
      throw new TypeError("onPythonConsole must be a function.");
    }

    this.#manager = moduleManager;
    this.#fetchModule = fetchModule;
    this.#workerFactory = workerFactory;
    this.#pythonWorkerFactory = pythonWorkerFactory;
    this.#pyodideIndexURL = pyodideIndexURL;
    this.#bridgeFactory = bridgeFactory;
    this.#subtle = subtle;
    this.#pins = normalizeTrustedModules(trustedModules);
    this.#apiVersion = apiVersion;
    this.#maxSourceBytes = maxSourceBytes;
    this.#onPythonConsole = onPythonConsole;
  }

  list() {
    return [...this.#loaded.values()].map(item => Object.freeze({
      manifest: item.manifest,
      runtimeState: item.runtime.state
    }));
  }

  async load(moduleId) {
    if (typeof moduleId !== "string" || !MODULE_ID_PATTERN.test(moduleId)) {
      throw loaderError("Invalid module id.", "MODULE_ID_INVALID");
    }
    if (this.#loaded.has(moduleId)) {
      throw loaderError("Module is already loaded.", "MODULE_ALREADY_LOADED");
    }
    if (this.#loading.has(moduleId)) {
      throw loaderError("Module is already being loaded.", "MODULE_LOAD_IN_PROGRESS");
    }

    this.#loading.add(moduleId);
    let registered = false;
    let runtime = null;

    try {
      const packageData = await this.#fetchModule(Object.freeze({
        moduleId,
        purpose: "load-verified-module"
      }));
      if (!packageData || typeof packageData !== "object") {
        throw loaderError("Module source provider returned an invalid package.", "MODULE_PACKAGE_INVALID");
      }

      const manifest = validateModuleManifest(packageData.manifest);
      if (manifest.id !== moduleId) {
        throw loaderError("Module id does not match the requested id.", "MODULE_ID_MISMATCH");
      }
      if (manifest.apiVersion !== this.#apiVersion) {
        throw loaderError("Module API version is not supported.", "MODULE_API_VERSION_UNSUPPORTED");
      }
      if (!manifest.integrity) {
        throw loaderError("A pinned SHA-256 module integrity value is required.", "MODULE_INTEGRITY_MISSING");
      }

      const pin = this.#pins.get(moduleId);
      const normalizedPermissions = [...manifest.permissions].sort();
      if (!pin ||
          pin.version !== manifest.version ||
          pin.runtime !== manifest.runtime ||
          pin.entry !== manifest.entry ||
          pin.apiVersion !== manifest.apiVersion ||
          pin.integrity !== manifest.integrity ||
          JSON.stringify(pin.permissions) !== JSON.stringify(normalizedPermissions) ||
          JSON.stringify(pin.pythonPackages) !== JSON.stringify(manifest.pythonPackages)) {
        throw loaderError("Module does not match its trusted version, entry, runtime, permissions, package set, and integrity pin.", "MODULE_NOT_TRUSTED");
      }

      let pythonPackage = null;
      let actualIntegrity;
      if (manifest.runtime === "python") {
        pythonPackage = normalizePythonPackage({
          entry: manifest.entry,
          source: packageData.source,
          files: packageData.files
        }, {
          maxTotalBytes: this.#maxSourceBytes
        });
        actualIntegrity = packageData.files === undefined
          ? await calculateModuleIntegrity(packageData.source, this.#subtle)
          : await calculatePythonPackageIntegrity(pythonPackage.files, this.#subtle);
      } else {
        if (packageData.files !== undefined) {
          throw loaderError("Multi-file packages are currently supported only by the Python runtime.", "MODULE_PACKAGE_FORMAT_UNSUPPORTED");
        }
        if (manifest.pythonPackages.length) {
          throw loaderError("Pyodide packages can only be declared by Python modules.", "MODULE_PACKAGE_FORMAT_UNSUPPORTED");
        }
        const sourceBytes = toSourceBytes(packageData.source);
        if (sourceBytes.byteLength > this.#maxSourceBytes) {
          throw loaderError("Module source exceeds the configured size limit.", "MODULE_SOURCE_TOO_LARGE");
        }
        actualIntegrity = await calculateModuleIntegrity(packageData.source, this.#subtle);
      }

      if (actualIntegrity !== manifest.integrity) {
        throw loaderError("Module source SHA-256 does not match its manifest.", "MODULE_INTEGRITY_MISMATCH");
      }

      this.#manager.register(manifest);
      registered = true;
      this.#manager.markLoaded(moduleId);
      this.#manager.enable(moduleId);

      const bridge = this.#bridgeFactory(moduleId, manifest);
      if (!bridge || typeof bridge.handleMessage !== "function") {
        throw loaderError("Core API bridge factory returned an invalid bridge.", "MODULE_BRIDGE_INVALID");
      }

      if (manifest.runtime === "javascript") {
        runtime = new JavaScriptModuleRuntime({
          moduleManager: this.#manager,
          moduleId,
          bridge,
          workerFactory: currentManifest => this.#workerFactory(Object.freeze({
            manifest: currentManifest,
            source: packageData.source
          }))
        });
        await runtime.start();
      } else if (manifest.runtime === "python") {
        runtime = new PythonModuleRuntime({
          moduleManager: this.#manager,
          moduleId,
          bridge,
          pyodideIndexURL: this.#pyodideIndexURL,
          pythonPackages: manifest.pythonPackages,
          onConsole: event => this.#onPythonConsole(Object.freeze({
            moduleId,
            ...event
          })),
          workerFactory: options => this.#pythonWorkerFactory(Object.freeze({
            ...options,
            manifest
          }))
        });
        await runtime.start(pythonPackage);
      } else {
        throw loaderError("Unsupported module runtime.", "MODULE_RUNTIME_UNSUPPORTED");
      }
      const loaded = Object.freeze({ manifest, runtime });
      this.#loaded.set(moduleId, loaded);
      return loaded;
    } catch (error) {
      if (runtime && runtime.state !== "stopped") {
        try {
          await runtime.stop();
        } catch {}
      }
      if (registered) {
        try {
          const record = this.#manager.get(moduleId);
          if (record?.state === "enabled") this.#manager.disable(moduleId);
          this.#manager.unregister(moduleId);
        } catch {}
      }
      throw error;
    } finally {
      this.#loading.delete(moduleId);
    }
  }

  async unload(moduleId) {
    const loaded = this.#loaded.get(moduleId);
    if (!loaded) return false;

    await loaded.runtime.stop();
    this.#manager.unregister(moduleId);
    this.#loaded.delete(moduleId);
    return true;
  }

  async unloadAll() {
    const results = [];
    for (const moduleId of [...this.#loaded.keys()]) {
      results.push(await this.unload(moduleId));
    }
    return results;
  }
}
