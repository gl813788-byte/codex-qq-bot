// Shared by the repository helper and this phone's controller. Check the
// protocol side directly even when the Hub isn't running.
import { setTimeout as delay } from "node:timers/promises";
import { createEnvironmentConfig } from "../src/config/environment.js";
import { createQqPlatformClient } from "../src/infrastructure/qq-platform/qq-platform-client.js";
import { createOneBotPostAction } from "../src/infrastructure/qq-platform/onebot-http.js";
import { probeQqLogin } from "../src/infrastructure/qq-platform/qq-login-status.js";

const config = createEnvironmentConfig();
const platform = createQqPlatformClient({
  backend: config.qqPlatformBackend, postAction: createOneBotPostAction(config)
});
const waitSeconds = Number(process.argv.find((arg) => arg.startsWith("--wait="))?.slice(7)) || 0;
const until = Date.now() + Math.min(45, waitSeconds) * 1000;
for (;;) {
  try {
    const { selfId, nickname } = await probeQqLogin(platform);
    if (process.argv.includes("--details")) {
      console.log(JSON.stringify({ status: "ok", data: { user_id: selfId, nickname } }));
      const version = await platform.call("getVersionInfo", {}, { signal: AbortSignal.timeout(1500) }).catch(() => null);
      if (version?.ok) {
        const { app_name, app_version, protocol_version } = version.body.data || {};
        console.log(JSON.stringify({ app_name, app_version, protocol_version }));
      }
    }
    break;
  } catch {
    if (Date.now() >= until) {
      process.exitCode = 1;
      break;
    }
    await delay(Math.min(1000, until - Date.now()));
  }
}
