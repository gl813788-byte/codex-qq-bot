import { readResponseJson } from "../../bounded-stream.js";

// Shared transport for the Hub and controller. Only the QQ platform client
// chooses an action. Uploads can extend the configured request deadline.
export function createOneBotPostAction({ oneBotApiBase, oneBotRequestTimeoutMs, oneBotAccessToken }) {
  return async function postAction(endpoint, payload, { signal, timeoutMs } = {}) {
    const timeout = AbortSignal.timeout(Math.max(oneBotRequestTimeoutMs, Number(timeoutMs) || 0));
    const headers = new Headers({ "content-type": "application/json" });
    if (oneBotAccessToken) headers.set("authorization", `Bearer ${oneBotAccessToken}`);
    const response = await fetch(`${oneBotApiBase}/${String(endpoint || "").replace(/^\/+/, "")}`, {
      method: "POST", headers, body: JSON.stringify(payload ?? {}),
      signal: mergeAbortSignals(signal, timeout)
    });
    const body = await readResponseJson(response).catch(() => ({}));
    return {
      ok: response.ok && (body.status == null || body.status === "ok"),
      status: response.status,
      body,
      endpoint,
      error: body.message || body.wording || body.error
    };
  };
}

export function mergeAbortSignals(...signals) {
  const activeSignals = signals.filter(Boolean);
  if (activeSignals.length <= 1) return activeSignals[0];
  if (typeof AbortSignal.any === "function") return AbortSignal.any(activeSignals);

  const controller = new AbortController();
  const abort = () => controller.abort();
  for (const signal of activeSignals) {
    if (signal.aborted) {
      controller.abort();
      break;
    }
    signal.addEventListener("abort", abort, { once: true });
  }
  return controller.signal;
}
