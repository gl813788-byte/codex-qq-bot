import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  attachErrorFields,
  createAgentTurnErrors,
  createNdjsonReader,
  createTurnDeadlines,
  normalizeImagePaths,
  normalizePositiveInteger,
  scaleProtocolBytesForWorkload,
  notifyObserver,
  superviseAgentChild
} from "../agent/agent-turn-process.js";
import {
  QQ_MCP_SERVER_NAME,
  buildClaudeQqMcpConfig,
  flattenQqDynamicTools,
  startQqMcpToolServer,
  toMcpToolResult
} from "../agent/qq-mcp-tools.js";

import { QQ_CHAT_SEND_NAMESPACE, QQ_CHAT_SEND_TOOL } from "../codex/qq-native-tools.js";

export { flattenQqDynamicTools, toMcpToolResult };

// Claude Code adapter with the same contract as runCodexAppServerTurn: one
// `claude -p` stream-json process per QQ turn, QQ tools served over the shared
// per-turn MCP bridge (deferred behind ToolSearch), structured output through
// --json-schema, and
// steer/restart/interrupt controls for fused follow-ups. Deadlines, framing,
// child supervision and the CODEX_* error codes come from the shared agent
// turn module so recovery and steering policies stay engine-neutral.

// Replayed user messages echo base64 images, so allow more than Codex does.
const DEFAULT_MAX_PROTOCOL_BYTES = 64 * 1024 * 1024;
const DEFAULT_MAX_IMAGE_BYTES = 3_750_000;
const CONTROL_REQUEST_TIMEOUT_MS = 15_000;
const STRUCTURED_OUTPUT_TOOL = "StructuredOutput";
const MCP_SERVER_NAME = QQ_MCP_SERVER_NAME;
const TOOL_SEARCH_TOOL = "ToolSearch";
const THREAD_ID_PREFIX = "claude:";
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const claudeEfforts = new Set(["low", "medium", "high", "xhigh", "max"]);
const errors = createAgentTurnErrors("Claude Code");

const QQ_CHAT_SEND_MCP_TOOL = `${QQ_CHAT_SEND_NAMESPACE}__${QQ_CHAT_SEND_TOOL}`;
const QQ_MCP_TOOL_TIMEOUT_MS = 15 * 60_000;

// How this turn reaches QQ, told to the model in the engine's own words:
// - with qq_chat.send, only that tool speaks; text between tool calls is
//   private narration and the structured output is private state;
// - other tool turns return one final reply, and text written right before a
//   tool call becomes QQ-visible progress, the way Codex commentary does;
// - tool-free background turns only submit their structured output.
export function formatClaudeAdapterInstructions({ toolNames = [], structuredOutput = true } = {}) {
  const names = new Set(toolNames.map((name) => String(name || "")));
  const speaksThroughTool = names.has(QQ_CHAT_SEND_MCP_TOOL);
  return [
    "运行环境说明：你通过 Claude Code 为 QQ Bot 执行本轮任务。",
    names.size
      ? "Hub 提供的 QQ 工具以 mcp__qq__<命名空间>__<工具名> 的 MCP 工具出现，默认只列名字；需要时先用 ToolSearch 按关键词或 select:<完整名> 加载定义，再按工具说明调用。"
      : null,
    speaksThroughTool
      ? `对 QQ 说话只能调用 mcp__${MCP_SERVER_NAME}__${QQ_CHAT_SEND_MCP_TOOL}（已加载，可直接调用）：它发出的才会被看到。工具调用之间写的文字不会发给任何人，结构化输出也只是私有记录。`
      : names.size
        ? "在工具调用之前写出的可见文字会作为任务进度发给 QQ 用户；不要写过渡性旁白，只在长任务取得阶段性结果时写一句自然中文进度。"
        : null,
    structuredOutput
      ? speaksThroughTool
        ? "说完、做完后通过结构化输出提交本轮的私有状态，结束本轮。"
        : "最终答案必须通过结构化输出提交，不要在结构化输出之外重复最终回复。"
      : null
  ].filter(Boolean).join("\n");
}

export function toClaudeThreadId(sessionId) {
  return sessionId ? `${THREAD_ID_PREFIX}${sessionId}` : null;
}

// Persistent scopes store Claude sessions beside Codex threads; Codex must
// never try to resume one of these ids after an engine switch.
export function isClaudeThreadId(threadId) {
  return String(threadId || "").startsWith(THREAD_ID_PREFIX);
}

