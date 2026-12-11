import assert from "node:assert/strict";
import test from "node:test";
import { createEnvironmentConfig } from "../src/config/environment.js";
import { CODEX_TASK_TYPES } from "../src/codex-task-timeout.js";

test("builds one normalized configuration object from environment values", () => {
  const config = createEnvironmentConfig({
    CODEX_REMOTE_CONTACT_PORT: "4500",
    CODEX_REMOTE_CONTACT_CORS_ORIGINS: "http://dashboard.local, http://dashboard.local",
    CODEX_REMOTE_CONTACT_ONEBOT_MAX_CONCURRENCY: "99",
    CODEX_REMOTE_CONTACT_CODEX_MAX_PENDING: "-5",
    CODEX_REMOTE_CONTACT_QQ_BUBBLE_SEPARATOR: "  ---  ",
    CODEX_REMOTE_CONTACT_QQ_BUBBLE_MAX_CHARS: "50",
    CODEX_REMOTE_CONTACT_QQ_BUBBLE_MAX_COUNT: "999",
    CODEX_REMOTE_CONTACT_QQ_WEB_TIMEOUT_MS: "10000",
    CODEX_REMOTE_CONTACT_SAFE_FETCH_MODE: "proxy",
    CODEX_REMOTE_CONTACT_CODEX_REPLY_TIMEOUT_MS: "45000",
    CODEX_REMOTE_CONTACT_CODEX_IMAGE_GENERATION_TIMEOUT_MS: "99999999",
    CODEX_REMOTE_CONTACT_REASONING_SUMMARY: "detailed",
    CODEX_REMOTE_CONTACT_CODEX_PERSONALITY: "friendly",
    CODEX_REMOTE_CONTACT_CODEX_SERVICE_TIER: "priority",
    CODEX_REMOTE_CONTACT_QQ_FILE_MAX_BYTES: "99999999999"
  });

  assert.equal(config.hubPort, 4500);
  assert.deepEqual(config.hubAllowedOrigins, ["http://dashboard.local"]);
  assert.equal(config.oneBotMaxConcurrency, 32);
  assert.equal(config.codexMaxPending, 0);
  assert.equal(config.qqBubbleSeparator, "---");
  assert.equal(config.qqBubbleMaxChars, 200);
  assert.equal(config.qqBubbleMaxCount, 64);
  assert.equal(config.qqWebLookupAttemptTimeoutMs, 5_500);
  assert.equal(config.safeFetchMode, "proxy-compatible");
  assert.equal(config.codexTaskTimeouts[CODEX_TASK_TYPES.QQ_REPLY], 45_000);
  assert.equal(config.codexTaskTimeouts[CODEX_TASK_TYPES.QQ_IMAGE_GENERATION], 60 * 60_000);
  assert.equal(config.codexReasoningSummary, "detailed");
  assert.equal(config.codexPersonality, "friendly");
  assert.equal(config.codexServiceTier, "priority");
  assert.equal(config.qqFileMaxBytes, 1024 * 1024 * 1024);
  assert.equal("imessageImageDelivery" in config, false);
  assert.equal("remoteExecutionModel" in config, false);
  assert.equal("proxyShortcutName" in config, false);
  assert.equal("proxyConfirmTtlMs" in config, false);
});

test("uses stable defaults and rejects invalid listener ports", () => {
  const defaults = createEnvironmentConfig({});
  const invalidPort = createEnvironmentConfig({ CODEX_REMOTE_CONTACT_PORT: "12.5" });

  assert.equal(defaults.hubPort, 3789);
  assert.equal(defaults.codexMaxConcurrency, 2);
  assert.equal(defaults.codexReasoningSummary, "auto");
  assert.equal(defaults.codexPersonality, "none");
  assert.equal(defaults.codexServiceTier, "");
  assert.equal(defaults.qqBubbleSeparator, "|||");
  assert.equal(defaults.qqBubbleMaxChars, 900);
  assert.equal(defaults.qqBubbleMaxCount, 24);
  assert.equal(defaults.qqProactiveJudgeMinInterest, 20);
  assert.equal(defaults.qqProactiveJudgeProvider, "openrouter");
  assert.equal(defaults.qqProactiveJudgeModel, "openrouter/free");
  assert.equal(defaults.codexTaskTimeouts[CODEX_TASK_TYPES.QQ_REPLY], 120_000);
  assert.equal(defaults.codexTaskTimeouts[CODEX_TASK_TYPES.QQ_VISION_REPLY], 180_000);
  assert.equal(defaults.codexTaskTimeouts[CODEX_TASK_TYPES.QQ_CONTEXT_SUMMARY], 90_000);
  assert.equal(defaults.codexTaskTimeouts[CODEX_TASK_TYPES.QQ_SELF_PERSONA], 180_000);
  assert.equal(defaults.codexTaskTimeouts[CODEX_TASK_TYPES.QQ_FILE_TASK], 300_000);
  assert.equal(defaults.codexTaskTimeouts[CODEX_TASK_TYPES.QQ_IMAGE_GENERATION], 600_000);
  assert.equal(defaults.safeFetchMode, "strict");
  assert.equal(defaults.qqFileMaxBytes, 50 * 1024 * 1024);
  assert.equal(defaults.qqCompressedImageMaxEdge, 1600);
  assert.equal(createEnvironmentConfig({ CODEX_REMOTE_CONTACT_QQ_COMPRESSED_IMAGE_MAX_EDGE: "99999" }).qqCompressedImageMaxEdge, 4096);
  assert.equal(invalidPort.hubPort, 3789);
});

