// The one entry point the Hub uses to reach the QQ protocol side:
// `qqPlatform.call(operationId, params, { signal, timeoutMs })`.
//
// It resolves the operation through the active backend's routes (see
// qq-platform-backends.js) and returns the same shape a OneBot action call
// always had: { ok, status, body, endpoint, error }, plus `operation` and
// `backend`. Unsupported operations resolve to { ok: false, unsupported: true }
// without a request. Transport errors still throw, as before.
//
// With backend "auto" the protocol side is identified from get_version_info
// before the first call and again after a failed detection (30 s back-off).

import { QQ_PLATFORM_OPERATIONS, isQqPlatformOperation } from "./qq-platform-operations.js";
import {
  QQ_PLATFORM_BACKENDS,
  detectQqPlatformBackendId,
  getQqPlatformBackend,
  normalizeQqPlatformBackendId
} from "./qq-platform-backends.js";

const DETECTION_RETRY_MS = 30_000;
const DETECTION_TIMEOUT_MS = 2_500;

export function createQqPlatformClient({
  backend = "auto",
  postAction,
  socialBridge = null,
  backends = QQ_PLATFORM_BACKENDS,
  now = () => Date.now()
} = {}) {
  if (typeof postAction !== "function") throw new TypeError("postAction is required");
  const configured = String(backend || "auto").trim().toLowerCase() === "auto"
    ? "auto"
    : normalizeQqPlatformBackendId(backend);
  if (!configured) throw new TypeError(`Unknown QQ platform backend: ${backend}`);

  const state = {
    detectedId: "",
    appName: "",
    appVersion: "",
    lastDetectionAt: 0,
    lastDetectionError: "",
    detection: null
  };

  function lookupBackend(id) {
    return backends[id] || getQqPlatformBackend(id) || backends.onebot11;
  }

  function activeBackend() {
    if (configured !== "auto") return lookupBackend(configured);
    return lookupBackend(state.detectedId || "onebot11");
  }

  function bridgeConfigured() {
    return Boolean(socialBridge?.configured && typeof socialBridge.request === "function");
  }

  function routeUsable(route) {
    if (!route) return false;
    if (route.bridge) return bridgeConfigured();
    return true;
  }

  function routesFor(operationId, selected = activeBackend()) {
    const route = selected.routes?.[operationId];
    if (!route) return [];
    return (Array.isArray(route) ? route : [route]).filter(routeUsable);
  }

  function applyVersionInfo(data = {}) {
    const detectedId = detectQqPlatformBackendId(data);
    state.appName = String(data?.app_name || data?.appName || "").slice(0, 80);
    state.appVersion = String(data?.app_version || data?.appVersion || data?.version || "").slice(0, 80);
    if (detectedId) state.detectedId = detectedId;
    state.lastDetectionAt = now();
    state.lastDetectionError = detectedId ? "" : "get_version_info returned no app_name";
    return detectedId;
  }

  async function detect({ force = false } = {}) {
    if (!force && state.detectedId) return state.detectedId;
    if (!force && state.lastDetectionAt && now() - state.lastDetectionAt < DETECTION_RETRY_MS) return state.detectedId;
    if (state.detection) return state.detection;
    state.detection = (async () => {
      try {
        const result = await postAction("get_version_info", {}, { signal: AbortSignal.timeout(DETECTION_TIMEOUT_MS) });
        if (!result?.ok) throw new Error(result?.error || `HTTP ${result?.status ?? "?"}`);
        return applyVersionInfo(result.body?.data || {});
      } catch (error) {
        state.lastDetectionAt = now();
        state.lastDetectionError = String(error?.message || error || "detection failed").slice(0, 200);
        return state.detectedId;
      } finally {
        state.detection = null;
      }
    })();
    return state.detection;
  }

  function supports(operationId) {
    assertOperation(operationId);
    return routesFor(operationId).length > 0;
  }

  async function call(operationId, params = {}, options = {}) {
    assertOperation(operationId);
    if (configured === "auto" && !state.detectedId) await detect();
    const selected = activeBackend();
    const routes = routesFor(operationId, selected);
    if (!routes.length) return unsupportedResult(operationId, selected);
    const attempts = [];
    for (let index = 0; index < routes.length; index += 1) {
      const route = routes[index];
      const last = index === routes.length - 1;
      let result;
      try {
        result = await runRoute(route, params, options);
      } catch (error) {
        // A thrown write may still have happened; only reads and routes
        // marked continueOnError move on to the next route.
        if (last || !(route.continueOnError || !QQ_PLATFORM_OPERATIONS[operationId].write)) throw error;
        result = { ok: false, status: null, body: {}, endpoint: route.action || route.bridge || null, error: String(error?.message || error) };
      }
      if (result === null) continue;
      const finished = { ...result, operation: operationId, backend: selected.id };
      attempts.push(finished);
      if (finished.ok) return attempts.length > 1 ? { ...finished, attempts } : finished;
      if (route.bridge && !finished.unavailable) break;
    }
    if (!attempts.length) return unsupportedResult(operationId, selected);
    const failure = attempts.at(-1);
    return attempts.length > 1 ? { ...failure, attempts } : failure;
  }

  async function runRoute(route, params, options) {
    if (typeof route.local === "function") {
      const data = await route.local(params);
      return { ok: true, status: 200, body: { status: "ok", retcode: 0, data }, endpoint: "local", error: "" };
    }
    if (route.bridge) {
      const payload = typeof route.payload === "function" ? route.payload(params) : params;
      const result = await socialBridge.request(route.bridge, payload);
      return typeof route.response === "function" ? route.response(result, params) : result;
    }
    let action = route.action;
    let payload = typeof route.payload === "function" ? route.payload(params) : params;
    if (typeof route.resolve === "function") {
      const resolved = route.resolve(params);
      if (!resolved?.action) return null;
      action = resolved.action;
      payload = resolved.payload ?? params;
    }
    const result = await postAction(action, payload, options);
    const normalized = { ...result, endpoint: result?.endpoint || action };
    // A protocol side without this action (an older build, a missing plugin)
    // answers 404 / retcode 1404: report it like any unsupported operation.
    if (!normalized.ok && (normalized.status === 404 || Number(normalized.body?.retcode) === 1404)) {
      normalized.unsupported = true;
    }
    return typeof route.response === "function" ? route.response(normalized, params) : normalized;
  }

  function describe() {
    const selected = activeBackend();
    const unsupported = Object.keys(QQ_PLATFORM_OPERATIONS).filter((id) => routesFor(id, selected).length === 0);
    return {
      configured,
      active: selected.id,
      label: selected.label,
      detected: configured === "auto" ? Boolean(state.detectedId) : null,
      appName: state.appName || null,
      appVersion: state.appVersion || null,
      lastDetectionError: state.lastDetectionError || null,
      socialBridge: bridgeConfigured(),
      unsupported
    };
  }

  return {
    call,
    supports,
    detect,
    applyVersionInfo,
    describe,
    get configured() {
      return configured;
    },
    get backendId() {
      return activeBackend().id;
    },
    get backendLabel() {
      return activeBackend().label;
    }
  };
}

function assertOperation(operationId) {
  if (!isQqPlatformOperation(operationId)) throw new TypeError(`Unknown QQ platform operation: ${operationId}`);
}

function unsupportedResult(operationId, backend) {
  return {
    ok: false,
    unsupported: true,
    status: null,
    body: {},
    endpoint: null,
    operation: operationId,
    backend: backend.id,
    error: `当前 QQ 协议端（${backend.label}）不支持这个操作（${operationId}）。`
  };
}
