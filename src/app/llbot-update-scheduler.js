import { execFile } from "node:child_process";
import { promisify } from "node:util";

const runFile = promisify(execFile);
const minute = 60_000;

// Only the local controller opts in. Never expose its path, credentials or
// raw output to the dashboard, QQ, or agent tools. The controller owns the
// persistent check interval, installation window, lock and rollback.
async function runController(controller) {
  const { HOME, PATH, LANG, TZ } = process.env;
  const { stdout } = await runFile(controller, ["llbot-update", "auto"], {
    env: { HOME, PATH, LANG, TZ }, maxBuffer: 32 * 1024
  });
  return JSON.parse(stdout).outcome;
}

export function createLlbotUpdateScheduler({
  controller, acquire, ready, onResult, run = runController, now = Date.now
}) {
  let busy = false;
  let next = now() + 5 * minute;
  async function tick() {
    if (!controller || busy || now() < next || !ready()) return;
    busy = true;
    next = now() + 15 * minute;
    let slot;
    try {
      slot = await acquire();
      if (!ready()) return;
      const result = await run(controller);
      if (["current", "updated", "pending", "deferred", "incompatible", "rolled-back", "failed"].includes(result)) {
        onResult(result);
      }
    } catch (error) {
      if (error?.code !== "CODEX_HOST_BUSY") onResult("failed");
    } finally {
      slot?.release();
      busy = false;
    }
  }
  return { tick };
}