test("normalizes DeepSeek and custom interest model credentials", () => {
  const deepseek = createEnvironmentConfig({
    CODEX_REMOTE_CONTACT_QQ_PROACTIVE_JUDGE_PROVIDER: "DeepSeek",
    DEEPSEEK_API_KEY: "deep-key"
  });
  assert.equal(deepseek.qqProactiveJudgeProvider, "deepseek");
  assert.equal(deepseek.qqProactiveJudgeModel, "deepseek-v4-flash");
  assert.equal(deepseek.deepSeekApiKey, "deep-key");

  const custom = createEnvironmentConfig({
    CODEX_REMOTE_CONTACT_QQ_PROACTIVE_JUDGE_PROVIDER: "custom",
    CODEX_REMOTE_CONTACT_QQ_PROACTIVE_JUDGE_API_KEY: "custom-key",
    CODEX_REMOTE_CONTACT_QQ_PROACTIVE_JUDGE_BASE_URL: "https://models.example/v1"
  });
  assert.equal(custom.customInterestModelApiKey, "custom-key");
  assert.equal(custom.customInterestModelBaseUrl, "https://models.example/v1");
});

test("selects the agent engine and Claude Code defaults from the environment", () => {
  const defaults = createEnvironmentConfig({});
  assert.equal(defaults.agentEngine, "codex");
  assert.equal(defaults.claudeCliPath, "claude");
  assert.equal(defaults.claudeModel, "opus");
  assert.equal(defaults.claudeReasoningEffort, null);

  const claude = createEnvironmentConfig({
    CODEX_REMOTE_CONTACT_AGENT_ENGINE: " Claude ",
    CLAUDE_CLI_PATH: "/opt/claude/bin/claude",
    CODEX_REMOTE_CONTACT_CLAUDE_MODEL: "sonnet",
    CODEX_REMOTE_CONTACT_CLAUDE_EFFORT: "XHIGH"
  });
  assert.equal(claude.agentEngine, "claude");
  assert.equal(claude.claudeCliPath, "/opt/claude/bin/claude");
  assert.equal(claude.claudeModel, "sonnet");
  assert.equal(claude.claudeReasoningEffort, "xhigh");

  assert.equal(createEnvironmentConfig({ CODEX_REMOTE_CONTACT_AGENT_ENGINE: "gemini" }).agentEngine, "codex");
  // Background tasks follow the reply models at medium effort by default.
  assert.deepEqual([defaults.backgroundCodexModel, defaults.backgroundClaudeModel, defaults.backgroundReasoningEffort], ["", "", "medium"]);
  const background = createEnvironmentConfig({
    CODEX_REMOTE_CONTACT_BACKGROUND_CODEX_MODEL: " gpt-5.4-mini ",
    CODEX_REMOTE_CONTACT_BACKGROUND_CLAUDE_MODEL: "sonnet",
    CODEX_REMOTE_CONTACT_BACKGROUND_REASONING_EFFORT: "LOW"
  });
  assert.deepEqual([background.backgroundCodexModel, background.backgroundClaudeModel, background.backgroundReasoningEffort], ["gpt-5.4-mini", "sonnet", "low"]);
  assert.equal(createEnvironmentConfig({ CODEX_REMOTE_CONTACT_BACKGROUND_REASONING_EFFORT: "follow" }).backgroundReasoningEffort, "");
  assert.equal(createEnvironmentConfig({ CODEX_REMOTE_CONTACT_BACKGROUND_REASONING_EFFORT: "" }).backgroundReasoningEffort, "medium");
  assert.equal(createEnvironmentConfig({ CODEX_REMOTE_CONTACT_BACKGROUND_CLAUDE_MODEL: "two words" }).backgroundClaudeModel, "");
  assert.equal(createEnvironmentConfig({ CODEX_REMOTE_CONTACT_CLAUDE_EFFORT: "turbo" }).claudeReasoningEffort, null);
});