export function claudeSessionIdFromThreadId(threadId) {
  const value = String(threadId || "").trim();
  if (!value.startsWith(THREAD_ID_PREFIX)) return null;
  const sessionId = value.slice(THREAD_ID_PREFIX.length);
  return uuidPattern.test(sessionId) ? sessionId : null;
}

export function normalizeClaudeEffort(value) {
  const effort = String(value || "").trim().toLowerCase();
  if (claudeEfforts.has(effort)) return effort;
  if (effort === "ultra") return "max";
  if (effort === "none" || effort === "minimal") return "low";
  return null;
}

// Maps the Codex sandbox vocabulary onto Claude Code flags. Every turn runs in
// --restricted mode: file tools are confined to cwd plus --add-dir roots, and
// Bash exists only when the caller grants shellAccess (verified owner/admin
// file tasks). WebFetch stays off because it could reach loopback services.
export function buildClaudeCodeArgs({
  model = null,
  reasoningEffort = null,
  cwd = null,
  sharedProject = false,
  sandbox = "read-only",
  sandboxPolicy = null,
  runtimeWorkspaceRoots = [],
  webSearchMode = null,
  shellAccess = false,
  mcpToolNames = [],
  mcpConfigPath = null,
  outputSchema = null,
  systemPromptPath = null,
  replaceSystemPrompt = false,
  sessionId,
  resume = false,
  ephemeral = true
} = {}) {
  const writable = sandbox !== "read-only";
  const builtinTools = ["Read", "Glob", "Grep"];
  if (writable) builtinTools.push("Write", "Edit");
  if (writable && shellAccess) builtinTools.push("Bash");
  if (webSearchMode && webSearchMode !== "disabled") builtinTools.push("WebSearch");
  const mcpTools = mcpToolNames.map((name) => `mcp__${MCP_SERVER_NAME}__${name}`);
  // MCP schemas stay deferred; ToolSearch loads only the ones a turn needs.
  if (mcpTools.length) builtinTools.push(TOOL_SEARCH_TOOL);
  const extraRoots = [...new Set([
    ...(Array.isArray(sandboxPolicy?.writableRoots) ? sandboxPolicy.writableRoots : []),
    ...(Array.isArray(runtimeWorkspaceRoots) ? runtimeWorkspaceRoots : [])
  ].map((path) => String(path || "").trim()).filter((path) => path.startsWith("/") && path !== cwd))];

  const args = [
    "-p",
    "--input-format", "stream-json",
    "--output-format", "stream-json",
    "--verbose",
    "--replay-user-messages",
    "--restricted",
    "--setting-sources", "",
    "--strict-mcp-config",
    "--disable-slash-commands",
    "--permission-mode", "dontAsk",
    "--permission-prompts", "none",
    "--tools", builtinTools.join(","),
    "--allowedTools", [...builtinTools, ...mcpTools].join(",")
  ];
  if (model) args.push("--model", String(model));
  const effort = normalizeClaudeEffort(reasoningEffort);
  if (effort) args.push("--effort", effort);
  for (const root of extraRoots) args.push("--add-dir", root);
  // The common cwd groups sessions only. PRoot can ignore mode 0555.
  // Claude absolute permission patterns start with // on Unix.
  if (sharedProject && cwd?.startsWith("/") && cwd !== "/") {
    args.push("--disallowedTools", `Read(/${cwd}/**)`, `Edit(/${cwd}/**)`);
  }
  if (mcpConfigPath) args.push("--mcp-config", mcpConfigPath);
  if (outputSchema) args.push("--json-schema", JSON.stringify(outputSchema));
  if (systemPromptPath) {
    args.push(replaceSystemPrompt ? "--system-prompt-file" : "--append-system-prompt-file", systemPromptPath);
  }
  if (resume) args.push("--resume", sessionId);
  else args.push("--session-id", sessionId);
  if (ephemeral && !resume) args.push("--no-session-persistence");
  return args;
}

export function runClaudeCodeTurn(options = {}) {
  const resumeSessionId = claudeSessionIdFromThreadId(options.threadId);
  const attempt = runClaudeCodeTurnOnce({ ...options, resumeSessionId });
  if (!resumeSessionId) return attempt;
  // A mapping can outlive its Claude session (pruned history, another
  // machine); like a stale Codex thread, start fresh with the full prompt.
  return attempt.catch((error) => {
    if (error?.code !== "CLAUDE_SESSION_NOT_FOUND") throw error;
    return runClaudeCodeTurnOnce({ ...options, resumeSessionId: null });
  });
}

