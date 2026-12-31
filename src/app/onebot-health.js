import { isStartingError, probeQqLogin } from "../infrastructure/qq-platform/qq-login-status.js";

const startupGraceMs = 45_000;
const retryMs = 3_000;

// The receiver starts before the protocol side. While its port is still
// opening, show a pending state and recheck even if no dashboard is open.
export function createOneBotHealthCheck({
  maintenance, platform, ttlMs, logger, onIdentity, shutdownSignal,
  now = Date.now, schedule = setTimeout
}) {
  const startupDeadline = Date.parse(maintenance.startedAt) + startupGraceMs;
  let pending = null;
  let timer;
  shutdownSignal?.addEventListener("abort", () => clearTimeout(timer), { once: true });

  async function check({ force = false } = {}) {
    if (shutdownSignal?.aborted) return maintenance.oneBot;
    if (pending) return pending;
    const previous = maintenance.oneBot;
    const ttl = previous.ok ? ttlMs : Math.min(ttlMs, retryMs);
    if (!force && now() - Date.parse(previous.lastCheckedAt) < ttl) return previous;
    clearTimeout(timer);
    pending = run(previous).finally(() => { pending = null; });
    return pending;
  }

  async function run(previous) {
    let identity;
    try {
      if (platform.configured === "auto" && !previous.ok && previous.lastCheckedAt) {
        await platform.detect({ force: true });
      }
      identity = await probeQqLogin(platform);
    } catch (error) {
      if (shutdownSignal?.aborted) return previous;
      const at = now();
      const starting = (!previous.lastCheckedAt || previous.starting === true)
        && at < startupDeadline && isStartingError(error);
      maintenance.oneBot = {
        ...previous, ok: false, starting, lastCheckedAt: new Date(at).toISOString(),
        lastError: starting ? null : error.message, platform: platform.describe()
      };
      if (starting) {
        timer = schedule(() => check({ force: true }), Math.min(retryMs, startupDeadline - at));
        timer.unref?.();
      } else if (previous.ok || previous.lastError !== error.message) {
        logger.warn("OneBot health check failed", { error }, "onebot");
      }
      return maintenance.oneBot;
    }
    if (shutdownSignal?.aborted) return previous;
    const current = {
      ...identity, ok: true, starting: false, lastCheckedAt: new Date(now()).toISOString(),
      lastError: null, platform: platform.describe()
    };
    maintenance.oneBot = current;
    if (!previous.ok || previous.selfId !== current.selfId) {
      logger.info("OneBot health check succeeded", {
        ...identity, platform: current.platform.active, appName: current.platform.appName,
        appVersion: current.platform.appVersion
      }, "onebot");
    }
    try {
      await onIdentity(current);
    } catch (error) {
      logger.warn("QQ self persona refresh failed", { error }, "learning");
    }
    return current;
  }

  return check;
}