test("QQ agent turns default to deferred MCP tools and keep every native Codex feature", () => {
  const defaults = createEnvironmentConfig({});
  assert.equal(defaults.agentToolTransport, "mcp");
  // The bot is also an Agent: trimming native features or the engine prompt is opt-in.
  assert.equal(defaults.agentLeanContext, false);
  assert.equal(defaults.qqBaseInstructionsMode, "engine");

  const chatOnly = createEnvironmentConfig({
    CODEX_REMOTE_CONTACT_AGENT_TOOL_TRANSPORT: " Dynamic ",
    CODEX_REMOTE_CONTACT_AGENT_LEAN_CONTEXT: "1",
    CODEX_REMOTE_CONTACT_QQ_BASE_INSTRUCTIONS: "QQ"
  });
  assert.equal(chatOnly.agentToolTransport, "dynamic");
  assert.equal(chatOnly.agentLeanContext, true);
  assert.equal(chatOnly.qqBaseInstructionsMode, "qq");
  assert.equal(createEnvironmentConfig({ CODEX_REMOTE_CONTACT_AGENT_TOOL_TRANSPORT: "grpc" }).agentToolTransport, "mcp");
});

test("QQ replies are spoken through the send tool unless a deployment keeps the final-output contract", () => {
  assert.equal(createEnvironmentConfig({}).qqReplyDelivery, "tool");
  assert.equal(createEnvironmentConfig({ CODEX_REMOTE_CONTACT_QQ_REPLY_DELIVERY: " Final " }).qqReplyDelivery, "final");
  assert.equal(createEnvironmentConfig({ CODEX_REMOTE_CONTACT_QQ_REPLY_DELIVERY: "stream" }).qqReplyDelivery, "tool");
});

test("Codex drawing for engines without native image generation is on by default and bounded", () => {
  const defaults = createEnvironmentConfig({});
  assert.equal(defaults.codexDrawing, "auto");
  assert.equal(defaults.codexDrawingTimeoutMs, 240_000);
  assert.equal(createEnvironmentConfig({ CODEX_REMOTE_CONTACT_CODEX_DRAWING: " OFF " }).codexDrawing, "off");
  assert.equal(createEnvironmentConfig({ CODEX_REMOTE_CONTACT_CODEX_DRAWING: "maybe" }).codexDrawing, "auto");
  assert.equal(createEnvironmentConfig({ CODEX_REMOTE_CONTACT_CODEX_DRAWING_TIMEOUT_MS: "5" }).codexDrawingTimeoutMs, 30_000);
  assert.equal(createEnvironmentConfig({ CODEX_REMOTE_CONTACT_CODEX_DRAWING_TIMEOUT_MS: "9999999" }).codexDrawingTimeoutMs, 600_000);
});

test("agent host capacity gate settings default to auto and stay bounded", () => {
  const defaults = createEnvironmentConfig({});
  assert.equal(defaults.agentProcessLimit, "auto");
  assert.equal(defaults.agentMinAvailableMb, "auto");
  assert.equal(defaults.agentProcessReserve, 2);
  assert.equal(defaults.agentCapacityWaitMs, 90_000);
  const custom = createEnvironmentConfig({
    CODEX_REMOTE_CONTACT_AGENT_PROCESS_LIMIT: "0",
    CODEX_REMOTE_CONTACT_AGENT_MIN_AVAILABLE_MB: "700",
    CODEX_REMOTE_CONTACT_AGENT_PROCESS_RESERVE: "99",
    CODEX_REMOTE_CONTACT_AGENT_CAPACITY_WAIT_MS: "-5"
  });
  assert.equal(custom.agentProcessLimit, 0);
  assert.equal(custom.agentMinAvailableMb, 700);
  assert.equal(custom.agentProcessReserve, 16);
  assert.equal(custom.agentCapacityWaitMs, 0);
  assert.equal(createEnvironmentConfig({ CODEX_REMOTE_CONTACT_AGENT_PROCESS_LIMIT: "AUTO" }).agentProcessLimit, "auto");
  assert.equal(createEnvironmentConfig({ CODEX_REMOTE_CONTACT_AGENT_PROCESS_LIMIT: "many" }).agentProcessLimit, "auto");
});

test("planned routine chats per day default to two and stay within three", () => {
  assert.equal(createEnvironmentConfig({}).lifeChatsPerDay, 2);
  assert.equal(createEnvironmentConfig({ CODEX_REMOTE_CONTACT_LIFE_CHATS_PER_DAY: "0" }).lifeChatsPerDay, 0);
  assert.equal(createEnvironmentConfig({ CODEX_REMOTE_CONTACT_LIFE_CHATS_PER_DAY: "9" }).lifeChatsPerDay, 3);
});

test("the QQ protocol side backend defaults to detection and accepts known names", () => {
  assert.equal(createEnvironmentConfig({}).qqPlatformBackend, "auto");
  assert.equal(createEnvironmentConfig({ CODEX_REMOTE_CONTACT_QQ_PLATFORM: "LuckyLilliaBot" }).qqPlatformBackend, "llbot");
  assert.equal(createEnvironmentConfig({ CODEX_REMOTE_CONTACT_QQ_PLATFORM: "napcat" }).qqPlatformBackend, "napcat");
  assert.equal(createEnvironmentConfig({ CODEX_REMOTE_CONTACT_QQ_PLATFORM: "onebot11" }).qqPlatformBackend, "onebot11");
  assert.equal(createEnvironmentConfig({ CODEX_REMOTE_CONTACT_QQ_PLATFORM: "snowluma" }).qqPlatformBackend, "auto");
});