function runClaudeCodeTurnOnce({
  claudePath = "claude",
  cwd,
  sharedProject = false,
  env,
  model = null,
  reasoningEffort = null,
  prompt,
  resumePrompt = null,
  imagePaths = [],
  developerInstructions = null,
  baseInstructions = null,
  dynamicTools = [],
  outputSchema = null,
  webSearchMode = null,
  sandbox = "read-only",
  sandboxPolicy = null,
  runtimeWorkspaceRoots = [],
  shellAccess = false,
  resumeSessionId = null,
  ephemeral = true,
  timeoutMs,
  maxProtocolBytes = DEFAULT_MAX_PROTOCOL_BYTES,
  workloadMessageCount = 1,
  maxStderrBytes,
  maxImageBytes = DEFAULT_MAX_IMAGE_BYTES,
  killGraceMs,
  replacementIdleTimeoutMs,
  signal,
  spawnProcess = spawn,
  startToolBridge = startClaudeToolBridge,
  onSpawn,
  onReady,
  onRestarted,
  onDynamicToolCall,
  onNotification,
  onItem,
  onProgress,
  onExit
} = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(errors.abort(signal.reason));
      return;
    }

    const resumed = Boolean(resumeSessionId);
    const sessionId = resumeSessionId || randomUUID();
    const threadId = toClaudeThreadId(sessionId);
    const pendingInputIds = new Set();
    const pendingControls = new Map();
    const completedItems = [];
    const pendingToolCalls = new Map();
    let workDir = null;
    let bridge = null;
    let child = null;
    let supervisor = null;
    let settled = false;
    let sawProtocolOutput = false;
    let turnSequence = 1;
    let turnId = `claude-turn-${turnSequence}`;
    let turnActive = false;
    let restartInProgress = false;
    let commentaryBuffer = { messageId: null, texts: [] };

    const interruptActiveTurn = () => {
      if (!turnActive) return;
      void controlRequest({ subtype: "interrupt" }).catch(() => undefined);
    };

    const deadlines = createTurnDeadlines({
      errors,
      timeoutMs,
      replacementIdleTimeoutMs,
      isSettled: () => settled,
      isTurnActive: () => turnActive,
      onExpire: (error) => {
        interruptActiveTurn();
        finish(error);
      }
    });

    const cleanup = () => {
      try {
        bridge?.close();
      } catch {
        // The bridge only owns a private socket inside workDir.
      }
      if (workDir) rmSync(workDir, { recursive: true, force: true });
    };

    const finish = (error, result = null) => {
      if (settled) return;
      settled = true;
      turnActive = false;
      deadlines.clear();
      signal?.removeEventListener("abort", abortTurn);
      for (const pending of pendingControls.values()) pending.reject(error || errors.inactive());
      pendingControls.clear();
      const stderr = supervisor?.stderr() || "";
      const deadlineRenewalCount = deadlines.renewalCount;
      if (error) attachErrorFields(error, { deadlineRenewalCount, stderr });
      supervisor?.terminate();
      cleanup();
      if (error) reject(error);
      else resolve({ ...result, stderr, deadlineRenewalCount });
    };

    const send = (message) => {
      if (settled || !child?.stdin?.writable || child.stdin.destroyed) {
        throw errors.protocol("Claude Code stdin is not writable");
      }
      child.stdin.write(`${JSON.stringify(message)}\n`);
    };

    const sendUserInput = (content) => {
      const uuid = randomUUID();
      pendingInputIds.add(uuid);
      send({
        type: "user",
        uuid,
        session_id: "",
        parent_tool_use_id: null,
        message: { role: "user", content }
      });
      return uuid;
    };

    const controlRequest = (request) => {
      const requestId = `ctl-${randomUUID()}`;
      return new Promise((controlResolve, controlReject) => {
        const timer = setTimeout(() => {
          pendingControls.delete(requestId);
          controlReject(errors.protocol(`Claude Code ${request.subtype} request timed out`));
        }, CONTROL_REQUEST_TIMEOUT_MS);
        timer.unref?.();
        pendingControls.set(requestId, {
          resolve: (value) => {
            clearTimeout(timer);
            controlResolve(value);
          },
          reject: (error) => {
            clearTimeout(timer);
            controlReject(error);
          }
        });
        try {
          send({ type: "control_request", request_id: requestId, request });
        } catch (error) {
          pendingControls.get(requestId)?.reject(error);
          pendingControls.delete(requestId);
        }
      });
    };

    const flushCommentary = () => {
      const text = commentaryBuffer.texts.join("\n").trim();
      commentaryBuffer = { messageId: null, texts: [] };
      if (!text) return;
      const item = { type: "agentMessage", phase: "commentary", text };
      completedItems.push(item);
      notifyObserver(onProgress, { type: "commentary", text, item });
    };

    const handleAssistant = (message) => {
      const messageId = message.message?.id || null;
      if (commentaryBuffer.messageId && commentaryBuffer.messageId !== messageId) {
        commentaryBuffer = { messageId: null, texts: [] };
      }
      for (const block of Array.isArray(message.message?.content) ? message.message.content : []) {
        if (block?.type === "text" && block.text) {
          commentaryBuffer.messageId = messageId;
          commentaryBuffer.texts.push(String(block.text));
        } else if (block?.type === "tool_use") {
          if (block.name === STRUCTURED_OUTPUT_TOOL) {
            commentaryBuffer = { messageId: null, texts: [] };
            continue;
          }
          flushCommentary();
          const item = { type: "claudeToolCall", id: block.id || null, tool: block.name, arguments: block.input ?? null };
          if (block.id) pendingToolCalls.set(block.id, { item, startedAt: Date.now() });
          notifyObserver(onItem, { method: "item/started", threadId, turnId, item });
          if (!block.id) {
            completedItems.push(item);
            notifyObserver(onItem, { method: "item/completed", threadId, turnId, item });
          }
        }
      }
    };

    // A tool call completes when its tool_result comes back, so the item
    // carries whether it worked and how long it took.
    const handleToolResults = (message) => {
      for (const block of Array.isArray(message.message?.content) ? message.message.content : []) {
        if (block?.type !== "tool_result" || !pendingToolCalls.has(block.tool_use_id)) continue;
        const pending = pendingToolCalls.get(block.tool_use_id);
        pendingToolCalls.delete(block.tool_use_id);
        const item = {
          ...pending.item,
          ok: block.is_error !== true,
          durationMs: Math.max(0, Date.now() - pending.startedAt),
          ...(block.is_error === true ? { errorText: toolResultText(block.content).slice(0, 300) } : {})
        };
        completedItems.push(item);
        notifyObserver(onItem, { method: "item/completed", threadId, turnId, item });
      }
    };

    const handleResult = (message) => {
      // Input steered in after this turn began, or a replacement turn that is
      // still being submitted, means another result will follow.
      if (restartInProgress || pendingInputIds.size > 0) return;
      turnActive = false;
      if (message.subtype !== "success" || message.is_error) {
        const detail = Array.isArray(message.errors) && message.errors.length
          ? message.errors.join("; ")
          : String(message.result || message.subtype || "unknown");
        const error = new Error(`Claude Code turn ended with ${message.subtype || "error"}: ${detail}`);
        error.code = message.subtype === "error_during_execution" ? "CODEX_TURN_INTERRUPTED" : "CODEX_TURN_FAILED";
        error.turnStatus = message.subtype || null;
        finish(error);
        return;
      }
      const finalResponse = message.structured_output !== undefined && message.structured_output !== null
        ? JSON.stringify(message.structured_output)
        : String(message.result || "");
      completedItems.push({ type: "agentMessage", phase: "final_answer", text: finalResponse });
      finish(null, {
        finalResponse,
        threadId,
        turnId,
        status: "completed",
        resumed,
        items: completedItems,
        usage: message.usage || null,
        totalCostUsd: Number.isFinite(message.total_cost_usd) ? message.total_cost_usd : null
      });
    };

    const handleControlRequest = (message) => {
      // Permission prompts are disabled; refuse anything else the CLI asks.
      try {
        send({
          type: "control_response",
          response: {
            subtype: "error",
            request_id: message.request_id,
            error: `Codex QQ Bot does not handle ${message.request?.subtype || "unknown"} requests`
          }
        });
      } catch {
        // The turn is already finishing.
      }
    };

    const handleProtocolMessage = (message) => {
      notifyObserver(onNotification, message);
      if (message?.type === "user" && pendingToolCalls.size > 0) handleToolResults(message);
      if (message?.type === "user" && message.isReplay && message.uuid) {
        pendingInputIds.delete(message.uuid);
        return;
      }
      if (message?.type === "assistant") {
        handleAssistant(message);
        return;
      }
      if (message?.type === "result") {
        handleResult(message);
        return;
      }
      if (message?.type === "control_response") {
        const response = message.response || {};
        const pending = pendingControls.get(response.request_id);
        if (!pending) return;
        pendingControls.delete(response.request_id);
        if (response.subtype === "error") pending.reject(errors.protocol(response.error || "Claude Code control request failed"));
        else pending.resolve(response.response ?? null);
        return;
      }
      if (message?.type === "control_request") handleControlRequest(message);
    };

    // Messages steered or restarted into this turn widen its output budget.
    let turnWorkloadMessages = normalizePositiveInteger(workloadMessageCount, 1);
    const addWorkload = (options) => {
      const added = Math.floor(Number(options?.messageCount));
      if (Number.isFinite(added) && added > 0) turnWorkloadMessages += added;
    };
    const readProtocol = createNdjsonReader({
      errors,
      maxBytes: () => scaleProtocolBytesForWorkload(
        normalizePositiveInteger(maxProtocolBytes, DEFAULT_MAX_PROTOCOL_BYTES),
        turnWorkloadMessages
      ),
      isClosed: () => settled,
      onMessage: handleProtocolMessage,
      onError: (error) => finish(error)
    });

    const steer = async (input, workload = {}) => {
      if (!turnActive) throw errors.inactive();
      sendUserInput(buildUserContent(input, { maxImageBytes }));
      addWorkload(workload);
      deadlines.arm({ renewal: true });
      return { threadId, turnId, deadlineRenewalCount: deadlines.renewalCount };
    };

    const restart = async (input, workload = {}) => {
      if (!turnActive) throw errors.inactive();
      if (restartInProgress) throw errors.restarting();
      const interruptedTurnId = turnId;
      restartInProgress = true;
      addWorkload(workload);
      deadlines.arm({ renewal: true });
      try {
        await controlRequest({ subtype: "interrupt" });
        if (settled) throw errors.inactive();
        commentaryBuffer = { messageId: null, texts: [] };
        // The replacement input already carries every fused follow-up, so
        // steered messages the interrupt may have dropped are not awaited.
        pendingInputIds.clear();
        turnSequence += 1;
        turnId = `claude-turn-${turnSequence}`;
        const content = buildUserContent(input, { maxImageBytes });
        sendUserInput(content);
        const deadlineRenewalCount = deadlines.renewalCount;
        const restarted = { threadId, turnId, interruptedTurnId, deadlineRenewalCount, input };
        deadlines.armReplacementIdle();
        notifyObserver(onRestarted, restarted);
        return { threadId, turnId, interruptedTurnId, deadlineRenewalCount };
      } catch (error) {
        if (!settled) finish(error);
        throw error;
      } finally {
        restartInProgress = false;
      }
    };

    const interrupt = async () => {
      if (!turnActive) return false;
      await controlRequest({ subtype: "interrupt" });
      return true;
    };

    function abortTurn() {
      interruptActiveTurn();
      finish(errors.abort(signal?.reason));
    }

    const launch = async () => {
      workDir = mkdtempSync(join(tmpdir(), "cqb-claude-"));
      const tools = flattenQqDynamicTools(dynamicTools);
      if (tools.length) {
        bridge = await startToolBridge({ workDir, tools, onCall: onDynamicToolCall, getTurn: () => ({ threadId, turnId }) });
      }
      if (settled) return;
      const systemPrompt = [
        baseInstructions ? String(baseInstructions) : null,
        developerInstructions ? String(developerInstructions) : null,
        formatClaudeAdapterInstructions({ toolNames: tools.map((tool) => tool.name), structuredOutput: Boolean(outputSchema) })
      ].filter(Boolean).join("\n\n");
      const systemPromptPath = join(workDir, "system-prompt.md");
      writeFileSync(systemPromptPath, systemPrompt, { mode: 0o600 });

      const args = buildClaudeCodeArgs({
        model,
        reasoningEffort,
        cwd,
        sharedProject,
        sandbox,
        sandboxPolicy,
        runtimeWorkspaceRoots,
        webSearchMode,
        shellAccess,
        mcpToolNames: tools.map((tool) => tool.name),
        mcpConfigPath: bridge?.mcpConfigPath || null,
        outputSchema,
        systemPromptPath,
        replaceSystemPrompt: Boolean(baseInstructions),
        sessionId,
        resume: resumed,
        ephemeral
      });
      // Slow QQ tools (watching a video, a Codex drawing that waits its turn)
      // are bounded by the Hub and the turn deadline, not by Claude's MCP client.
      const childEnv = tools.length
        ? { ...env, ENABLE_TOOL_SEARCH: "true", MCP_TOOL_TIMEOUT: env?.MCP_TOOL_TIMEOUT || String(QQ_MCP_TOOL_TIMEOUT_MS) }
        : env;
      child = spawnProcess(claudePath, args, { cwd, env: childEnv, stdio: ["pipe", "pipe", "pipe"] });
      supervisor = superviseAgentChild(child, {
        maxStderrBytes,
        killGraceMs,
        isSettled: () => settled,
        onStdout: (chunk) => {
          sawProtocolOutput = true;
          deadlines.noteActivity();
          readProtocol(chunk);
        },
        onExit,
        onFailure: (error) => finish(error),
        onClose: (exit) => {
          const error = errors.exited(exit);
          if (resumed && !sawProtocolOutput && /no conversation found|session.*not found/i.test(exit.detail)) {
            error.code = "CLAUDE_SESSION_NOT_FOUND";
          }
          finish(error);
        }
      });
      notifyObserver(onSpawn, child);

      const turnText = resumed && resumePrompt != null ? String(resumePrompt) : String(prompt || "");
      sendUserInput(buildUserContent([
        { type: "text", text: turnText },
        ...normalizeImagePaths(imagePaths)
      ], { maxImageBytes }));
      turnActive = true;
      notifyObserver(onReady, { child, threadId, turnId, steer, restart, interrupt, resumed });
    };

    deadlines.arm();
    signal?.addEventListener("abort", abortTurn, { once: true });
    launch().catch((error) => finish(error));
  });
}

