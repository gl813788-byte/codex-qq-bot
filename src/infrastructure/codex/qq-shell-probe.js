import { isAndroidHost } from "../agent/agent-process-gate.js";

// PRoot can run the CLI while bubblewrap cannot start even /bin/true.
// Use the already supervised App Server and the turn's exact sandbox. The
// probe never contains user input and never asks for elevated permissions.
export function createQqShellProbe({ android = isAndroidHost(), logger } = {}) {
  if (!android) return null;
  const checks = new Map();
  return async (request, { cwd, sandboxPolicy }) => {
    const type = sandboxPolicy?.type;
    if (!cwd || !["workspaceWrite", "readOnly"].includes(type)) return true;
    if (!checks.has(type)) {
      const check = request("command/exec", {
        command: ["/bin/true"], cwd, sandboxPolicy, timeoutMs: 3000
      }).then((result) => {
        if (!Number.isInteger(result?.exitCode)) return true;
        const available = result.exitCode === 0;
        if (!available) {
          logger?.info?.("Codex sandbox shell unavailable", {
            operation: "agent.shell_probe", engine: "codex", sandbox: type,
            exitCode: result.exitCode, outcome: "disabled"
          }, "agent");
        }
        return available;
      }, () => {
        // A cancelled turn or an older server lacking command/exec does
        // not establish that the sandbox is broken.
        checks.delete(type);
        return true;
      });
      checks.set(type, check);
    }
    return checks.get(type);
  };
}

export const QQ_NO_SHELL_INSTRUCTIONS = [
  "当前设备的沙箱无法运行命令。不要调用 shell、exec_command 或反复换命令尝试。",
  "优先用本轮提供的 QQ 工具完成任务，缺少能力时如实说明。",
  "仅当已验证主人直接授权的任务确实需要本机命令，且本轮提供 qq_runtime.host_command 时，才可按原有权限逐条申请。不要自动重试失败或超时的命令。"
].join("");