// Starts the shared QQ MCP tool server and writes Claude's --mcp-config file.
export async function startClaudeToolBridge({ workDir, tools, onCall, getTurn = () => ({}) }) {
  const server = await startQqMcpToolServer({ workDir, tools, onCall, getTurn, callIdPrefix: "claude-call" });
  const mcpConfigPath = join(workDir, "mcp.json");
  writeFileSync(mcpConfigPath, JSON.stringify(buildClaudeQqMcpConfig(server.launch)), { mode: 0o600 });
  return { mcpConfigPath, close: () => server.close() };
}

export function buildUserContent(input, { maxImageBytes = DEFAULT_MAX_IMAGE_BYTES, readFile = readFileSync } = {}) {
  const entries = Array.isArray(input) ? input : [{ type: "text", text: String(input || "") }];
  const content = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    if (entry.type === "localImage" && entry.path) {
      content.push(localImageBlock(String(entry.path), { maxImageBytes, readFile }));
      continue;
    }
    const text = String(entry.text || "");
    if (text) content.push({ type: "text", text });
  }
  return content.length ? content : [{ type: "text", text: "" }];
}

function localImageBlock(path, { maxImageBytes, readFile }) {
  let data;
  try {
    data = readFile(path);
  } catch {
    return { type: "text", text: `[图片无法读取：${path}]` };
  }
  const mediaType = sniffImageMediaType(data);
  if (!mediaType) return { type: "text", text: `[不支持的图片格式：${path}]` };
  if (data.length > maxImageBytes) return { type: "text", text: `[图片过大未附带：${path}]` };
  return { type: "image", source: { type: "base64", media_type: mediaType, data: data.toString("base64") } };
}

export function sniffImageMediaType(data) {
  if (!data || data.length < 12) return null;
  if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return "image/png";
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "image/jpeg";
  if (data.subarray(0, 4).toString("latin1") === "GIF8") return "image/gif";
  if (data.subarray(0, 4).toString("latin1") === "RIFF" && data.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

function toolResultText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => (part?.type === "text" ? String(part.text || "") : "")).filter(Boolean).join("\n");
}
